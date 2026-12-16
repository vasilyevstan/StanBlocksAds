import { getSettings, saveSettings } from "../shared/settings.js";
import { youtubeHosts } from "../shared/youtube.js";
import { convertFilters, cosmeticsForHost, type CosmeticRule } from "../shared/filters.js";

const RULESET_IDS = chrome.runtime.getManifest().declarative_net_request?.rule_resources
  ?.map((resource) => resource.id) ?? [];
const PREVIEW_KEY = "networkPreview";
const PREVIEW_ID = 2147483000;
type Preview = {
  tabId: number; site: string; hostname: string; path: string; filter: string;
  resourceType: string; status: "pending" | "complete"; page: string;
};
let applyQueue = Promise.resolve();
let cosmeticIndex: Promise<Record<string, CosmeticRule[]>> | undefined;

async function pageRules(host: string, tokens: string[], initial: boolean) {
  const settings = await getSettings();
  if (!settings.features.cosmetic || settings.pausedSites.some((s) => host === s || host.endsWith(`.${s}`))) {
    return { selectors: [], cookies: [] };
  }
  cosmeticIndex ??= fetch(chrome.runtime.getURL("rules/cosmetics.json")).then((response) => {
    if (!response.ok) throw new Error(`Cosmetic index unavailable (${response.status})`);
    return response.json();
  });
  const index = await cosmeticIndex;
  const labels = host.split(".");
  const scoped = ["*", ...labels.map((_, i) => `@${labels.slice(i).join(".")}`)]
    .flatMap((key) => index[key] ?? []).filter((r) => initial || r.exception);
  const rules = [...scoped, ...tokens.flatMap((key) => index[key] ?? [])]
    .filter((r) => !r.list || settings.lists[r.list]);
  const selectors = cosmeticsForHost(rules, host);
  const cookieSet = new Set(cosmeticsForHost(rules.filter((r) => r.list === "cookies"), host));
  const cookies = selectors.filter((s) => cookieSet.has(s));
  if (initial) selectors.push(...[...settings.customCosmetic, ...settings.importedCosmetic]
    .filter((r) => r.hostname === host).map((r) => r.selector));
  return { selectors, cookies };
}

async function applyLists(): Promise<void> {
  const settings = await getSettings();
  const enableRulesetIds = RULESET_IDS.filter((id) => settings.lists[id as keyof typeof settings.lists]);
  const enabledNow = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enable = enableRulesetIds.filter((id) => !enabledNow.includes(id));
  const disable = enabledNow.filter((id) => !enableRulesetIds.includes(id));
  if (enable.length || disable.length) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: enable, disableRulesetIds: disable,
    });
  }
  const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
  await chrome.storage.local.set({ listHealth: {
    enabled, unavailable: enableRulesetIds.filter((id) => !enabled.includes(id)),
  } });
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id),
    addRules: [
      ...convertFilters(settings.customFilters, 100000).network,
      ...settings.pausedSites.map((hostname, index): chrome.declarativeNetRequest.Rule => ({
        id: index + 1,
        priority: 10000,
        action: { type: "allowAllRequests" },
        condition: { requestDomains: [hostname], resourceTypes: ["main_frame"] },
      })),
    ],
  });
  await syncCosmetics();
  await syncYouTube();
}

function scheduleApplyLists(): Promise<void> {
  const current = applyQueue.then(applyLists);
  applyQueue = current.catch(() => undefined);
  return current;
}

async function syncYouTube(): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["youtube-filter"] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: ["youtube-filter"] });
  const settings = await getSettings();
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

async function syncCosmetics(): Promise<void> {
  const settings = await getSettings();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["saved-cosmetics"] });
  const allSitesGranted = await chrome.permissions.contains({
    origins: ["http://*/*", "https://*/*"],
  });
  const hosts = [...new Set([...settings.customCosmetic, ...settings.importedCosmetic].map((r) => r.hostname))];
  const granted: string[] = [];
  for (const host of hosts) {
    if (await chrome.permissions.contains({ origins: [`https://${host}/*`] }) ||
        await chrome.permissions.contains({ origins: [`http://${host}/*`] })) {
      granted.push(host);
    }
  }
  const matches = allSitesGranted
    ? ["http://*/*", "https://*/*"]
    : granted.flatMap((host) => [`https://${host}/*`, `http://${host}/*`]);
  if (!settings.features.cosmetic || !matches.length || (!Object.values(settings.lists).some(Boolean) && !hosts.length)) {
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

async function removePreview(tabId?: number, keepCompleted = false): Promise<void> {
  const stored = await chrome.storage.session.get(PREVIEW_KEY);
  const preview = stored[PREVIEW_KEY] as Preview | undefined;
  if (!preview || (tabId !== undefined && preview.tabId !== tabId)) return;
  if (preview.status === "complete") {
    if (!keepCompleted) await chrome.storage.session.remove(PREVIEW_KEY);
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [PREVIEW_ID] });
  if (keepCompleted) {
    await chrome.storage.session.set({ [PREVIEW_KEY]: { ...preview, status: "complete" } });
  } else {
    await chrome.storage.session.remove(PREVIEW_KEY);
  }
  await chrome.runtime.sendMessage({
    type: "NETWORK_TEST_DONE", ...preview, completed: keepCompleted,
  }).catch(() => undefined);
}

