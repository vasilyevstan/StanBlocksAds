# StanBlocksAds privacy policy

Effective January 2, 2027 · Version 1.6.0

StanBlocksAds filters ads, trackers and other unwanted page elements. It
does not require an account, run analytics, sell data, or send your browsing
history, page contents or personal filters to the developer.

## What the extension uses

- Chrome compares network requests with filtering rules on your device.
  The extension uses tab IDs, page URLs, domains and navigation events to
  apply site exceptions, keep previews on the selected page, show the
  current site's status in the shield's tooltip and, until each reloads, note
  the tabs that were open before the extension was installed or updated. It uses
  matched rule IDs to display network counts, not to build a browsing log.
- With site access, the extension notices which requests Chrome blocked in each
  tab (Chrome's `webRequest` error events) to show live counts and the servers
  they came from. It keeps only the server name, resource type, frame number,
  a count, the times of the blocks (to sort them into ads, trackers and
  other blocks), up to 50 blocked path entries per server and 1,000 per page
  (such as `/ads/banner.js`), a count for each path and the path each retained
  block time belongs to, in memory and session storage. Query strings,
  fragments and semicolon-delimited path parameters are omitted.
  The same path in another frame or request type counts again toward these limits.
  This is cleared when the tab navigates to a new page or closes, and when the
  browser session ends. It does not read request or page contents.
- The names of the companies behind blocked servers come from a copy of
  Ghostery's Tracker Database included in the extension. Looking a server up
  happens on your device; nothing is sent to Ghostery or anyone else.
  When Chrome has not shared matched rule categories, this data also supplies
  an explicitly labeled service-based overview. Unknown requests stay unclassified.
- **Check page risks** runs only when you choose **Run check**. It inspects
  up to 1,000 domain references and password-form settings on the current
  top-level page, retaining at most 200 domain names for the check. It does
  not read password or other field values, or collect page text, URL paths,
  query strings or fragments. Known-threat domain checks use the already
  downloaded HaGeZi threat list only when it is enabled. No page data is
  sent to a reputation service, and the check does not download a list.
  Results remain in the open panel's memory and are cleared on navigation or
  closing the panel. Chrome keeps any site-access permission you grant until
  you revoke it in Chrome; closing the panel does not revoke that permission.
  This is a limited check of listed domains and HTML
  password-form configuration, not a scan of every possible kind of harmful content.
- With **Remove tracking codes from opened links** on (Strict, or chosen under
  Fine-tune), Chrome removes common tracking parameters, such as `utm_source`
  and `fbclid`, from the address of a page you open before it loads. The
  extension does not see or store the removed values.
- With page access, cleanup examines page elements, attributes and visibility.
  When the panel is open, **Hidden on this page** reads which sections are
  hidden on the current page and a few words of their text, to list them;
  this is not stored. The picker uses the element you select, its CSS selector
  and, where applicable, an image or frame host and path. When you keep an
  item hidden, or show again a section your lists hide, up to 80 characters of
  its text are saved with the rule as its name in My rules, and deleted with
  the rule. The optional YouTube feature
  checks player state and available skip controls. This processing stays in
  your browser. The extension does not record screenshots or keystrokes.
- Chrome stores your preferences, paused or selected sites, when each timed
  pause ends, saved and
  disabled rules, list URLs, list metadata and downloaded filter
  data locally. Rules you enter can contain URLs or other sensitive text.
  Avoid putting secrets in filters or list URLs. There is no
  extension-operated account sync.

## When information leaves your device

The bundled filters work without an update service. When you turn on an extra list,
choose **Update now**, or turn on daily updates, the browser requests filter
data directly from the relevant publishers. Depending on your selections,
these include EasyList (easylist.to), Fanboy (secure.fanboy.co.nz),
Adblock Plus (easylist-downloads.adblockplus.org), GitHub's raw content
service (raw.githubusercontent.com for NoCoin), the HaGeZi maintainer's
official mirror hosted by DNSBunker.org (hagezi-mirror.dnsbunker.org for
the threat list), and any custom list host you specify.

Each host and its delivery providers can receive your IP address, request
time, the requested list URL including any query string, and standard
network headers. Downloads use HTTPS and omit credentials and referrers.
The extension does not append your browsing activity or private filters.
The providers control the handling and retention of their request logs.
Following a source or support link opens the destination in your browser
under that site's own privacy practices.

## Retention and control

You can edit or remove rules and site exceptions, turn off extra lists,
switch back to bundled lists and disable daily updates in Settings. Revoke
site access in Chrome's extension settings. Temporary network previews use
session storage and are cleared on completion, cancellation or session end.
Local settings persist across restarts. Removing the extension clears its
local extension data; files you saved separately remain on your device.

StanBlocksAds uses this information only for the filtering, customization,
page checks and status features described here, not for advertising or profiling.
Its use of information received from Chrome APIs follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

For privacy questions, use the
[project's issue tracker](https://github.com/vasilyevstan/StanBlocksAds/issues).
Issues are public. Do not post personal rules, browsing details or credentials.
