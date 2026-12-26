# X Stats Overlay

View counts on the X home timeline and on profiles, without opening each post.

X took view counts off the timeline. The counts are still in the page. This extension puts them back on the action row, in the same gray as the other controls.

For large accounts, missing views is not a problem. It is still nice to see when people view your page, so you know if anyone is watching without opening the post.

![Views on the timeline](ads/views-on-timeline.png)

![See if anyone is watching](ads/see-if-anyone-is-watching.png)

[Watch the timeline before and after](ads/live-views.mp4)

The video opens on the timeline without views, then the line above, then the same kind of page with views on the posts.

## Install

**Firefox.** Install `x-stats-overlay.zip` (manifest at the archive root), or load this folder as a temporary add-on from `about:debugging`. Version 1.4.13.

**Chrome / Edge.** Open `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose Load unpacked, and select this folder.

On the options page, allow the extension on x.com, then reload the x.com tab. Views sit on the action row. A faint mark holds the place until the count arrives.

The extension does not post, like, or repost. Official API keys are only a backup for view counts on your own posts. Saved keys stay on this device. There is no telemetry.

Every shipped file's SHA-256 is in [`SHA256SUMS.txt`](SHA256SUMS.txt).

## Files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 manifest, version 1.4.13 |
| `page-hook.js` | Reads timeline data in the page |
| `content.js` | Paints the view count on each post |
| `overlay-styles.js` | Stats panel styles |
| `background.js` | Optional sign-in for your own posts |
| `options.html` / `options.js` | Setup |
| `x-stats-overlay.zip` | Packed extension |
| `ads/` | Stills and the live demo |

## License

MIT
