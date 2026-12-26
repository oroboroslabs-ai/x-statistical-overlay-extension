/* X Stats Overlay - content script.
 * Primary: crawl the posts on this page (DOM + the timeline payload the
 * page already loaded) and list views / reposts / likes / bookmarks in the
 * panel, plus a layer on each video or image. Secondary: optional X API fill
 * for counts the page hides. X's buttons are not rewritten.
 */
(function () {
  'use strict';

  /* ---------------- cross-browser + demo detection ---------------- */
  var API = null;
  try {
    if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.id) API = browser;
  } catch (e) { /* Firefox Xray */ }
  try {
    if (!API && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) API = chrome;
  } catch (e) { /* isolated world */ }
  var HAS_EXT = !!API;
  var DEMO = !HAS_EXT;
  if (DEMO && !window.__xsoDemoHandle) { return; } // plain page w/o shim: do nothing

  var POLL_MS = 20000;          // state poll interval
  var ROUTE_POLL_MS = 1500;      // SPA route watcher interval
  var MODES = ['chip', 'card', 'full']; // chip < card < full

  /* ---------------- messaging (background <-> overlay) ------------- */
  function send(msg) {
    return new Promise(function (resolve) {
      if (DEMO) { setTimeout(function () { resolve(window.__xsoDemoHandle(msg)); }, 40); return; }
      if (!API || !API.runtime || !API.runtime.sendMessage) { resolve(null); return; }
      var done = false;
      var finish = function (res) {
        if (done) return;
        done = true;
        resolve(res || null);
      };
      try {
        var ret = API.runtime.sendMessage(msg, function (res) {
          try { void API.runtime.lastError; } catch (e) { /* Firefox */ }
          finish(res);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (res) { finish(res); }).catch(function () { finish(null); });
        }
      } catch (e) { finish(null); }
    });
  }

  /* ---------------- tiny local prefs (position, mode, hidden) ----- */
  var LS_PREFIX = 'xso:';
  function lsGet(k, d) {
    try { var v = localStorage.getItem(LS_PREFIX + k); return v === null ? d : JSON.parse(v); }
    catch (e) { return d; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(LS_PREFIX + k, JSON.stringify(v)); } catch (e) { /* private mode */ }
  }
  var prefs = {
    x: lsGet('x', null), y: lsGet('y', null),
    mode: lsGet('mode', 'card'),       // chip | card
    hidden: lsGet('hidden', false),
    showChart: lsGet('showChart', true),
    limit: lsGet('limit', 25),
    startId: lsGet('startId', ''),
    useApi: lsGet('useApi', false)
  };

  /* ---------------- state ----------------------------------------- */
  var state = null;        // last GET_STATE payload
  var busy = false;        // refresh in flight
  var dragging = false;
  var dirty = true;
  var lastRoute = location.href;
  var lastProbeAt = { bookmarks: 0, likes: 0, reposts: 0 };
  var feed = [];
  var feedNote = '';
  var crawling = false;
  var paintedInPlayer = {};
  var lastLayerSnap = [];
  var layerRoots = new WeakMap();
  var bootedFeed = false;
  var apiById = {};
  var lastSource = 'page';

  /* ---------------- icon set (inline SVG, no emoji deps) ---------- */
  var I = {
    bookmark: '<svg viewBox="0 0 24 24"><path d="M6 2h12a1 1 0 0 1 1 1v18.2a.8.8 0 0 1-1.24.67L12 17.3l-5.76 4.57A.8.8 0 0 1 5 21.2V3a1 1 0 0 1 1-1z"/></svg>',
    heart: '<svg viewBox="0 0 24 24"><path d="M12 20.8l-1.25-1.14C5.54 14.94 2 11.75 2 7.94 2 4.99 4.36 2.6 7.4 2.6c1.71 0 3.37.8 4.6 2.08 1.23-1.28 2.89-2.08 4.6-2.08 3.04 0 5.4 2.39 5.4 5.34 0 3.81-3.54 7-8.75 11.72L12 20.8z"/></svg>',
    repost: '<svg viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M12 5C7 5 2.7 8.1 1 12.5 2.7 16.9 7 20 12 20s9.3-3.1 11-7.5C21.3 8.1 17 5 12 5zm0 12.5a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>',
    reply: '<svg viewBox="0 0 24 24"><path d="M3 4h18v12H7.4L3 20.3V4z"/></svg>',
    sync: '<svg viewBox="0 0 24 24"><path d="M12 4V1L8 5l4 4V6a6 6 0 0 1 5.3 8.7l1.5 1.5A8 8 0 0 0 12 4zm0 14a6 6 0 0 1-5.3-8.7L5.2 7.8A8 8 0 0 0 12 20v3l4-4-4-4v3z"/></svg>',
    bars: '<svg viewBox="0 0 24 24"><path d="M4 20v-9h3v9zM10.5 20V5h3v15zM17 20v-6h3v6z"/></svg>',
    sliders: '<svg viewBox="0 0 24 24"><path d="M3 6h4m3 0h11M3 12h12m3 0h3M3 18h6m3 0h9" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="8" cy="6" r="2.3"/><circle cx="16" cy="12" r="2.3"/><circle cx="10" cy="18" r="2.3"/></svg>',
    minus: '<svg viewBox="0 0 24 24"><path d="M5 11h14v2H5z"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6z"/></svg>',
    chevron: '<svg viewBox="0 0 24 24"><path d="M7 10l5 5 5-5z"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><path d="M12 2 1 21h22L12 2zm0 6.5a1 1 0 0 1 1 1v5a1 1 0 0 1-2 0v-5a1 1 0 0 1 1-1zm-1 9.5a1 1 0 1 1 2 0 1 1 0 0 1-2 0z"/></svg>',
    logo: '<svg viewBox="0 0 24 24"><path d="M4 20v-8h3v8zM10.5 20V4h3v16zM17 20v-5h3v5z"/></svg>'
  };

  /* ---------------- number + date helpers ------------------------- */
  function fmt(n) {
    if (n == null || isNaN(n)) return '–';
    if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n % 1e3 ? 1 : 0).replace(/\.0$/, '') + 'K';
    return String(Math.round(n));
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ago(ts) {
    if (!ts) return '';
    var s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return Math.floor(s) + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }
  function ymdKey(d) { // local YYYY-MM-DD
    var t = new Date(d);
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }

  /* ---------------- sparkline ------------------------------------- */
  function spark(series) {
    if (!series || series.length < 2) return '';
    var w = 64, h = 16, pad = 2;
    var min = Math.min.apply(null, series), max = Math.max.apply(null, series);
    if (max === min) { max = min + 1; }
    var pts = series.map(function (v, i) {
      var x = pad + (i * (w - 2 * pad)) / (series.length - 1);
      var y = h - pad - ((v - min) / (max - min)) * (h - 2 * pad);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    return '<svg class="xso-spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<polyline points="' + pts + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" opacity="0.85"/></svg>';
  }

  /* ---------------- series for a metric (14 days) ------------------ */
  function series(metric, days) {
    var snaps = (state && state.snapshots) || {};
    var keys = Object.keys(snaps).sort().slice(-days);
    return keys.map(function (k) { return snaps[k][metric] || 0; });
  }

  /* ---------------- delta vs ~yesterday --------------------------- */
  var MET2KEY = { bookmarks: 'b', likes: 'l', reposts: 'r' };
  function deltaOf(metric) {
    var c = state && state.counters && state.counters[metric];
    if (!c || c.count == null) return '';
    var snaps = state.snapshots || {};
    var keys = Object.keys(snaps).sort();
    var today = ymdKey(Date.now());
    var ref = null;
    for (var i = keys.length - 1; i >= 0; i--) {
      if (keys[i] < today) { ref = keys[i]; break; }
    }
    if (!ref) return '';
    var d = c.count - (snaps[ref][MET2KEY[metric]] || 0);
    if (!d) return '';
    return (d > 0 ? '+' : '') + fmt(d) + ' /day';
  }

  /* ---------------- mount + self-healing -------------------------- */
  var host = document.createElement('div');
  host.setAttribute('data-xso', '1');
  var shadow = null;

  function pinHost() {
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('inset', '0px', 'important');
    host.style.setProperty('left', '0px', 'important');
    host.style.setProperty('top', '0px', 'important');
    host.style.setProperty('right', '0px', 'important');
    host.style.setProperty('bottom', '0px', 'important');
    host.style.setProperty('width', '100%', 'important');
    host.style.setProperty('height', '100%', 'important');
    host.style.setProperty('z-index', '2147483647', 'important');
    host.style.setProperty('pointer-events', 'none', 'important');
    host.style.setProperty('display', 'block', 'important');
    host.style.setProperty('margin', '0', 'important');
    host.style.setProperty('transform', 'none', 'important');
    host.style.setProperty('contain', 'none', 'important');
  }

  function mount() {
    if (!document.documentElement) return;
    host.setAttribute('data-xso', '1');
    pinHost();
    try {
      if (!shadow) {
        shadow = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : null;
      }
    } catch (e) { /* already attached */ }
    if (host.parentNode !== document.documentElement) {
      try { document.documentElement.appendChild(host); } catch (e) { /* not yet */ }
    }
    pinHost();
  }

  var reattachScheduled = false;
  var watchdog = new MutationObserver(function () {
    if (host.parentNode !== document.documentElement && !reattachScheduled) {
      reattachScheduled = true;
      requestAnimationFrame(function () { reattachScheduled = false; mount(); render(); });
    }
  });

  /* ---------------- rendering ------------------------------------- */
  function cardPos() {
    var vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
    var x = (prefs.x == null) ? vw - 320 : prefs.x;
    var y = (prefs.y == null) ? 64 : prefs.y;
    x = Math.min(Math.max(8, x), vw - 40);
    y = Math.min(Math.max(8, y), vh - 40);
    return { x: x, y: y };
  }

  function render() {
    if (!shadow) { dirty = true; return; }
    if (dragging) { dirty = true; paintLayers(); return; }
    if (shadow.activeElement && shadow.activeElement.getAttribute && shadow.activeElement.getAttribute('data-start') != null) {
      dirty = true;
      paintLayers();
      return;
    }
    if (!state) {
      state = { auth: { signedIn: false }, settings: { overlayEnabled: true } };
    }
    dirty = false;
    pinHost();
    paintVisiblePosts();
  }

  function setupCard(p) {
    var b = '';
    if (DEMO) b = 'demo mode — sample data';
    return '<div class="xso-card xso-setup" style="position:fixed;z-index:2147483647;pointer-events:auto;left:' + p.x + 'px;top:' + p.y + 'px">' +
      '<div class="xso-head" data-drag="1"><span class="xso-logo">' + I.logo + '</span><span class="xso-title">X Stats Overlay</span></div>' +
      '<p>Connect your X API access to start tracking bookmarks, likes and reposts.' + (b ? ' <b>' + b + '</b>.' : '') + '</p>' +
      '<button data-a="setup">Open setup</button></div>';
  }

  function chipHtml(p) {
    var n = feed.length;
    return '<div class="xso-chip" style="position:fixed;z-index:2147483647;pointer-events:auto;left:' + p.x + 'px;top:' + p.y + 'px" data-a="expand" data-drag="1" title="Click to expand">' +
      '<span class="xso-cm">' + n + ' posts</span>' +
      '<button class="xso-expand" data-a="expand" type="button" title="Expand">' + I.chevron + '</button></div>';
  }

  function viewsSum() {
    var posts = (state && state.posts) || [];
    var sum = 0, any = false;
    for (var i = 0; i < posts.length; i++) {
      if (posts[i] && posts[i].views != null) { sum += posts[i].views; any = true; }
    }
    return any ? sum : null;
  }

  function pageStatusId() {
    var m = String(location.pathname || '').match(/\/status\/(\d+)/);
    return m ? m[1] : '';
  }

  function extractStatusId(s) {
    s = String(s || '').trim();
    var m = s.match(/status\/(\d+)/i);
    if (m) return m[1];
    if (/^\d{5,}$/.test(s)) return s;
    return '';
  }

  function tweetTextOf(article) {
    var el = article.querySelector('[data-testid="tweetText"]');
    var t = el ? String(el.textContent || '') : '';
    return t.replace(/\s+/g, ' ').trim().slice(0, 72);
  }

  function articleOnScreen(article) {
    var r = article.getBoundingClientRect();
    var vh = window.innerHeight || 0;
    return r.bottom > 64 && r.top < vh - 24;
  }

  function collectFeed() {
    var articles = tweetArticles();
    var startId = extractStatusId(prefs.startId);
    var pageId = pageStatusId();
    var limit = prefs.limit === 10 || prefs.limit === 50 ? prefs.limit : 25;
    var list = [];
    var started = false;
    var foundStart = !startId;
    for (var i = 0; i < articles.length; i++) {
      var art = articles[i];
      var id = statusIdOf(art);
      if (!id) continue;
      if (!started) {
        if (startId) {
          if (id === startId) { started = true; foundStart = true; }
          else continue;
        } else if (id === pageId || articleOnScreen(art)) {
          started = true;
        } else {
          continue;
        }
      }
      var live = liveById[id] || {};
      var m = mergedMetrics(id, domMetrics(art));
      list.push({
        id: id,
        text: live.text || tweetTextOf(art) || ('post ' + id.slice(-6)),
        views: m.views,
        reposts: m.reposts,
        likes: m.likes,
        bookmarks: m.bookmarks,
        source: m.source
      });
      if (list.length >= limit) break;
    }
    if (startId && !foundStart) {
      feedNote = 'Start post is not on this page. Scroll it into view, or clear the start field.';
    } else if (!list.length) {
      feedNote = 'No posts on this screen. Open Home or a profile, then Crawl.';
    } else {
      feedNote = list.length + ' post' + (list.length === 1 ? '' : 's') + ' from this page' +
        (lastSource === 'api' ? ' (API fill on).' : '.');
    }
    return list;
  }

  function crawlFeed(useApi) {
    lastSource = useApi ? 'api' : 'page';
    feed = collectFeed();
    render();
    if (!useApi || !feed.length) return;
    var ids = feed.map(function (p) { return p.id; });
    crawling = true;
    render();
    send({ type: 'LOOKUP_TWEETS', ids: ids }).then(function (res) {
      crawling = false;
      if (res && res.tweets) {
        var list = [];
        Object.keys(res.tweets).forEach(function (id) {
          var s = res.tweets[id];
          if (!s) return;
          apiById[id] = {
            bookmarks: s.bookmarks,
            likes: s.likes,
            reposts: s.reposts,
            views: s.views,
            text: s.text
          };
          list.push({
            id: id,
            text: s.text,
            bookmarks: s.bookmarks,
            likes: s.likes,
            reposts: s.reposts,
            views: s.views
          });
        });
        rememberTweets(list);
        lastSource = 'api';
        feed = collectFeed();
      } else if (res && res.message) {
        feedNote = 'API fill: ' + res.message;
      } else {
        feedNote = 'API fill failed. Panel still shows page crawl.';
      }
      render();
    });
  }

  function hudHtml(p) {
    var s = state || {};
    var lim = prefs.limit === 10 || prefs.limit === 50 ? prefs.limit : 25;
    var limBtn = function (n) {
      return '<button type="button" data-a="limit" data-n="' + n + '" class="' + (lim === n ? 'on' : '') + '">' + n + '</button>';
    };
    var rows = feed.map(function (post) {
      var url = 'https://x.com/i/status/' + encodeURIComponent(post.id);
      return '<tr>' +
        '<td class="t"><a href="' + url + '" target="_blank" rel="noopener noreferrer">' + esc(post.text || post.id) + '</a></td>' +
        '<td class="v">' + fmt(post.views) + '</td>' +
        '<td class="r">' + fmt(post.reposts) + '</td>' +
        '<td class="l">' + fmt(post.likes) + '</td>' +
        '<td class="b">' + fmt(post.bookmarks) + '</td>' +
        '</tr>';
    }).join('');
    if (!rows) {
      rows = '<tr><td class="t" colspan="5">' + esc(feedNote || 'Crawl reads posts on this page.') + '</td></tr>';
    }
    var signed = s.auth && s.auth.signedIn;
    return '<div class="xso-card" style="position:fixed;z-index:2147483647;pointer-events:auto;left:' + p.x + 'px;top:' + p.y + 'px">' +
      '<div class="xso-head" data-drag="1">' +
        '<span class="xso-logo">' + I.logo + '</span>' +
        '<span class="xso-title">X Stats<small>' + (signed && s.auth.username ? '@' + esc(s.auth.username) : 'page crawl') + '</small></span>' +
        '<span class="xso-limits">' + limBtn(10) + limBtn(25) + limBtn(50) + '</span>' +
        '<button class="xso-btn' + (crawling ? ' xso-spin' : '') + '" data-a="crawl" title="Crawl posts on this page">' + I.sync + '</button>' +
        '<button class="xso-api' + (lastSource === 'api' ? ' on' : '') + '" data-a="api" type="button" title="Optional: fill missing counts from the X API">API</button>' +
        '<button class="xso-btn" data-a="setup" title="Setup">' + I.sliders + '</button>' +
        '<button class="xso-btn" data-a="min" title="Minimize">' + I.chevron + '</button>' +
        '<button class="xso-btn" data-a="close" title="Hide (Ctrl+Shift+X)">' + I.close + '</button>' +
      '</div>' +
      '<div class="xso-startwrap"><input class="xso-start" data-start="1" spellcheck="false" autocomplete="off" placeholder="Start from post URL or id (blank = first on screen)" value="' + esc(prefs.startId || '') + '"></div>' +
      (feedNote ? '<div class="xso-note">' + esc(feedNote) + '</div>' : '') +
      '<div class="xso-scroll"><table class="xso-table">' +
        '<thead><tr><th class="t">Post</th><th>Views</th><th>Reposts</th><th>Likes</th><th>BM</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>' +
      '</div>';
  }

  function articleById(id) {
    var articles = tweetArticles();
    for (var i = 0; i < articles.length; i++) {
      if (statusIdOf(articles[i]) === id) return articles[i];
    }
    return null;
  }

  function mediaTarget(article) {
    if (!article) return null;
    var video = article.querySelector('[data-testid="videoPlayer"]') ||
      article.querySelector('[data-testid="videoComponent"]') ||
      article.querySelector('div[data-testid="videoComponent"]') ||
      article.querySelector('video');
    if (video) {
      if (String(video.tagName || '').toUpperCase() === 'VIDEO') {
        return video.closest('[data-testid="videoPlayer"]') ||
          video.closest('[data-testid="videoComponent"]') ||
          video.parentElement || video;
      }
      return video;
    }
    return article.querySelector('[data-testid="tweetPhoto"]') ||
      article.querySelector('[data-testid="card.layoutLarge.media"]') ||
      article.querySelector('a[href*="/photo/"]') ||
      article.querySelector('[aria-label="Image"]') ||
      article.querySelector('img[src*="twimg.com/media"]') ||
      null;
  }

  function layerMount(el) {
    if (!el) return null;
    var tag = String(el.tagName || '').toUpperCase();
    if (tag === 'VIDEO' || tag === 'IMG' || tag === 'CANVAS' || tag === 'IFRAME') {
      return el.parentElement || el;
    }
    return el;
  }

  function clipBox(r) {
    var vw = window.innerWidth || 0;
    var vh = window.innerHeight || 0;
    var left = Math.max(0, r.left);
    var top = Math.max(0, r.top);
    var right = Math.min(vw, r.right);
    var bottom = Math.min(vh, r.bottom);
    var width = right - left;
    var height = bottom - top;
    if (width < 48 || height < 28) return null;
    return { left: left, top: top, width: width, height: height };
  }

  function filmHtml(post) {
    var cell = function (cls, icon, value, title) {
      var missing = value == null;
      return '<span class="m ' + cls + (missing ? ' miss' : '') + '" title="' + esc(title) + '">' +
        I[icon] + (missing ? '–' : fmt(value)) + '</span>';
    };
    return '<span class="name">' + esc(post.text || 'Post') + '</span>' +
      cell('v', 'eye', post.views, 'Views') +
      cell('r', 'repost', post.reposts, 'Reposts') +
      cell('l', 'heart', post.likes, 'Likes') +
      cell('b', 'bookmark', post.bookmarks, 'Bookmarks');
  }

  var LAYER_CSS = '' +
    ':host{display:block;position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483646}' +
    '.film{position:absolute;left:0;right:0;bottom:0;display:flex;flex-wrap:wrap;gap:14px;align-items:center;' +
    'padding:36px 14px 12px;pointer-events:none;' +
    'background:linear-gradient(180deg,rgba(0,0,0,0) 0%,rgba(4,8,14,0.82) 72%);' +
    'color:#f4f7fb;font:750 13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
    'letter-spacing:.02em;font-variant-numeric:tabular-nums;text-shadow:0 1px 8px rgba(0,0,0,.55)}' +
    '.film .m{display:inline-flex;align-items:center;gap:5px}' +
    '.film .m svg{width:14px;height:14px;fill:currentColor;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}' +
    '.film .name{flex:1 0 100%;font-size:12px;font-weight:650;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.film .v{color:#d7dee6}.film .r{color:#5ee9b5}.film .l{color:#ff7ab6}.film .b{color:#6ec8ff}' +
    '.film .miss{opacity:.45;font-weight:600}' +
    '.film.cardish{padding:8px 12px;background:rgba(8,12,18,0.72)}';

  function boxOnHost(el) {
    if (!el || !host.getBoundingClientRect) return null;
    var r = el.getBoundingClientRect();
    var h = host.getBoundingClientRect();
    var left = r.left - h.left;
    var top = r.top - h.top;
    var width = r.width;
    var height = r.height;
    var vw = h.width || window.innerWidth || 0;
    var vh = h.height || window.innerHeight || 0;
    var clipLeft = Math.max(0, left);
    var clipTop = Math.max(0, top);
    var clipRight = Math.min(vw, left + width);
    var clipBottom = Math.min(vh, top + height);
    var w = clipRight - clipLeft;
    var hh = clipBottom - clipTop;
    if (w < 48 || hh < 28) return null;
    return { left: clipLeft, top: clipTop, width: w, height: hh };
  }

  function ensureRelative(el) {
    try {
      var pos = window.getComputedStyle(el).position;
      if (!pos || pos === 'static') el.style.position = 'relative';
    } catch (e) { el.style.position = 'relative'; }
  }

  function findLayerChild(parent) {
    if (!parent || !parent.children) return null;
    for (var i = 0; i < parent.children.length; i++) {
      var c = parent.children[i];
      if (c && c.getAttribute && c.getAttribute('data-xso-layer') === '1') return c;
    }
    return null;
  }

  function paintMediaLayer(mountEl, post, onVideo) {
    if (!mountEl || !post) return false;
    ensureRelative(mountEl);
    var el = findLayerChild(mountEl);
    if (!el) {
      el = document.createElement('div');
      el.setAttribute('data-xso-layer', '1');
      el.style.cssText = 'position:absolute;inset:0;left:0;top:0;right:0;bottom:0;width:100%;height:100%;pointer-events:none;z-index:2147483646;display:block;';
      try { mountEl.appendChild(el); } catch (e) { return false; }
    }
    el.setAttribute('data-id', post.id);
    var key = [post.text, post.views, post.reposts, post.likes, post.bookmarks, onVideo ? 'v' : 'c'].join(':');
    var root = layerRoots.get(el);
    if (!root) {
      try { root = el.attachShadow({ mode: 'closed' }); layerRoots.set(el, root); }
      catch (e) { root = el; }
    }
    if (el.getAttribute('data-k') === key && root) {
      paintedInPlayer[post.id] = 1;
      return true;
    }
    el.setAttribute('data-k', key);
    var html = '<style>' + LAYER_CSS + '</style><div class="film' + (onVideo ? '' : ' cardish') + '">' + filmHtml(post) + '</div>';
    try { root.innerHTML = html; } catch (e) { el.innerHTML = html; }
    paintedInPlayer[post.id] = 1;
    return true;
  }

  function paintFeedLayers() {
    paintedInPlayer = {};
    lastLayerSnap = [];
    if (prefs.hidden) {
      dropStaleLayers({});
      return;
    }
    if (state && state.settings && state.settings.overlayEnabled === false) {
      dropStaleLayers({});
      return;
    }
    var keep = {};
    for (var i = 0; i < feed.length; i++) {
      var post = feed[i];
      if (!post || !post.id || keep[post.id]) continue;
      keep[post.id] = 1;
      var art = articleById(post.id);
      var media = mediaTarget(art);
      if (!media && post.id && String(location.pathname || '').indexOf('/status/' + post.id) !== -1) {
        media = document.querySelector('[data-testid="videoPlayer"]') ||
          document.querySelector('[data-testid="videoComponent"]') ||
          document.querySelector('video') ||
          document.querySelector('[data-testid="tweetPhoto"]') ||
          document.querySelector('a[href*="/photo/"]') ||
          document.querySelector('img[src*="twimg.com/media"]');
      }
      var onVideo = !!(media && (
        String(media.tagName || '').toUpperCase() === 'VIDEO' ||
        (media.getAttribute && (media.getAttribute('data-testid') === 'videoPlayer' || media.getAttribute('data-testid') === 'videoComponent')) ||
        (media.closest && (media.closest('[data-testid="videoPlayer"]') || media.closest('[data-testid="videoComponent"]')))
      ));
      var mountEl = layerMount(media || art);
      var ok = mountEl ? paintMediaLayer(mountEl, post, onVideo) : false;
      var boxEl = media || art;
      var br = boxEl && boxEl.getBoundingClientRect ? boxEl.getBoundingClientRect() : null;
      lastLayerSnap.push({
        id: post.id,
        views: post.views,
        reposts: post.reposts,
        likes: post.likes,
        bookmarks: post.bookmarks,
        onVideo: onVideo,
        inPlayer: !!ok,
        fmt: { views: fmt(post.views), reposts: fmt(post.reposts), likes: fmt(post.likes), bookmarks: fmt(post.bookmarks) },
        rect: br ? { left: br.left, top: br.top, width: br.width, height: br.height } : null
      });
    }
    dropStaleLayers(keep);
  }

  function dropStaleLayers(keep) {
    var nodes = document.querySelectorAll('[data-xso-layer]');
    for (var i = 0; i < nodes.length; i++) {
      var id = nodes[i].getAttribute('data-id');
      if (!keep[id]) {
        try { nodes[i].parentNode && nodes[i].parentNode.removeChild(nodes[i]); } catch (e) { /* gone */ }
      }
    }
  }

  function layersHtml() {
    if (prefs.hidden) return '';
    if (state && state.settings && state.settings.overlayEnabled === false) return '';
    var html = '';
    var seen = {};
    for (var i = 0; i < feed.length; i++) {
      var post = feed[i];
      if (!post || !post.id || seen[post.id]) continue;
      seen[post.id] = 1;
      if (paintedInPlayer[post.id]) continue;
      var art = articleById(post.id);
      var media = mediaTarget(art);
      var rawEl = media || art;
      if (!rawEl) continue;
      var box = boxOnHost(rawEl);
      if (!box) continue;
      html += '<div class="xso-layer' + (media ? '' : ' xso-cardish') +
        '" style="left:' + box.left + 'px;top:' + box.top + 'px;width:' + box.width +
        'px;height:' + box.height + 'px">' +
        '<div class="xso-film">' + filmHtml(post) + '</div></div>';
    }
    return html;
  }

  function paintLayers() {
    if (!shadow) return;
    var wrap = shadow.querySelector('#xso-layers');
    if (!wrap) return;
    wrap.innerHTML = layersHtml();
  }

  function chartHtml() {
    // combined small 14-day chart with three series
    var s = state, snaps = s.snapshots || {};
    var keys = Object.keys(snaps).sort().slice(-14);
    if (keys.length < 2) return '';
    var w = 276, h = 54, pad = 6;
    var defs = [['b', '#1d9bf0', 'Bookmarks'], ['l', '#f91880', 'Likes'], ['r', '#00ba7c', 'Reposts']];
    var inner = '';
    defs.forEach(function (df) {
      var vals = keys.map(function (k) { return snaps[k][df[0]] || 0; });
      var max = Math.max.apply(null, vals) || 1;
      var pts = vals.map(function (v, i) {
        var x = pad + (i * (w - 2 * pad)) / (vals.length - 1);
        var y = h - pad - (v / max) * (h - 2 * pad);
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
      inner += '<polyline points="' + pts + '" fill="none" stroke="' + df[1] + '" stroke-width="1.6" stroke-linejoin="round" opacity="0.9"/>';
    });
    var day0 = keys[0], dayN = keys[keys.length - 1];
    return '<div style="padding:6px 12px 2px"><svg width="100%" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' + inner + '</svg>' +
      '<div style="display:flex;justify-content:space-between;color:#71767b;font-size:9.5px">' +
      '<span>' + esc(day0) + '</span><span>' + esc(dayN) + '</span></div></div>';
  }

  function postsHtml(posts, username) {
    var rows = posts.slice(0, 10).map(function (p) {
      var url = 'https://x.com/' + encodeURIComponent(username || 'i') + '/status/' + encodeURIComponent(p.id);
      var met = function (ic, v) { return v == null ? '' : '<span class="xso-pmet" title="' + ic + '">' + I[ic] + fmt(v) + '</span>'; };
      return '<div class="xso-prow"><span class="xso-ptext"><a href="' + url + '" target="_blank" rel="noopener noreferrer">' + esc(p.text) + '</a></span>' +
        '<span class="xso-pmets">' + met('heart', p.likes) + met('repost', p.reposts) + met('reply', p.replies) + met('bookmark', p.bookmarks) + met('eye', p.views) + '</span></div>';
    }).join('');
    return '<div class="xso-posts"><h4>Recent posts</h4><div class="xso-plist">' + rows + '</div></div>';
  }

  function footHtml() {
    var c = state.counters || {};
    var bits = [];
    if (c.updatedAt) bits.push('updated ' + ago(c.updatedAt));
    if (c.nextRetryAt && c.nextRetryAt > Date.now()) bits.push('rate-limited until ' + new Date(c.nextRetryAt).toLocaleTimeString());
    if (state.cost && state.cost.totalUSD != null) bits.push('est. $' + state.cost.totalUSD.toFixed(2) + ' spent');
    var cls = 'xso-foot' + (c.status === 'error' ? ' err' : '');
    return '<div class="' + cls + '"><span class="xso-grow">' + esc(bits.join(' · ')) + '</span>' +
      '<button class="xso-btn" data-a="min" title="Minimize" style="width:20px;height:20px">' + I.chevron + '</button></div>';
  }

  /* ---------------- events ---------------------------------------- */
  /* Listeners live on the persistent shadow root (delegation), so they
   * survive innerHTML re-renders and are attached exactly once. */
  function pathHas(e, attr, tag) {
    var path = e.composedPath ? e.composedPath() : [];
    if (!path.length) {
      var n = e.target;
      while (n) { path.push(n); n = n.parentNode; }
    }
    for (var i = 0; i < path.length; i++) {
      var el = path[i];
      if (!el || !el.getAttribute) continue;
      if (tag && String(el.tagName || '').toLowerCase() === tag) return el;
      if (attr && el.getAttribute(attr) != null) return el;
    }
    return null;
  }

  function runAction(a, t) {
    if (a === 'setup') { if (DEMO) { alert('Demo mode: open options.html in the real extension.'); } else { send({ type: 'OPEN_OPTIONS' }); } }
    else if (a === 'refresh' || a === 'crawl') { crawlFeed(false); }
    else if (a === 'api') { crawlFeed(true); }
    else if (a === 'limit') {
      prefs.limit = parseInt(t && t.getAttribute('data-n'), 10) || 25;
      lsSet('limit', prefs.limit);
      crawlFeed(false);
    }
    else if (a === 'close') { prefs.hidden = true; lsSet('hidden', prefs.hidden); render(); }
    else if (a === 'expand') { prefs.mode = 'card'; lsSet('mode', prefs.mode); render(); }
    else if (a === 'min') { prefs.mode = 'chip'; lsSet('mode', prefs.mode); render(); }
    else if (a === 'full') { prefs.mode = 'card'; lsSet('mode', prefs.mode); render(); }
  }

  var wired = false;
  function wireEvents() {
    var root = shadow;
    if (!root || wired) return;
    wired = true;

    root.addEventListener('click', function (e) {
      if (dragInfo && dragInfo.moved) return;
      var t = pathHas(e, 'data-a', null);
      if (!t) return;
      e.preventDefault();
      e.stopPropagation();
      runAction(t.getAttribute('data-a'), t);
    }, true);

    root.addEventListener('change', function (e) {
      var inp = e.target && e.target.getAttribute && e.target.getAttribute('data-start') != null ? e.target : null;
      if (!inp) return;
      prefs.startId = String(inp.value || '').trim();
      lsSet('startId', prefs.startId);
      crawlFeed(false);
    });
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (!e.target || !e.target.getAttribute || e.target.getAttribute('data-start') == null) return;
      e.preventDefault();
      prefs.startId = String(e.target.value || '').trim();
      lsSet('startId', prefs.startId);
      crawlFeed(false);
    });

    root.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (pathHas(e, null, 'button') && !pathHas(e, 'data-a', null)) return;
      if (pathHas(e, null, 'input')) return;
      if (pathHas(e, null, 'a')) return;
      var el = pathHas(e, 'data-drag', null);
      if (el) onDragStart(el, e);
    });
  }

  var dragInfo = null;
  function onDragStart(el, e) {
    var card = null;
    if (el.classList && el.classList.contains('xso-chip')) card = el;
    else if (el.classList && el.classList.contains('xso-card')) card = el;
    else if (el.closest) card = el.closest('.xso-card') || el.closest('.xso-chip');
    if (!card) return;
    var p = cardPos();
    dragInfo = { dx: e.clientX - p.x, dy: e.clientY - p.y, card: card, sx: e.clientX, sy: e.clientY, moved: false };
    dragging = false;
  }
  window.addEventListener('pointermove', function (e) {
    if (!dragInfo) return;
    var dist = Math.abs(e.clientX - dragInfo.sx) + Math.abs(e.clientY - dragInfo.sy);
    if (!dragInfo.moved && dist < 6) return;
    dragInfo.moved = true;
    dragging = true;
    var x = Math.min(Math.max(4, e.clientX - dragInfo.dx), (window.innerWidth || 1280) - 60);
    var y = Math.min(Math.max(4, e.clientY - dragInfo.dy), (window.innerHeight || 800) - 24);
    dragInfo.card.style.left = x + 'px';
    dragInfo.card.style.top = y + 'px';
    prefs.x = x; prefs.y = y;
  }, { passive: true });
  window.addEventListener('pointerup', function () {
    if (!dragInfo) return;
    var moved = dragInfo.moved;
    dragging = false;
    if (dragInfo.card && dragInfo.card.classList) dragInfo.card.classList.remove('xso-dragging');
    dragInfo = null;
    if (moved) {
      lsSet('x', prefs.x); lsSet('y', prefs.y);
      if (!DEMO) send({ type: 'SAVE_POS', pos: { x: prefs.x, y: prefs.y } });
      render();
    }
  });

  /* keyboard toggle: Ctrl+Shift+X */
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && (e.key === 'X' || e.key === 'x')) {
      e.preventDefault(); e.stopPropagation();
      prefs.hidden = !prefs.hidden;
      lsSet('hidden', prefs.hidden);
      render();
    }
  });

  window.addEventListener('resize', function () { if (!dragging) render(); else paintLayers(); });
  window.addEventListener('scroll', function () { scheduleScan(); }, { capture: true, passive: true });

  /* ---------------- live triggers --------------------------------- */
  function classify(href) {
    try {
      var u = new URL(href, location.origin);
      var m = u.pathname;
      if (/^\/i\/bookmarks/i.test(m)) return 'bookmarks';
      if (/^\/([^\/]+)\/likes/i.test(m)) {
        var uname = m.split('/')[1];
        if (state && state.auth && state.auth.username && uname.toLowerCase() === String(state.auth.username).toLowerCase()) return 'likes';
        return null;
      }
      if (/^\/(i\/)?(compose|intent|search)/i.test(m)) return null;
      if (/^\/[^\/]+\/?$/.test(m) && state && state.auth && state.auth.username &&
          decodeURIComponent(m.split('/')[1] || '').toLowerCase() === String(state.auth.username).toLowerCase()) return 'reposts';
      return null;
    } catch (e) { return null; }
  }

  var routeTimer = setInterval(function () {
    if (location.href !== lastRoute) {
      lastRoute = location.href;
      var metric = classify(location.href);
      if (metric && state && state.auth && state.auth.signedIn) {
        var throttleMs = (state.settings && state.settings.probeThrottleSec ? state.settings.probeThrottleSec : 300) * 1000;
        if (Date.now() - lastProbeAt[metric] > throttleMs) trigger(metric, 'probe');
      }
    }
  }, ROUTE_POLL_MS);

  function trigger(metric, mode) {
    if (busy || !state || !state.auth || !state.auth.signedIn) { render(); return; }
    busy = true;
    lastProbeAt[metric === 'all' ? 'bookmarks' : metric] = Date.now();
    render();
    send({ type: 'TRIGGER', metric: metric, mode: mode }).then(function (res) {
      busy = false;
      if (res && res.state) state = res.state;
      render();
    });
    setTimeout(function () { // safety: never stay stuck
      if (busy) { busy = false; render(); }
    }, 15000);
  }

  /* ---------------- poll loop ------------------------------------- */
  async function poll() {
    var res = await send({ type: 'GET_STATE' });
    if (res && res.state) {
      var old = state;
      state = res.state;
      if (state.settings && (state.settings.feedLimit === 10 || state.settings.feedLimit === 25 || state.settings.feedLimit === 50)) {
        if (!lsGet('limit', null)) prefs.limit = state.settings.feedLimit;
      }
      if (!old || JSON.stringify(old) !== JSON.stringify(state)) render();
      if (!bootedFeed) {
        bootedFeed = true;
        crawlFeed(false);
      }
    }
    setTimeout(poll, POLL_MS);
  }

  /* ---------------- per-post row on the main timeline -------------- */
  /* Counts come from the timeline response x.com already loaded
   * (page-hook.js) and, if a field is missing, from the counts drawn
   * on the card. Bookmark totals that X hides on the home feed come
   * from that payload. Nothing here navigates into the post. */
  var liveById = {};
  var inlineRoots = new WeakMap();
  var INLINE_CSS = '' +
    ':host{all:initial;display:block}' +
    '.bar{display:flex;gap:14px;align-items:center;padding:2px 16px 10px 16px;' +
    'font:12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
    'color:#71767b}' +
    '.m{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums;font-weight:650}' +
    '.m svg{width:14px;height:14px;fill:currentColor}' +
    '.name{flex:1 1 100%;color:#e7e9ea;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.like{color:#f91880}.view{color:#8b98a5}' +
    '.miss{opacity:.55}';

  function leadingCount(text) {
    if (!text) return null;
    var m = String(text).replace(/,/g, '').match(/(\d+(?:\.\d+)?)(\s*[KkMm])?/);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (m[2] && /k/i.test(m[2])) n *= 1000;
    if (m[2] && /m/i.test(m[2])) n *= 1000000;
    return Math.round(n);
  }

  function idFromHref(value) {
    var m = String(value || '').match(/status\/(\d{5,})/i);
    return m ? m[1] : '';
  }

  function statusIdOf(article) {
    if (!article) return null;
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
    var fromHtml = idFromHref(blob);
    return fromHtml || null;
  }

  /* This build of X still uses <article> for each post, and it no longer
   * puts data-testid="tweet" on them. */
  function tweetArticles() {
    var tagged = document.querySelectorAll('article[data-testid="tweet"]');
    if (!tagged.length) tagged = document.querySelectorAll('[data-testid="tweet"]');
    if (tagged.length) return tagged;
    var all = document.querySelectorAll('article, [role="article"]');
    var list = [];
    var seen = {};
    for (var i = 0; i < all.length; i++) {
      if (all[i].parentElement && all[i].parentElement.closest('article, [role="article"]')) continue;
      var id = statusIdOf(all[i]);
      if (!id || seen[id]) continue;
      seen[id] = 1;
      list.push(all[i]);
    }
    return list;
  }

  function ownGroup(article) {
    var nodes = article.querySelectorAll('[data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].closest('article, [role="article"]') !== article) continue;
      return nodes[i].closest('[role="group"]') || nodes[i].parentElement;
    }
    var groups = article.querySelectorAll('[role="group"]');
    for (var g = 0; g < groups.length; g++) {
      if (groups[g].closest('article, [role="article"]') !== article) continue;
      var glab = groups[g].getAttribute('aria-label') || '';
      if (/repl|repost|like|view|bookmark/i.test(glab)) return groups[g];
    }
    var buttons = article.querySelectorAll('button, [role="button"], a[aria-label]');
    for (var b = 0; b < buttons.length; b++) {
      if (buttons[b].closest('article, [role="article"]') !== article) continue;
      var al = buttons[b].getAttribute('aria-label') || '';
      if (/repl|repost|like|bookmark|view/i.test(al)) {
        return buttons[b].closest('[role="group"]') || buttons[b].parentElement;
      }
    }
    return null;
  }

  function articleFromGroup(group) {
    return group ? group.closest('article') : null;
  }

  function visibleCount(el) {
    if (!el) return null;
    var lab = el.getAttribute('aria-label') || '';
    if (/\d/.test(lab)) {
      var fromLab = leadingCount(lab);
      if (fromLab != null) return fromLab;
    }
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/\d/.test(text)) {
      var fromText = leadingCount(text);
      if (fromText != null) return fromText;
    }
    return null;
  }

  function countFrom(group, testids, zeroIfUnnumbered) {
    if (!group) return null;
    var owner = articleFromGroup(group);
    for (var t = 0; t < testids.length; t++) {
      var els = group.querySelectorAll('[data-testid="' + testids[t] + '"]');
      for (var i = 0; i < els.length; i++) {
        if (els[i].closest('article') !== owner) continue;
        var n = visibleCount(els[i]);
        if (n != null) return n;
        var cell = els[i].parentElement;
        if (cell && cell !== group && cell.closest('article') === owner) {
          var onlyThis = true;
          var sibs = cell.querySelectorAll('[data-testid]');
          for (var s = 0; s < sibs.length; s++) {
            var tid = sibs[s].getAttribute('data-testid') || '';
            if (testids.indexOf(tid) >= 0) continue;
            if (/reply|retweet|like|bookmark/i.test(tid)) { onlyThis = false; break; }
          }
          if (onlyThis) {
            n = visibleCount(cell);
            if (n != null) return n;
          }
        }
        var lab = els[i].getAttribute('aria-label') || '';
        if (zeroIfUnnumbered && lab) return 0;
      }
    }
    return null;
  }

  function scaleCount(n, suffix) {
    if (suffix && /k/i.test(suffix)) n *= 1000;
    if (suffix && /m/i.test(suffix)) n *= 1000000;
    return Math.round(n);
  }

  function countBeforeWord(label, word) {
    var text = String(label || '').replace(/,/g, '');
    var before = text.match(new RegExp('(\\d+(?:\\.\\d+)?)(\\s*[KkMm])?\\s*' + word, 'i'));
    if (before) return scaleCount(parseFloat(before[1]), before[2]);
    var after = text.match(new RegExp(word + '\\s*(\\d+(?:\\.\\d+)?)(\\s*[KkMm])?', 'i'));
    if (after) return scaleCount(parseFloat(after[1]), after[2]);
    return null;
  }

  function viewsFromDom(article) {
    if (!article) return null;
    var nodes = article.querySelectorAll('[aria-label], a, span');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].closest('article') !== article) continue;
      if (nodes[i].closest('[data-xso-inline], [data-xso-layer]')) continue;
      var lab = (nodes[i].getAttribute('aria-label') || '') + ' ' + (nodes[i].textContent || '');
      var n = countBeforeWord(lab, 'views?');
      if (n != null) return n;
    }
    return null;
  }

  function groupAriaMetrics(article) {
    var group = ownGroup(article);
    var lab = (group && group.getAttribute('aria-label')) || (article && article.getAttribute('aria-label')) || '';
    if (!lab) return {};
    return {
      bookmarks: countBeforeWord(lab, 'bookmarks?'),
      likes: countBeforeWord(lab, 'likes?'),
      reposts: countBeforeWord(lab, 'reposts?|retweets?'),
      views: countBeforeWord(lab, 'views?')
    };
  }

  function firstNum(a, b) {
    if (a != null) return a;
    if (b != null) return b;
    return null;
  }

  function labeledCount(article, word) {
    if (!article) return null;
    var nodes = article.querySelectorAll('button, [role="button"], a, [aria-label]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].closest('article, [role="article"]') !== article) continue;
      var lab = nodes[i].getAttribute('aria-label') || '';
      var n = countBeforeWord(lab, word);
      if (n != null) return n;
      if (lab && new RegExp(word, 'i').test(lab)) {
        n = visibleCount(nodes[i]);
        if (n != null) return n;
      }
    }
    return null;
  }

  function domMetrics(article) {
    var group = ownGroup(article) || article;
    var aria = groupAriaMetrics(article);
    return {
      bookmarks: firstNum(countFrom(group, ['bookmark', 'removeBookmark'], false), aria.bookmarks),
      likes: firstNum(countFrom(group, ['like', 'unlike'], false), firstNum(aria.likes, firstNum(labeledCount(article, 'likes?'), countFrom(group, ['like', 'unlike'], true)))),
      reposts: firstNum(countFrom(group, ['retweet', 'unretweet'], true), aria.reposts),
      views: firstNum(viewsFromDom(article), firstNum(aria.views, labeledCount(article, 'views?')))
    };
  }

  function mergedMetrics(id, dom) {
    var page = liveById[id] || {};
    var api = apiById[id] || {};
    var pick = function (key) {
      if (dom && dom[key] != null) return { v: dom[key], src: 'page' };
      if (page[key] != null) return { v: page[key], src: 'page' };
      if (api[key] != null) return { v: api[key], src: 'api' };
      return { v: null, src: 'page' };
    };
    var b = pick('bookmarks'), l = pick('likes'), r = pick('reposts'), v = pick('views');
    return {
      bookmarks: b.v,
      likes: l.v,
      reposts: r.v,
      views: v.v,
      source: (b.src === 'api' || l.src === 'api' || r.src === 'api' || v.src === 'api') ? 'api' : 'page'
    };
  }

  function rememberTweets(list) {
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t || !t.id) continue;
      var prev = liveById[t.id] || {};
      liveById[t.id] = {
        bookmarks: t.bookmarks != null ? t.bookmarks : prev.bookmarks,
        likes: t.likes != null ? t.likes : prev.likes,
        reposts: t.reposts != null ? t.reposts : prev.reposts,
        views: t.views != null ? t.views : prev.views,
        text: t.text || prev.text
      };
    }
  }

  function ingestHook(list) {
    if (!list || !list.length) return;
    rememberTweets(list);
    paintVisiblePosts();
  }

  var lastBatchRaw = '';
  function readHookBatch() {
    var raw = document.documentElement && document.documentElement.getAttribute('data-xso-batch');
    if (!raw || raw === lastBatchRaw) return;
    lastBatchRaw = raw;
    try { ingestHook(JSON.parse(raw)); } catch (e) { /* partial batch */ }
  }

  window.addEventListener('message', function (e) {
    if (!e.data || e.data.source !== 'xso-hook') return;
    if (e.origin && location.origin && e.origin !== location.origin) return;
    ingestHook(e.data.tweets);
  });
  document.documentElement.addEventListener('xso-batch', readHookBatch);

  function metricSpan(cls, icon, value, title) {
    var missing = value == null;
    return '<span class="m ' + cls + (missing ? ' miss' : '') + '" title="' + esc(title) + '">' +
      I[icon] + (missing ? '–' : fmt(value)) + '</span>';
  }

  function likesAndViews(article, id) {
    var dom = domMetrics(article);
    var page = liveById[id] || {};
    var api = apiById[id] || {};
    var likes = dom.likes;
    if ((likes == null || likes === 0) && page.likes != null) likes = page.likes;
    if ((likes == null || likes === 0) && api.likes != null) likes = api.likes;
    var views = dom.views != null ? dom.views : (page.views != null ? page.views : (api.views != null ? api.views : null));
    return { likes: likes, views: views, text: tweetTextOf(article) || page.text || '' };
  }

  var ONPOST_CSS = '' +
    '#xso-onposts{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483647}' +
    '.xso-onpost{position:fixed;pointer-events:none;z-index:2147483646;display:flex;align-items:center;' +
    'height:18px;background:transparent;color:#71767b;' +
    'font:400 13px/18px TwitterChirp,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
    'font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.xso-views{display:inline-flex;align-items:center;gap:4px;height:18px;color:#71767b}' +
    '.xso-views svg{width:18px;height:18px;display:block;fill:currentColor;flex:none}' +
    '.xso-views b{font-weight:400;color:#71767b}' +
    '.xso-views.wait{opacity:.55}';

  function ownControl(article, testid) {
    var nodes = article.querySelectorAll('[data-testid="' + testid + '"]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].closest('article') === article) return nodes[i];
    }
    return null;
  }

  function findControl(article, re) {
    var nodes = article.querySelectorAll('button, [role="button"], a, [data-testid]');
    var found = null;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].closest('article, [role="article"]') !== article) continue;
      if (nodes[i].getAttribute('role') === 'group') continue;
      var testid = nodes[i].getAttribute('data-testid') || '';
      var lab = nodes[i].getAttribute('aria-label') || '';
      if (!re.test(testid + ' ' + lab)) continue;
      var el = nodes[i].closest('button, [role="button"], a') || nodes[i];
      if (el.closest('article, [role="article"]') !== article) el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8 || rect.width > 220 || rect.height > 56) continue;
      return el;
    }
    return found;
  }

  function badgeBox(article) {
    var vh = window.innerHeight || 0;
    var vw = window.innerWidth || 0;
    var ar = article.getBoundingClientRect();
    var like = findControl(article, /\blikes?\b|\bunlike\b|^like$|^unlike$/i);
    var next = findControl(article, /bookmark|share|grok|analytics/i);
    var group = ownGroup(article);
    var anchor = like || group || article.querySelector('[data-testid="tweetText"]') || article;
    var r = anchor.getBoundingClientRect();
    if ((r.width || ar.width) < 8) return null;
    var line = 18;
    var top = r.top + (r.height - line) / 2;
    var left = r.left || ar.left;
    if (like) {
      var lr = like.getBoundingClientRect();
      top = lr.top + (lr.height - line) / 2;
      left = lr.right + 14;
      if (next) {
        var nr = next.getBoundingClientRect();
        var gap = nr.left - lr.right;
        if (gap > 56) left = lr.right + Math.max(10, Math.round((gap - 52) / 2));
      }
    } else if (group) {
      left = r.left + Math.round(r.width * 0.58);
      top = r.top + (r.height - line) / 2;
    }
    if (top < 8) top = Math.max(8, ar.top + 28);
    if (top > vh - line) top = Math.min(ar.bottom - line - 2, vh - line);
    if (top < 4 || top > vh - 14) return null;
    if (left > ar.right - 48) left = ar.right - 64;
    if (left < 8) left = 8;
    if (left > vw - 48) return null;
    return { left: left, top: top, width: 88 };
  }

  function paintVisiblePosts() {
    if (!shadow) return;
    if (state && state.settings && state.settings.overlayEnabled === false) {
      shadow.innerHTML = '';
      return;
    }
    var articles = tweetArticles();
    var html = '';
    var seen = {};
    for (var i = 0; i < articles.length; i++) {
      var art = articles[i];
      if (!articleInView(art)) continue;
      var id = statusIdOf(art);
      if (!id || seen[id]) continue;
      seen[id] = 1;
      var box = badgeBox(art);
      if (!box) continue;
      var metrics = likesAndViews(art, id);
      var likeText = metrics.likes == null ? '' : fmt(metrics.likes);
      var waiting = metrics.views == null;
      var viewText = waiting ? '…' : fmt(metrics.views);
      html += '<div class="xso-onpost" data-id="' + esc(id) + '" data-likes="' +
        (metrics.likes == null ? '' : String(metrics.likes)) + '" data-likes-fmt="' + esc(likeText) +
        '" data-views="' + (metrics.views == null ? '' : String(metrics.views)) +
        '" style="left:' + Math.round(box.left) + 'px;top:' + Math.round(box.top) + 'px">' +
        '<span class="xso-views' + (waiting ? ' wait' : '') + '" title="' + esc(viewText) + ' Views">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z"></path></svg>' +
        '<b>' + viewText + '</b></span></div>';
    }
    shadow.innerHTML = '<style>' + ONPOST_CSS + '</style><div id="xso-onposts">' + html + '</div>';
    pinHost();
    queueViewFill();
  }

  /* Home cards no longer include Views. The page world reads the count
   * and relays it. Ask again while the number is still missing. */
  var viewAsked = {};
  var viewFillTimer = null;
  function askPage(ids) {
    try {
      document.documentElement.setAttribute('data-xso-need', ids.join(','));
      document.documentElement.setAttribute('data-xso-need-at', String(Date.now()));
      document.documentElement.dispatchEvent(new Event('xso-need'));
    } catch (e) { /* page hook also polls the attribute */ }
    try {
      window.postMessage({ source: 'xso-content', type: 'need', ids: ids }, location.origin || '*');
    } catch (e2) { /* page world reads data-xso-need */ }
  }
  function queueViewFill() {
    if (viewFillTimer) return;
    viewFillTimer = setTimeout(function () {
      viewFillTimer = null;
      var articles = tweetArticles();
      var ids = [];
      var now = Date.now();
      for (var i = 0; i < articles.length; i++) {
        if (!articleInView(articles[i])) continue;
        var id = statusIdOf(articles[i]);
        if (!id) continue;
        if (likesAndViews(articles[i], id).views != null) {
          viewAsked[id] = now;
          continue;
        }
        if (viewAsked[id] && now - viewAsked[id] < 4000) continue;
        viewAsked[id] = now;
        ids.push(id);
        if (ids.length >= 20) break;
      }
      if (!ids.length) return;
      askPage(ids);
      if (!state || !state.auth || !state.auth.signedIn) return;
      send({ type: 'LOOKUP_TWEETS', ids: ids }).then(function (res) {
        if (!res || !res.ok || !res.tweets) {
          ids.forEach(function (id) { delete viewAsked[id]; });
          return;
        }
        var list = [];
        Object.keys(res.tweets).forEach(function (id) {
          var s = res.tweets[id];
          if (!s || s.views == null) return;
          apiById[id] = apiById[id] || {};
          apiById[id].views = s.views;
          list.push({ id: id, views: s.views, likes: s.likes, text: s.text });
        });
        rememberTweets(list);
        paintVisiblePosts();
      });
    }, 500);
  }

  function articleInView(article) {
    var r = article.getBoundingClientRect();
    var vh = window.innerHeight || 0;
    return r.bottom > -200 && r.top < vh + 200 && r.height > 20;
  }

  var scanQueued = false;
  function scanTimeline() {
    paintVisiblePosts();
  }

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(function () { scanQueued = false; scanTimeline(); }, 250);
  }

  /* ---------------- boot ------------------------------------------ */
  function start() {
    mount();
    watchdog.observe(document.documentElement, { childList: true });
    // hide while disabled via options
    var tick = setInterval(function () {
      if (!state || !state.settings) return;
      if (state.settings.overlayEnabled === false) {
        host.style.setProperty('display', 'none', 'important');
      } else {
        pinHost();
      }
    }, 1000);
    void tick;
    poll();
    render();
    readHookBatch();
    scanTimeline();
    setInterval(function () {
      readHookBatch();
      paintVisiblePosts();
    }, 700);
    var feedWatch = new MutationObserver(function () { scheduleScan(); });
    var column = document.querySelector('main') || document.body;
    if (column) feedWatch.observe(column, { childList: true, subtree: true });
  }
  start();
  if (DEMO) {
    window.__xsoDebug = {
      html: function () { return shadow ? shadow.innerHTML : ''; },
      prefs: prefs,
      click: function (sel) { var el = shadow && shadow.querySelector(sel); if (el) { el.click(); return true; } return false; },
      host: host,
      feed: function () { return feed.slice(); },
      layers: function () { return lastLayerSnap.slice(); },
      crawl: function (useApi) { crawlFeed(!!useApi); },
      css: function () { return (typeof globalThis !== 'undefined' && globalThis.XSO_CSS) || window.XSO_CSS || ''; }
    };
  }
})();
