import { domainMatches, getSettings, saveSettings, siteExcluded, type Settings } from "../shared/settings.js";
import { countBlocks } from "../shared/stats.js";
import { toolbarTitle } from "../shared/toolbar.js";
import { validUserSelector } from "./selectors.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const selectorInput = $("selector") as HTMLInputElement;
const hostnameInput = $("hostname") as HTMLInputElement;
const pathInput = $("path") as HTMLInputElement;
const typeInput = $("resource-type") as HTMLSelectElement;
let editor: chrome.runtime.Port | undefined;
let paused = false;
let tabId = -1;
let hostname = "";
let matching = 0;
let previewing = false;
let previous: { kind: "cosmetic"; selector: string } |
  { kind: "network"; before: string; after: string } | undefined;
let networkCandidate: {
  hostname: string; site: string; tabId: number; resourceType: string; path: string; filter: string;
} | undefined;

async function activeTab(): Promise<chrome.tabs.Tab> {
  const tabIdParam = Number(new URLSearchParams(location.search).get("tabId"));
  if (Number.isInteger(tabIdParam) && tabIdParam > 0) {
    const tab = await chrome.tabs.get(tabIdParam);
    if (tab.url && /^https?:/.test(tab.url)) return tab;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a regular web page to use the picker.");
  return tab;
}

async function sendToPage(message: object): Promise<void> {
  await chrome.tabs.sendMessage(tabId, { ...message, tabId });
}

function showStatus(text: string, error = false): void {
  const status = $("status");
  status.textContent = text;
  status.classList.toggle("error", error);
}

async function validateDraft(): Promise<void> {
  const selector = selectorInput.value.trim();
  previewing = false;
  $("before-after").textContent = "Preview hidden";
  $("before-after").setAttribute("aria-pressed", "false");
  if (!selector) {
    matching = 0;
    $("matches").textContent = "No selection yet";
    $("save-cosmetic").setAttribute("disabled", "");
    await sendToPage({ type: "PREVIEW_COSMETIC", selector: null, enabled: false }).catch(() => undefined);
    return;
  }
  try {
    if (!validUserSelector(selector)) throw new Error("Selector contains unsupported syntax.");
    await sendToPage({ type: "PREVIEW_COSMETIC", selector, enabled: false });
    const response = await chrome.tabs.sendMessage(tabId, { type: "COUNT_SELECTOR", selector, tabId });
    matching = response?.count ?? 0;
    $("matches").textContent = `${matching} matching ${matching === 1 ? "element" : "elements"}`;
    $("save-cosmetic").toggleAttribute("disabled", matching === 0);
    showStatus(matching > 50 ? "Broad match: review every highlighted item before saving." : "");
  } catch (error) {
    await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
    matching = 0;
    $("matches").textContent = "Invalid selector";
    $("save-cosmetic").setAttribute("disabled", "");
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

let page: URL;
let panelSettings: Settings;
let snapshot = 0;
async function updateTitle(id: number, title: string) {
  await chrome.action.setTitle({ tabId: id, title })
    .catch((error) => console.warn("Could not update toolbar title:", error));
}

async function showBlocked(id: number) {
  if (!panelSettings?.controls.panelCount) return;
  const request = ++snapshot;
  $("blocked").hidden = false;
  $("refresh-count").setAttribute("disabled", "");
  try {
    const [matches, report, settings] = await Promise.all([
      chrome.declarativeNetRequest.getMatchedRules({ tabId: id }),
      fetch("report.json").then((response) => response.json()),
      getSettings(),
    ]);
    if (request !== snapshot) return;
    panelSettings = settings;
    const count = countBlocks(matches.rulesMatchedInfo, report.lists);
    const threatsOn = settings.subscriptions.some((s) => s.id === "threats");
    const threats = threatsOn || count.threats ? String(count.threats) : "Off";
    $("total").textContent = `${count.total} blocked in this tab`;
    $("ads-count").textContent = String(count.ads);
    $("trackers-count").textContent = String(count.trackers);
    $("threats-count").textContent = threats;
    $("threats-count").toggleAttribute("data-hit", count.threats > 0);
    $("other-count").textContent = String(count.other);
    $("breakdown").hidden = false;
    $("count-note").textContent = `Blocked requests, not hidden items. ${threatsOn
      ? "A threat match does not mean infection." : "Turn on the threat list in Extra filters for threat counts."}`;
    await updateTitle(id, toolbarTitle(page, settings, count));
  } catch (error) {
    if (request !== snapshot) return;
    $("breakdown").hidden = true;
    $("total").textContent = "Counts unavailable";
    const limited = /quota|MAX_GETMATCHEDRULES/i.test(String(error));
    $("count-note").textContent = limited
      ? "Chrome limits frequent checks. Try Refresh later."
      : "Click the StanBlocksAds shield in Chrome’s toolbar on this page to grant access, then refresh.";
    await updateTitle(id, toolbarTitle(page, panelSettings, limited ? "limited" : "unavailable"));
  } finally {
    if (request === snapshot) $("refresh-count").removeAttribute("disabled");
  }
}
$("refresh-count").onclick = () => void showBlocked(tabId);

async function start(): Promise<void> {
  try {
    const tab = await activeTab();
    tabId = tab.id!;
    page = new URL(tab.url!);
    hostname = page.hostname;
    $("site").textContent = hostname;
    const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (state.error) throw new Error(state.error);
    const manual = state.settings.pausedSites.some((s: string) => domainMatches(hostname, s));
    paused = siteExcluded(state.settings, page);
    panelSettings = state.settings;
    void showBlocked(tabId);
    $("pause-site").toggleAttribute("disabled", paused && !manual);
    $("pause-site").textContent = paused ? "Resume this site" : "Pause this site";
    $("pause-site").setAttribute("aria-pressed", String(paused));
    $("health").textContent = `Level: ${state.settings.preset}. Active lists: ${state.enabled.length}.${state.listError ? " Check Extra filters in Settings." : ""}`;
    $("pick").toggleAttribute("disabled", paused);
    $("test-network").toggleAttribute("disabled", paused || !chrome.declarativeNetRequest.RuleConditionKeys?.TOP_DOMAINS);
    editor?.disconnect();
    editor = chrome.runtime.connect({ name: `editor:${tabId}` });
    editor.onMessage.addListener((message) => {
      if (message.type === "PICK_CONTEXT") void pick(message);
      if (message.type === "REFRESH_COUNTS") void showBlocked(tabId);
    });
    if (paused) return showStatus(manual ? "Resume this site before previewing filters." : "This page is excluded. Edit My rules in Settings.");
    const preview = state.preview;
    if (preview?.status === "complete" && preview.tabId === tabId && preview.site === hostname) {
      $<HTMLDetailsElement>("network").open = true;
      networkCandidate = preview;
      hostnameInput.value = preview.hostname;
      pathInput.value = preview.path;
      typeInput.value = preview.resourceType;
      $("save-network").removeAttribute("disabled");
    }
    if (!chrome.declarativeNetRequest.RuleConditionKeys?.TOP_DOMAINS) showStatus("Network previews require Chrome 145 or later.");
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
    $("pick").setAttribute("disabled", "");
  }
}

async function pick(context?: { type: string; frame: boolean; frameUrl?: string }) {
  try {
    if (paused) return;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
    const result = await chrome.tabs.sendMessage(tabId, context ?? { type: "START_PICKER" });
    if (result?.selected) return;
    showStatus("Click an item on the page, or press Escape to cancel.");
  } catch (error) {
    showStatus(`Picker unavailable: ${String(error)}`, true);
  }
}
$("pick").addEventListener("click", () => void pick());
$("stop-pick").addEventListener("click", async () => {
  $("selection").hidden = true;
  selectorInput.value = "";
  await validateDraft();
  await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
  showStatus("Selection cleared.");
});
selectorInput.addEventListener("input", () => void validateDraft());
chrome.runtime.onMessage.addListener((message, sender) => {
  if ((sender.tab?.id !== undefined && sender.tab.id !== tabId) ||
      (message.tabId !== undefined && message.tabId !== tabId)) return;
  if (message.type === "PICKED_ELEMENT") {
    $("selection").hidden = false;
    if (message.resource) {
      hostnameInput.value = message.resource.hostname;
      pathInput.value = message.resource.path;
      typeInput.value = message.resource.resourceType;
    }
    selectorInput.value = message.selector;
    matching = message.count;
    $("matches").textContent = `${matching} matching ${matching === 1 ? "element" : "elements"}`;
    $("save-cosmetic").toggleAttribute("disabled", matching === 0);
    showStatus("Selection ready. Preview it before saving.");
    void validateDraft();
  } else if (message.type === "PREVIEW_COUNT") {
    $("matches").textContent = `${message.count} matching ${message.count === 1 ? "element" : "elements"}`;
  } else if (message.type === "NETWORK_TEST_DONE") {
    if (message.completed && message.site === hostname) {
      networkCandidate = message;
      $("save-network").removeAttribute("disabled");
      showStatus(`Test ended; the temporary rule is gone. A reload does not prove a match. Save affects ${message.site} and its subdomains.`);
    } else {
      networkCandidate = undefined;
      $("save-network").setAttribute("disabled", "");
      showStatus("Network test finished. The temporary block has been removed.");
    }
  }
});

$("before-after").addEventListener("click", async () => {
  const selector = selectorInput.value.trim();
  if (paused || !matching || !validUserSelector(selector)) return showStatus("Choose a valid selector first.", true);
  previewing = !previewing;
  $("before-after").setAttribute("aria-pressed", String(previewing));
  $("before-after").textContent = previewing ? "Show original" : "Preview hidden";
  try { await sendToPage({ type: "PREVIEW_COSMETIC", selector, enabled: previewing }); }
  catch (error) { showStatus(`Preview unavailable: ${String(error)}`, true); }
});

$("wider").addEventListener("click", async () => {
  const tab = await activeTab();
  const response = await chrome.tabs.sendMessage(tab.id!, { type: "ANCESTOR_SELECTOR", selector: selectorInput.value });
  if (response?.selector) { selectorInput.value = response.selector; await validateDraft(); }
});
$("narrower").addEventListener("click", async () => {
  const tab = await activeTab();
  const response = await chrome.tabs.sendMessage(tab.id!, { type: "NARROW_SELECTOR", selector: selectorInput.value });
  if (response?.selector) { selectorInput.value = response.selector; await validateDraft(); }
});
$("similar").addEventListener("click", async () => {
  const tab = await activeTab();
  const response = await chrome.tabs.sendMessage(tab.id!, { type: "SIMILAR_SELECTOR", selector: selectorInput.value });
  if (response?.selector) { selectorInput.value = response.selector; await validateDraft(); }
});

$("save-cosmetic").addEventListener("click", async () => {
  try {
    const selector = selectorInput.value.trim();
    if (paused || !matching || !validUserSelector(selector) || matching > 100) throw new Error("Choose a selector matching 1 to 100 elements.");
    if (matching > 50 && !confirm(`Hide all ${matching} matching elements on ${hostname}?`)) return;
    const permission = await chrome.permissions.request({ origins: [`https://${hostname}/*`, `http://${hostname}/*`] });
    if (!permission) throw new Error("Site access was not granted; the rule was not saved.");
    const old = await getSettings();
    if (!old.features.cosmetic) throw new Error("Enable page cleanup in Settings before saving.");
    if (old.customCosmetic.some((r) => r.hostname === hostname && r.selector === selector)) throw new Error("This rule is already saved.");
    const settings = { ...old, customCosmetic: [...old.customCosmetic, { hostname, selector }] };
    await saveSettings(settings);
    previous = { kind: "cosmetic", selector };
    $("undo").removeAttribute("disabled");
    await sendToPage({ type: "COMMIT_COSMETIC", selector });
    $("selection").hidden = true;
    selectorInput.value = "";
    await validateDraft();
    showStatus("Rule saved for this site. Undo is available in this panel.");
  } catch (error) { showStatus(String(error), true); }
});
$("undo").addEventListener("click", async () => {
  if (!previous) return;
  const current = await getSettings();
  if (previous.kind === "cosmetic") {
    const { selector } = previous;
    await saveSettings({ ...current, customCosmetic: current.customCosmetic.filter((r) =>
      r.hostname !== hostname || r.selector !== selector) });
    await sendToPage({ type: "UNDO_COSMETIC" }).catch(() => undefined);
  } else {
    if (current.customFilters !== previous.after) return showStatus("Filters changed. Edit them in Settings instead.", true);
    await saveSettings({ ...current, customFilters: previous.before });
  }
  previous = undefined;
  $("undo").setAttribute("disabled", "");
  showStatus("Last saved change undone. Reload to restore blocked downloads.");
});
for (const input of [hostnameInput, pathInput, typeInput]) input.addEventListener("input", () => {
  networkCandidate = undefined;
  $("save-network").setAttribute("disabled", "");
});
$("test-network").addEventListener("click", async () => {
  if (!confirm("This reloads the page and may discard unsaved form data. Continue?")) return;
  const resourceType = typeInput.value;
  await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
  $("selection").hidden = true;
  selectorInput.value = "";
  await validateDraft();
  const response = await chrome.runtime.sendMessage({
    type: "START_NETWORK_PREVIEW", tabId, site: hostname, hostname: hostnameInput.value.trim(), path: pathInput.value.trim(), resourceType,
  });
  if (response?.error) showStatus(response.error, true);
  else {
    const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    const preview = state.preview;
    if (preview?.status === "complete" && preview.tabId === tabId && preview.site === hostname) {
      networkCandidate = preview;
      $("save-network").removeAttribute("disabled");
      showStatus(`Test finished. Save affects all tabs on ${hostname}.`);
    } else {
      networkCandidate = undefined;
      $("save-network").setAttribute("disabled", "");
      showStatus("Temporary block active for this tab's reload.");
    }
  }
});
$("cancel-network").addEventListener("click", async () => {
  const response = await chrome.runtime.sendMessage({ type: "CANCEL_NETWORK_PREVIEW", tabId });
  networkCandidate = undefined;
  $("save-network").setAttribute("disabled", "");
  if (response?.error) showStatus(response.error, true);
  else showStatus("Temporary network rule removed. Reload to restore blocked downloads.");
});
$("save-network").addEventListener("click", async () => {
  try {
    if (!networkCandidate || networkCandidate.tabId !== tabId || networkCandidate.site !== hostname) {
      throw new Error("Run the tab-only test on this site before saving a network rule.");
    }
    const { preview } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (preview?.tabId !== tabId || preview.status !== "complete" || preview.filter !== networkCandidate.filter ||
        preview.hostname !== hostnameInput.value.trim().toLowerCase() || preview.path !== pathInput.value.trim() ||
        preview.resourceType !== typeInput.value) throw new Error("The test expired or changed. Run it again.");
    const rule = networkCandidate.filter;
    if (!confirm(`Save ${rule} for all tabs on ${hostname} and its subdomains?`)) return;
    const old = await getSettings();
    if (old.customFilters.split(/\r?\n/).includes(rule)) throw new Error("This network rule is already saved.");
    const filters = `${old.customFilters}${old.customFilters ? "\n" : ""}${rule}`;
    await saveSettings({ ...old, customFilters: filters });
    previous = { kind: "network", before: old.customFilters, after: filters };
    $("undo").removeAttribute("disabled");
    await chrome.runtime.sendMessage({ type: "CANCEL_NETWORK_PREVIEW", tabId });
    networkCandidate = undefined;
    $("save-network").setAttribute("disabled", "");
    showStatus(`Network rule saved for ${hostname}. Other tabs on this site are now affected.`);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
});
$("settings").addEventListener("click", () => void chrome.runtime.openOptionsPage());
$("pause-site").addEventListener("click", async () => {
  if (!confirm("Reload this tab to apply the change? Unsaved edits may be lost.")) return;
  const response = await chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId });
  if (response?.error) return showStatus(response.error, true);
  await chrome.tabs.reload(tabId);
  location.reload();
});
if (!new URLSearchParams(location.search).has("tabId")) {
  chrome.tabs.onActivated.addListener(({ tabId: id, windowId }) => {
    void chrome.windows.getCurrent().then((window) => {
      if (window.id === windowId && id !== tabId) location.reload();
    });
  });
}
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id !== tabId) return;
  if (change.status === "loading" || change.url) snapshot++;
  if (change.url) location.reload();
  else if (change.status === "complete") void showBlocked(id);
});
void start();
