const abp = "https://easylist-downloads.adblockplus.org/";
const fanboy = "https://secure.fanboy.co.nz/";

export const sources: Record<string, [string, string]> = {
  ads: ["EasyList", "https://easylist.to/easylist/easylist.txt"],
  trackers: ["EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  cookies: ["EasyList Cookie List", `${fanboy}fanboy-cookiemonster.txt`],
  threats: ["Potential threats · HaGeZi TIF Mini", "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/tif.mini.txt"],
  acceptable: ["Acceptable Ads", `${abp}exceptionrules.txt`],
  privacy: ["Acceptable Ads without third-party tracking", `${abp}exceptionrules-privacy-friendly.txt`],
  circumvention: ["Anti-Circumvention", `${abp}abp-filters-anti-cv.txt`],
  warnings: ["Adblock Warning Removal", `${abp}antiadblockfilters.txt`],
  social: ["Fanboy’s Social", `${fanboy}fanboy-social.txt`],
  mining: ["NoCoin mining protection", "https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt"],
  annoyances: ["Fanboy’s Annoyances", `${fanboy}fanboy-annoyance.txt`],
  notifications: ["Fanboy’s Notifications", `${fanboy}fanboy-notifications.txt`],
  ru: ["Russian · RU AdList", `${abp}ruadlist.txt`],
  de: ["German · EasyList Germany", `${abp}easylistgermany.txt`],
  fr: ["French · Liste FR", `${abp}liste_fr.txt`],
  es: ["Spanish · EasyList Spanish", `${abp}easylistspanish.txt`],
};

export function subscriptionURL(input: string) {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Use a direct HTTPS list URL without credentials or a fragment.");
  }
  return url.href;
}
