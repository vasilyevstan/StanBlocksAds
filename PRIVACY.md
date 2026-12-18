# StanBlocksAds privacy policy

Effective December 18, 2026 · Version 1.4.1

StanBlocksAds filters ads, trackers and other unwanted page elements. It
does not require an account, run analytics, sell data, or send your browsing
history, page contents or personal filters to the developer.

## What the extension uses

- Chrome compares network requests with filtering rules on your device.
  The extension uses tab IDs, page URLs, domains and navigation events to
  apply site exceptions, keep previews on the selected page and show the
  current site's status in the shield's tooltip. It uses
  matched rule IDs to display network counts, not to build a browsing log.
- With site access, the extension notices which requests Chrome blocked in each
  tab (Chrome's `webRequest` error events) to show live counts and the servers
  they came from. It keeps only the server name, resource type, frame number,
  a count and the times of the blocks (to sort them into ads, trackers and
  other blocks), in memory and session storage. This is cleared when the tab
  navigates to a new page or closes, and when the browser session ends. It does
  not keep full addresses or query strings, read request or page contents, or
  change requests.
- With page access, cleanup examines page elements, attributes and visibility.
  The picker uses the element you select, its CSS selector and, where
  applicable, an image or frame host and path. The optional YouTube feature
  checks player state and available skip controls. This processing stays in
  your browser. The extension does not record screenshots or keystrokes.
- Chrome stores your preferences, paused or selected sites, saved and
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
service (raw.githubusercontent.com for HaGeZi and NoCoin), and any custom
list host you specify.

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

StanBlocksAds uses this information only for the filtering, customization
and status features described here, not for advertising or profiling.
Its use of information received from Chrome APIs follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

For privacy questions, use the
[project's issue tracker](https://github.com/vasilyevstan/StanBlocksAds/issues).
Issues are public. Do not post personal rules, browsing details or credentials.
