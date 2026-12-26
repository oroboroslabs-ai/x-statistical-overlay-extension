/* X Stats Overlay - background script (service worker / event page).
 * Holds the ONLY network access: all X API v2 calls happen here, with the
 * user's own OAuth 2.0 (PKCE) user-context token, stored locally.
 * Nothing is ever executed inside x.com's page context.
 *
 * X API pricing model (late 2025): pay-per-usage credits. Reading your own
 * bookmarks / liked tweets / own timeline costs ~$0.001 per returned item,
 * so this engine defaults to INCREMENTAL "probe" refreshes (only pages with
 * items newer than the last seen one) instead of full re-counts.
 */
(() => {
  'use strict';

  var API = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome : browser;

  var BASE = 'https://api.x.com';
  var AUTH_URL = 'https://twitter.com/i/oauth2/authorize';
  var TOKEN_URL = 'https://api.x.com/2/oauth2/token';
  var SCOPES = 'offline.access users.read tweet.read bookmark.read like.read';

  var PRICES = { owned: 0.001, user: 0.01 };   // USD per returned resource (est.)
  var PROBE_MAX_PAGES = 5;                     // pages per incremental probe
  var FULL_MAX_PAGES = 50;                     // pages per full recount (5,000 items)
  var FULL_PAGE_SIZE = 100;

  var DEFAULT_SETTINGS = {
    overlayEnabled: true,
    probePageSize: 20,
    probeThrottleSec: 300,
    scheduledMinutes: 0,
    showChart: false,
    feedLimit: 25,
    startPost: ''
  };

  /* ---------------- storage helpers ------------------------------- */
  async function sget(key, dflt) {
    var o = await API.storage.local.get(key);
    return (o && o[key] !== undefined) ? o[key] : dflt;
  }
  async function sset(obj) { await API.storage.local.set(obj); }

  var auth = null;
  async function loadAuth() { if (auth === null) auth = await sget('auth', null); return auth; }

  /* ---------------- PKCE helpers ---------------------------------- */
  function b64url(buf) {
    var s = btoa(String.fromCharCode.apply(null, new Uint8Array(buf)));
    return s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randStr(len) {
    var bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return b64url(new TextEncoder().encode(s)).slice(0, len);
  }
  async function sha256b64url(str) {
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return b64url(digest);
  }

  /* ---------------- token endpoints -------------------------------- */
  async function tokenGrant(params) {
    var a = await loadAuth();
    var body = new URLSearchParams();
    Object.keys(params).forEach(function (k) { body.set(k, params[k]); });
    body.set('client_id', a.clientId);
    var headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (a.clientSecret) {
      headers.Authorization = 'Basic ' + btoa(a.clientId + ':' + a.clientSecret);
    }
    var res = await fetch(TOKEN_URL, { method: 'POST', headers: headers, body: body.toString() });
    var json = null;
    try { json = await res.json(); } catch (e) { /* no body */ }
    if (!res.ok || !json || !json.access_token) {
      throw { code: 'oauth', status: res.status, message: (json && (json.error_description || json.error)) || ('HTTP ' + res.status) };
    }
    return json;
  }

  async function ensureFreshToken() {
    var a = await loadAuth();
    if (!a || !a.accessToken) return null;
    if (!a.expiresAt || a.expiresAt > Date.now() + 120000) return a.accessToken;
    if (a.method === 'manual' || !a.refreshToken || !a.clientId) return a.accessToken; // cannot refresh
    try {
      var t = await tokenGrant({ grant_type: 'refresh_token', refresh_token: a.refreshToken });
      a.accessToken = t.access_token;
      a.refreshToken = t.refresh_token || a.refreshToken;
      a.expiresAt = Date.now() + (t.expires_in ? t.expires_in * 1000 : 7200000);
      auth = a; await sset({ auth: a });
      return a.accessToken;
    } catch (e) {
      a.error = 'token refresh failed: ' + (e && e.message || 'unknown');
      auth = a; await sset({ auth: a });
      return a.accessToken; // last known token; API may still accept it
    }
  }

  /* ---------------- API client ------------------------------------ */
  async function apiGet(path, params) {
    var token = await ensureFreshToken();
    var a = await loadAuth();
    if (!token || !a) throw { code: 'no-auth', message: 'not signed in' };
    var url = new URL(BASE + path);
    if (params) Object.keys(params).forEach(function (k) {
      if (params[k] != null) url.searchParams.set(k, params[k]);
    });
    var res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    var json = null;
    try { json = await res.json(); } catch (e) { /* empty body */ }
    return {
      status: res.status,
      json: json,
      remaining: res.headers.get('x-rate-limit-remaining'),
      resetAt: (function (v) { return v ? v * 1000 : null; })(res.headers.get('x-rate-limit-reset'))
    };
  }

  /* ---------------- cost tracking ---------------------------------- */
  async function addCost(metric, items, requests) {
    var cost = await sget('cost', { bookmarks: { items: 0, requests: 0 }, likes: { items: 0, requests: 0 }, reposts: { items: 0, requests: 0 }, usersMe: { items: 0, requests: 0 } });
    if (!cost || typeof cost !== 'object') {
      cost = { bookmarks: { items: 0, requests: 0 }, likes: { items: 0, requests: 0 }, reposts: { items: 0, requests: 0 }, usersMe: { items: 0, requests: 0 } };
    }
    if (!cost[metric]) cost[metric] = { items: 0, requests: 0 };
    cost[metric].items += items || 0;
    cost[metric].requests += requests || 0;
    await sset({ cost: cost });
  }
  function costUSD(cost) {
    if (!cost) return 0;
    var owned = (['bookmarks', 'likes', 'reposts'].reduce(function (s, m) { return s + (cost[m] ? cost[m].items : 0); }, 0));
    var users = cost.usersMe ? cost.usersMe.items : 0;
    return owned * PRICES.owned + users * PRICES.user;
  }

  /* ---------------- retweet + post-stat extraction ---------------- */
  function isRetweet(tweet) {
    if (tweet.referenced_tweets && tweet.referenced_tweets.some(function (r) { return r.type === 'retweeted'; })) return true;
    return /^RT @/i.test((tweet.text || '').trim());
  }
  function postStat(tweet) {
    var pm = tweet.public_metrics || {};
    return {
      id: tweet.id,
      text: String(tweet.text || '').replace(/\s+/g, ' ').slice(0, 90),
      createdAt: tweet.created_at || null,
      likes: pm.like_count != null ? pm.like_count : null,
      reposts: pm.retweet_count != null ? pm.retweet_count : null,
      replies: pm.reply_count != null ? pm.reply_count : null,
      quotes: pm.quote_count != null ? pm.quote_count : null,
      bookmarks: pm.bookmark_count != null ? pm.bookmark_count : null,
      views: pm.impression_count != null ? pm.impression_count : null
    };
  }

  /* ---------------- counting engine -------------------------------- */
  var METRICS = {
    bookmarks: { path: function (id) { return '/2/users/' + id + '/bookmarks'; } },
    likes: { path: function (id) { return '/2/users/' + id + '/liked_tweets'; } },
    reposts: { path: function (id) { return '/2/users/' + id + '/tweets'; }, timeline: true }
  };

  var running = false;

  async function refreshMetrics(list, mode) {
    if (running) return { skipped: true };
    running = true;
    try {
      for (var i = 0; i < list.length; i++) {
        await refreshMetric(list[i], mode);
      }
      await ensureSnapshot();
    } finally { running = false; }
    return { ok: true };
  }

  async function refreshMetric(name, mode) {
    var a = await loadAuth();
    if (!a || !a.accessToken || !a.userId) return;
    var settings = await sget('settings', DEFAULT_SETTINGS);
    var counters = await sget('counters', {});
    var cur = counters[name] || { count: 0 };
    delete cur.error;

    var lastSeenId = cur.lastSeenId || null;
    var isFull = mode === 'full' || !lastSeenId;
    var pageSize = isFull ? FULL_PAGE_SIZE : Math.max(5, Math.min(100, settings.probePageSize || 20));
    var maxPages = isFull ? FULL_MAX_PAGES : PROBE_MAX_PAGES;

    var count = isFull ? 0 : cur.count;
    var newPosts = [];
    var newReposts = 0;
    var foundLastSeen = !lastSeenId || isFull;
    var pages = 0;
    var nextToken = null;
    var firstId = null; // newest item id seen in this pass (first item of page 1)

    while (pages < maxPages) {
      var params = { max_results: pageSize };
      if (nextToken) params.pagination_token = nextToken;
      params.tweet_fields = 'created_at,public_metrics';

      var r;
      try { r = await apiGet(METRICS[name].path(a.userId), params); }
      catch (e) { cur.error = (e && e.message) || 'network error'; break; }

      await addCost(name, (r.json && r.json.meta && r.json.meta.result_count) || 0, 1);

      if (r.status === 429) {
        cur.nextRetryAt = r.resetAt || (Date.now() + 15 * 60000);
        counters.partial = true;
        cur.partial = true;
        if (!isFull) cur.needsFull = true;
        break;
      }
      if (r.status === 401 || r.status === 403) {
        cur.error = 'HTTP ' + r.status + (r.status === 401 ? ' — token rejected, re-connect in setup' : ' — endpoint not in your access (tier/scopes); see README');
        counters.status = 'error';
        break;
      }
      if (r.status !== 200 || !r.json) {
        cur.error = 'HTTP ' + r.status + (r.json && r.json.detail ? ' — ' + r.json.detail : '');
        break;
      }

      var items = (r.json.data || []);
      var rc = (r.json.meta && r.json.meta.result_count) || items.length;
      if (pages === 0 && items.length) firstId = items[0].id;

      if (isFull) {
        count += rc;
        if (METRICS[name].timeline) {
          items.forEach(function (t) {
            if (isRetweet(t)) newReposts++;
            else newPosts.push(postStat(t));
          });
        }
      } else {
        // incremental: only items strictly newer than lastSeenId
        var stopIdx = -1;
        for (var j = 0; j < items.length; j++) {
          if (lastSeenId && items[j].id === lastSeenId) { stopIdx = j; break; }
        }
        var n = stopIdx === -1 ? items.length : stopIdx;
        if (!METRICS[name].timeline) count += n;      // likes / bookmarks: +n items
        for (var k = 0; k < n; k++) {
          if (isRetweet(items[k])) newReposts++;        // timeline: count new reposts
          else newPosts.push(postStat(items[k]));
        }
        if (stopIdx !== -1) { foundLastSeen = true; }
      }

      pages++;
      nextToken = (r.json.meta && r.json.meta.next_token) || null;
      if (!nextToken) { foundLastSeen = true; break; }       // reached the end
      if (!isFull && foundLastSeen) break;                    // probe complete
    }

    // reposts total comes from the timeline walk only
    if (METRICS[name].timeline) count = isFull ? newReposts : (cur.count + newReposts);

    // advance the "last seen" pointer to the newest item of this pass
    if (firstId) cur.lastSeenId = firstId;

    if (nextToken && pages >= maxPages) { cur.needsFull = true; cur.partial = true; }
    else if (isFull) { cur.needsFull = false; cur.partial = false; }

    cur.count = count;
    cur.updatedAt = Date.now();

    counters[name] = cur;
    counters.updatedAt = Date.now();
    if (!cur.error) counters.status = 'ok';
    await sset({ counters: counters });

    // merge posts
    if (METRICS[name].timeline && newPosts.length) {
      var posts = await sget('posts', []);
      var byId = {};
      newPosts.concat(posts).forEach(function (p) { if (p && p.id) byId[p.id] = p; });
      posts = Object.values(byId).sort(function (x, y) { return String(y.createdAt || '').localeCompare(String(x.createdAt || '')); }).slice(0, 20);
      await sset({ posts: posts });
    }
  }

  async function ensureSnapshot() {
    var counters = await sget('counters', {});
    var snaps = await sget('snapshots', {});
    var d = new Date();
    var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    snaps[key] = {
      b: counters.bookmarks && counters.bookmarks.count != null ? counters.bookmarks.count : (snaps[key] ? snaps[key].b : 0),
      l: counters.likes && counters.likes.count != null ? counters.likes.count : (snaps[key] ? snaps[key].l : 0),
      r: counters.reposts && counters.reposts.count != null ? counters.reposts.count : (snaps[key] ? snaps[key].r : 0)
    };
    var keys = Object.keys(snaps).sort();
    while (keys.length > 120) { delete snaps[keys.shift()]; keys = Object.keys(snaps).sort(); }
    await sset({ snapshots: snaps });
  }

  /* ---------------- auth flows ------------------------------------ */
  function isFirefox() {
    try {
      return typeof browser !== 'undefined' && !!(browser.runtime && browser.runtime.getBrowserInfo);
    } catch (e) { return false; }
  }

  /* Firefox closes the identity window as soon as X redirects back, then
   * launchWebAuthFlow reports no URL. The navigation event still carries
   * the callback, including when that host does not load. */
  function callbackUrl(navUrl, redirect) {
    if (!navUrl) return '';
    var host = '';
    var want = '';
    try { host = new URL(navUrl).host; } catch (e) { return ''; }
    try { want = new URL(redirect).host; } catch (e2) { return ''; }
    if (!want || host !== want) return '';
    return navUrl;
  }

  function firefoxSignIn(url, redirect) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var captured = '';
      var nav = API.webNavigation;
      function cleanup() {
        if (!nav) return;
        try { nav.onBeforeNavigate.removeListener(onNav); } catch (e) {}
        try { nav.onCommitted.removeListener(onNav); } catch (e2) {}
        try { if (nav.onErrorOccurred) nav.onErrorOccurred.removeListener(onNav); } catch (e3) {}
      }
      function succeed(finalUrl) {
        if (settled || !finalUrl) return;
        settled = true;
        cleanup();
        resolve(finalUrl);
      }
      function fail(err) {
        if (settled) return;
        if (captured) { succeed(captured); return; }
        settled = true;
        cleanup();
        reject(err || { message: 'sign-in window closed' });
      }
      function onNav(details) {
        var hit = callbackUrl(details && details.url, redirect);
        if (!hit) return;
        captured = hit;
        succeed(hit);
      }
      if (nav && nav.onBeforeNavigate) {
        nav.onBeforeNavigate.addListener(onNav);
        nav.onCommitted.addListener(onNav);
        if (nav.onErrorOccurred) nav.onErrorOccurred.addListener(onNav);
      }
      var pending;
      try {
        pending = API.identity.launchWebAuthFlow({ url: url, interactive: true }, function (resp) {
          if (resp) succeed(resp);
          else setTimeout(function () { fail({ message: 'sign-in window closed' }); }, 800);
        });
      } catch (e) {
        fail(e);
        return;
      }
      if (pending && typeof pending.then === 'function') {
        pending.then(function (resp) {
          if (resp) succeed(resp);
          else setTimeout(function () { fail({ message: 'sign-in window closed' }); }, 800);
        }, function () {
          setTimeout(function () { fail({ message: 'sign-in window closed' }); }, 800);
        });
      }
    });
  }

  function launchIdentity(url) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function ok(value) {
        if (settled) return;
        if (!value) return;
        settled = true;
        resolve(value);
      }
      function fail(err) {
        if (settled) return;
        settled = true;
        reject(err || { message: 'sign-in window closed' });
      }
      var pending;
      try {
        pending = API.identity.launchWebAuthFlow({ url: url, interactive: true }, function (resp) {
          var err = API.runtime && API.runtime.lastError;
          if (resp) ok(resp);
          else if (!pending || typeof pending.then !== 'function') fail(err || { message: 'sign-in window closed' });
        });
      } catch (e) {
        fail(e);
        return;
      }
      if (pending && typeof pending.then === 'function') {
        pending.then(ok, function (err) { fail(err || { message: 'sign-in window closed' }); });
      }
    });
  }

  async function signIn(clientId, clientSecret) {
    var verifier = randStr(86);
    var challenge = await sha256b64url(verifier);
    var state = randStr(18);
    var redirect = API.identity.getRedirectURL();
    var url = AUTH_URL +
      '?response_type=code' +
      '&client_id=' + encodeURIComponent(clientId) +
      '&redirect_uri=' + encodeURIComponent(redirect) +
      '&scope=' + encodeURIComponent(SCOPES) +
      '&state=' + encodeURIComponent(state) +
      '&code_challenge=' + encodeURIComponent(challenge) +
      '&code_challenge_method=S256';

    var finalUrl;
    if (isFirefox()) finalUrl = await firefoxSignIn(url, redirect);
    else finalUrl = await launchIdentity(url);
    if (!finalUrl) throw { message: 'sign-in window closed' };
    var parsed = new URL(finalUrl);
    var q = parsed.searchParams;
    if (!q.get('code') && parsed.hash) {
      var hash = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      hash.forEach(function (value, key) { if (!q.get(key)) q.append(key, value); });
    }
    if (q.get('error')) throw { message: q.get('error_description') || q.get('error') };
    if (q.get('state') !== state) throw { message: 'state mismatch (retry sign-in)' };
    var code = q.get('code');
    if (!code) throw { message: 'no authorization code returned' };

    // save client first so tokenGrant can use it
    auth = { method: 'oauth', clientId: clientId, clientSecret: clientSecret || null };
    var t = await tokenGrant({
      grant_type: 'authorization_code',
      code: code,
      code_verifier: verifier,
      redirect_uri: redirect
    });
    auth = {
      method: 'oauth',
      clientId: clientId,
      clientSecret: clientSecret || null,
      accessToken: t.access_token,
      refreshToken: t.refresh_token || null,
      expiresAt: Date.now() + (t.expires_in ? t.expires_in * 1000 : 7200000),
      scope: t.scope || SCOPES,
      userId: '', username: '', name: ''
    };
    await sset({ auth: auth });
    var me = await fetchMe();
    refreshMetrics(['bookmarks', 'likes', 'reposts'], 'full').catch(function () {});
    return { ok: true, me: me };
  }

  async function fetchMe() {
    var r = await apiGet('/2/users/me', {});
    await addCost('usersMe', 1, 1);
    if (r.status === 200 && r.json && r.json.data) {
      auth.userId = r.json.data.id;
      auth.username = r.json.data.username;
      auth.name = r.json.data.name;
      delete auth.error;
      await sset({ auth: auth });
    } else if (r.status === 401 || r.status === 403) {
      auth.error = 'HTTP ' + r.status + ' while reading /2/users/me' + (r.status === 403 ? ' — check tier/scopes' : ' — token rejected');
      await sset({ auth: auth });
    }
    return auth;
  }

  async function testAuth() {
    await loadAuth();
    if (!auth || !auth.accessToken) return { ok: false, message: 'not connected' };
    try {
      var me = await fetchMe();
      return { ok: !auth.error, saved: true, me: me, message: auth.error || null };
    } catch (e) {
      return { ok: false, saved: true, message: (e && e.message) || String(e) };
    }
  }

  /* ---------------- state for the overlay -------------------------- */
  async function buildState() {
    await loadAuth();
    var settings = Object.assign({}, DEFAULT_SETTINGS, await sget('settings', {}));
    var counters = await sget('counters', {});
    var posts = await sget('posts', []);
    var snapshots = await sget('snapshots', {});
    var cost = await sget('cost', null);
    var a = auth;
    return {
      auth: {
        signedIn: !!(a && a.accessToken),
        username: a && a.username || '',
        name: a && a.name || '',
        userId: a && a.userId || '',
        method: a && a.method || '',
        error: a && a.error || null,
        clientId: a && a.clientId || '',
        hasSecret: !!(a && a.clientSecret),
        hasRefresh: !!(a && a.refreshToken)
      },
      settings: settings,
      counters: {
        bookmarks: counters.bookmarks || null,
        likes: counters.likes || null,
        reposts: counters.reposts || null,
        updatedAt: counters.updatedAt || null,
        nextRetryAt: counters.nextRetryAt || null,
        partial: !!counters.partial,
        status: counters.status || 'idle'
      },
      posts: posts,
      snapshots: snapshots,
      cost: { totalUSD: costUSD(cost), detail: cost }
    };
  }

  /* Visible timeline cards ask for official counts only when the page
   * payload left bookmarks or views empty and the user is signed in. */
  var tweetCache = {};
  async function lookupTweets(ids) {
    var now = Date.now();
    var need = [];
    var out = {};
    ids.forEach(function (id) {
      id = String(id);
      var hit = tweetCache[id];
      if (hit && now - hit.at < 180000) out[id] = hit.stat;
      else need.push(id);
    });
    if (!(await loadAuth()) || !auth || !auth.accessToken) {
      return { ok: false, code: 'no-auth', tweets: out };
    }
    for (var i = 0; i < need.length; i += 100) {
      var slice = need.slice(i, i + 100);
      var r;
      try {
        r = await apiGet('/2/tweets', { ids: slice.join(','), 'tweet.fields': 'public_metrics,created_at,text,note_tweet' });
      } catch (e) {
        return { ok: false, message: (e && e.message) || 'network error', tweets: out };
      }
      await addCost('lookups', (r.json && r.json.meta && r.json.meta.result_count) || 0, 1);
      if (r.status !== 200 || !r.json) {
        return { ok: false, status: r.status, tweets: out };
      }
      var seen = {};
      (r.json.data || []).forEach(function (t) {
        var stat = postStat(t);
        seen[t.id] = 1;
        tweetCache[t.id] = { at: now, stat: stat };
        out[t.id] = stat;
      });
      slice.forEach(function (id) {
        if (!seen[id]) {
          tweetCache[id] = { at: now, stat: null };
          out[id] = null;
        }
      });
    }
    return { ok: true, tweets: out };
  }

  /* ---------------- messaging ------------------------------------- */
  function openOptions() {
    try { API.runtime.openOptionsPage(); }
    catch (e) { API.tabs.create({ url: API.runtime.getURL('options.html') }); }
  }

  API.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    (async function () {
      try {
        msg = msg || {};
        switch (msg.type) {
          case 'GET_STATE':
            sendResponse({ state: await buildState() });
            break;
          case 'LOOKUP_TWEETS': {
            var ids = Array.isArray(msg.ids) ? msg.ids.slice(0, 100) : [];
            sendResponse(await lookupTweets(ids));
            break;
          }
          case 'TRIGGER': {
            var list = msg.metric === 'all' ? ['bookmarks', 'likes', 'reposts'] : [msg.metric];
            await refreshMetrics(list, msg.mode || 'probe');
            sendResponse({ state: await buildState() });
            break;
          }
          case 'FULL_RECOUNT': {
            await refreshMetrics(['bookmarks', 'likes', 'reposts'], 'full');
            sendResponse({ state: await buildState() });
            break;
          }
          case 'SAVE_POS':
            await sset({ overlayPos: msg.pos });
            sendResponse({ ok: 1 });
            break;
          case 'OPEN_OPTIONS':
            openOptions();
            sendResponse({ ok: 1 });
            break;
          case 'SIGNIN': {
            try { sendResponse(await signIn(msg.clientId, msg.clientSecret)); }
            catch (e) { sendResponse({ ok: false, message: (e && e.message) || String(e) }); }
            break;
          }
          case 'MANUAL_TOKEN': {
            var prev = (await loadAuth()) || {};
            var accessToken = msg.accessToken || prev.accessToken || '';
            if (!accessToken) {
              sendResponse({ ok: false, saved: false, message: 'Paste the Access Token from Keys and tokens.' });
              break;
            }
            auth = {
              method: prev.method === 'oauth' && !msg.accessToken ? prev.method : 'manual',
              clientId: (msg.clientId || '').trim() || prev.clientId || '',
              clientSecret: msg.clientSecret || prev.clientSecret || null,
              accessToken: accessToken,
              refreshToken: msg.refreshToken || prev.refreshToken || null,
              expiresAt: msg.accessToken ? null : (prev.expiresAt || null),
              scope: prev.scope || SCOPES,
              userId: prev.userId || '',
              username: msg.username || prev.username || '',
              name: prev.name || ''
            };
            delete auth.error;
            await sset({ auth: auth });
            var me = null;
            var message = null;
            var verified = false;
            try {
              me = await fetchMe();
              verified = !auth.error;
              message = auth.error || null;
            } catch (e) {
              message = (e && e.message) || String(e);
              auth.error = message;
              await sset({ auth: auth });
            }
            sendResponse({ ok: verified, saved: true, me: me, message: message });
            break;
          }
          case 'TEST_AUTH':
            sendResponse(await testAuth());
            break;
          case 'SAVE_SETTINGS': {
            var settings = Object.assign({}, DEFAULT_SETTINGS, await sget('settings', {}), msg.settings || {});
            await sset({ settings: settings });
            recreateAlarm(settings.scheduledMinutes);
            sendResponse({ state: await buildState() });
            break;
          }
          case 'SIGNOUT':
            auth = null;
            await sset({ auth: null });
            sendResponse({ ok: 1 });
            break;
          case 'RESET_HISTORY':
            await sset({ snapshots: {}, counters: {}, posts: [], cost: null });
            sendResponse({ state: await buildState() });
            break;
          case 'EXPORT': {
            sendResponse({ json: JSON.stringify({
              exportedAt: new Date().toISOString(),
              counters: await sget('counters', {}),
              posts: await sget('posts', []),
              snapshots: await sget('snapshots', {}),
              cost: await sget('cost', null)
            }, null, 2) });
            break;
          }
          default:
            sendResponse({ ok: 0 });
        }
      } catch (e) {
        try { sendResponse({ ok: false, message: (e && e.message) || String(e) }); } catch (e2) { /* channel gone */ }
      }
    })();
    return true; // async response
  });

  /* ---------------- alarms + lifecycle ----------------------------- */
  function recreateAlarm(minutes) {
    API.alarms.clear('xso-tick', function () {
      if (minutes && minutes > 0) {
        API.alarms.create('xso-tick', { periodInMinutes: Math.max(1, minutes) });
      }
    });
  }
  API.alarms.onAlarm.addListener(function (alarm) {
    if (alarm.name === 'xso-tick') refreshMetrics(['bookmarks', 'likes', 'reposts'], 'probe');
  });

  API.runtime.onInstalled.addListener(async function () {
    var settings = Object.assign({}, DEFAULT_SETTINGS, await sget('settings', {}));
    await sset({ settings: settings });
    recreateAlarm(settings.scheduledMinutes);
  });
  API.runtime.onStartup.addListener(async function () {
    var settings = await sget('settings', DEFAULT_SETTINGS);
    recreateAlarm(settings.scheduledMinutes);
  });

  API.action && API.action.onClicked && API.action.onClicked.addListener(function () { openOptions(); });
})();
