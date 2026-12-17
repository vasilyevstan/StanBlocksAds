# StanBlocksAds

A local-first Manifest V3 ad and tracker blocker for personal desktop Chrome
installations where extensions are permitted. It is distributed as an
unlisted Chrome Web Store item for personal and family use, and can also be
loaded unpacked. It does not use telemetry, remote code, or account sync.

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
`StanBlocksAds-1.2.1.zip` from the last public-list build. Extract it before
loading on a second permitted computer. Keep the previous directory for
rollback: replace the files in place and reload. Device settings stay local.

## Features

- Conservative starts with ads only. Balanced adds trackers and page cleanup;
  Strict adds cookie filtering and YouTube cleanup. Adjust individual switches
  in Settings. Switching levels resets only the five core switches. Extra
  lists, optional distraction and AI cleanup, exceptions and local filters
  are separate. Automatic hiding requires **Page cleanup** under **Fine-tune
  protection** and page access.
  Pause or resume the current site from the toolbar panel.
- Block supported EasyList and EasyPrivacy network rules with Chrome's native
  `declarativeNetRequest`.
- Hide supported EasyList and cookie-list cosmetic selectors where access was
  granted. Cookie banners are hidden; buttons are never clicked.
- Right-click a visible ad on a web page and choose **Block this ad with
  StanBlocksAds**, or right-click the shield and choose **Pick an ad on this page**.
  Check the menu switch under **Protection**, save, then reload open pages.
  The page menu is not for extension options or Chrome internal pages. On permitted pages
  with cleanup enabled, the editor starts with the clicked element. If the
  target is unavailable, pick it on the page instead. Ads inside frames, such as
  sticky subscription bars, can be picked too: the picker selects the whole frame
  and does not click it. Inspect its selector and match count,
  and preview it before saving. A network test is separate, explicit, scoped
  to the current tab, request host, optional path prefix and resource type,
  and reloads that tab. Network previews require Chrome 145 or later.
  Saving removes the tab restriction, retaining the top-level site and its
  subdomains (`$top=example.org,image`). A finished test is not proof of a match.
  Cancel clears the draft. Undoing a cosmetic
  change is immediate; restoring blocked page resources may require a reload.
- Under **My rules → Edit or import rules**, paste or append a plain-text file, check it, then save.
  Guided rules can block a URL prefix, hide a section or allow a page or site.
  Use explicit sites
  for cosmetic imports (`news.example##.paid-card`). Remove a line or prefix
  it with `!` to disable it, or move lines into the disabled editor.
  To filter only selected sites, enter domains under **Block only on selected
  domains**. This includes subdomains. An empty list restores global filtering.
  Unsupported filters are reported by line.
  Custom rules, permissions and exceptions
  stay on the device and are never included in the repository or release zip.
- The blue shield shows Chrome's native per-tab action count. Hover for a
  site-specific tip, or to see why filtering is paused. Click the shield for
  a snapshot of network blocks by list (ads, trackers, potential threats,
  other). Page reloads and **Refresh** update the breakdown and tooltip. It excludes allows
  and hidden elements. It counts repeated requests, not unique domains.
  Chrome may withhold match data without an active toolbar grant or after
  frequent reads. No extra feedback permission is required in the release.
  The optional HaGeZi TIF Mini list flags requests to listed domains. A hit
  is not proof of an infection, and no hits does not establish that a site
  is safe. This does not scan files or block top-level navigation.
- **Protection** manages right-click, count displays and developer tools.
  Statistics and the right-click menu default to on. Existing choices are preserved.

Some sites or browser-managed pages cannot be inspected by extensions. Network
preview intentionally does not block the main-frame page. YouTube changes
frequently; filtering there is best-effort, and stream-inserted ads may remain.

## Filter lists and licenses

The included lists need no payment, account or extra download. **Extra filters**
offers optional free lists. **Turn on** downloads and applies a list immediately.
**Update now** refreshes enabled core lists and downloaded lists. Daily
refresh is opt-in. Unpacked installs still update manually. Use
**Use bundled** to revert a core list or **Turn off** to remove an
extra. Optional data comes directly from the selected publisher, not from
the zip. Like any direct download, this exposes your IP to that publisher.
Choose trusted direct HTTPS links only. Requests omit credentials and
reject redirects. Custom lists must be UTF-8 plain text, at most 24 MiB.
No remote scripts or procedural filters run.

StanBlocksAds is an independent implementation, not affiliated with AdBlock or
Adblock Plus. Shared filter syntax and publisher names identify compatible data.
The two Acceptable Ads variants are mutually exclusive and off by default.
They import supported request and cosmetic exceptions, not whole-page
allowances. The privacy variant is the publisher's selection, not a
guarantee against tracking. Public lists are partial translations; skipped
entries are reported. Core replacements and extra lists share Chrome's
30,000 dynamic-rule capacity with personal rules. Failed downloads or
over-budget changes keep the last working configuration.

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
install without site access (including a real Chrome toolbar invocation over the
isolated test browser's local debugging pipe) and a disposable editor harness
with test-only permissions.

`npm run benchmark` needs OpenSSL. It maps all hosts to loopback and serves
fixed scripts over local HTTPS. For each preset it alternates 20 paired
loads after warm-up on six pages. It reports navigation median/p95,
renderer task time, JS heap estimates, resource attempts and transferred
bytes. Only baseline-loaded requests that fail with `ERR_BLOCKED_BY_CLIENT`
count as blocked. Slot visibility, protected content and critical journeys
are separate. Three held-out cases are reported apart from the five labeled
regression pages. The three originally held-out cases are now known regression
cases, not independent evidence. This is **not** a representative internet-wide score.

In the first indexed build on Chromium 160, Balanced and Strict each blocked
5/5 labeled ads and 5/5 trackers plus 3/3 of each held-out category. They hid
5/5 regression slots but only 1/3 held-out slots. No protected requests were
blocked in those nine cases. Clean-page median overhead exceeded 5% on all
presets. Version 1.2.0 also hides the two missed ad asides, without matching
similarly named articles or policy sections. This does not establish 95% coverage
on unseen pages. The 5% clean-page performance goal is still **not met**.
These are development measurements, not release certification.
`dist/report.json` records per-list source hashes, converted and skipped
counts, and remaining rule capacity.

## Privacy

No analytics or network service is operated by this project. The build downloads
only the publicly named filter lists. Personal filters and site exceptions are
stored in Chrome's local extension storage and are not synchronized or
packaged. Page access is optional and is requested explicitly by the user.
