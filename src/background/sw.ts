import { domainMatches, getSettings, pauseDeadlines, pausedEntry, ruleLimits, siteExcluded, type Settings } from "../shared/settings.js";
import { youtubeHosts } from "../shared/youtube.js";
import { convertFilters, cosmeticsForHost, hidingOff, indexCosmetics, networkPath, networkPathHelp, type CosmeticRule, type NetworkRule } from "../shared/filters.js";
import { core, pruneLists, readLists, updateSubscriptions, type ListFailure } from "./subscriptions.js";
import { blockedHosts, completeLog, numberRules, recordBlock, type BlockLog } from "../shared/stats.js";
import { toolbarTitle } from "../shared/toolbar.js";
import { addLine, hidingOffEntry, hidingOffLine, readRules, removeLine } from "../shared/my-rules.js";
import { paramsRule, pingRule } from "../shared/protections.js";

const RULESET_IDS = chrome.runtime.getManifest().declarative_net_request?.rule_resources
  ?.map((resource) => resource.id) ?? [];
const PREVIEW_KEY = "networkPreview";
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const PREVIEW_ID = 2147483000;
type Preview = {
  tabId: number; site: string; hostname: string; path: string; filter: string;
  resourceType: string; status: "pending" | "complete"; page: string;
};
let applyQueue = Promise.resolve();
let titleSettings: Settings | undefined;
let cosmeticIndex: Promise<Record<string, CosmeticRule[]>> | undefined;

let extraIndex: Promise<Record<string, CosmeticRule[]>> | undefined;
// Notification and sign-up prompts: loaded only while that switch is on.
let noticeIndex: Promise<Record<string, CosmeticRule[]>> | undefined;
const loadIndex = (path: string) => fetch(chrome.runtime.getURL(path)).then((response) => {
  if (!response.ok) throw new Error(`Cosmetic index unavailable (${response.status})`);
  return response.json() as Promise<Record<string, CosmeticRule[]>>;
});
// Keep local ad-slot rules when a downloaded list replaces bundled EasyList.
const adSlots: CosmeticRule[] = ["adsbygoogle", "advertisement", "ad-container", "ad-banner", "adbox", "advertising"]
  .map((name) => ({ selector: `aside.${name}`, include: [], exclude: [] }));
let shownCache: { text: string; rules: { site: string; selector: string }[]; off: CosmeticRule[] } | undefined;
// The user's own rule text, read once per change: sections shown again, and sites where list hiding is off.
function personalRules(text: string) {
  if (shownCache?.text !== text) {
    shownCache = { text, rules: readRules(text).flatMap((item) => item.kind === "show" ? [{ site: item.site, selector: item.selector }] : []),
      off: convertFilters(text).cosmetic.filter((rule) => rule.off) };
  }
  return shownCache;
}
async function pageRules(url: URL, tokens: string[], initial: boolean) {
  const host = url.hostname;
  const settings = await getSettings();
  if (!settings.features.cosmetic || siteExcluded(settings, url)) {
    return { selectors: [], cookies: [], mine: [], generic: false };
  }
  cosmeticIndex ??= loadIndex("rules/cosmetics.json");
  // Lists without hiding rules (such as the threat list) are never read here.
  extraIndex ??= readLists(settings, (s) => s.cosmetic > 0).then((lists) => indexCosmetics(lists.flatMap((list) => list.cosmetic)));
  const replaced = new Set(settings.subscriptions.map((s) => s.id));
  const notices = settings.controls.distractions && !replaced.has("notifications");
  if (notices) noticeIndex ??= loadIndex("rules/notifications-cosmetics.json");
  const [index, extra, notice] = await Promise.all([cosmeticIndex, extraIndex, notices ? noticeIndex : undefined]);
  // A list downloaded before 1.6.0 has no hiding exceptions, so the bundled ones stay.
  const lookup = (key: string) => [
    ...(index[key] ?? []).filter((r) => r.off || !r.list || !replaced.has(r.list)),
    ...(extra[key] ?? []),
    ...(notice?.[key] ?? []),
  ];
  const labels = host.split(".");
  const personal = personalRules(settings.customFilters);
  const scoped = ["*", ...labels.map((_, i) => `@${labels.slice(i).join(".")}`)]
    .flatMap(lookup).filter((r) => (initial || r.exception) && (!r.list || settings.lists[r.list]));
  const off = hidingOff([...scoped, ...personal.off], host);
  let rules = [...scoped, ...(off ? [] : tokens.flatMap(lookup))].filter((r) => !r.list || settings.lists[r.list]);
  if (initial && settings.lists.ads && !off) rules.push(...adSlots);
  // $generichide keeps site rules (and exceptions); $elemhide turns off all list hiding. Your own hides stay.
  if (off) rules = off === "all" ? [] : rules.filter((r) => r.include.length || r.exception);
  const selectors = cosmeticsForHost(rules, host);
  const cookieSet = new Set(cosmeticsForHost(rules.filter((r) => r.list === "cookies"), host));
  const mine = initial ? [...settings.customCosmetic, ...settings.importedCosmetic]
    .filter((r) => domainMatches(host, r.hostname)).map((r) => r.selector) : [];
  selectors.push(...mine);
  if (off !== "all") {
    if (initial && settings.lists.ads && domainMatches(host, "postimees.ee")) {
      selectors.push(".dfp-ad.dfp-ad--super-sitehat", ".aside--ad");
    }
    if (initial && settings.lists.ads && domainMatches(host, "cnn.com")) selectors.push(".ad-slot-rail_right");
    if (initial && settings.controls.summaries && /^(www\.)?google\.(com|ee|de|fr|co\.uk)$/.test(host)) {
      selectors.push('#search [data-attrid="ai_overview"]', "#search .hdzaWe");
    }
  }
  if (initial && settings.controls.distractions && !off) {
    selectors.push(".newsletter-popup", ".floating-video-ad", ".survey-popup", ".push-notification-prompt");
  }
  // A section the user showed again (their site#@#selector rule) stays visible there, whichever rule hid it.
  const shown = new Set(personal.rules.filter((r) => domainMatches(host, r.site)).map((r) => r.selector));
  const visible = (s: string) => !shown.has(s);
  // Without rules for every site, new class names and ids on the page can't add anything: the page stops sending them.
  return { selectors: [...new Set(selectors)].filter(visible), cookies: selectors.filter((s) => cookieSet.has(s) && visible(s)), mine, generic: !off };
}

