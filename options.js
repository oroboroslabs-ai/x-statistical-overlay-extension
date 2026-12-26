/* X Stats Overlay - options page logic.
 * All API/auth work is delegated to the background script via messaging.
 */
(function () {
  'use strict';
  var API = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome : (typeof browser !== 'undefined' ? browser : null);

  var $ = function (id) { return document.getElementById(id); };
  try { $('extVer').textContent = API.runtime.getManifest().version; } catch (e) {}

  function send(msg) {
    return new Promise(function (resolve) {
      if (!API || !API.runtime) { resolve(null); return; }
      API.runtime.sendMessage(msg, function (res) {
        void API.runtime.lastError;
        resolve(res || null);
      });
    });
  }
  function setStatus(text, cls) {
    var el = $('authStatus');
    el.textContent = text;
    el.className = 'status' + (cls ? ' ' + cls : '');
  }
  function setRun(text, cls) {
    var el = $('runStatus');
    el.textContent = text;
    el.className = 'status' + (cls ? ' ' + cls : '');
  }

  /* Firefox treats API host access as optional. The prompt only appears
   * inside the click that calls permissions.request. */
  var SITE_ORIGINS = ['https://x.com/*', 'https://twitter.com/*'];
  var API_ORIGINS = ['https://api.x.com/*', 'https://api.twitter.com/*'];
  var ALL_ORIGINS = SITE_ORIGINS.concat(API_ORIGINS);

  function requestApiAccess(done) {
    if (!API || !API.permissions || !API.permissions.request) { done(true, ''); return; }
    try {
      API.permissions.request({ origins: ALL_ORIGINS }, function (granted) {
        var err = API.runtime && API.runtime.lastError && API.runtime.lastError.message;
        if (err) {
          if (/optional|cannot request|not allowed/i.test(err)) { done(true, ''); return; }
          done(false, err);
          return;
        }
        done(!!granted, granted ? '' : 'Firefox did not allow api.x.com');
      });
    } catch (e) {
      done(true, '');
    }
  }

  function originsAllowed(origins) {
    return new Promise(function (resolve) {
      if (!API || !API.permissions || !API.permissions.contains) { resolve(true); return; }
      API.permissions.contains({ origins: origins }, function (has) {
        var err = API.runtime && API.runtime.lastError;
        resolve(!err && !!has);
      });
    });
  }
  function hostsAllowed() { return originsAllowed(API_ORIGINS); }
  function siteAllowed() { return originsAllowed(SITE_ORIGINS); }

  function reloadOpenXTab() {
    if (!API.tabs || !API.tabs.query) return;
    API.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      void API.runtime.lastError;
      var t = tabs && tabs[0];
      if (!t || t.id == null) return;
      if (/^https:\/\/(x|twitter)\.com\//.test(t.url || '')) API.tabs.reload(t.id);
    });
  }

  function denyText(why) {
    return (why ? why + '. ' : '') +
      'In the Firefox prompt, allow x.com and api.x.com. Or open Add-ons Manager, X Stats Overlay, Permissions, and turn those on.';
  }

  /* ---------- redirect URI ---------- */
  var uri = '';
  try { uri = API.identity.getRedirectURL(); } catch (e) { uri = 'https://<your-extension-id>.chromiumapp.org/'; }
  $('redirectUri').textContent = uri;
  $('copyUri').onclick = function () {
    navigator.clipboard && navigator.clipboard.writeText(uri).then(function () {
      $('copyUri').textContent = 'Copied!';
      setTimeout(function () { $('copyUri').textContent = 'Copy callback URI'; }, 1600);
    });
  };

  /* ---------- auth ---------- */
  $('btnSignin').onclick = function () {
    var cid = $('clientId').value.trim();
    if (!cid) { setStatus('Enter the Client ID from OAuth 2.0 keys.', 'err'); return; }
    if (/^A{8,}/.test(cid) || /bearer/i.test(cid) || cid.indexOf('curl') !== -1) {
      setStatus('That is the Bearer Token. Use the Client ID under OAuth 2.0 keys.', 'err');
      return;
    }
    setStatus('Allow api.x.com if Firefox asks, then the X sign-in window opens…', '');
    requestApiAccess(async function (allowed, why) {
      if (!allowed) { setStatus(denyText(why), 'err'); return; }
      setStatus('Opening X sign-in window…', '');
      var r = await send({ type: 'SIGNIN', clientId: cid, clientSecret: $('clientSecret').value.trim() || null });
      render(await send({ type: 'GET_STATE' }));
      if (r && r.ok) {
        setStatus('Signed in as @' + (r.me && r.me.username || '?') + '.', 'ok');
      } else {
        setStatus('Sign-in failed: ' + ((r && r.message) || 'unknown error'), 'err');
      }
    });
  };

  $('btnSaveTokens').onclick = function () {
    var at = $('accessToken').value.trim();
    var rt = $('refreshToken').value.trim();
    var cid = $('clientId').value.trim();
    var secret = $('clientSecret').value.trim();
    if (!at && !rt && !cid && !secret) {
      setStatus('Paste the Client ID or the Access Token.', 'err');
      return;
    }
    setStatus('Saving… Allow api.x.com if Firefox asks.', '');
    requestApiAccess(async function (allowed, why) {
      var r = await send({
        type: 'MANUAL_TOKEN',
        accessToken: at || null,
        refreshToken: rt || null,
        clientId: cid,
        clientSecret: secret || null
      });
      if (!(r && r.saved)) {
        setStatus('Token save failed: ' + ((r && r.message) || 'unknown error'), 'err');
        return;
      }
      $('accessToken').value = '';
      $('refreshToken').value = '';
      if (secret) $('clientSecret').value = '';
      render(await send({ type: 'GET_STATE' }));
      if (!allowed) {
        setStatus('Saved on this device. ' + denyText(why), 'warn');
        return;
      }
      if (r.ok) {
        setStatus('Connected as @' + (r.me && r.me.username || '?') + ' (pasted token).', 'ok');
      } else {
        setStatus('Saved on this device. API check failed: ' + (r.message || 'unknown error'), 'warn');
      }
    });
  };

  /* ---------- settings ---------- */
  $('btnAllowSite').onclick = function () {
    setStatus('Allow x.com and twitter.com if Firefox asks.', '');
    requestApiAccess(async function (allowed, why) {
      if (!allowed || !(await siteAllowed())) {
        setStatus(denyText(why || 'Firefox did not allow x.com'), 'err');
        return;
      }
      reloadOpenXTab();
      setStatus('x.com is allowed. Reload the x.com tab if the buttons are not there yet. Ctrl+Shift+X shows the panel if it was hidden.', 'ok');
    });
  };

  $('btnSaveSettings').onclick = async function () {
    var settings = {
      overlayEnabled: $('overlayEnabled').checked,
      feedLimit: parseInt($('feedLimit').value, 10) || 25,
      startPost: $('startPost').value.trim()
    };
    var saved = await send({ type: 'SAVE_SETTINGS', settings: settings });
    if (!saved || !saved.state) {
      setRun('Settings were not saved. Reload the add-on on about:debugging and try again.', 'err');
      return;
    }
    setRun('Settings saved. Reload the x.com tab if the overlay is already open.', 'ok');
    render(saved);
  };

  /* ---------- data ---------- */
  $('btnExport').onclick = async function () {
    var r = await send({ type: 'EXPORT' });
    var blob = new Blob([r.json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'x-stats-overlay-export.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  };
  $('btnReset').onclick = async function () {
    if (!confirm('Reset all stored history, counters and spend tracking? Auth is kept.')) return;
    render(await send({ type: 'RESET_HISTORY' }));
    setRun('History reset.', 'ok');
  };

  /* ---------- rendering ---------- */
  function fmt(n) { return n == null ? '–' : n.toLocaleString(); }

  function summaryText(st) {
    var c = st.counters || {};
    return 'Bookmarks ' + fmt(c.bookmarks && c.bookmarks.count) +
      ' · Likes ' + fmt(c.likes && c.likes.count) +
      ' · Reposts ' + fmt(c.reposts && c.reposts.count) +
      (st.cost ? ' · est. $' + st.cost.totalUSD.toFixed(2) + ' spent' : '');
  }

  function render(st) {
    if (!st) { return; }
    st = st.state || st;

    var a = st.auth || {};
    if (a.clientId && document.activeElement !== $('clientId') && !$('clientId').value) {
      $('clientId').value = a.clientId;
    }
    if (a.hasSecret) $('clientSecret').placeholder = 'Saved — paste a new secret to replace';
    if (a.signedIn) $('accessToken').placeholder = 'Saved — paste a new access token to replace';
    if (a.hasRefresh) $('refreshToken').placeholder = 'Saved — paste a new refresh token to replace';
    if (a.signedIn) {
      var bits = ['Connected as @' + (a.username || '?') + ' (' + (a.method === 'oauth' ? 'OAuth sign-in' : 'pasted token') + ')'];
      if (a.error) bits.push('⚠ ' + a.error);
      setStatus(bits.join(' — '), a.error ? 'warn' : 'ok');
    } else if (a.error) {
      setStatus('Connection problem: ' + a.error, 'err');
    }

    var s = st.settings || {};
    $('overlayEnabled').checked = s.overlayEnabled !== false;
    if ($('feedLimit')) $('feedLimit').value = String(s.feedLimit || 25);
    if ($('startPost') && s.startPost != null) $('startPost').value = String(s.startPost || '');

    var tb = $('snapTable').querySelector('tbody');
    tb.innerHTML = '';
    var snaps = st.snapshots || {};
    Object.keys(snaps).sort().slice(-7).reverse().forEach(function (k) {
      var v = snaps[k];
      var tr = document.createElement('tr');
      tr.innerHTML = '<td>' + k + '</td><td>' + fmt(v.b) + '</td><td>' + fmt(v.l) + '</td><td>' + fmt(v.r) + '</td>';
      tb.appendChild(tr);
    });
    if (!Object.keys(snaps).length) {
      tb.innerHTML = '<tr><td colspan="4" style="color:#71767b">No snapshots yet — connect and refresh once.</td></tr>';
    }
  }

  /* boot */
  (async function () {
    var state = await send({ type: 'GET_STATE' });
    render(state);
    var auth = state && (state.state || state).auth;
    if (!(await siteAllowed())) {
      setStatus('Firefox has not allowed x.com, so the overlay buttons are not on the page. Click Allow overlay on x.com.', 'warn');
      return;
    }
    if (!(auth && auth.signedIn)) return;
    if (!(await hostsAllowed())) {
      setStatus('Access token is saved. Firefox has not allowed api.x.com yet. Click Save tokens and accept the prompt.', 'warn');
      return;
    }
    var st = await send({ type: 'TEST_AUTH' });
    if (st && st.ok === false && st.message && st.message !== 'not connected') {
      setStatus('Token is saved. Check failed: ' + st.message, 'warn');
    }
  })();
})();
