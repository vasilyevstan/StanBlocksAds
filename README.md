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
extension. The build needs an internet connection. `npm run package` creates
`StanBlocksAds-1.0.0.zip` from the last public-list build. Extract it before
loading on a second permitted computer. Keep the previous directory for
rollback: replace the files in place and reload. Device settings stay local.

## Features

- Conservative starts with ads only. Balanced adds trackers and page cleanup;
  Strict adds cookie filtering and YouTube cleanup. Adjust individual switches
  in Settings. Pause or resume the current site from the toolbar panel.
- Block supported EasyList and EasyPrivacy network rules with Chrome's native
  `declarativeNetRequest`.
- Hide supported EasyList and cookie-list cosmetic selectors where access was
  granted. Cookie banners are hidden; buttons are never clicked.
- Open the side panel, select an element, inspect its selector and match count,
  and preview it before saving. A network test is separate, explicit, scoped
  to the current tab, request host, optional path prefix and resource type,
  and reloads that tab. Network previews require Chrome 145 or later.
  Saving removes the tab restriction, retaining the top-level site and its
  subdomains (`$top=example.org,image`). A finished test is not proof of a match.
  Cancel clears the draft. Undoing a cosmetic
  change is immediate; restoring blocked page resources may require a reload.
- Paste plain-text rules in Options, check them, then save. Use explicit sites
  for cosmetic imports (`news.example##.paid-card`). Remove a line or prefix
  it with `!` to disable it. Unsupported filters are reported by line.
  Custom rules, permissions and exceptions
  stay on the device and are never included in the repository or release zip.
- The toolbar badge uses Chrome's built-in network request action count; it
  does not count cosmetic hiding.

Some sites or browser-managed pages cannot be inspected by extensions. Network
preview intentionally does not block the main-frame page. YouTube changes
frequently; filtering there is best-effort, and stream-inserted ads may remain.

## Filter lists and licenses

`npm run build` fetches EasyList, EasyPrivacy and EasyList Cookie List from
their publishers, verifies the list format, hashes each source, translates the
supported subset and writes a report to `dist/report.json`. Equivalent
hostname conditions share Chrome rules. Lists use the guaranteed 30,000-rule
allocation; over-budget builds fail rather than discarding the tail. The
converter only accepts simple anchored HTTP(S) regexes. Unsupported syntax
is counted, including exceptions that cannot be represented exactly. A failed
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

CI first builds synthetic lists with `npm run build -- --fixtures`, then
rebuilds and tests current lists. The browser suite checks an unchanged
install without site access and a disposable copy with test-only permissions.

`npm run benchmark` needs OpenSSL. It maps all hosts to loopback and serves
fixed scripts over local HTTPS. For each preset it alternates 20 paired
loads after warm-up on six pages. It reports navigation median/p95,
renderer task time, JS heap estimates, resource attempts and transferred
bytes. Only baseline-loaded requests that fail with `ERR_BLOCKED_BY_CLIENT`
count as blocked. Slot visibility, protected content and critical journeys
are separate. Three held-out cases are reported apart from the five labeled
regression pages. This is **not** a representative internet-wide score.

In the first indexed build on Chromium 160, Balanced and Strict each blocked
5/5 labeled ads and 5/5 trackers plus 3/3 of each held-out category. They hid
5/5 regression slots but only 1/3 held-out slots. No protected requests were
blocked in those nine cases. Clean-page median overhead exceeded 5% on all
presets. The 95% visible-cleanup and 5% performance goals are **not met**.
These are development measurements, not release certification.
`dist/report.json` records per-list source hashes, converted and skipped
counts, and remaining rule capacity.

## Privacy

No analytics or network service is operated by this project. The build downloads
only the publicly named filter lists. Personal filters and site exceptions are
stored in Chrome's local extension storage and are not synchronized or
packaged. Page access is optional and is requested explicitly by the user.