// Saved rules and their one-tab test must win and lose against list rules in the same way.
function customPriority(rule: NetworkRule): number {
  return rule.action.type === "allowAllRequests" ? 10000 : 100 + (rule.priority ?? 1);
}

// The bundled lists this user's settings turn on. A downloaded copy replaces the bundled list of the same id.
function wantedRulesets(settings: Settings): string[] {
  const replaced = new Set(settings.subscriptions.map((s) => s.id));
  return RULESET_IDS.filter((id) => !replaced.has(id) &&
    (core(id) ? settings.lists[id] : id === "notifications" && settings.controls.distractions));
}
async function setRulesets(wanted: string[]): Promise<string[]> {
  const enabledNow = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enable = wanted.filter((id) => !enabledNow.includes(id));
  const disable = enabledNow.filter((id) => !wanted.includes(id));
  if (enable.length || disable.length) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
  }
  return chrome.declarativeNetRequest.getEnabledRulesets();
}
// An update resets the bundled lists to the manifest's defaults. Put back the user's own choice first,
// from settings alone, so it doesn't wait for (or depend on) loading downloaded lists.
function restoreRulesets(): Promise<void> {
  const current = applyQueue.then(async () => { await setRulesets(wantedRulesets(await getSettings())); });
  applyQueue = current.catch(() => undefined);
  return current;
}

async function applyLists(settings: Settings): Promise<void> {
  const lists = await readLists(settings);
  const enableRulesetIds = wantedRulesets(settings);
  const custom = convertFilters(settings.customFilters, 100000);
  if (custom.lineErrors.length) throw new Error("Check the custom filter syntax before saving.");
  for (const rule of custom.network) rule.priority = customPriority(rule);
  const addRules: NetworkRule[] = numberRules([{ id: "custom", network: custom.network }, ...lists,
    { id: "trackers", network: settings.features.pings ? [pingRule()] : [] },
    { id: "params", network: settings.features.params ? [paramsRule()] : [] }]);
  if (settings.pausedSites.length || settings.onlySites.length) {
    const scope = settings.onlySites.length ? { excludedRequestDomains: settings.onlySites } : { requestDomains: settings.pausedSites };
    addRules.push({ id: 1, priority: 10000, action: { type: "allowAllRequests" },
      condition: { ...scope, resourceTypes: ["main_frame"] } });
    if (settings.onlySites.length && settings.pausedSites.length) {
      addRules.push({ id: 2, priority: 10000, action: { type: "allowAllRequests" },
        condition: { requestDomains: settings.pausedSites, resourceTypes: ["main_frame"] } });
    }
  }
  const regex = addRules.filter((r) => r.condition.regexFilter).length;
  const limits = ruleLimits();
  if (addRules.length > limits.dynamic || regex > limits.regex) {
    throw new Error(`Chrome capacity exceeded (${limits.dynamic.toLocaleString("en")} dynamic rules or ${limits.regex.toLocaleString("en")} regex rules). Remove a list first.`);
  }
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id), addRules,
  });
  // For Settings: the rule space in use, without reading every rule back.
  await chrome.storage.session.set({ ruleSpace: { dynamic: addRules.length, regex } }).catch(() => undefined);
  const enabled = await setRulesets(enableRulesetIds);
  if (enableRulesetIds.some((id) => !enabled.includes(id))) throw new Error("Not enough static rule capacity.");
  await syncCosmetics(settings);
  await syncYouTube(settings);
  await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: settings.controls.badge });
  await chrome.action.setBadgeBackgroundColor({ color: "#2453cc" });
  if (!settings.controls.automatic) await chrome.alarms.clear("refresh");
  else if (!await chrome.alarms.get("refresh")) await chrome.alarms.create("refresh", { periodInMinutes: 1440 });
  await syncResumeAlarm(settings);
  extraIndex = undefined;
  if (!settings.controls.distractions) noticeIndex = undefined;
  if (settings.controls.debug) console.info("Applied filtering:", enabled.length, "static lists,", addRules.length, "dynamic rules");
}

