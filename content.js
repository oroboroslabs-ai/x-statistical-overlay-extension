/* X Stats Overlay - content script.
 * Renders a draggable stats HUD inside a CLOSED Shadow DOM attached to a host
 * element on documentElement. It never reads, rewrites or mutates any of
 * x.com's own DOM. If the page removes our host node, a MutationObserver
 * re-attaches it. All data comes from the extension's background worker.
 *
 * Plain script (no modules) so it runs as a content script in Chrome, Edge,
 * and Firefox, and as a plain <script> in demo.html with a shim.
 */
(function () {
  'use strict';

  /* ---------------- cross-browser + demo detection ---------------- */
  var HAS_EXT = false;
  try { HAS_EXT = !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id); } catch (e) { HAS_EXT = false; }
  var API = HAS_EXT ? chrome : (typeof browser !== 'undefined' ? browser : null);
  var DEMO = !HAS_EXT;
  if (DEMO && !window.__xsoDemoHandle) { return; } // plain page w/o shim: do nothing

  var POLL_MS = 20000;          // state poll interval
  var ROUTE_POLL_MS = 1500;      // SPA route watcher interval
  var MODES = ['chip', 'card', 'full']; // chip < card < full

  /* ---------------- messaging (background <-> overlay) ------------- */
  function send(msg) {
    return new Promise(function (resolve) {
      if (DEMO) { setTimeout(function () { resolve(window.__xsoDemoHandle(msg)); }, 120); return; }
      try {
        API.runtime.sendMessage(msg, function (res) {
          void API.runtime.lastError; // silence "no receiver" warnings
          resolve(res || null);
        });
      } catch (e) { resolve(null); } // extension context invalidated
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
    mode: lsGet('mode', 'card'),       // chip | card | full
    hidden: lsGet('hidden', false),
    showChart: lsGet('showChart', true)
  };

  /* ---------------- state ----------------------------------------- */
  var state = null;        // last GET_STATE payload
  var busy = false;        // refresh in flight
  var dragging = false;
  var dirty = true;
  var lastRoute = location.href;
  var lastProbeAt = { bookmarks: 0, likes: 0, reposts: 0 };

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

  function mount() {
    if (!document.documentElement) return;
    try {
      if (!shadow) {
        shadow = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : null;
      }
    } catch (e) { /* already attached */ }
    if (host.parentNode !== document.documentElement) {
      try { document.documentElement.appendChild(host); } catch (e) { /* not yet */ }
    }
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
    if (!shadow || dragging) { dirty = true; return; }
    if (!state) { return; }
    dirty = false;
    var p = cardPos();
    var s = state;
    var html = '';

    if (!s.auth || !s.auth.signedIn) {
      html = setupCard(p);
    } else if (prefs.mode === 'chip') {
      html = chipHtml(p);
    } else {
      html = hudHtml(p);
    }
    shadow.innerHTML = '<style>' + (window.XSO_CSS || '') + '</style>' + html;
    wireEvents();
  }

  function setupCard(p) {
    var b = '';
    if (DEMO) b = 'demo mode — sample data';
    return '<div class="xso-card xso-setup" style="left:' + p.x + 'px;top:' + p.y + 'px">' +
      '<div class="xso-head" data-drag="1"><span class="xso-logo">' + I.logo + '</span><span class="xso-title">X Stats Overlay</span></div>' +
      '<p>Connect your X API access to start tracking bookmarks, likes and reposts.' + (b ? ' <b>' + b + '</b>.' : '') + '</p>' +
      '<button data-a="setup">Open setup</button></div>';
  }

  function chipHtml(p) {
    var c = state.counters || {};
    function chip(cls, ic, v) {
      return '<span class="xso-cm ' + cls + '">' + I[ic] + fmt(v) + '</span>';
    }
    return '<div class="xso-chip" style="left:' + p.x + 'px;top:' + p.y + 'px" data-drag="1">' +
      chip('xso-cm-book', 'bookmark', c.bookmarks && c.bookmarks.count) +
      chip('xso-cm-like', 'heart', c.likes && c.likes.count) +
      chip('xso-cm-rt', 'repost', c.reposts && c.reposts.count) +
      '<button class="xso-expand" data-a="expand" title="Expand">' + I.chevron + '</button></div>';
  }

  var MET2ICO = { bookmarks: 'bookmark', likes: 'heart', reposts: 'repost' };
  function hudHtml(p) {
    var s = state, c = s.counters || {}, full = prefs.mode === 'full';
    var rows = ['bookmarks', 'likes', 'reposts'].map(function (m) {
      var cc = c[m] || {};
      var d = deltaOf(m);
      var dCls = d.startsWith('+') ? ' up' : (d.startsWith('-') ? ' down' : '');
      var err = cc.error ? '<span class="xso-warn" title="' + esc(cc.error) + '">' + I.alert + '</span>' : '';
      return '<div class="xso-row xso-m-' + m + '">' +
        '<span class="xso-ico">' + I[MET2ICO[m]] + '</span>' +
        '<span class="xso-lab">' + (m[0].toUpperCase() + m.slice(1)) + '</span>' +
        '<span class="xso-val" title="' + (cc.count != null ? String(cc.count) + ' items' : '') + '">' + fmt(cc.count) + '</span>' +
        '<span class="xso-delta' + dCls + '">' + (d ? esc(d) : '') + '</span>' +
        '<span class="xso-ico" style="color:inherit">' + (full && prefs.showChart ? spark(series(MET2KEY[m], 14)) : '') + err + '</span>' +
        '</div>';
    }).join('');

    var posts = (full && s.posts && s.posts.length) ? postsHtml(s.posts, s.auth.username) : '';

    var foot = footHtml();
    var note = (c.bookmarks && c.bookmarks.needsFull) ? '<span class="xso-warn" title="Many new items since last full count — run a full recount in setup for exact totals">full recount advised</span>' : '';

    return '<div class="xso-card" style="left:' + p.x + 'px;top:' + p.y + 'px">' +
      '<div class="xso-head" data-drag="1">' +
        '<span class="xso-logo">' + I.logo + '</span>' +
        '<span class="xso-title">X Stats<small>@' + esc(s.auth.username || '') + (s.counters && s.counters.partial ? ' · partial' : '') + '</small></span>' +
        '<button class="xso-btn' + (busy ? ' xso-spin' : '') + '" data-a="refresh" title="Refresh now (incremental probe)">' + I.sync + '</button>' +
        '<button class="xso-btn" data-a="full" title="' + (full ? 'Collapse' : 'Expand: chart + recent posts') + '">' + (full ? I.minus : I.bars) + '</button>' +
        '<button class="xso-btn" data-a="setup" title="Setup &amp; options">' + I.sliders + '</button>' +
        '<button class="xso-btn" data-a="close" title="Hide (Ctrl+Shift+X to show)">' + I.close + '</button>' +
      '</div>' +
      '<div class="xso-rows">' + rows + '</div>' +
      (full && prefs.showChart ? chartHtml() : '') +
      posts + foot + note +
      '</div>';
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
  var wired = false;
  function wireEvents() {
    var root = shadow;
    if (!root || wired) return;
    wired = true;

    root.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-a]') : null;
      if (!t) return;
      var a = t.getAttribute('data-a');
      if (a === 'setup') { if (DEMO) { alert('Demo mode: open options.html in the real extension.'); } else { send({ type: 'OPEN_OPTIONS' }); } }
      else if (a === 'refresh') { trigger('all', 'probe'); }
      else if (a === 'close') { prefs.hidden = true; lsSet('hidden', prefs.hidden); render(); }
      else if (a === 'expand') { prefs.mode = 'card'; lsSet('mode', prefs.mode); render(); }
      else if (a === 'min') { prefs.mode = 'chip'; lsSet('mode', prefs.mode); render(); }
      else if (a === 'full') { prefs.mode = prefs.mode === 'full' ? 'card' : 'full'; lsSet('mode', prefs.mode); render(); }
    });

    root.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest('button')) return;
      var el = e.target.closest ? e.target.closest('[data-drag]') : null;
      if (el) onDragStart(el, e);
    });
  }

  var dragInfo = null;
  function onDragStart(el, e) {
    var card = el.classList.contains('xso-chip') ? el : el.closest('.xso-card');
    if (!card) return;
    var p = cardPos();
    dragInfo = { dx: e.clientX - p.x, dy: e.clientY - p.y, card: card };
    dragging = true;
    card.classList.add('xso-dragging');
    el.setPointerCapture && el.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  window.addEventListener('pointermove', function (e) {
    if (!dragInfo) return;
    var x = Math.min(Math.max(4, e.clientX - dragInfo.dx), (window.innerWidth || 1280) - 60);
    var y = Math.min(Math.max(4, e.clientY - dragInfo.dy), (window.innerHeight || 800) - 24);
    dragInfo.card.style.left = x + 'px';
    dragInfo.card.style.top = y + 'px';
    prefs.x = x; prefs.y = y;
  }, { passive: true });
  window.addEventListener('pointerup', function () {
    if (!dragInfo) return;
    dragging = false;
    dragInfo.card.classList.remove('xso-dragging');
    dragInfo = null;
    lsSet('x', prefs.x); lsSet('y', prefs.y);
    if (!DEMO) send({ type: 'SAVE_POS', pos: { x: prefs.x, y: prefs.y } });
    render();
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

  window.addEventListener('resize', function () { if (!dragging) render(); });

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
      if (!old || JSON.stringify(old) !== JSON.stringify(state)) render();
    }
    setTimeout(poll, POLL_MS);
  }

  /* ---------------- boot ------------------------------------------ */
  function start() {
    mount();
    watchdog.observe(document.documentElement, { childList: true });
    // hide while disabled via options
    var tick = setInterval(function () {
      if (!state || !state.settings) return;
      if (!state.settings.overlayEnabled || prefs.hidden) {
        host.style.setProperty('display', 'none', 'important');
      } else {
        host.style.setProperty('display', '');
      }
    }, 1000);
    void tick;
    poll();
    render();
  }
  start();
  if (DEMO) {
    // demo-only inspection hook (used by the visual test; not part of the extension build)
    window.__xsoDebug = {
      html: function () { return shadow ? shadow.innerHTML : ''; },
      prefs: prefs,
      click: function (sel) { var el = shadow && shadow.querySelector(sel); if (el) { el.click(); return true; } return false; },
      host: host
    };
  }
})();
