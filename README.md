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
`StanBlocksAds-1.6.0.zip` from the last public-list build. Extract it before
loading on a second permitted computer. Keep the previous directory for
rollback: replace the files in place and reload. Device settings stay local.
The footer of the side panel and Settings shows the installed version and when
that copy was built (local time), so you can tell which copy is running.

## Features

- Settings opens in **Simple**: the protection level, **Also hide** (Google AI
  overviews; sign-up and notification pop-ups), toolbar options and My rules in
  plain words. **Advanced** (top right, remembered) adds **Fine-tune
  protection**, developer tools, the rule editor, list sources and more kinds
  of rule. When an Advanced-only setting is on, Simple says so and offers
  **Change in Advanced**. Other open Settings windows follow a switch at once.
  Simple and Advanced change only what Settings shows, never what is blocked.
- Conservative starts with ads only. Balanced adds trackers, hiding empty ad
  spaces and blocking background reports to other companies; Strict adds
  cookie banners, YouTube ads and removing tracking codes from opened links.
  The **Fine-tune protection** switches are: Block ads; Block trackers; Hide
  empty ad spaces; Hide cookie banners; Hide and skip YouTube ads; Block
  background reports to other companies (third-party `ping` requests, such as
  `navigator.sendBeacon` and link pings); Remove tracking codes from opened
  links (24 common parameters such as `utm_source`, `fbclid` and `gclid`,
  removed from the address of a page you open; other parameters stay).
  Switching levels resets only these switches. Extra lists, the **Also hide**
  options, exceptions and local filters are separate. Hiding and removing
  tracking codes need page access.
  **Sign-up and notification pop-ups** uses the bundled Fanboy's Notifications
  list (network and hiding rules), loaded only while the option is on.
  Turn blocking off or on for the current site with the switch at the top of
  the panel, or right-click the page or the shield and choose **Pause on this
  site** / **Resume on this site**. A pause covers the site and its subdomains;
  when a parent domain's pause applies, the panel names it before resuming.
  **Pause 1 hour** beside the switch turns blocking back on by itself; the
  switch then reads "Paused on this site until HH:MM". Open pages keep their
  state until reloaded. Under the switch, **Hide sections from filter lists**
  turns list hiding off for the site while its requests stay blocked: it adds
  `@@||site^$elemhide` to My rules and reloads the tab. Your own hides still apply.
  **My rules → Sites where blocking is off** lists every paused site with a
  **Turn blocking back on** button (timed pauses read "Turned off until
  HH:MM"), and sites with hiding off with **Turn hiding back on**.
- Block supported EasyList and EasyPrivacy network rules with Chrome's native
  `declarativeNetRequest`.
- Hide supported EasyList and cookie-list cosmetic selectors where access was
  granted. Cookie banners are hidden; buttons are never clicked.
- Right-click a web page and open the **StanBlocksAds** menu: **Block this ad…**
  starts the picker on the clicked item, **Allow something blocked here…** lists
  the servers blocked on this page (the right-clicked frame's first) with an
  **Allow** button each, and **Pause on this site** turns blocking off here.
  Right-click the shield for **Pick an ad on this page** and the same pause.
  Check the menu switch under **Protection**, save, then reload open pages.
  The page menu is not for extension options or Chrome internal pages. On permitted pages
  with cleanup enabled, the editor starts with the clicked element. If the
  target is unavailable, pick it on the page instead. Ads inside frames, such as
  sticky subscription bars, can be picked too: the picker selects the whole frame
  and does not click it. Inspect its selector and match count,
  and preview it before saving. Hiding only covers an ad; **Block where an ad
  comes from** stops the download. Enter the ad server (picking an image or
  frame fills it in), what to block and an optional address prefix; the panel
  states the result in one sentence, such as "Blocks images from ads.example
  on news.example." **Try it** blocks it in this tab for one reload. Then
  **Keep blocking on news.example** saves it for every tab on that site and its
  subdomains (`$top=news.example,image`), or **Discard** drops it. A finished
  try is not proof of a match. This needs Chrome 145 or later. Undoing a cosmetic
  change is immediate; restoring blocked page resources may require a reload.
- **My rules** lists your changes in plain words: sites where blocking is off,
  allowed servers, servers blocked by you (both with the company that runs
  them), hidden sections (named by the text you picked, or by words from
  the selector) and sections shown again (named by the words the panel showed).
  A row's button applies at once; the
  row then reads what changed, with **Undo**. **Add a rule** blocks a server
  everywhere, allows a server on one site or turns blocking off for a site.
  Type a domain or paste a full link; the form says what the rule will do and
  refuses duplicates, including servers your lists already block. Advanced
  adds hiding a section, allowing one exact page and blocking addresses that
  start with a prefix. With six or more rules, **Find a rule** filters every
  list by its name and rule text.
- In Advanced, the **Rule editor** takes Adblock Plus syntax: paste rules or add
  a file, **Check rules**, then **Save rules** (Undo restores the previous
  rules). **Edit as text** on a row selects its line. Use explicit sites
  for cosmetic imports (`news.example##.paid-card`); a site also covers its
  subdomains, such as `www.news.example`. Native `:has()` is accepted for named
  sites. An open Settings page shows rules saved from the panel at once; if you
  have unsaved edits there, the other change is merged into them and named.
  Remove a line or prefix it with `!` to disable it, or move lines into the
  disabled rules.
  To filter only selected sites, enter domains under **Block only on selected
  sites**. This includes subdomains. An empty list restores global filtering.
  `@@||site^$generichide` turns off the lists' generic hiding on a site, and
  `$elemhide` all list hiding (also `@@$elemhide,domain=a|b`); requests stay
  blocked and your own hides stay.
  Unsupported filters are reported by line.
  Custom rules, permissions and exceptions
  stay on the device and are never included in the repository or release zip.
- The blue shield shows Chrome's native per-tab action count. Click it for the
  page controls. The open panel follows the tab to each new site. With site
  access, the panel and the shield's tooltip count blocked requests live for
  the current page, also after navigating. The count is split by list (ads,
  trackers, potential threats, other) once Chrome shares its matched rules,
  after a click on the shield. Open a type to see the servers it blocked
  (eight at first, then **Show all**). Each row names the service or company,
  from Ghostery's Tracker Database, and what was blocked, such as "Ad image ·
  securepubads.g.doubleclick.net", with a count and **Allow** (adds
  `@@||server^$top=site` to My rules, reloads, Undo available). Open a row for
  each recorded request path with its resource type and blocked count.
  **About this server** holds company background and its privacy link.
  Up to 50 path entries per server
  and 1,000 per page are retained; the same path in another frame or request
  type counts again toward these limits. Query strings, fragments and
  semicolon-delimited path parameters are omitted; any
  requests without recorded path details are explicitly counted. Counts are
  requests, not distinct trackers or companies: nine requests to one LinkedIn
  server appear as one server with nine blocks, with endpoint counts underneath.
  Servers missing from the database say
  why your lists block them. Each
  blocked request is sorted by pairing the time Chrome matched a rule with
  the time the request was blocked; requests blocked after Chrome's last
  report wait under **Not sorted yet**, so the types always add up to the
  total. The panel re-reads twice while a page loads; after that a click on
  the shield sorts new blocks, because Chrome allows about 20 of these reads
  per 10 minutes. A read made during the click on the shield (or on a
  StanBlocksAds menu item) is never limited, so a click always counts the page;
  when an automatic read is refused, the panel keeps the page's last counts.
  When Chrome has not shared matched rules, the overview remains visible
  using clearly labeled service-based categories from the local tracker
  database. Unknown or omitted requests remain **Unclassified**, and all
  categories still add up to the exact total. Counts and company explanations
  are under optional disclosures; picker and manual blocking are in **Page tools**. Without
  access to all websites (access to single sites only shows some of the
  blocks), Chrome shares only counts, after a click on the shield, and
  **Enable request details** asks Chrome for access and reloads the page.
  **Check page risks → Run check** performs an on-demand local check of
  referenced domains and insecure password-form settings. Known-threat domain
  checks use the HaGeZi list already enabled in **Extra filters**; otherwise
  the result explicitly says that domains were not checked. The check never
  reads field values or uploads page content, and does not run continuously.
  It uses the access Chrome gives with the click on the shield. When Chrome
  needs more, the button reads **Allow and check** and asks first; that
  access stays granted until you revoke it in Chrome's extension settings.
  Pages that were already open when StanBlocksAds was installed or updated have
  no counts or hidden list: the panel says **Reload to count this page**. On an
  update Chrome turns the bundled lists back to their defaults (ads and
  trackers on) until the new version applies your own choice a moment later.
  Counts exclude allows and hidden elements and count repeated requests, not
  unique domains. No feedback permission is used.
  **Hidden on this page** lists the sections hidden here, yours first. **Peek**
  shows one outlined for a moment. **Show again** keeps it visible on this
  site without a reload, and **Hide again** undoes that. Showing a list's hide
  again adds a `site#@#selector` rule to My rules, named by the section's
  words; showing your own hide removes it. While picking, **Stop picking** ends
  it; with a selection open, **Cancel selection** clears it.
  The optional HaGeZi TIF Mini list flags requests to listed domains. It
  downloads from the maintainer's official mirror, hagezi-mirror.dnsbunker.org
  (hosted by DNSBunker.org), because his GitHub account is suspended. If you
  had the list on before 1.5.6, choose **Update now** once to allow that host.
  Until it is turned on in Extra filters, the panel shows potential threats as
  **Not checked**. A hit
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
**Update now** refreshes enabled core lists and downloaded lists, each on its
own: a list that fails to download keeps its saved copy and Settings names it
("Not updated: …"), while the others still update. Daily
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
30,000 dynamic-rule capacity with personal rules; **Sources and rule counts**
shows how much of it, and of the 1,000 pattern rules, is in use. Failed downloads or
over-budget changes keep the last working configuration.

`npm run build` fetches EasyList, EasyPrivacy, EasyList Cookie List and
Fanboy's Notifications from their publishers, verifies the list format, hashes
each source, translates the supported subset and writes a report to
`dist/report.json`. It also fetches Ghostery's Tracker Database and keeps only
the names, categories, countries and links the panel shows, in
`data/entities.json`. Equivalent
hostname conditions share Chrome rules. Lists use the guaranteed 30,000-rule
allocation; over-budget builds fail rather than discarding the tail. The
converter only accepts simple anchored HTTP(S) regexes. Unsupported syntax
is counted, including exceptions that cannot be represented exactly. A failed
download, invalid generated rule, or empty network ruleset prevents a new
package from replacing the last working build.

Original code is MIT. EasyList-derived data has separate dual-licensing terms;
the Fanboy cookie and notifications lists have their own CC BY 3.0 terms. The
company data in `data/entities.json` is adapted from Ghostery's Tracker
Database under CC BY-NC-SA 4.0 (non-commercial). `CREDITS` ships with the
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
isolated test browser's local debugging pipe, and counting by a click with
Chrome's read limit used up), access to a single site (partial live logs never
replace the click's counts), an in-place update with a page open (your lists
restored, **Reload to count this page**), the real side panel with release
permissions plus granted site access (live counts across navigation, a worker
restart and a new tab, server details, Allow and Undo, the site switch, and
hidden sections), and a disposable editor harness with test-only permissions
(Simple and Advanced, My rules, tracking codes, pings and notification pop-ups,
each with a negative control).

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