let menuEnabled: boolean | undefined;
async function syncMenu(enabled: boolean) {
  if (menuEnabled === enabled) return;
  menuEnabled = undefined;
  // Chrome 120-122 only support the callback form of removeAll.
  await new Promise<void>((resolve, reject) => chrome.contextMenus.removeAll(() =>
    chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()));
  if (enabled) {
    const create = (item: chrome.contextMenus.CreateProperties) =>
      new Promise<void>((resolve, reject) => chrome.contextMenus.create(item, () =>
        chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()));
    const page = { contexts: pageContexts, documentUrlPatterns: ["http://*/*", "https://*/*"] };
    await create({ id: "block-visible", title: "Block this ad…", ...page });
    await create({ id: "allow-blocked", title: "Allow something blocked here…", ...page });
    await create({ id: "toggle-site", title: "Pause on this site", ...page });
    await create({ id: "pick-on-page", title: "Pick an ad on this page", contexts: ["action"] });
    await create({ id: "toggle-site-action", title: "Pause on this site", contexts: ["action"] });
  }
  menuEnabled = enabled;
  if (enabled) await syncSiteMenu();
}

const pageContexts = ["page", "selection", "image", "video", "link", "frame", "audio"] as
  [`${chrome.contextMenus.ContextType}`, ...`${chrome.contextMenus.ContextType}`[]];
// Chrome has one menu for all tabs, so follow the focused window's active tab.
async function syncSiteMenu(url?: string) {
  if (!menuEnabled) return;
  try {
    url ??= (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url;
    titleSettings ??= await getSettings();
    let title = "Pause on this site";
    let enabled = Boolean(url && /^https?:/.test(url));
    if (enabled) {
      const page = new URL(url!);
      const paused = pausedEntry(titleSettings, page.hostname);
      if (paused) title = paused === page.hostname ? "Resume on this site" : `Resume on ${paused}`;
      else if (siteExcluded(titleSettings, page)) {
        title = "Skipped by My rules";
        enabled = false;
      }
    }
    for (const id of ["toggle-site", "toggle-site-action"]) {
      await new Promise<void>((resolve) => chrome.contextMenus.update(id, { title, enabled }, () => {
        void chrome.runtime.lastError;
        resolve();
      }));
    }
  } catch (error) {
    console.warn("Could not update the pause menu:", error);
  }
}

type Change = (settings: Settings) => Promise<Settings>;
function scheduleApplyLists(change?: Change, prune = false): Promise<void> {
  const current = applyQueue.then(async () => {
    const previous = await getSettings();
    const next = change ? await change(previous) : previous;
    if (next.revision !== previous.revision) throw new Error("Settings changed in another window. Reload before saving.");
    if (change) next.revision++;
    // A label names a rule line in My rules, so it goes when its line goes, whichever window removed it.
    const present = new Set(next.customFilters.split(/\r?\n/).map((line) => line.trim()));
    next.ruleLabels = Object.fromEntries(Object.entries(next.ruleLabels ?? {}).filter(([line]) => present.has(line)));
    // A pause's deadline goes with the pause, whichever window resumed it.
    next.pauseExpires = Object.fromEntries(Object.entries(next.pauseExpires ?? {}).filter(([site]) => next.pausedSites.includes(site)));
    try {
      await syncMenu(next.controls.contextMenu);
      await applyLists(next);
      await chrome.storage.local.set({ settings: next });
      titleSettings = next;
      void syncSiteMenu();
      if (previous.controls.contextMenu !== next.controls.contextMenu ||
          previous.controls.panelCount !== next.controls.panelCount) {
        void chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then((tabs) => {
          for (const tab of tabs) if (tab.id !== undefined) resetTitle(tab.id, tab.url);
        }).catch((error) => console.warn("Could not refresh toolbar tips:", error));
      }
    } catch (error) {
      if (change) {
        await syncMenu(previous.controls.contextMenu);
        await applyLists(previous);
      }
      throw error;
    }
  }).finally(async () => {
    if (prune) await pruneLists((await getSettings()).subscriptions);
  });
  applyQueue = current.catch(() => undefined);
  return current;
}

async function syncYouTube(settings: Settings): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["youtube-filter"] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: ["youtube-filter"] });
  const hosts = youtubeHosts.map((host) => `https://${host}/*`);
  if (!settings.features.youtube || !await chrome.permissions.contains({ origins: hosts })) return;
  await chrome.scripting.registerContentScripts([{
    id: "youtube-filter",
    matches: hosts,
    js: ["youtube.js"],
    runAt: "document_idle",
    persistAcrossSessions: true,
  }]);
}

