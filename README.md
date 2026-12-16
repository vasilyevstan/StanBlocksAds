# StanBlocksAds

A local-first Manifest V3 ad and tracker blocker for personal desktop Chrome
installations where extensions are permitted. It is not published to the
Chrome Web Store and does not use telemetry, remote code, or account sync.

> **Managed Chrome:** A new extension name, local install, or custom build does
> not bypass organization policy. Use it at work only with IT authorization.
> This project does not modify or disguise Chrome management settings.

## Install

1. Install Node.js 24 or later.
2. Clone this repository and run `npm ci`.
3. Build from the current public filter lists with `npm run build`.
4. Open `chrome://extensions`, enable **Developer mode**, choose **Load
   unpacked**, and select this repository's `dist/` folder.
5. In setup, choose a preset and review each feature. Network filtering does
   not require broad page access. Cosmetic cleanup asks for optional access to
   HTTP/HTTPS sites; decline it to keep network blocking without page cleanup.

Use the extension only on devices and browsers where its installation is
permitted. To update, run `npm run build` again and press **Reload** on the
extension. Build offline from current sources only after a successful list
fetch; list data itself is cached under the ignored `lists/cache/` directory.

## Features

- Select Conservative, Balanced, or Strict protection, then customize each
  list and feature separately.
- Block supported EasyList and EasyPrivacy network rules with Chrome's native
  `declarativeNetRequest`.
- Hide supported EasyList and cookie-list cosmetic selectors where access was
  granted. Cookie banners are hidden; buttons are never clicked.
- Open the side panel, select an element, inspect its selector and match count,
  and preview it before saving. A network test is separate, explicit, scoped
  to the current tab and request host, and reloads that tab. Undoing a cosmetic
  change is immediate; restoring blocked page resources may require a reload.
- Import plain-text rules in Options. Unsupported filters are reported by line
  and are not partially broadened. Custom rules, permissions and exceptions
  stay on the device and are never included in the repository or release zip.
- The toolbar badge uses Chrome's built-in network request action count; it
  does not count cosmetic hiding.

Some sites or browser-managed pages cannot be inspected by extensions. Network
preview intentionally does not block the main-frame page. YouTube changes
frequently; filtering there is best-effort, and stream-inserted ads may remain.

## Filter lists and licenses

`npm run build` fetches EasyList, EasyPrivacy and EasyList Cookie List from
their publishers, verifies the list format, hashes each source, translates the
supported subset and writes a report to `dist/report.json`. Unsupported
features and rules over the guaranteed 30,000-rule budget are counted and
reported; they are not silently represented as successfully blocked. A failed
download, invalid generated rule, or empty network ruleset prevents a new
package from replacing the last working build.

Original code is MIT. EasyList-derived data has separate dual-licensing terms;
the Fanboy cookie list has its own CC BY 3.0 terms. `CREDITS` ships with the
extension. Read the upstream terms linked there before redistributing derived
filter data. An MIT code license does not relicense that data.

## Development

```sh
npm ci
npm run check
npm run build
npx playwright install chromium
npm run e2e
npm run benchmark
```

Tests use local fixtures and synthetic cases. The benchmark command is a local
fixture timing smoke test, **not** evidence that the planned 95% block-rate,
false-positive, or real-world performance release targets have been met.
`dist/report.json` records per-list source hashes, converted and skipped
counts, and remaining rule capacity.

## Privacy

No analytics or network service is operated by this project. The build downloads
only the publicly named filter lists. Personal filters and site exceptions are
stored in Chrome's local extension storage and are not synchronized or
packaged. Page access is optional and is requested explicitly by the user.
