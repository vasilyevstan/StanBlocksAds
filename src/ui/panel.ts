import { getSettings, saveSettings } from "../shared/settings.js";
import { convertFilters } from "../shared/filters.js";
import { validUserSelector } from "./selectors.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const selectorInput = $("selector") as HTMLInputElement;
const hostnameInput = $("hostname") as HTMLInputElement;
let tabId = -1;
let hostname = "";
let matching = 0;
let previewing = false;
let previous: Awaited<ReturnType<typeof getSettings>> | undefined;
let networkCandidate: {
  hostname: string; site: string; tabId: number; resourceType: string;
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
    matching = 0;
    $("matches").textContent = "Invalid selector";
    $("save-cosmetic").setAttribute("disabled", "");
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

async function start(): Promise<void> {
  try {
    const tab = await activeTab();
    tabId = tab.id!;
    hostname = new URL(tab.url!).hostname;
    $("site").textContent = hostname;
    const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (state.error) throw new Error(state.error);
    const paused = state.settings.pausedSites.includes(hostname);
    $("pause-site").textContent = paused ? "Resume this site" : "Pause this site";
    $("pause-site").setAttribute("aria-pressed", String(paused));
    $("health").textContent = `Lists active: ${state.enabled.join(", ") || "none"}.${state.health?.unavailable?.length ? ` Not enabled: ${state.health.unavailable.join(", ")} (rule capacity).` : ""} Settings are local.`;
    const preview = state.preview as {
      hostname: string; site: string; tabId: number; resourceType: string; status: string;
    } | undefined;
    if (preview?.status === "complete" && preview.tabId === tabId && preview.site === hostname) {
      networkCandidate = { hostname: preview.hostname, site: preview.site, tabId, resourceType: preview.resourceType };
      hostnameInput.value = preview.hostname;
      ($("resource-type") as HTMLSelectElement).value = preview.resourceType;
      $("save-network").removeAttribute("disabled");
    }
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
    $("pick").setAttribute("disabled", "");
  }
}

$("pick").addEventListener("click", async () => {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
    await sendToPage({ type: "START_PICKER" });
    showStatus("Click an item on the page, or press Escape to cancel.");
  } catch (error) {
    showStatus(`Picker unavailable: ${String(error)}`, true);
  }
});
$("stop-pick").addEventListener("click", () => void sendToPage({ type: "STOP_PICKER" }));
selectorInput.addEventListener("input", () => void validateDraft());
chrome.runtime.onMessage.addListener((message, sender) => {
  if ((sender.tab?.id !== undefined && sender.tab.id !== tabId) ||
      (message.tabId !== undefined && message.tabId !== tabId)) return;
  if (message.type === "PICKED_ELEMENT") {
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
      networkCandidate = {
        hostname: message.hostname, site: message.site, tabId, resourceType: message.resourceType,
      };
      $("hostname").setAttribute("value", message.hostname);
      $("save-network").removeAttribute("disabled");
      showStatus(`Test finished; the temporary block is removed. Save affects all tabs on ${message.site}.`);
    } else {
      networkCandidate = undefined;
      $("save-network").setAttribute("disabled", "");
      showStatus("Network test finished. The temporary block has been removed.");
    }
  }
});

$("before-after").addEventListener("click", async () => {
  const selector = selectorInput.value.trim();
  if (!validUserSelector(selector)) return showStatus("Choose a valid selector first.", true);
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
    if (!validUserSelector(selector) || matching > 100) throw new Error("Narrow the selector to at most 100 matches.");
    const permission = await chrome.permissions.request({ origins: [`https://${hostname}/*`, `http://${hostname}/*`] });
    if (!permission) throw new Error("Site access was not granted; the rule was not saved.");
    previous = await getSettings();
    const settings = { ...previous, customCosmetic: [...previous.customCosmetic, { hostname, selector }] };
    await saveSettings(settings);
    $("undo").removeAttribute("disabled");
    showStatus("Rule saved for this site. Undo is available in this panel.");
  } catch (error) { showStatus(String(error), true); }
});
$("undo").addEventListener("click", async () => {
  if (!previous) return;
  await saveSettings(previous);
  previous = undefined;
  $("undo").setAttribute("disabled", "");
  showStatus("Last saved change undone.");
});
$("test-network").addEventListener("click", async () => {
  if (!confirm("This reloads the page and may discard unsaved form data. Continue?")) return;
  const resourceType = ($("resource-type") as HTMLSelectElement).value;
  const response = await chrome.runtime.sendMessage({
    type: "START_NETWORK_PREVIEW", tabId, hostname: hostnameInput.value.trim(), resourceType,
  });
  if (response?.error) showStatus(response.error, true);
  else {
    const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    const preview = state.preview;
    if (preview?.status === "complete" && preview.tabId === tabId && preview.site === hostname) {
      networkCandidate = {
        hostname: preview.hostname, site: preview.site, tabId, resourceType: preview.resourceType,
      };
      $("save-network").removeAttribute("disabled");
      showStatus(`Test finished. Save affects all tabs on ${hostname}.`);
    } else {
      networkCandidate = { hostname: hostnameInput.value.trim().toLowerCase(), site: hostname, tabId, resourceType };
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
  else showStatus("Temporary network rule removed.");
});
$("save-network").addEventListener("click", async () => {
  try {
    if (!networkCandidate || networkCandidate.tabId !== tabId || networkCandidate.site !== hostname) {
      throw new Error("Run the tab-only test on this site before saving a network rule.");
    }
    if (!confirm(`This block will affect all tabs on ${hostname}. Save it?`)) return;
    const rule = `||${networkCandidate.hostname}^$domain=${networkCandidate.site},${networkCandidate.resourceType}`;
    const old = await getSettings();
    const filters = `${old.customFilters}${old.customFilters ? "\n" : ""}${rule}`;
    const conversion = convertFilters(filters, 100000);
    if (conversion.lineErrors.length) throw new Error("The generated rule did not pass validation.");
    const oldRules = convertFilters(old.customFilters, 100000).network;
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: oldRules.map((item) => item.id),
      addRules: conversion.network,
    });
    previous = old;
    await saveSettings({ ...old, customFilters: filters });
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
  const response = await chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId });
  if (response?.error) return showStatus(response.error, true);
  $("pause-site").textContent = response.paused ? "Resume this site" : "Pause this site";
  $("pause-site").setAttribute("aria-pressed", String(response.paused));
  showStatus(response.paused ? "Filtering paused for this site. Reload to update existing page elements." : "Filtering resumed for this site. Reload to update existing page elements.");
});
void start();