async function syncCosmetics(settings: Settings): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["saved-cosmetics"] });
  const allSitesGranted = await chrome.permissions.contains({
    origins: ["http://*/*", "https://*/*"],
  });
  const hosts = [...new Set([...settings.customCosmetic, ...settings.importedCosmetic].map((r) => r.hostname))];
  // Saved hides cover subdomains; older installs may only have access to the exact host.
  const granted: string[] = [];
  for (const host of hosts) {
    for (const pattern of [`*.${host}`, host]) {
      const origins = [`https://${pattern}/*`, `http://${pattern}/*`];
      if (await chrome.permissions.contains({ origins: [origins[0]] }) || await chrome.permissions.contains({ origins: [origins[1]] })) {
        granted.push(...origins);
        break;
      }
    }
  }
  const matches = allSitesGranted ? ["http://*/*", "https://*/*"] : granted;
  if (!settings.features.cosmetic || !matches.length) {
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: ["saved-cosmetics"] });
    return;
  }
  const script: chrome.scripting.RegisteredContentScript = {
    id: "saved-cosmetics",
    matches,
    js: ["cosmetic.js"],
    runAt: "document_idle",
    persistAcrossSessions: true,
  };
  if (!existing.length) await chrome.scripting.registerContentScripts([script]);
  else await chrome.scripting.updateContentScripts([{ ...script, css: [] }]);
}

let previewTab: number | undefined;
async function removePreview(tabId?: number, keepCompleted = false): Promise<void> {
  await recovered;
  if (previewTab === undefined || (tabId !== undefined && tabId !== previewTab)) return;
  const stored = await chrome.storage.session.get(PREVIEW_KEY);
  const preview = stored[PREVIEW_KEY] as Preview | undefined;
  if (!preview || (tabId !== undefined && preview.tabId !== tabId)) return;
  if (preview.status === "complete") {
    if (!keepCompleted) {
      await chrome.storage.session.remove(PREVIEW_KEY);
      previewTab = undefined;
    }
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [PREVIEW_ID] });
  if (keepCompleted) {
    await chrome.storage.session.set({ [PREVIEW_KEY]: { ...preview, status: "complete" } });
  } else {
    await chrome.storage.session.remove(PREVIEW_KEY);
    previewTab = undefined;
  }
  await chrome.runtime.sendMessage({
    type: "NETWORK_TEST_DONE", ...preview, completed: keepCompleted,
  }).catch(() => undefined);
}

// Session rules and storage outlive a worker restart; keep a preview whose tab still exists.
const recovered = chrome.storage.session.get(PREVIEW_KEY).then(async (stored) => {
  const preview = stored[PREVIEW_KEY] as Preview | undefined;
  if (preview && await chrome.tabs.get(preview.tabId).then(() => true, () => false)) {
    previewTab = preview.tabId;
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [PREVIEW_ID] });
  await chrome.storage.session.remove(PREVIEW_KEY);
}).catch((error: unknown) => console.error("Could not recover the network preview:", error));

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    if (details.reason === "install" || details.reason === "update") {
      void restoreRulesets().catch((error: unknown) => console.error("Could not restore the chosen filter lists:", error));
      void markStaleTabs().catch((error: unknown) => console.warn("Could not note pages opened before this version:", error));
    }
    if (!await resumeEnded()) await scheduleApplyLists();
    if (details.reason === "install") await chrome.runtime.openOptionsPage();
  } catch (error) {
    console.error("Could not initialize filtering:", error);
  }
});

// A pause that ended while Chrome was closed ends with this first apply, before restored pages load.
chrome.runtime.onStartup.addListener(() => {
  void removePreview()
    .then(async () => { if (!await resumeEnded()) await scheduleApplyLists(); })
    .catch((error: unknown) => console.error("Could not restore filtering:", error));
});
// listError: what the last refresh could not update, per list ([{id, message}]); 1.5 stored one string.
async function subscriptions(operation: "refresh" | "add" | "remove", id = "", input?: string): Promise<string | undefined> {
  const failures: ListFailure[] = [];
  try {
    await scheduleApplyLists((settings) => updateSubscriptions(settings, operation, id, input, failures), true);
  } catch (error) {
    if (operation === "refresh") {
      // Every list failed (the error lists them), or applying the result failed.
      const message = errorText(error);
      const all = failures.map((failure) => failure.message).join(" ");
      await chrome.storage.local.set({ listError: failures.length && message === all ? failures : [...failures, { id: "", message }] });
    }
    throw error;
  }
  if (operation === "refresh") {
    if (failures.length) await chrome.storage.local.set({ listError: failures });
    else await chrome.storage.local.remove("listError");
  } else if (operation === "remove") {
    // Removing a list clears its own problem, and a whole-refresh problem such as "Remove a list first".
    const { listError } = await chrome.storage.local.get("listError");
    if (Array.isArray(listError) && listError.some((failure: ListFailure) => failure.id === id || !failure.id)) {
      const rest = listError.filter((failure: ListFailure) => failure.id !== id && failure.id);
      if (rest.length) await chrome.storage.local.set({ listError: rest });
      else await chrome.storage.local.remove("listError");
    }
  }
  return failures.length ? failures.map((failure) => failure.message).join(" ") : undefined;
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "refresh") void subscriptions("refresh").catch(() => console.error("List refresh failed. See Settings."));
  if (alarm.name === "resume-sites") void resumeEnded().catch((error: unknown) => console.error("Could not end a timed pause:", error));
});