const recovered = chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [PREVIEW_ID] })
  .then(() => chrome.storage.session.remove(PREVIEW_KEY));

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const settings = await getSettings();
    await saveSettings(settings);
    await scheduleApplyLists();
    if (details.reason === "install") await chrome.runtime.openOptionsPage();
  } catch (error) {
    console.error("Could not initialize filtering:", error);
  }
});

chrome.runtime.onStartup.addListener(() => {
  void removePreview()
    .then(() => scheduleApplyLists())
    .catch((error: unknown) => console.error("Could not restore filtering:", error));
});
void chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true })
  .catch((error) => console.error("Could not enable the browser request-count badge:", error));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    void scheduleApplyLists().catch((error: unknown) =>
      console.error("Could not apply saved filtering settings:", error));
  }
});
function permissionsChanged() {
  void scheduleApplyLists().catch((error: unknown) => console.error("Could not update page filtering permissions:", error));
}
chrome.permissions.onAdded.addListener(permissionsChanged);
chrome.permissions.onRemoved.addListener(permissionsChanged);
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error("Could not configure the page controls panel:", error));

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete" || changeInfo.url) {
    void (async () => {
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
chrome.tabs.onRemoved.addListener((tabId) => {
  void removePreview(tabId).catch((error: unknown) => console.error("Could not clear closed-tab preview:", error));
});
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith("editor:")) return;
  const tabId = Number(port.name.slice(7));
  port.onDisconnect.addListener(() => {
    void removePreview(tabId).catch((error: unknown) => console.error("Could not clear panel preview:", error));
    void chrome.tabs.sendMessage(tabId, { type: "STOP_PICKER" }).catch(() => undefined);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "PAGE_RULES" && sender.url) {
    void pageRules(new URL(sender.url).hostname, message.tokens, message.initial).then(sendResponse)
      .catch((error: unknown) => sendResponse({ error: String(error) }));
    return true;
  }
  if (message.type === "PICKED_ELEMENT" || message.type === "PREVIEW_COUNT") {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      void chrome.runtime.sendMessage({ ...message, tabId })
        .catch((error: unknown) => console.error("Could not update the page editor:", error));
    }
    return;
  }
  if (message.type === "TOGGLE_SITE") {
    void (async () => {
      const tabId = message.tabId as number;
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page first.");
      const hostname = new URL(tab.url).hostname;
      const settings = await getSettings();
      const paused = settings.pausedSites.some((s) => hostname === s || hostname.endsWith(`.${s}`));
      const pausedSites = paused
        ? settings.pausedSites.filter((s) => hostname !== s && !hostname.endsWith(`.${s}`))
        : [...settings.pausedSites, hostname];
      await removePreview(tabId);
      await saveSettings({ ...settings, pausedSites });
      await scheduleApplyLists();
      sendResponse({ paused: pausedSites.includes(hostname) });
    })().catch((error: unknown) => sendResponse({ error: String(error) }));
    return true;
  }
  if (message.type === "START_NETWORK_PREVIEW") {
    void (async () => {
      const tabId = message.tabId as number;
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page first.");
      const site = new URL(tab.url);
      const hostname = String(message.hostname ?? "").toLowerCase();
      const resourceType = String(message.resourceType);
      const path = String(message.path ?? "");
      if (site.hostname !== message.site || (await getSettings()).pausedSites.some((s) =>
        site.hostname === s || site.hostname.endsWith(`.${s}`))) throw new Error("Reopen the editor on an active site.");
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) {
        throw new Error("Enter a valid request hostname.");
      }
      if (path && !/^\/[a-zA-Z0-9_./-]*$/.test(path)) throw new Error("Use a path without parameters or fragments.");
      if (!["image", "script", "stylesheet", "xmlhttprequest", "subdocument", "font", "media", "other"].includes(resourceType)) {
        throw new Error("Choose a supported resource type.");
      }
      const filter = `||${hostname}${path || "^"}$top=${site.hostname},${resourceType}`;
      const [rule] = convertFilters(filter, PREVIEW_ID).network;
      if (!rule?.condition.topDomains) throw new Error("This test requires top-level site isolation in Chrome 145 or later.");
      await recovered;
      await removePreview();
      rule.condition.tabIds = [tabId];
      const preview: Preview = { tabId, site: site.hostname, hostname, resourceType, filter, path,
        page: tab.url.split(/[?#]/)[0], status: "pending" };
      await chrome.storage.session.set({ [PREVIEW_KEY]: preview });
      try {
        await chrome.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
        await chrome.tabs.reload(tabId);
      } catch (error) {
        await removePreview(tabId);
        throw error;
      }
      sendResponse({ ok: true });
    })().catch((error: unknown) => sendResponse({ error: String(error) }));
    return true;
  }
  if (message.type === "CANCEL_NETWORK_PREVIEW") {
    void removePreview(message.tabId).then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => sendResponse({ error: String(error) }));
    return true;
  }
  if (message.type === "GET_STATE") {
    void Promise.all([
      getSettings(), chrome.declarativeNetRequest.getEnabledRulesets(),
      chrome.storage.local.get("listHealth"), chrome.storage.session.get(PREVIEW_KEY),
    ])
      .then(([settings, enabled, state, session]) => sendResponse({
        settings, enabled, health: state.listHealth, preview: session[PREVIEW_KEY],
      }))
      .catch((error: unknown) => sendResponse({ error: String(error) }));
    return true;
  }
});
