// Two protections that need one rule each instead of a list. Our own work (MIT).
import type { NetworkRule } from "./filters.js";

// Background reports (navigator.sendBeacon and <a ping>) sent to other companies' servers. A site's
// reports to itself still go, so saving a draft or signing out keeps working.
export const pingRule = (): NetworkRule => ({
  id: 0, priority: 1, action: { type: "block" },
  condition: { domainType: "thirdParty", resourceTypes: ["ping"] },
});

// Codes added to links so advertisers and email senders can tell who clicked. Only well-known codes
// that never change what a page shows.
export const trackingParams = [
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_name",
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid", "ttclid",
  "li_fat_id", "igshid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok",
];

// Pages opened from a link load without these codes. Chrome skips the redirect when none is present,
// and needs access to the site to apply it.
export const paramsRule = (): NetworkRule => ({
  id: 0, priority: 1,
  action: { type: "redirect", redirect: { transform: { queryTransform: { removeParams: trackingParams } } } },
  condition: { urlFilter: "?", resourceTypes: ["main_frame"], requestMethods: ["get"] },
});