// One alarm for the earliest timed pause; a pause that already ended is resumed right away.
async function syncResumeAlarm(settings: Settings) {
  const { ended, next } = pauseDeadlines(settings, Date.now());
  const when = ended.length ? Date.now() : next;
  if (when === undefined) await chrome.alarms.clear("resume-sites");
  else await chrome.alarms.create("resume-sites", { when: Math.max(when, Date.now() + 1000) });
}
// Ends the timed pauses that are due (true if it applied), or re-arms the alarm, independently of any apply.
async function resumeEnded(): Promise<boolean> {
  const current = await getSettings();
  if (!pauseDeadlines(current, Date.now()).ended.length) {
    await syncResumeAlarm(current);
    return false;
  }
  let ended: string[] = [];
  try {
    await scheduleApplyLists(async (latest) => {
      const deadlines = pauseDeadlines(latest, Date.now());
      ended = deadlines.ended;
      return { ...latest, pausedSites: latest.pausedSites.filter((site) => !ended.includes(site)), pauseExpires: deadlines.pauseExpires };
    });
  } catch (error) {
    await chrome.alarms.create("resume-sites", { when: Date.now() + 5 * 60_000 });
    throw error;
  }
  for (const site of ended) await refreshTitles(site);
  return true;
}

const editors = new Map<number, chrome.runtime.Port>();
// Panel actions waiting for the panel of that tab to connect.
type PanelMessage = { type: string } & Record<string, unknown>;
const pending = new Map<number, { message: PanelMessage; expires: number }>();
function deliverPending(tabId: number) {
  const editor = editors.get(tabId);
  const waiting = pending.get(tabId);
  if (editor && waiting && waiting.expires > Date.now()) {
    editor.postMessage(waiting.message);
    pending.delete(tabId);
  }
}
function queueForPanel(tabId: number, message: PanelMessage) {
  const waiting = pending.get(tabId);
  // A count refresh must not replace a menu action still waiting for the same panel: the panel counts when it starts.
  if (message.type === "REFRESH_COUNTS" && waiting && waiting.message.type !== "REFRESH_COUNTS" && waiting.expires > Date.now()) return;
  pending.set(tabId, { message, expires: Date.now() + 10000 });
}

// Chrome limits reads of matched rules to about 20 per 10 minutes, except during a click on the shield or on a
// StanBlocksAds menu item. Read them during that click, for the panel to show; kept until the page changes.
type Check = { at: number; matches?: chrome.declarativeNetRequest.MatchedRuleInfo[]; error?: string };
const checks = new Map<number, Promise<Check>>();
function checkDuringClick(tabId: number) {
  const at = Date.now();
  checks.set(tabId, chrome.declarativeNetRequest.getMatchedRules({ tabId })
    .then((result) => ({ at, matches: result.rulesMatchedInfo }), (error: unknown) => ({ at, error: errorText(error) })));
}

// Pages opened before this version was installed or updated have no counts or page cleanup from it until they
// load again. Best effort: a tab counts as loaded again on its next navigation.
const STALE = "staleTabs";
let staleIds: Promise<Set<number>> | undefined;
let loadingWhileMarking: Set<number> | undefined;
const staleTabs = () => staleIds ??= chrome.storage.session.get(STALE)
  .then((stored) => new Set((stored[STALE] as number[] | undefined) ?? []));
async function markStaleTabs() {
  const loading = loadingWhileMarking = new Set<number>();
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    const ids = await staleTabs();
    for (const tab of tabs) if (tab.id !== undefined && !loading.has(tab.id)) ids.add(tab.id);
    await chrome.storage.session.set({ [STALE]: [...ids] });
  } finally {
    if (loadingWhileMarking === loading) loadingWhileMarking = undefined;
  }
}
function tabLoaded(tabId: number) {
  loadingWhileMarking?.add(tabId);
  checks.delete(tabId);
  void staleTabs().then(async (ids) => {
    if (ids.delete(tabId)) await chrome.storage.session.set({ [STALE]: [...ids] });
  }).catch((error: unknown) => console.warn("Could not update pages opened before this version:", error));
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id === undefined || tab.id < 0) return;
  const tabId = tab.id;
  if (info.menuItemId === "toggle-site" || info.menuItemId === "toggle-site-action") {
    void toggleSite(tabId, tab.url).then(() => chrome.tabs.reload(tabId))
      .catch((error: unknown) => console.error("Could not change this site's pause:", error));
    return;
  }
  const fromToolbar = info.menuItemId === "pick-on-page";
  let message: PanelMessage;
  if (fromToolbar || info.menuItemId === "block-visible") {
    message = { type: "PICK_CONTEXT", frame: fromToolbar || Boolean(info.frameId),
      frameUrl: !fromToolbar && info.frameId ? info.frameUrl : undefined };
  } else if (info.menuItemId === "allow-blocked") {
    message = { type: "ALLOW_CONTEXT", frameId: info.frameId ?? 0 };
  } else return;
  queueForPanel(tabId, message);
  void chrome.sidePanel.open({ tabId }).then(() => deliverPending(tabId))
    .catch(() => { pending.delete(tabId); console.error("Could not open the page controls panel."); });
  checkDuringClick(tabId);
});

