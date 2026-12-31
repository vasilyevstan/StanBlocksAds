const abp = "https://easylist-downloads.adblockplus.org/";
const fanboy = "https://secure.fanboy.co.nz/";

export const sources: Record<string, [string, string]> = {
  ads: ["EasyList", "https://easylist.to/easylist/easylist.txt"],
  trackers: ["EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  cookies: ["EasyList Cookie List", `${fanboy}fanboy-cookiemonster.txt`],
  // The maintainer's official mirror; his GitHub account is suspended and jsDelivr copies stop updating.
  threats: ["Potential threats · HaGeZi TIF Mini", "https://hagezi-mirror.dnsbunker.org/adblock/tif.mini.txt"],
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

// Catalog lists download from the current catalog address, so a moved source reaches existing users.
export function listURL(list: { id: string; url: string }) {
  return Object.hasOwn(sources, list.id) ? sources[list.id][1] : list.url;
}

export function subscriptionURL(input: string) {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Use a direct HTTPS list URL without credentials or a fragment.");
  }
  return url.href;
}