Version 1.4.1 measured where that overhead comes from, with fresh browsers taking
turns on one local page (30 loads each). The page loads in 6.1 ms without
extensions and in 10.4 ms with a bare extension that holds only the same ad
network rules, with no worker and no page script. Most of the cost is therefore
Chrome's own for rule-based blocking. StanBlocksAds adds 0.4 ms (Conservative),
0.8 ms (Balanced) or 1.1 ms (Strict) on top, and 0.27 MB per tab for its page
script.

On eight real news and video sites at Strict with access to all sites, pages
loaded faster and used less browser CPU with StanBlocksAds than without. Blocked
ads cost more than filtering does. Version 1.4.1 also stores each page-hiding
rule once per site, instead of repeating the rule's whole site list on every
site. The rules file shrank from 34.6 MB to 7.6 MB, and the background worker's
memory went from 64.4 MB to 14.1 MB. Chrome stops an idle worker after about
30 seconds. Restarting it now costs about 25 ms of CPU instead of 65 ms.

Version 1.5.0 keeps the extra data off the pages you visit. Company names (824 KB)
are read only by the panel and Settings. The Notifications hiding index (185 KB)
loads only while **Sign-up and notification pop-ups** is on. Downloaded lists
without hiding rules, such as the 2.5 MB threats list, are no longer read for
page hiding each time the worker starts.

Version 1.6.0 measured how long a hidden ad can show before it is hidden, on
local pages with the public lists (30 loads each, sampled every frame, so
16.7 ms steps). Ads in the page, added when it finishes parsing or added later
show for a median of one to four frames (17–67 ms; p95 at most 83 ms), with the
worker running or just started. A page held up by a one-second script shows
its ad for about a second (median 1,017 ms), because the page script starts
once parsing finishes. Starting it earlier cut that to 17–50 ms but needs its
own design and cost check, so 1.6.0 keeps the timing. On a page with no ads the
page script adds 3.4 ms of main-thread time (median) and one message.
How often real pages are held up like this was not measured.

These are development measurements, not release certification.
`dist/report.json` records per-list source hashes, converted and skipped
counts, and remaining rule capacity.

## Privacy

No analytics or network service is operated by this project. The build downloads
only the publicly named filter lists and Ghostery's Tracker Database. Personal filters and site exceptions are
stored in Chrome's local extension storage and are not synchronized or
packaged. Page access is optional and is requested explicitly by the user.