// Toggle the stored pause that covers the tab's top-level site, never a frame's origin. `minutes` pauses for a while.
async function toggleSite(tabId: number, expectedUrl?: string, minutes?: number): Promise<boolean> {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error("This page is still loading. Try again in a moment.");
  if (minutes !== undefined && !(Number.isInteger(minutes) && minutes > 0 && minutes <= 1440)) throw new Error("Choose how long to pause.");
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page first.");
  const hostname = new URL(tab.url).hostname;
  if (expectedUrl && new URL(expectedUrl).hostname !== hostname) throw new Error("The tab changed sites. Try again.");
  // Pause for a while from a panel that hadn't seen a pause made elsewhere: keep that pause, change nothing.
  if (minutes && pausedEntry(await getSettings(), hostname)) return true;
  let paused = false;
  let site = hostname;
  await removePreview(tabId);
  await scheduleApplyLists(async (current) => {
    const entry = pausedEntry(current, hostname);
    paused = !entry || Boolean(minutes);
    site = entry ?? hostname;
    // The same, for a pause made while this one waited in the queue.
    if (entry && minutes) return current;
    const { [hostname]: _, ...pauseExpires } = current.pauseExpires;
    if (!entry && minutes) pauseExpires[hostname] = Date.now() + minutes * 60_000;
    return { ...current, pauseExpires, pausedSites: entry
      ? current.pausedSites.filter((site) => site !== entry) : [...current.pausedSites, hostname] };
  });
  await refreshTitles(site);
  return paused;
}

// Turns list hiding off (or back on) for the tab's site with a rule in My rules; network blocking stays.
// Turning it on removes the rule that covers the page, which may name a parent domain.
async function toggleHiding(tabId: number, expectedUrl?: string): Promise<boolean> {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error("This page is still loading. Try again in a moment.");
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page first.");
  const hostname = new URL(tab.url).hostname;
  if (expectedUrl && new URL(expectedUrl).hostname !== hostname) throw new Error("The tab changed sites. Try again.");
  let hiding = false;
  await scheduleApplyLists(async (current) => {
    const entry = hidingOffEntry(current.customFilters, hostname);
    hiding = Boolean(entry);
    return { ...current, customFilters: entry ? removeLine(current.customFilters, entry.line)
      : addLine(current.customFilters, hidingOffLine(hostname)) };
  });
  return hiding;
}

// Every open tab of a paused or resumed site shows the new state in its tooltip.
async function refreshTitles(site: string) {
  for (const tab of await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })) {
    if (tab.id !== undefined && tab.url && domainMatches(new URL(tab.url).hostname, site)) void resetTitle(tab.id, tab.url);
  }
}

// Count blocked requests per tab from Chrome's own error events. This needs site access but no
// activeTab grant, so counts survive navigation and worker restarts. Nothing leaves the device.
const BLOCKS = "blocks:";
const blockLogs = new Map<number, Promise<BlockLog>>();
const flushes = new Map<number, ReturnType<typeof setTimeout>>();
let liveAccess: Promise<boolean> | undefined;
function liveCounts() {
  return liveAccess ??= chrome.permissions.contains({ origins: ["http://*/*", "https://*/*"] });
}
// When StanBlocksAds last gained access to all sites; logs begun before then miss other sites' blocks.
const ACCESS_CHANGED = "accessChangedAt";
let accessChanged: Promise<number> | undefined;
const accessChangedAt = () => accessChanged ??= chrome.storage.session.get(ACCESS_CHANGED)
  .then((stored) => Number(stored[ACCESS_CHANGED] ?? 0));
