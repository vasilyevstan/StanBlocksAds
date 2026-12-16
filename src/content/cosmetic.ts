import { getSettings } from "../shared/settings.js";
import { cosmeticsForHost } from "../shared/filters.js";

function hostBucket(hostname: string): number {
  let hash = 2166136261;
  for (const character of hostname) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 24;
}

void getSettings().then(async (settings) => {
  if (!settings.features.cosmetic || settings.pausedSites.some((site) =>
    location.hostname === site || location.hostname.endsWith(`.${site}`))) return;
  for (const [id, enabled] of Object.entries(settings.lists)) {
    const attribute = `data-sba-${id}`;
    if (enabled) document.documentElement.setAttribute(attribute, "enabled");
    else document.documentElement.removeAttribute(attribute);
  }
  const labels = location.hostname.split(".");
  const parents = labels.map((_, index) => labels.slice(index).join("."));
  const paths = [...new Set(parents.map(hostBucket))].map((bucket) =>
    `rules/cosmetics/host-${bucket}.json`);
  const shards = await Promise.all(paths.map(async (path) => {
    const response = await fetch(chrome.runtime.getURL(path));
    if (!response.ok) throw new Error(`Could not load cosmetic rules (${response.status}): ${path}`);
    return response.json();
  }));
  const hostRules = shards.flatMap((shard: Record<string, unknown[]>) =>
    parents.flatMap((host) => shard[host] ?? [])) as Parameters<typeof cosmeticsForHost>[0];
  const enabledLists = new Set(Object.entries(settings.lists)
    .filter(([, enabled]) => enabled).map(([id]) => id));
  const activeHostRules = hostRules.filter((rule) => !rule.list || enabledLists.has(rule.list));
  const listRules = activeHostRules;
  const selectors = [
    ...cosmeticsForHost(listRules, location.hostname),
    ...settings.customCosmetic
      .filter((rule) => rule.hostname === location.hostname)
      .map((rule) => rule.selector),
  ];
  const cookieSelectors = activeHostRules.filter((rule) => rule.list === "cookies" && !rule.exception)
    .map((rule) => rule.selector);
  if (selectors.length) {
    const style = document.createElement("style");
    style.textContent = [
      ...selectors.map((s) => `${s} { display: none !important; }`),
      ...cookieSelectors.map((s) => `${s} { --sba-cookie-hidden: 1 !important; }`),
    ].join("\n");
    (document.head ?? document.documentElement).append(style);
  }
  if (!settings.lists.cookies) return;
  const restoreCookieScroll = (): boolean => {
    if (!document.body) return false;
    const cookieSelectorsInPage = [
      '[id*="cookie" i]', '[class*="cookie" i]', '[id*="consent" i]',
      '[class*="consent" i]', '[data-testid*="consent" i]',
    ];
    const hiddenCookie = cookieSelectorsInPage.some((selector) =>
      [...document.querySelectorAll(selector)].some((element) =>
        getComputedStyle(element).display === "none" &&
        getComputedStyle(element).getPropertyValue("--sba-cookie-hidden").trim() === "1",
      ));
    const visibleModal = [...document.querySelectorAll('dialog[open], [role="dialog"]')]
      .some((element) => getComputedStyle(element).display !== "none");
    if (!hiddenCookie || visibleModal) return false;
    for (const element of [document.documentElement, document.body]) {
      if (getComputedStyle(element).overflowY === "hidden" ||
          getComputedStyle(element).overflow === "hidden") {
        element.style.setProperty("overflow", "auto", "important");
        element.style.setProperty("overflow-y", "auto", "important");
      }
    }
    return true;
  };
  const unlockIfBannerHidden = (): void => {
    if (restoreCookieScroll()) observer.disconnect();
  };
  const observer = new MutationObserver(unlockIfBannerHidden);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  window.setTimeout(() => observer.disconnect(), 10_000);
  unlockIfBannerHidden();
  requestAnimationFrame(unlockIfBannerHidden);
}).catch((error: unknown) => console.error("Could not apply page filtering:", error));
