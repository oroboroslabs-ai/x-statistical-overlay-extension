/* X Stats Overlay - styles injected into the closed Shadow DOM host.
 * This file defines a single global string; it never touches page CSS. */
(function () {
  'use strict';
  var CSS = `
:host {
  all: initial;
  position: fixed !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
  display: block !important;
}

.xso-card {
  position: fixed;
  width: 390px;
  box-sizing: border-box;
  background: rgba(21, 25, 34, 0.88);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 14px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.35);
  color: #e7e9ea;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 12.5px;
  line-height: 1.45;
  pointer-events: auto !important;
  user-select: none;
  opacity: 0.94;
  transition: opacity 0.25s ease;
  overflow: hidden;
}
.xso-card:hover { opacity: 1; }
.xso-card.xso-dragging { opacity: 1; transition: none; }

/* Header / drag handle */
.xso-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 8px 12px;
  cursor: grab;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  touch-action: none;
}
.xso-head:active { cursor: grabbing; }
.xso-logo {
  width: 16px; height: 16px; flex: none;
  display: inline-flex; align-items: center; justify-content: center;
}
.xso-title {
  font-weight: 700; font-size: 12.5px; letter-spacing: 0.2px; flex: 1 1 auto;
}
.xso-limits { display: flex; gap: 4px; flex: none; }
.xso-limits button {
  appearance: none; border: 0; border-radius: 6px;
  background: rgba(255,255,255,0.08); color: #9ca3af;
  font: 700 11px/1 inherit; padding: 4px 7px; cursor: pointer;
}
.xso-limits button.on { background: #1d9bf0; color: #fff; }
.xso-api {
  appearance: none; border: 0; border-radius: 6px;
  background: rgba(255,255,255,0.08); color: #9ca3af;
  font: 700 10px/1 inherit; padding: 4px 7px; cursor: pointer;
  letter-spacing: 0.4px;
}
.xso-api:hover { color: #e7e9ea; background: rgba(255,255,255,0.12); }
.xso-api.on { background: #3949ab; color: #fff; }
.xso-startwrap { padding: 8px 12px 0; }
.xso-start {
  width: 100%; box-sizing: border-box;
  padding: 7px 9px; border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(0,0,0,0.28); color: #e7e9ea;
  font: 11.5px/1.3 inherit;
}
.xso-start::placeholder { color: #71767b; }
.xso-note { padding: 6px 12px 2px; color: #71767b; font-size: 11px; }
.xso-scroll { max-height: 440px; overflow-y: auto; }
.xso-scroll::-webkit-scrollbar { width: 6px; }
.xso-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 3px; }
.xso-table { width: 100%; border-collapse: collapse; }
.xso-table th {
  font-size: 9.5px; color: #71767b; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.4px;
  text-align: right; padding: 6px 7px 4px;
}
.xso-table th.t { text-align: left; }
.xso-table td {
  padding: 5px 7px; text-align: right;
  font-size: 12px; font-weight: 650;
  font-variant-numeric: tabular-nums;
  border-top: 1px solid rgba(255,255,255,0.05);
  white-space: nowrap;
}
.xso-table td.t {
  text-align: left; max-width: 148px;
  overflow: hidden; text-overflow: ellipsis;
  font-weight: 500; white-space: nowrap;
}
.xso-table a { color: #e7e9ea; text-decoration: none; }
.xso-table a:hover { color: #1d9bf0; }
.xso-table .v { color: #8b98a5; }
.xso-table .r { color: #00ba7c; }
.xso-table .l { color: #f91880; }
.xso-table .b { color: #1d9bf0; }
.xso-title small { color: #71767b; font-weight: 500; margin-left: 6px; }

.xso-btn {
  appearance: none;
  width: 24px; height: 24px;
  border: 0; border-radius: 7px;
  background: transparent;
  color: #9ca3af;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; padding: 0; flex: none;
}
.xso-btn:hover { background: rgba(255, 255, 255, 0.09); color: #e7e9ea; }
.xso-btn:active { background: rgba(255, 255, 255, 0.15); }
.xso-btn svg { width: 14px; height: 14px; fill: currentColor; }
.xso-spin svg { animation: xso-rot 0.9s linear infinite; }
@keyframes xso-rot { to { transform: rotate(360deg); } }

/* Stat rows */
.xso-rows { padding: 4px 0 2px; }
.xso-row {
  display: grid;
  grid-template-columns: 18px 76px 1fr auto auto;
  gap: 8px;
  align-items: center;
  padding: 6px 12px;
}
.xso-row:hover { background: rgba(255, 255, 255, 0.04); }
.xso-ico { width: 15px; height: 15px; display: inline-flex; }
.xso-ico svg { width: 15px; height: 15px; fill: currentColor; }
.xso-lab { color: #9ca3af; }
.xso-val {
  font-weight: 700; font-size: 14.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.xso-m-bookmarks .xso-ico, .xso-m-bookmarks .xso-val { color: #1d9bf0; }
.xso-m-likes .xso-ico, .xso-m-likes .xso-val { color: #f91880; }
.xso-m-reposts .xso-ico, .xso-m-reposts .xso-val { color: #00ba7c; }
.xso-m-views .xso-ico, .xso-m-views .xso-val { color: #8b98a5; }
.xso-delta {
  font-size: 10.5px; font-weight: 600;
  color: #71767b; text-align: right;
  font-variant-numeric: tabular-nums;
  min-width: 44px;
}
.xso-delta.up { color: #00ba7c; }
.xso-delta.down { color: #f4212e; }
.xso-spark { opacity: 0.9; }

/* Footer */
.xso-foot {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 12px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  color: #71767b; font-size: 10.5px;
}
.xso-foot .xso-grow { flex: 1; }
.xso-foot.err { color: #f4212e; }
.xso-warn { color: #ffce1f; }

/* Posts list */
.xso-posts { border-top: 1px solid rgba(255, 255, 255, 0.06); padding: 4px 0 6px; }
.xso-posts h4 {
  margin: 0; padding: 6px 12px 4px;
  font-size: 10.5px; font-weight: 700; letter-spacing: 0.6px;
  text-transform: uppercase; color: #71767b;
}
.xso-plist { max-height: 186px; overflow-y: auto; }
.xso-plist::-webkit-scrollbar { width: 6px; }
.xso-plist::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 3px; }
.xso-prow {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px; align-items: center;
  padding: 5px 12px;
}
.xso-prow:hover { background: rgba(255, 255, 255, 0.04); }
.xso-ptext { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #e7e9ea; }
.xso-ptext a { color: inherit; text-decoration: none; }
.xso-ptext a:hover { color: #1d9bf0; }
.xso-pmets { display: flex; gap: 9px; color: #71767b; font-size: 11px; white-space: nowrap; }
.xso-pmet { display: inline-flex; align-items: center; gap: 3px; font-variant-numeric: tabular-nums; }
.xso-pmet svg { width: 11px; height: 11px; fill: currentColor; opacity: 0.85; }

/* Chip (minimized) mode */
.xso-chip {
  position: fixed;
  display: flex; align-items: center; gap: 10px;
  padding: 6px 13px;
  background: rgba(21, 25, 34, 0.85);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.4);
  color: #e7e9ea;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 12px; font-weight: 700;
  pointer-events: auto !important;
  cursor: grab;
  font-variant-numeric: tabular-nums;
  user-select: none;
  touch-action: none;
  opacity: 0.9;
}
.xso-chip:hover { opacity: 1; }
.xso-chip .xso-cm { display: inline-flex; align-items: center; gap: 4px; }
.xso-chip svg { width: 12px; height: 12px; fill: currentColor; }
.xso-cm-book { color: #1d9bf0; }
.xso-cm-like { color: #f91880; }
.xso-cm-rt { color: #00ba7c; }
.xso-cm-view { color: #8b98a5; }
.xso-chip .xso-expand {
  margin-left: 4px; width: 18px; height: 18px; border: 0; border-radius: 50%;
  background: rgba(255,255,255,0.08); color: #e7e9ea; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; font-size: 12px; line-height: 1;
}

/* Setup / empty states */
.xso-setup { padding: 14px 16px 16px; }
.xso-setup p { margin: 0 0 10px; color: #c7c9cb; }
.xso-setup button {
  appearance: none; border: 0; border-radius: 8px;
  background: #1d9bf0; color: #fff; font-weight: 700; font-size: 12px;
  padding: 7px 14px; cursor: pointer; width: 100%;
}
.xso-setup button:hover { background: #1a8cd8; }

.xso-hidden { display: none !important; }

/* Compact crawl dock — controls only; stats live on the video layer */
.xso-card.xso-dock { width: 340px; }
.xso-card.xso-dock .xso-head { border-bottom: 0; }

/* Per-video overlay layer (sits on the player, not in a side table) */
#xso-layers { pointer-events: none; }
.xso-layer {
  position: fixed;
  pointer-events: none !important;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
  border-radius: 14px;
  box-sizing: border-box;
}
.xso-film {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  align-items: center;
  padding: 36px 14px 12px;
  background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(4,8,14,0.82) 72%);
  color: #f4f7fb;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  font-weight: 750;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  pointer-events: none !important;
  text-shadow: 0 1px 8px rgba(0,0,0,0.55);
}
.xso-film .m {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.xso-film .m svg { width: 14px; height: 14px; fill: currentColor; filter: drop-shadow(0 1px 2px rgba(0,0,0,0.6)); }
.xso-film .v { color: #d7dee6; }
.xso-film .r { color: #5ee9b5; }
.xso-film .l { color: #ff7ab6; }
.xso-film .b { color: #6ec8ff; }
.xso-film .miss { opacity: 0.45; font-weight: 600; }
.xso-layer.xso-cardish .xso-film {
  padding: 8px 12px;
  background: rgba(8,12,18,0.72);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  border-radius: 0 0 12px 12px;
}
`;
  var g = typeof globalThis !== 'undefined' ? globalThis : window;
  g.XSO_CSS = CSS;
  try { window.XSO_CSS = CSS; } catch (e) { /* page window may be locked */ }
})();