async function isLive(log: BlockLog) {
  return completeLog(await liveCounts(), log, await accessChangedAt());
}
function blockLog(tabId: number): Promise<BlockLog> {
  let log = blockLogs.get(tabId);
  if (!log) {
    const key = BLOCKS + tabId;
    log = chrome.storage.session.get(key).then((stored) => (stored[key] as BlockLog | undefined) ?? { total: 0, sources: {} });
    blockLogs.set(tabId, log);
  }
  return log;
}
function blockSummary(log: BlockLog) {
  return { total: log.total, hosts: blockedHosts(log), sources: Object.values(log.sources) };
}
function scheduleFlush(tabId: number) {
  if (flushes.has(tabId)) return;
  flushes.set(tabId, setTimeout(() => {
    flushes.delete(tabId);
    void (async () => {
      const log = await blockLog(tabId);
      await chrome.storage.session.set({ [BLOCKS + tabId]: log });
      const live = await isLive(log);
      editors.get(tabId)?.postMessage({ type: "BLOCKS", live, blocks: blockSummary(log) });
      // Without a complete log, the tooltip keeps the counts from the last click on the shield.
      if (!live) return;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (tab?.url) await resetTitle(tabId, tab.url);
    })().catch((error: unknown) => console.warn("Could not update the block count:", error));
  }, 400));
}
chrome.webRequest.onErrorOccurred.addListener((details) => {
  if (details.tabId < 0 || details.error !== "net::ERR_BLOCKED_BY_CLIENT") return;
  // Skip requests from a page that is unloading, cached or prerendered: they belong to no visible page.
  const lifecycle = (details as { documentLifecycle?: string }).documentLifecycle;
  if (lifecycle && lifecycle !== "active") return;
  void blockLog(details.tabId).then((log) => {
    recordBlock(log, details.url, details.type, details.frameId, details.timeStamp);
    scheduleFlush(details.tabId);
  });
}, { urls: ["<all_urls>"] });
// Start a new count when the next page's response arrives. The old page can still send requests
// until then, and those must not be counted against the new page.
chrome.webRequest.onResponseStarted.addListener((details) => {
  if (details.tabId < 0) return;
  blockLogs.set(details.tabId, Promise.resolve({ total: 0, sources: {}, since: Date.now() }));
  scheduleFlush(details.tabId);
}, { urls: ["<all_urls>"], types: ["main_frame"] });
function permissionsChanged() {
  const before = liveAccess;
  liveAccess = undefined;
  void (async () => {
    const now = await liveCounts();
    if (now && await before !== true) {
      const at = Date.now();
      accessChanged = Promise.resolve(at);
      await chrome.storage.session.set({ [ACCESS_CHANGED]: at });
    }
    // Open panels switch between live counts and counts from the last click without waiting for a new block.
    for (const [tabId, editor] of editors) {
      const log = await blockLog(tabId);
      editor.postMessage({ type: "BLOCKS", live: await isLive(log), blocks: blockSummary(log) });
    }
  })().catch((error: unknown) => console.warn("Could not update open panels after a permission change:", error));
  void scheduleApplyLists().catch((error: unknown) => console.error("Could not update page filtering permissions:", error));
}
chrome.permissions.onAdded.addListener(permissionsChanged);
chrome.permissions.onRemoved.addListener(permissionsChanged);
// Chrome's implicit side-panel toggle can open without granting activeTab.
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false })
  .catch((error) => console.error("Could not configure the page controls panel:", error));
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined || tab.id < 0) return;
  const tabId = tab.id;
  void chrome.sidePanel.open({ tabId })
    .catch((error) => console.error("Could not open the page controls panel:", error));
  checkDuringClick(tabId);
  // A panel opened before a worker restart reconnects; deliver the refresh when it does.
  queueForPanel(tabId, { type: "REFRESH_COUNTS" });
  deliverPending(tabId);
});

