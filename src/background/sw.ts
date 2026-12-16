import { getSettings, saveSettings } from "../shared/settings.js";
import { convertFilters } from "../shared/filters.js";

const RULESET_IDS = chrome.runtime.getManifest().declarative_net_request?.rule_resources
  ?.map((resource) => resource.id) ?? [];
const PREVIEW_KEY = "networkPreview";
let applyQueue = Promise.resolve();

async function applyLists(): Promise<void> {
  const settings = await getSettings();
  const enableRulesetIds: string[] = [];
  const enabledNow = await chrome.declarativeNetRequest.getEnabledRulesets();
  if (enabledNow.length) await chrome.declarativeNetRequest.updateEnabledRulesets({
    disableRulesetIds: enabledNow,
  });
  let capacity = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
  for (const id of ["ads", "trackers", "cookies"]) {
    if (!RULESET_IDS.includes(id) || !settings.lists[id as keyof typeof settings.lists]) continue;
    const resource = chrome.runtime.getManifest().declarative_net_request?.rule_resources
      ?.find((candidate) => candidate.id === id);
    if (!resource) continue;
    const rules = await fetch(chrome.runtime.getURL(resource.path)).then((response) => response.json()) as unknown[];
    if (rules.length > capacity) continue;
    await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: [id] });
    enableRulesetIds.push(id);
    capacity = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
  }
  await chrome.storage.local.set({ listHealth: {
    enabled: enableRulesetIds,
    unavailable: ["ads", "trackers", "cookies"].filter((id) =>
      RULESET_IDS.includes(id) && settings.lists[id as keyof typeof settings.lists] && !enableRulesetIds.includes(id)),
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
  const hosts = ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://youtube.com/*"];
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
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: ["saved-cosmetics"] });
  if (!settings.features.cosmetic) return;
  const allSitesGranted = await chrome.permissions.contains({
    origins: ["http://*/*", "https://*/*"],
  });
  const hosts = [...new Set(settings.customCosmetic.map((r) => r.hostname))];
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
  const enabledLists = Object.entries(settings.lists).filter(([, enabled]) => enabled);
  if (matches.length && (enabledLists.length || settings.customCosmetic.length)) await chrome.scripting.registerContentScripts([{
    id: "saved-cosmetics",
    matches,
    ...(enabledLists.length
      ? { css: enabledLists.map(([id]) => `rules/cosmetics/${id}.css`) }
      : {}),
    js: ["cosmetic.js"],
    runAt: "document_start",
    persistAcrossSessions: true,
  }]);
}

async function removePreview(tabId?: number, keepCompleted = false): Promise<void> {
  const stored = await chrome.storage.session.get(PREVIEW_KEY);
  const preview = stored[PREVIEW_KEY] as {
    tabId: number; ruleId: number; site: string; hostname: string;
    resourceType: chrome.declarativeNetRequest.ResourceType; status: "pending" | "complete";
  } | undefined;
  if (!preview || (tabId !== undefined && preview.tabId !== tabId)) return;
  if (preview.status === "complete") {
    if (!keepCompleted) await chrome.storage.session.remove(PREVIEW_KEY);
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [preview.ruleId] });
  if (keepCompleted) {
    await chrome.storage.session.set({ [PREVIEW_KEY]: { ...preview, status: "complete" } });
  } else {
    await chrome.storage.session.remove(PREVIEW_KEY);
  }
  if (preview.tabId >= 0) {
    await chrome.tabs.sendMessage(preview.tabId, { type: "NETWORK_TEST_DONE" }).catch(() => undefined);
  }
  await chrome.runtime.sendMessage({
    type: "NETWORK_TEST_DONE", tabId: preview.tabId,
    hostname: preview.hostname, site: preview.site,
    resourceType: preview.resourceType, completed: keepCompleted,
  }).catch(() => undefined);
}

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
chrome.permissions.onAdded.addListener(() => {
  void Promise.all([syncCosmetics(), syncYouTube()])
    .catch((error: unknown) => console.error("Could not enable page filtering:", error));
});
chrome.permissions.onRemoved.addListener(() => {
  void Promise.all([syncCosmetics(), syncYouTube()])
    .catch((error: unknown) => console.error("Could not update page filtering permissions:", error));
});
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error("Could not configure the page controls panel:", error));

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete") {
    void (async () => {
      const state = await chrome.storage.session.get(PREVIEW_KEY);
      const preview = state[PREVIEW_KEY] as { tabId: number; site: string; status: string } | undefined;
      if (!preview || preview.tabId !== tabId) return;
      if (preview.status === "complete") {
        await removePreview(tabId);
        return;
      }
      const tab = await chrome.tabs.get(tabId);
      const sameSite = tab.url && new URL(tab.url).hostname === preview.site;
      await removePreview(tabId, Boolean(sameSite));
    })().catch((error: unknown) => console.error("Could not clear network preview:", error));
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void removePreview(tabId).catch((error: unknown) => console.error("Could not clear closed-tab preview:", error));
});
chrome.sidePanel.onClosed?.addListener(() => {
  void removePreview().catch((error: unknown) => console.error("Could not clear panel preview:", error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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
      const pausedSites = settings.pausedSites.includes(hostname)
        ? settings.pausedSites.filter((site) => site !== hostname)
        : [...settings.pausedSites, hostname];
      await saveSettings({ ...settings, pausedSites });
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
      const resourceTypes: Record<string, string> = {
        image: "image", script: "script", stylesheet: "stylesheet",
        xmlhttprequest: "xmlhttprequest", subdocument: "sub_frame",
        font: "font", media: "media", other: "other",
      };
      const resourceType = resourceTypes[String(message.resourceType)];
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) {
        throw new Error("Enter a valid request hostname.");
      }
      if (!resourceType) throw new Error("Choose a supported resource type.");
      await removePreview();
      const ruleId = 2147483000;
      const rule: chrome.declarativeNetRequest.Rule = {
        id: ruleId,
        priority: 100000,
        action: { type: "block" },
        condition: {
          urlFilter: `||${hostname}^`,
          initiatorDomains: [site.hostname],
          tabIds: [tabId],
          resourceTypes: [resourceType as chrome.declarativeNetRequest.ResourceType],
        },
      };
      await chrome.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
      await chrome.storage.session.set({ [PREVIEW_KEY]: {
        tabId, ruleId, site: site.hostname, hostname, resourceType, status: "pending",
      } });
      await chrome.tabs.reload(tabId);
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
