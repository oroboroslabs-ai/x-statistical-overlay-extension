/* X Stats Overlay - options page logic.
 * All API/auth work is delegated to the background script via messaging.
 */
(function () {
  'use strict';
  var API = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome : (typeof browser !== 'undefined' ? browser : null);

  var $ = function (id) { return document.getElementById(id); };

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

  /* ---------- tabs ---------- */
  $('tabOauth').onclick = function () {
    $('tabOauth').classList.add('on'); $('tabToken').classList.remove('on');
    $('paneOauth').style.display = ''; $('paneToken').style.display = 'none';
  };
  $('tabToken').onclick = function () {
    $('tabToken').classList.add('on'); $('tabOauth').classList.remove('on');
    $('paneToken').style.display = ''; $('paneOauth').style.display = 'none';
  };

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
  $('btnSignin').onclick = async function () {
    var cid = $('clientId').value.trim();
    if (!cid) { setStatus('Enter your OAuth 2.0 Client ID first.', 'err'); return; }
    setStatus('Opening X sign-in window…', '');
    var r = await send({ type: 'SIGNIN', clientId: cid, clientSecret: $('clientSecret').value.trim() || null });
    if (r && r.ok) {
      setStatus('Signed in as @' + (r.me && r.me.username || '?') + ' — first count is running in the background.', 'ok');
    } else {
      setStatus('Sign-in failed: ' + ((r && r.message) || 'unknown error'), 'err');
    }
    render(await send({ type: 'GET_STATE' }));
  };

  $('btnToken').onclick = async function () {
    var tok = $('accessToken').value.trim();
    if (!tok) { setStatus('Paste an access token first.', 'err'); return; }
    setStatus('Verifying token…', '');
    var r = await send({
      type: 'MANUAL_TOKEN',
      accessToken: tok,
      refreshToken: $('refreshToken').value.trim() || null,
      expiresInH: parseFloat($('expiresInH').value) || 0
    });
    if (r && r.ok) {
      setStatus('Token works — signed in as @' + (r.me && r.me.username || '?') + '. First count runs in the background.', 'ok');
    } else {
      setStatus('Token rejected: ' + ((r && r.message) || 'unknown error'), 'err');
    }
    render(await send({ type: 'GET_STATE' }));
  };

  /* ---------- settings ---------- */
  $('btnSaveSettings').onclick = async function () {
    var settings = {
      probePageSize: parseInt($('probePageSize').value, 10) || 20,
      probeThrottleSec: parseInt($('probeThrottleSec').value, 10) || 300,
      scheduledMinutes: parseInt($('scheduledMinutes').value, 10) || 0,
      overlayEnabled: $('overlayEnabled').checked,
      showChart: $('showChart').checked
    };
    await send({ type: 'SAVE_SETTINGS', settings: settings });
    setRun('Settings saved.', 'ok');
    render(await send({ type: 'GET_STATE' }));
  };

  $('btnFullRecount').onclick = async function () {
    setRun('Full recount running — this walks every page and costs ~$0.001 per item…', '');
    var r = await send({ type: 'FULL_RECOUNT' });
    var st = r && r.state;
    setRun('Done. ' + summaryText(st), 'ok');
    render(st || await send({ type: 'GET_STATE' }));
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
    if (a.signedIn) {
      var bits = ['Connected as @' + (a.username || '?') + ' (' + (a.method === 'oauth' ? 'OAuth sign-in' : 'pasted token') + ')'];
      if (a.error) bits.push('⚠ ' + a.error);
      setStatus(bits.join(' — '), a.error ? 'warn' : 'ok');
    } else if (a.error) {
      setStatus('Connection problem: ' + a.error, 'err');
    }

    var s = st.settings || {};
    $('probePageSize').value = String(s.probePageSize || 20);
    $('probeThrottleSec').value = String(s.probeThrottleSec || 300);
    $('scheduledMinutes').value = String(s.scheduledMinutes || 0);
    $('overlayEnabled').checked = s.overlayEnabled !== false;
    $('showChart').checked = s.showChart !== false;

    var cost = st.cost && st.cost.detail;
    if (cost) {
      $('cBook').textContent = fmt(cost.bookmarks && cost.bookmarks.items);
      $('cLike').textContent = fmt(cost.likes && cost.likes.items);
      $('cPost').textContent = fmt(cost.reposts && cost.reposts.items);
      $('cUsd').textContent = '$' + (st.cost.totalUSD || 0).toFixed(2);
    }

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
    render(await send({ type: 'GET_STATE' }));
    var st = await send({ type: 'TEST_AUTH' }); // cheap re-verify of token on open
    if (st && st.ok === false && st.message && st.message !== 'not connected') {
      setStatus('Token check failed: ' + st.message, 'err');
    }
  })();
})();