async function resetTitle(tabId: number, url?: string) {
  try {
    let title = "StanBlocksAds\nOpen a website to use the shield.";
    if (url && /^https?:/.test(url)) {
      // Only read storage on the first navigation after a worker restart.
      titleSettings ??= await getSettings();
      const log = await blockLog(tabId);
      const live = await isLive(log);
      title = toolbarTitle(new URL(url), titleSettings,
        live ? { total: log.total, top: blockedHosts(log, false).map(({ host, count }) => ({ host, count })) } : undefined);
    }
    await chrome.action.setTitle({ tabId, title });
  } catch (error) {
    console.warn("Could not reset the tab summary:", error);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading") tabLoaded(tabId);
  if (changeInfo.status === "loading" || changeInfo.url) {
    void resetTitle(tabId, changeInfo.url ?? tab.url);
    if (tab.active) void syncSiteMenu(changeInfo.url ?? tab.url);
  }
  if (changeInfo.status === "complete" || changeInfo.url) {
    void (async () => {
      await recovered;
      if (previewTab !== tabId) return;
      const state = await chrome.storage.session.get(PREVIEW_KEY);
      const preview = state[PREVIEW_KEY] as Preview | undefined;
      if (!preview || preview.tabId !== tabId) return;
      if (preview.status === "complete") {
        await removePreview(tabId);
        return;
      }
      const tab = await chrome.tabs.get(tabId);
      const samePage = tab.url && tab.url.split(/[?#]/)[0] === preview.page;
      if (!samePage || changeInfo.status === "complete") await removePreview(tabId, Boolean(samePage));
    })().catch((error: unknown) => console.error("Could not clear network preview:", error));
  }
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((tab) => syncSiteMenu(tab.url)).catch(() => undefined);
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void syncSiteMenu();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  blockLogs.delete(tabId);
  tabLoaded(tabId);
  pending.delete(tabId);
  void chrome.storage.session.remove(BLOCKS + tabId);
  void removePreview(tabId).catch((error: unknown) => console.error("Could not clear closed-tab preview:", error));
});
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith("editor:")) return;
  const tabId = Number(port.name.slice(7));
  editors.set(tabId, port);
  deliverPending(tabId);
  port.onDisconnect.addListener(() => {
    if (editors.get(tabId) !== port) return;
    editors.delete(tabId);
    void removePreview(tabId).catch((error: unknown) => console.error("Could not clear panel preview:", error));
    void chrome.tabs.sendMessage(tabId, { type: "STOP_PICKER" }).catch(() => undefined);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "PAGE_RULES" && sender.url) {
    void pageRules(new URL(sender.url), message.tokens, message.initial).then(sendResponse)
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (["PICKED_ELEMENT", "PREVIEW_COUNT", "PICKER_CANCELLED", "PICKER_STARTED"].includes(message.type)) {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      void chrome.runtime.sendMessage({ ...message, tabId })
        .catch((error: unknown) => console.error("Could not update the page editor:", error));
    }
    return;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return;
  if (message.type === "SAVE_SETTINGS" || message.type === "SUBSCRIPTIONS") {
    const task = message.type === "SAVE_SETTINGS"
      ? scheduleApplyLists(async () => message.settings).then(() => undefined)
      : subscriptions(message.operation, message.id, message.url);
    void task.then((warning) => sendResponse({ ok: true, revision: message.settings?.revision, warning }))
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "RESUME_SITE") {
    const site = String(message.site);
    let revision = 0;
    void scheduleApplyLists(async (current) => {
      if (!current.pausedSites.includes(site)) throw new Error("This site is not paused.");
      return { ...current, pausedSites: current.pausedSites.filter((entry) => entry !== site) };
    }).then(async () => {
      revision = (await getSettings()).revision;
      await refreshTitles(site);
      sendResponse({ ok: true, revision });
    }).catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "TOGGLE_SITE") {
    void toggleSite(message.tabId, message.url, message.minutes).then((paused) => sendResponse({ paused }))
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "TOGGLE_HIDING") {
    void toggleHiding(message.tabId, message.url).then((hiding) => sendResponse({ hiding }))
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "GET_TAB_BLOCKS") {
    const tabId = message.tabId as number;
    if (!Number.isInteger(tabId) || tabId < 0) return;
    void (async () => {
      const log = await blockLog(tabId);
      return { live: await isLive(log), blocks: blockSummary(log), stale: (await staleTabs()).has(tabId), check: await checks.get(tabId) };
    })().then(sendResponse).catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "START_NETWORK_PREVIEW") {
    void (async () => {
      const tabId = message.tabId as number;
      if (!Number.isInteger(tabId) || tabId < 0) throw new Error("This page is still loading. Try again in a moment.");
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page first.");
      const site = new URL(tab.url);
      const hostname = String(message.hostname ?? "").toLowerCase();
      const resourceType = String(message.resourceType);
      const path = String(message.path ?? "");
      if (site.hostname !== message.site || siteExcluded(await getSettings(), site)) throw new Error("Reopen the editor on an active site.");
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) {
        throw new Error("Enter a valid request hostname.");
      }
      if (path && !networkPath.test(path)) throw new Error(networkPathHelp);
      if (!["image", "script", "stylesheet", "xmlhttprequest", "subdocument", "font", "media", "other"].includes(resourceType)) {
        throw new Error("Choose a supported resource type.");
      }
      const filter = `||${hostname}${path || "^"}$top=${site.hostname},${resourceType}`;
      const [rule] = convertFilters(filter, PREVIEW_ID).network;
      if (!rule?.condition.topDomains) throw new Error("This test requires top-level site isolation in Chrome 145 or later.");
      await recovered;
      await removePreview();
      rule.condition.tabIds = [tabId];
      rule.priority = customPriority(rule);
      const preview: Preview = { tabId, site: site.hostname, hostname, resourceType, filter, path,
        page: tab.url.split(/[?#]/)[0], status: "pending" };
      await chrome.storage.session.set({ [PREVIEW_KEY]: preview });
      previewTab = tabId;
      try {
        await chrome.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
        await chrome.tabs.reload(tabId);
      } catch (error) {
        await removePreview(tabId);
        throw error;
      }
      sendResponse({ ok: true });
    })().catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "CANCEL_NETWORK_PREVIEW") {
    void removePreview(message.tabId).then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
  if (message.type === "GET_STATE") {
    void Promise.all([
      getSettings(), chrome.declarativeNetRequest.getEnabledRulesets(),
      chrome.storage.local.get("listError"), chrome.storage.session.get(PREVIEW_KEY),
    ])
      .then(([settings, enabled, state, session]) => sendResponse({
        settings, enabled: [...enabled, ...settings.subscriptions.filter((s) => !core(s.id) || settings.lists[s.id])
          .map((s) => core(s.id) ? s.id : "extra list")], listError: state.listError, preview: session[PREVIEW_KEY],
      }))
      .catch((error: unknown) => sendResponse({ error: errorText(error) }));
    return true;
  }
});
