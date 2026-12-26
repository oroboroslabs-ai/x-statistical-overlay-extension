/* X Stats Overlay — page-world listener.
 * Runs in the page's own JavaScript world before x.com loads.
 * It does not change the page's own requests. It reads tweet metrics
 * the home timeline already downloaded, and when a view count is missing
 * it reads the same post record the opened post uses. Those counts are
 * written onto the document for the overlay. No post is opened.
 */
(function (root) {
  'use strict';
  if (root.__xsoHook) return;
  root.__xsoHook = true;

  function num(v) {
    if (v == null || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function viewCount(node, leg) {
    var ext = (node.ext_views && (node.ext_views.r && node.ext_views.r.ok || node.ext_views)) ||
      (leg.ext_views && (leg.ext_views.r && leg.ext_views.r.ok || leg.ext_views)) || null;
    var organic = node.organic_metrics || leg.organic_metrics || null;
    var cands = [
      node.views && node.views.count,
      leg.views && leg.views.count,
      ext && ext.count,
      node.view_count,
      leg.view_count,
      node.impression_count,
      leg.impression_count,
      organic && organic.impression_count,
      node.view_count_info && node.view_count_info.count,
      leg.view_count_info && leg.view_count_info.count
    ];
    for (var i = 0; i < cands.length; i++) {
      var n = num(cands[i]);
      if (n != null) return n;
    }
    return null;
  }

  function pushTweet(found, node) {
    var leg = node.legacy || {};
    var views = viewCount(node, leg);
    var id = node.rest_id || leg.id_str || node.id_str;
    if (!id) return;
    var bookmarks = num(leg.bookmark_count);
    var likes = num(leg.favorite_count);
    var reposts = num(leg.retweet_count);
    var replies = num(leg.reply_count);
    if (bookmarks == null && likes == null && reposts == null && views == null && replies == null) return;
    found.push({
      id: String(id),
      bookmarks: bookmarks,
      likes: likes,
      reposts: reposts,
      replies: replies,
      views: views
    });
  }

  function walk(node, found, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (node.rest_id || (node.legacy && (node.legacy.id_str || node.legacy.full_text))) {
      pushTweet(found, node);
    }
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) walk(node[i], found, depth + 1);
      return;
    }
    var keys = Object.keys(node);
    for (var k = 0; k < keys.length; k++) walk(node[keys[k]], found, depth + 1);
  }

  function harvestText(text) {
    if (!text || text.length > 6000000) return [];
    var head = text.charAt(0);
    if (head !== '{' && head !== '[') return [];
    var json;
    try { json = JSON.parse(text); } catch (e) { return []; }
    var found = [];
    walk(json, found, 0);
    return found;
  }

  /* The overlay cannot see the page's tweet objects. This world keeps
   * them and writes the counts onto the shared document for the overlay. */
  var box = {};
  var boxOrder = [];

  function relay(tweets) {
    if (!tweets || !tweets.length) return;
    for (var i = 0; i < tweets.length; i++) {
      var t = tweets[i];
      if (!t || !t.id) continue;
      var id = String(t.id);
      if (!box[id]) boxOrder.push(id);
      var prev = box[id] || {};
      box[id] = {
        id: id,
        bookmarks: t.bookmarks != null ? t.bookmarks : (prev.bookmarks != null ? prev.bookmarks : null),
        likes: t.likes != null ? t.likes : (prev.likes != null ? prev.likes : null),
        reposts: t.reposts != null ? t.reposts : (prev.reposts != null ? prev.reposts : null),
        replies: t.replies != null ? t.replies : (prev.replies != null ? prev.replies : null),
        views: t.views != null ? t.views : (prev.views != null ? prev.views : null)
      };
    }
    while (boxOrder.length > 250) delete box[boxOrder.shift()];
    var all = [];
    for (var j = 0; j < boxOrder.length; j++) {
      if (box[boxOrder[j]]) all.push(box[boxOrder[j]]);
    }
    var payload = tweets;
    try {
      var full = JSON.stringify(all);
      if (full.length < 180000) payload = all;
    } catch (e) { payload = tweets; }
    try {
      var rawOut = JSON.stringify(payload);
      var el = root.document && root.document.documentElement;
      if (el) {
        el.setAttribute('data-xso-batch', rawOut);
        el.setAttribute('data-xso-seq', String(Date.now()));
        el.dispatchEvent(new Event('xso-batch'));
      }
    } catch (e2) { /* attribute too large */ }
    try {
      root.postMessage({ source: 'xso-hook', tweets: payload }, root.location ? root.location.origin : '*');
    } catch (e3) { /* page tore down */ }
  }

  function publish(text) {
    var tweets = harvestText(text);
    if (!tweets.length) return;
    relay(tweets);
  }

  function interesting(url) {
    url = String(url || '');
    if (/\.js(\?|$)/i.test(url)) return false;
    return /graphql|TweetDetail|TweetResult|HomeTimeline|HomeLatest|UserTweets|UserMedia|UserLikes|Bookmarks|SearchTimeline|ListLatestTweetsTimeline/i.test(url);
  }

  /* The opened post still has the view count. Read it from the tweet
   * object the home page already holds, then ask the same endpoint the
   * post page uses when the home payload left the count off. */
  var queryIds = { TweetResultByRestId: 'U8lc5aomF5krJzZ9vJ9wxg' };
  var lastFeatures = '';
  var lastToggles = '';
  var viewBusy = {};
  var fails = {};
  var waitQ = [];
  var flying = 0;
  var lastNeedAt = null;
  var WEB_BEARER = 'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

  function noteUrl(url) {
    url = String(url || '');
    var op = url.match(/\/graphql\/([^/?]+)\/([A-Za-z0-9_]+)/);
    if (op) queryIds[op[2]] = op[1];
    var feat = url.match(/[?&]features=([^&]+)/);
    if (feat) lastFeatures = feat[1];
    var tog = url.match(/[?&]fieldToggles=([^&]+)/);
    if (tog) lastToggles = tog[1];
  }

  function csrf() {
    var m = String(root.document.cookie || '').match(/(?:^|;\s*)ct0=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function loggedIn() {
    var c = String((root.document && root.document.cookie) || '');
    return /(?:^|;\s*)ct0=/.test(c) && /(?:^|;\s*)auth_token=/.test(c);
  }

  function featureParam() {
    if (lastFeatures) return lastFeatures;
    return encodeURIComponent(JSON.stringify({
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_graphql_exclude_directive_enabled: true,
      verified_phone_label_enabled: false,
      tweetypie_unmention_optimization_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      responsive_web_enhance_cards_enabled: false,
      creator_subscriptions_tweet_preview_api_enabled: true,
      standardized_nudges_misinfo: true,
      freedom_of_speech_not_reach_fetch_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true
    }));
  }

  function toggleParam() {
    if (lastToggles) return lastToggles;
    return encodeURIComponent(JSON.stringify({
      withArticleRichContentState: true,
      withArticlePlainText: false,
      withGrokAnalyze: false,
      withDisallowedReplyControls: false
    }));
  }

  function requestTweet(id, name, done) {
    var qid = queryIds[name];
    if (!qid || !loggedIn()) {
      setTimeout(function () { done(false, 'skip'); }, 0);
      return;
    }
    var variables;
    if (name === 'TweetDetail') {
      variables = encodeURIComponent(JSON.stringify({
        focalTweetId: id,
        referrer: 'home',
        with_rux_injections: false,
        rankingMode: 'Relevance',
        includePromotedContent: false,
        withCommunity: true,
        withQuickPromoteEligibilityTweetFields: false,
        withBirdwatchNotes: false,
        withVoice: false,
        withV2Timeline: true
      }));
    } else {
      variables = encodeURIComponent(JSON.stringify({
        tweetId: id, withCommunity: false, includePromotedContent: false, withVoice: false
      }));
    }
    var url = 'https://x.com/i/api/graphql/' + qid + '/' + name +
      '?variables=' + variables + '&features=' + featureParam() + '&fieldToggles=' + toggleParam();
    var fn = root.fetch;
    var pending;
    try {
      pending = fn.call(root, url, {
        credentials: 'include',
        headers: {
          authorization: WEB_BEARER,
          'x-csrf-token': csrf(),
          'x-twitter-active-user': 'yes',
          'x-twitter-auth-type': 'OAuth2Session'
        }
      });
    } catch (e) {
      setTimeout(function () { done(false, 'http'); }, 0);
      return;
    }
    Promise.resolve(pending).then(function (res) {
      return res.text().then(function (text) {
        return { ok: res.ok, text: text };
      });
    }).then(function (res) {
      var found = harvestText(res.text || '');
      var hit = false;
      for (var i = 0; i < found.length; i++) {
        if (found[i].id === id && found[i].views != null) hit = true;
      }
      if (found.length) relay(found);
      done(hit, res.ok ? 'miss' : 'http');
    }).catch(function () { done(false, 'http'); });
  }

  function finishView(id, hit, why) {
    flying--;
    if (hit) viewBusy[id] = 'ok';
    else if (why === 'skip') delete viewBusy[id];
    else {
      fails[id] = (fails[id] || 0) + 1;
      viewBusy[id] = Date.now();
      discoverIds();
    }
    pumpViews();
  }

  function pumpViews() {
    if (flying >= 3 || !waitQ.length) return;
    var id = waitQ.shift();
    flying++;
    viewBusy[id] = 'go';
    requestTweet(id, 'TweetResultByRestId', function (hit, why) {
      if (hit) { finishView(id, true); return; }
      requestTweet(id, 'TweetDetail', function (hit2, why2) {
        if (hit2) finishView(id, true);
        else if (why === 'skip' && why2 === 'skip') finishView(id, false, 'skip');
        else finishView(id, false, 'miss');
      });
    });
  }

  function enqueueView(id) {
    id = String(id || '');
    if (!/^\d{5,}$/.test(id)) return;
    if (box[id] && box[id].views != null) {
      viewBusy[id] = 'ok';
      return;
    }
    if ((fails[id] || 0) >= 4) return;
    if (!loggedIn()) return;
    var slot = viewBusy[id];
    if (slot === 'ok' || slot === 'go') return;
    if (typeof slot === 'number' && Date.now() - slot < 8000) return;
    if (waitQ.indexOf(id) !== -1) return;
    waitQ.push(id);
    pumpViews();
  }

  function pullNeeded() {
    var el = root.document && root.document.documentElement;
    if (!el) return;
    var raw = el.getAttribute('data-xso-need') || '';
    var at = el.getAttribute('data-xso-need-at') || '';
    if (!raw || at === lastNeedAt) return;
    lastNeedAt = at;
    raw.split(',').slice(0, 20).forEach(enqueueView);
  }

  function onNeed(e) {
    var data = e && e.data;
    if (!data || data.source !== 'xso-content' || data.type !== 'need') return;
    var ids = data.ids || [];
    if (typeof ids === 'string') ids = ids.split(',');
    for (var i = 0; i < ids.length && i < 20; i++) enqueueView(ids[i]);
  }

  function asTweet(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.tweet && (node.tweet.rest_id || (node.tweet.legacy && node.tweet.legacy.id_str))) return node.tweet;
    if (node.result) {
      var inner = asTweet(node.result);
      if (inner) return inner;
    }
    if (node.rest_id || (node.legacy && (node.legacy.id_str || node.legacy.full_text))) return node;
    return null;
  }

  function tweetFromProps(props) {
    if (!props || typeof props !== 'object') return null;
    var direct = asTweet(props);
    if (direct) return direct;
    var keys = ['tweet', 'retweetedStatus', 'quotedTweet', 'entry', 'item', 'content', 'itemContent', 'tweet_results', 'result'];
    for (var i = 0; i < keys.length; i++) {
      var child = props[keys[i]];
      var hit = asTweet(child);
      if (hit) return hit;
      if (!child || typeof child !== 'object') continue;
      hit = asTweet(child.tweet) || asTweet(child.result) || asTweet(child.content) || asTweet(child.itemContent);
      if (hit) return hit;
      var tr = child.tweet_results || (child.itemContent && child.itemContent.tweet_results);
      if (tr) {
        hit = asTweet(tr.result || tr);
        if (hit) return hit;
      }
    }
    return null;
  }

  function harvestFiber(article) {
    var keys;
    try { keys = Object.keys(article); } catch (e) { return []; }
    var fiber = null;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) {
        fiber = article[keys[i]];
        break;
      }
    }
    if (!fiber) return [];
    var found = [];
    var seen = [];
    function consider(f) {
      if (!f || seen.length > 300 || seen.indexOf(f) >= 0) return;
      seen.push(f);
      var props = f.memoizedProps || f.pendingProps;
      var tweet = tweetFromProps(props);
      if (tweet) pushTweet(found, tweet);
    }
    var up = fiber;
    for (var n = 0; up && n < 30; n++) {
      consider(up);
      up = up.return;
    }
    var q = [fiber];
    var steps = 0;
    while (q.length && steps < 180) {
      var f = q.shift();
      steps++;
      consider(f);
      if (f && f.child) q.push(f.child);
      if (f && f.sibling && steps < 80) q.push(f.sibling);
    }
    if (found.length) relay(found);
    return found;
  }

  function idFromHref(value) {
    var m = String(value || '').match(/status\/(\d{5,})/i);
    return m ? m[1] : '';
  }

  function statusId(article) {
    if (!article) return '';
    var time = article.querySelector('time');
    if (time) {
      var host = time.closest('a') || time.parentElement;
      if (host && host.closest('article, [role="article"]') === article) {
        var fromTime = idFromHref(host.getAttribute('href') || host.getAttribute('data-url') || '');
        if (fromTime) return fromTime;
      }
    }
    var links = article.querySelectorAll('a[href*="status"], [role="link"][href*="status"]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].closest('article, [role="article"]') !== article) continue;
      var fromLink = idFromHref(links[i].getAttribute('href'));
      if (fromLink) return fromLink;
    }
    var blob = '';
    try { blob = article.innerHTML || ''; } catch (e) { blob = ''; }
    return idFromHref(blob);
  }

  function pageArticles() {
    var tagged = root.document.querySelectorAll('article[data-testid="tweet"]');
    if (!tagged.length) tagged = root.document.querySelectorAll('[data-testid="tweet"]');
    if (tagged.length) return tagged;
    var all = root.document.querySelectorAll('article, [role="article"]');
    var list = [];
    var seen = {};
    for (var i = 0; i < all.length; i++) {
      if (all[i].parentElement && all[i].parentElement.closest('article, [role="article"]')) continue;
      var id = statusId(all[i]);
      if (!id || seen[id]) continue;
      seen[id] = 1;
      list.push(all[i]);
    }
    return list;
  }

  function inView(article) {
    var r = article.getBoundingClientRect();
    var vh = root.innerHeight || 0;
    return r.bottom > -200 && r.top < vh + 200 && r.height > 20;
  }

  function scanPage() {
    pullNeeded();
    if (!root.document || !root.document.querySelectorAll) return;
    var articles = pageArticles();
    var queued = 0;
    for (var i = 0; i < articles.length; i++) {
      if (!inView(articles[i])) continue;
      var id = statusId(articles[i]);
      if (!id || (box[id] && box[id].views != null)) continue;
      var found = harvestFiber(articles[i]);
      var got = false;
      for (var j = 0; j < found.length; j++) {
        if (found[j].id === id && found[j].views != null) got = true;
      }
      if (got) continue;
      enqueueView(id);
      queued++;
      if (queued >= 12) break;
    }
  }

  var scanned = {};
  var scanLeft = 8;
  function absorbBundle(text) {
    if (!text || (text.indexOf('operationName') < 0 && text.indexOf('TweetResult') < 0)) return;
    var names = ['TweetResultByRestId', 'TweetResultsByRestIds', 'TweetDetail'];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var at = 0;
      var guard = 0;
      while (guard < 20 && (at = text.indexOf('"' + name + '"', at)) >= 0) {
        guard++;
        var slice = text.slice(Math.max(0, at - 220), at + name.length + 220);
        var q = slice.match(/queryId:"([A-Za-z0-9_-]{8,})"/);
        if (!q) q = slice.match(/"queryId":"([A-Za-z0-9_-]{8,})"/);
        if (!q) q = slice.match(/\{id:"([A-Za-z0-9_-]{8,})"/);
        if (q) queryIds[name] = q[1];
        at += name.length;
      }
    }
  }

  function discoverIds() {
    if (!root.document || scanLeft <= 0) return;
    var scripts = root.document.getElementsByTagName('script');
    for (var i = 0; i < scripts.length; i++) {
      var inline = scripts[i].src ? '' : (scripts[i].textContent || '');
      if (inline && inline.indexOf('TweetResult') >= 0) absorbBundle(inline);
    }
    var urls = [];
    for (var s = 0; s < scripts.length; s++) if (scripts[s].src) urls.push(scripts[s].src);
    try {
      var entries = root.performance.getEntriesByType('resource');
      for (var e = 0; e < entries.length; e++) {
        var name = entries[e].name || '';
        if (/\.js(\?|$)/.test(name)) urls.push(name);
      }
    } catch (err) { /* performance API missing */ }
    var ranked = [];
    for (var u = 0; u < urls.length; u++) {
      var src = urls[u];
      if (!src || scanned[src] || !/twimg\.com|\/client-web\//.test(src)) continue;
      var rank = /TweetResult|TweetDetail/.test(src) ? 0 : (/bundle\.(Tweet|Home|Timeline)/i.test(src) ? 1 : (/\/main\./.test(src) ? 2 : 9));
      if (rank > 2) continue;
      ranked.push({ src: src, rank: rank });
    }
    ranked.sort(function (a, b) { return a.rank - b.rank; });
    for (var r = 0; r < ranked.length && scanLeft > 0; r++) {
      scanned[ranked[r].src] = 1;
      scanLeft--;
      if (typeof root.fetch !== 'function') continue;
      root.fetch.call(root, ranked[r].src).then(function (res) { return res.text(); }).then(absorbBundle).catch(function () {});
    }
  }

  function install() {
    if (typeof root.fetch === 'function') {
      var origFetch = root.fetch;
      root.fetch = function (input, init) {
        var url = '';
        try { url = (input && input.url) || String(input || ''); } catch (e) { url = ''; }
        noteUrl(url);
        var p = origFetch.apply(this, arguments);
        if (!interesting(url)) return p;
        return p.then(function (res) {
          try {
            res.clone().text().then(publish).catch(function () {});
          } catch (e) { /* body not cloneable */ }
          return res;
        });
      };
    }
    if (root.XMLHttpRequest) {
      var open = root.XMLHttpRequest.prototype.open;
      var send = root.XMLHttpRequest.prototype.send;
      root.XMLHttpRequest.prototype.open = function (method, url) {
        this.__xsoUrl = url;
        noteUrl(url);
        return open.apply(this, arguments);
      };
      root.XMLHttpRequest.prototype.send = function () {
        this.addEventListener('load', function () {
          try {
            if (interesting(this.__xsoUrl) && this.responseText) publish(this.responseText);
          } catch (e) { /* ignore */ }
        });
        return send.apply(this, arguments);
      };
    }
  }

  root.XSO_HARVEST = harvestText;
  var booted = false;
  function boot() {
    if (booted || !root.document || !root.document.documentElement) return;
    booted = true;
    root.document.documentElement.addEventListener('xso-need', pullNeeded);
    root.addEventListener('message', onNeed);
    discoverIds();
    setTimeout(discoverIds, 1500);
    setTimeout(discoverIds, 4000);
    setInterval(scanPage, 800);
  }
  if (typeof root.document !== 'undefined') {
    install();
    boot();
    root.document.addEventListener('DOMContentLoaded', boot);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
