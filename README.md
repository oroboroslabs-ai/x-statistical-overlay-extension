# X — Statistical Overlay Extension

A non-intrusive floating statistics HUD for **X (Twitter)** — bookmarks, likes, and reposts at a glance, rendered as an overlay directly on the page.

**Read-only by design:** the extension never modifies the page, never writes on your behalf, and only observes what you are already authorized to see.

![Full demo](demo-full.png)

## Features

- 📊 Floating stats HUD: bookmarks, likes, reposts — surfaced inline on `x.com`
- 🟢 **Incremental probe mode** (default): limits per-item API cost
- 🎨 Color-coded icon chips with hover detail
- ⚙️ Options page for layout and probe configuration
- 🔒 MV3 (Chrome/Edge) + Firefox build included (`x-stats-overlay.zip`)

## Screenshots

| Overlay card | Inline chip |
|---|---|
| ![Card](demo-card.png) | ![Chip](demo-chip.png) |

## Options

![Options page](options-page.png)

## Install (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`)
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select this folder
4. Click the extension icon → **click for setup** → connect your X account
   (read-only OAuth PKCE token, stored locally). The overlay appears on `x.com`.

A ready Firefox archive is included: `x-stats-overlay.zip`.

## Privacy & security

- API calls go to `api.x.com` with **your** token, stored on your machine only
- No telemetry, no external services beyond X itself
- **Integrity**: every file's SHA-256 is in [`SHA256SUMS.txt`](SHA256SUMS.txt)
- **Scanned**: Microsoft Defender full scan of this tree and archive — no threats found (2026-12-25)

## Files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 manifest (Chrome/Edge/Firefox) |
| `background.js` | service worker — auth + probe scheduling |
| `content.js` + `overlay-styles.js` | the overlay renderer |
| `options.html/js` | settings UI |
| `demo-*.png` | screenshots |
| `x-stats-overlay.zip` | Firefox-ready archive |
| `SHA256SUMS.txt` | integrity manifest |

## License

MIT
