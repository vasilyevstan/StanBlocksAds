import { networkPath, networkPathHelp } from "../shared/filters.js";
import { getSettings, pausedEntry, saveSettings, siteExcluded, type Settings } from "../shared/settings.js";
import { countBlocks, type BlockedHost, type BlockedSource } from "../shared/stats.js";
import { toolbarTitle } from "../shared/toolbar.js";
import { tabChange } from "./tab-change.js";
import { validUserSelector } from "./selectors.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const selectorInput = $("selector") as HTMLInputElement;
const hostnameInput = $("hostname") as HTMLInputElement;
const pathInput = $("path") as HTMLInputElement;
const typeInput = $("resource-type") as HTMLSelectElement;
const topDomains = Boolean(chrome.declarativeNetRequest.RuleConditionKeys?.TOP_DOMAINS);
const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
let editor: chrome.runtime.Port | undefined;
let paused = false;
let tabId = -1;
// The tab this panel follows while it shows no website (for example a new tab), to start once it loads one.
let waitingTab: number | undefined;
let hostname = "";
let page: URL | undefined;
let panelSettings: Settings | undefined;
let matching = 0;
let previewing = false;
let inferred = false;
let live = false;
let blocks: { total: number; hosts: BlockedHost[]; sources: BlockedSource[] } | undefined;
let allowFrame: number | undefined;
let allowRequested = false;
let showAll = false;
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
  if (tab?.id === undefined || !tab.url || !/^https?:/.test(tab.url)) throw new Error("Open a website to use StanBlocksAds here.");
  return tab;
}

const ready = () => tabId >= 0 && Boolean(page);

async function sendToPage(message: object): Promise<void> {
  if (!ready()) throw new Error("This page is still loading.");
  await chrome.tabs.sendMessage(tabId, { ...message, tabId });
}

function showStatus(text: string, error = false): void {
  const status = $("status");
  status.textContent = text;
  status.classList.toggle("error", error);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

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
    $("matches").textContent = `${plural(matching, "matching element", "matching elements")}`;
    $("save-cosmetic").toggleAttribute("disabled", matching === 0);
    if (matching > 50) showStatus("Broad match: review every highlighted item before saving.");
    else if ($("status").classList.contains("error")) showStatus("");
  } catch (error) {
    await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
    matching = 0;
    $("matches").textContent = "Invalid selector";
    $("save-cosmetic").setAttribute("disabled", "");
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

// --- Site switch -------------------------------------------------------------

function applyState(settings: Settings): void {
  panelSettings = settings;
  if (!page) return;
  const entry = pausedEntry(settings, hostname);
  paused = siteExcluded(settings, page);
  const toggle = $("site-switch");
  toggle.setAttribute("aria-checked", String(!paused));
  toggle.toggleAttribute("disabled", paused && !entry);
  if (!paused) {
    $("switch-label").textContent = "Blocking on this site";
    $("switch-note").textContent = "Turning it off pauses blocking and hiding here, then reloads the page.";
  } else if (entry === hostname) {
    $("switch-label").textContent = "Paused on this site";
    $("switch-note").textContent = "Nothing is blocked or hidden here. Turning it on reloads the page.";
  } else if (entry) {
    $("switch-label").textContent = `Paused on ${entry}`;
    $("switch-note").textContent = `The pause covers ${entry} and its subdomains. Turning it on resumes all of them.`;
  } else {
    $("switch-label").textContent = "Skipped by My rules";
    $("switch-note").textContent = "Your rules turn blocking off here. Change them in Settings → My rules.";
  }
  $("pick").toggleAttribute("disabled", paused);
  $("stop-pick").toggleAttribute("disabled", paused);
  // While paused there is nothing to hide or block here; the switch explains the state.
  $("hide").hidden = paused;
  $("network").hidden = paused;
  if (paused) $("selection").hidden = true;
  $("health").textContent = `Level: ${settings.preset}. Change protection in Settings.`;
  renderNetwork();
  renderBlocks();
}

$("site-switch").addEventListener("click", async () => {
  if (!ready()) return;
  $("site-switch").setAttribute("disabled", "");
  const response = await chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId, url: page!.href });
  if (response?.error) {
    $("site-switch").removeAttribute("disabled");
    return showStatus(response.error, true);
  }
  await chrome.tabs.reload(tabId);
  location.reload();
});

// --- Counts and blocked sources ---------------------------------------------

const typeNames: Record<string, string> = {
  image: "images", script: "scripts", sub_frame: "frames", xmlhttprequest: "data", media: "media",
  stylesheet: "styles", font: "fonts", ping: "pings", websocket: "live data", object: "plugins", other: "other",
};

function allowFilter(host: string): string {
  return `@@||${host}^$${topDomains ? "top" : "domain"}=${hostname}`;
}

function renderBlocks(): void {
  const box = $("blocked");
  const stats = panelSettings?.controls.panelCount ?? true;
  box.hidden = !page || paused || (!stats && !allowRequested);
  if (box.hidden) return;
  $("total").hidden = !stats;
  if (!live) {
    $("sources-box").hidden = !allowRequested;
    $("allow-help").textContent = "To see what was blocked and allow it, give StanBlocksAds access to websites in Settings → Protection.";
    $("sources").replaceChildren();
    $("more-sources").hidden = true;
    return;
  }
  const total = blocks?.total ?? 0;
  $("total").textContent = total ? `${plural(total, "request", "requests")} blocked on this page` : "Nothing blocked on this page yet";
  // A split larger than the total is left over from the previous page; a smaller one lags behind.
  if (breakdownTotal > total) $("breakdown").hidden = true;
  if (breakdownTotal >= 0 && breakdownTotal !== total) refreshBreakdownSoon();
  const behind = !$("breakdown").hidden && breakdownTotal < total;
  $("count-note").textContent = $("breakdown").hidden
    ? "Blocked downloads only; hidden items are not counted."
    : [
      "Blocked downloads only; hidden items are not counted.",
      behind ? `The split covers ${plural(breakdownTotal, "request", "requests")}; click the shield to update it.` : "",
      panelSettings?.subscriptions.some((s) => s.id === "threats") ? "A threat match does not mean infection." : "",
    ].filter(Boolean).join(" ");
  const hosts = [...(blocks?.hosts ?? [])];
  const here = (entry: BlockedHost) => allowFrame !== undefined && allowFrame > 0 && entry.frameIds.includes(allowFrame);
  hosts.sort((a, b) => Number(here(b)) - Number(here(a)));
  $("sources-box").hidden = !hosts.length && !allowRequested;
  $("allow-help").textContent = hosts.length
    ? "Something missing? Allow its source on this site; the page reloads."
    : "Nothing was blocked on this page, so there is nothing to allow. If an ad space is hidden, turn blocking off for this site.";
  const allowed = new Set((panelSettings?.customFilters ?? "").split(/\r?\n/));
  const shown = showAll ? hosts : hosts.slice(0, 6);
  $("sources").replaceChildren(...shown.map((entry) => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.className = "host";
    // Let long server names wrap at dots, not mid-word.
    name.append(...entry.host.split(".").flatMap((part, i, parts) =>
      i < parts.length - 1 ? [`${part}.`, document.createElement("wbr")] : [part]));
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = `${here(entry) ? "In the item you right-clicked · " : ""}${entry.types.map((t) => typeNames[t] ?? t).join(", ")}`;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(entry.count);
    count.setAttribute("aria-label", plural(entry.count, "request", "requests"));
    const button = document.createElement("button");
    const done = allowed.has(allowFilter(entry.host));
    button.textContent = done ? "Allowed" : "Allow";
    button.disabled = done || !ready();
    button.setAttribute("aria-label", done ? `${entry.host} is allowed on ${hostname}` : `Allow ${entry.host} on ${hostname}`);
    button.addEventListener("click", () => void allowSource(entry.host));
    item.toggleAttribute("data-here", here(entry));
    item.append(name, count, button, kind);
    return item;
  }));
  $("more-sources").hidden = hosts.length <= 6;
  $("more-sources").textContent = showAll ? "Show fewer" : `Show all ${hosts.length}`;
}
$("more-sources").addEventListener("click", () => {
  showAll = !showAll;
  renderBlocks();
});

async function loadBlocks(): Promise<void> {
  if (!ready()) return;
  const response = await chrome.runtime.sendMessage({ type: "GET_TAB_BLOCKS", tabId }).catch(() => undefined);
  live = Boolean(response?.live);
  blocks = response?.blocks;
  renderBlocks();
}

let snapshot = 0;
// Total of the split currently shown; -1 when Chrome is not sharing matched rules.
let breakdownTotal = -1;
let breakdownAt = 0;
let breakdownTimer: ReturnType<typeof setTimeout> | undefined;
let breakdownRetries = 0;
// Chrome allows about 20 reads of matched rules per 10 minutes for the whole extension. While a page
// is still loading, re-read the split twice; after that a click on the shield updates it.
function refreshBreakdownSoon(): void {
  if (breakdownTimer || breakdownTotal < 0 || breakdownRetries >= 2) return;
  breakdownRetries++;
  breakdownTimer = setTimeout(() => {
    breakdownTimer = undefined;
    void showBreakdown();
  }, Math.max(0, breakdownAt + 3000 - Date.now()));
}
function resetBreakdownRetries(): void {
  breakdownRetries = 0;
  clearTimeout(breakdownTimer);
  breakdownTimer = undefined;
}

// Chrome only shares the per-list breakdown after a click on the shield (activeTab).
// Without site access this is also the only source of the total.
async function showBreakdown(): Promise<void> {
  if (!ready() || paused || !panelSettings?.controls.panelCount) return;
  const request = ++snapshot;
  const id = tabId;
  breakdownAt = Date.now();
  try {
    const [matches, report] = await Promise.all([
      chrome.declarativeNetRequest.getMatchedRules({ tabId: id }),
      fetch("report.json").then((response) => response.json()),
    ]);
    if (request !== snapshot || !panelSettings) return;
    const liveTotal = blocks?.total ?? 0;
    const count = countBlocks(matches.rulesMatchedInfo, report.lists, live ? liveTotal : undefined);
    // In live mode the split never covers more requests than the total above it.
    breakdownTotal = count.total;
    const threatsOn = panelSettings.subscriptions.some((s) => s.id === "threats");
    $("ads-count").textContent = String(count.ads);
    $("trackers-count").textContent = String(count.trackers);
    $("threats-count").textContent = threatsOn || count.threats ? String(count.threats) : "Off";
    $("threats-count").toggleAttribute("data-hit", count.threats > 0);
    $("other-count").textContent = String(count.other);
    $("breakdown").hidden = breakdownTotal < 0;
    if (!live) {
      $("total").textContent = `${plural(count.total, "request", "requests")} blocked on this page`;
      $("count-note").textContent = `Blocked downloads only; hidden items are not counted. ${threatsOn
        ? "A threat match does not mean infection." : "Turn on the threat list in Extra filters for threat counts."}`;
      await chrome.action.setTitle({ tabId: id, title: toolbarTitle(page!, panelSettings, count) }).catch(() => undefined);
    }
    renderBlocks();
  } catch (error) {
    if (request !== snapshot) return;
    breakdownTotal = -1;
    $("breakdown").hidden = true;
    if (live) return renderBlocks();
    const limited = /quota|MAX_GETMATCHEDRULES/i.test(String(error));
    $("total").textContent = limited ? "Counts paused for a moment" : "Click the shield to count";
    $("count-note").textContent = limited
      ? "Chrome limits how often counts can be read. They update on the next click of the shield."
      : "Chrome shares counts for this page after you click the StanBlocksAds shield in the toolbar. For live counts, give StanBlocksAds access to websites in Settings.";
    if (panelSettings && page) {
      await chrome.action.setTitle({ tabId: id, title: toolbarTitle(page, panelSettings, limited ? "limited" : "unavailable") })
        .catch(() => undefined);
    }
  }
}

async function allowSource(host: string): Promise<void> {
  try {
    if (!ready() || paused) return;
    const filter = allowFilter(host);
    const old = await getSettings();
    if (old.customFilters.split(/\r?\n/).includes(filter)) return showStatus(`${host} is already allowed on ${hostname}.`);
    const filters = `${old.customFilters}${old.customFilters ? "\n" : ""}${filter}`;
    await saveSettings({ ...old, customFilters: filters });
    previous = { kind: "network", before: old.customFilters, after: filters };
    $("undo").removeAttribute("disabled");
    allowRequested = false;
    allowFrame = undefined;
    showStatus(`Allowed ${host} on ${hostname}. The page is reloading. Undo is here, and the rule is listed in Settings → My rules.`);
    await chrome.tabs.reload(tabId);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

// --- Start and stay connected ------------------------------------------------

function connect(): void {
  const port = chrome.runtime.connect({ name: `editor:${tabId}` });
  editor = port;
  port.onMessage.addListener((message) => {
    if (message.type === "PICK_CONTEXT") void pick(message);
    if (message.type === "ALLOW_CONTEXT") void showAllow(message.frameId);
    if (message.type === "BLOCKS") {
      blocks = message.blocks;
      live = true;
      renderBlocks();
    }
    if (message.type === "REFRESH_COUNTS") {
      resetBreakdownRetries();
      void loadBlocks().then(showBreakdown);
    }
  });
  // The worker can restart at any time; reconnect so live counts and menu actions keep arriving.
  port.onDisconnect.addListener(() => {
    if (editor !== port) return;
    setTimeout(() => {
      if (editor !== port) return;
      connect();
      void loadBlocks();
    }, 200);
  });
}

async function showAllow(frameId: number): Promise<void> {
  allowRequested = true;
  allowFrame = frameId;
  showAll = false;
  await loadBlocks();
  if (paused) return showStatus("Blocking is already off on this site.");
  $("sources-box").scrollIntoView({ block: "start" });
  const first = $("sources").querySelector<HTMLButtonElement>("button:not(:disabled)");
  first?.focus();
  showStatus(first ? "Choose what to allow on this site. Ads often load from several servers." : $("allow-help").textContent ?? "");
}

async function start(): Promise<void> {
  try {
    const tab = await activeTab();
    const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (state.error) throw new Error(state.error);
    tabId = tab.id!;
    page = new URL(tab.url!);
    hostname = page.hostname;
    $("site").textContent = hostname;
    connect();
    applyState(state.settings);
    await loadBlocks();
    void showBreakdown();
    const preview = state.preview;
    if (!paused && preview?.tabId === tabId && preview.site === hostname) {
      $<HTMLDetailsElement>("network").open = true;
      hostnameInput.value = preview.hostname;
      pathInput.value = preview.path;
      typeInput.value = preview.resourceType;
      if (preview.status === "complete") networkCandidate = preview;
      setStep(preview.status === "complete" ? "tried" : "testing");
    }
    if (paused) showStatus("");
  } catch (error) {
    tabId = -1;
    page = undefined;
    const tabParam = Number(new URLSearchParams(location.search).get("tabId"));
    waitingTab = tabParam > 0 ? tabParam
      : (await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []))[0]?.id;
    $("site").textContent = "No website in this tab";
    $("switch-label").textContent = "Blocking on this site";
    $("switch-note").textContent = error instanceof Error ? error.message : String(error);
    for (const id of ["site-switch", "pick", "stop-pick", "test-network"]) $(id).setAttribute("disabled", "");
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings?.newValue && page) void getSettings().then(applyState);
});

// --- Hide an ad --------------------------------------------------------------

async function pick(context?: { type: string; frame: boolean; frameUrl?: string }) {
  try {
    if (!ready() || paused) return;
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
  if (!ready()) return;
  $("selection").hidden = true;
  selectorInput.value = "";
  await validateDraft();
  await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
  showStatus("Selection cleared.");
});
selectorInput.addEventListener("input", () => void validateDraft());
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!ready() || (sender.tab?.id !== undefined && sender.tab.id !== tabId) ||
      (message.tabId !== undefined && message.tabId !== tabId)) return;
  if (message.type === "PICKED_ELEMENT") {
    $("selection").hidden = false;
    if (networkStep() !== "testing") {
      if (message.resource) {
        hostnameInput.value = message.resource.hostname;
        pathInput.value = message.resource.path;
        typeInput.value = message.resource.resourceType;
        inferred = true;
      } else if (inferred) {
        hostnameInput.value = "";
        pathInput.value = "";
        inferred = false;
      }
      networkCandidate = undefined;
      setStep("edit");
    }
    selectorInput.value = message.selector;
    matching = message.count;
    $("matches").textContent = plural(matching, "matching element", "matching elements");
    $("save-cosmetic").toggleAttribute("disabled", matching === 0);
    showStatus("Selection ready. Preview it before you keep it hidden.");
    void validateDraft();
  } else if (message.type === "PICKER_CANCELLED") {
    showStatus("Picking cancelled.");
  } else if (message.type === "PREVIEW_COUNT") {
    $("matches").textContent = plural(message.count, "matching element", "matching elements");
  } else if (message.type === "NETWORK_TEST_DONE") {
    if (message.completed && message.site === hostname) {
      networkCandidate = message;
      setStep("tried");
      showStatus("Test finished; the page loaded once without it. The temporary block is already gone.");
    } else {
      networkCandidate = undefined;
      setStep("edit");
      showStatus("Test stopped. Nothing was saved.");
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

for (const [id, type] of [["wider", "ANCESTOR_SELECTOR"], ["narrower", "NARROW_SELECTOR"], ["similar", "SIMILAR_SELECTOR"]]) {
  $(id).addEventListener("click", async () => {
    if (!ready()) return;
    const response = await chrome.tabs.sendMessage(tabId, { type, selector: selectorInput.value });
    if (response?.selector) { selectorInput.value = response.selector; await validateDraft(); }
  });
}

$("save-cosmetic").addEventListener("click", async () => {
  try {
    if (!ready()) return;
    const selector = selectorInput.value.trim();
    if (paused || !matching || !validUserSelector(selector) || matching > 100) throw new Error("Choose a selector matching 1 to 100 elements.");
    const old = await getSettings();
    if (!old.features.cosmetic) throw new Error("Turn on page cleanup in Settings → Protection to keep items hidden.");
    if (old.customCosmetic.some((r) => r.hostname === hostname && r.selector === selector)) throw new Error("This item is already hidden on this site.");
    if (matching > 50 && !confirm(`Hide all ${matching} matching elements on ${hostname}?`)) return;
    const permission = await chrome.permissions.request({ origins: [`https://*.${hostname}/*`, `http://*.${hostname}/*`] });
    if (!permission) throw new Error("Site access was not granted; nothing was saved.");
    const current = await getSettings();
    const settings = { ...current, customCosmetic: [...current.customCosmetic, { hostname, selector }] };
    await saveSettings(settings);
    previous = { kind: "cosmetic", selector };
    $("undo").removeAttribute("disabled");
    await sendToPage({ type: "COMMIT_COSMETIC", selector });
    $("selection").hidden = true;
    selectorInput.value = "";
    await validateDraft();
    showStatus("Kept hidden on this site. Undo is available here.");
  } catch (error) { showStatus(error instanceof Error ? error.message : String(error), true); }
});
$("undo").addEventListener("click", async () => {
  if (!previous || !ready()) return;
  const current = await getSettings();
  if (previous.kind === "cosmetic") {
    const { selector } = previous;
    await saveSettings({ ...current, customCosmetic: current.customCosmetic.filter((r) =>
      r.hostname !== hostname || r.selector !== selector) });
    await sendToPage({ type: "UNDO_COSMETIC" }).catch(() => undefined);
  } else {
    if (current.customFilters !== previous.after) return showStatus("Rules changed in Settings since then. Edit them in My rules instead.", true);
    await saveSettings({ ...current, customFilters: previous.before });
  }
  previous = undefined;
  $("undo").setAttribute("disabled", "");
  showStatus("Last saved change undone. Reload the page to see the result.");
});

// --- Block where an ad comes from --------------------------------------------

type Step = "edit" | "testing" | "tried";
const networkStep = () => $("network").dataset.step as Step;
function setStep(step: Step): void {
  $("network").dataset.step = step;
  renderNetwork();
}

function describeNetwork(): { text: string; valid: boolean } {
  if (!topDomains) return { text: "Blocking a source needs Chrome 145 or newer.", valid: false };
  const host = hostnameInput.value.trim().toLowerCase();
  const path = pathInput.value.trim();
  if (!host) return { text: "Enter the ad server to continue.", valid: false };
  if (!hostPattern.test(host)) return { text: "Use only the server name, such as ads.example.com: letters, digits, dots and dashes.", valid: false };
  if (path && !networkPath.test(path)) return { text: networkPathHelp, valid: false };
  const what = typeInput.selectedOptions[0]?.textContent?.toLowerCase() ?? "files";
  return { text: `Blocks ${what} from ${host}${path ? `${path}…` : ""} on ${hostname || "this site"}.`, valid: true };
}

function renderNetwork(): void {
  const step = networkStep();
  const { text, valid } = describeNetwork();
  $("network-summary").textContent = text;
  const off = !ready() || paused;
  for (const input of [hostnameInput, pathInput, typeInput]) input.disabled = off || step === "testing";
  $("test-network").hidden = step !== "edit";
  $("test-network").toggleAttribute("disabled", off || !valid);
  $("network-note").hidden = step !== "edit";
  $("save-network").hidden = step !== "tried";
  $("save-network").toggleAttribute("disabled", off || !networkCandidate);
  $("save-network").textContent = `Keep blocking on ${hostname || "this site"}`;
  $("tried-question").hidden = step !== "tried";
  $("cancel-network").hidden = step === "edit";
  $("cancel-network").textContent = step === "testing" ? "Stop test" : "Discard";
}

for (const input of [hostnameInput, pathInput, typeInput]) input.addEventListener("input", () => {
  inferred = false;
  networkCandidate = undefined;
  if (networkStep() === "tried") void chrome.runtime.sendMessage({ type: "CANCEL_NETWORK_PREVIEW", tabId });
  setStep("edit");
});
$("test-network").addEventListener("click", async () => {
  if (!ready() || !describeNetwork().valid) return;
  await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
  $("selection").hidden = true;
  selectorInput.value = "";
  await validateDraft();
  setStep("testing");
  showStatus("Reloading this tab without it…");
  const response = await chrome.runtime.sendMessage({
    type: "START_NETWORK_PREVIEW", tabId, site: hostname, hostname: hostnameInput.value.trim(),
    path: pathInput.value.trim(), resourceType: typeInput.value,
  });
  if (response?.error) {
    setStep("edit");
    return showStatus(response.error, true);
  }
  const { preview } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  if (preview?.status === "complete" && preview.tabId === tabId && preview.site === hostname && networkStep() === "testing") {
    networkCandidate = preview;
    setStep("tried");
    showStatus("Test finished; the page loaded once without it. The temporary block is already gone.");
  }
});
$("cancel-network").addEventListener("click", async () => {
  if (!ready()) return;
  const wasTried = networkStep() === "tried";
  const response = await chrome.runtime.sendMessage({ type: "CANCEL_NETWORK_PREVIEW", tabId });
  networkCandidate = undefined;
  setStep("edit");
  if (response?.error) showStatus(response.error, true);
  else showStatus(wasTried ? "Discarded; nothing was saved. Reload the page to bring back what the test blocked."
    : "Test stopped; nothing was saved.");
});
$("save-network").addEventListener("click", async () => {
  try {
    if (!ready()) return;
    if (!networkCandidate || networkCandidate.tabId !== tabId || networkCandidate.site !== hostname) {
      throw new Error("Try it in this tab first.");
    }
    const { preview } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (preview?.tabId !== tabId || preview.status !== "complete" || preview.filter !== networkCandidate.filter ||
        preview.hostname !== hostnameInput.value.trim().toLowerCase() || preview.path !== pathInput.value.trim() ||
        preview.resourceType !== typeInput.value) throw new Error("The test expired or the fields changed. Try it again.");
    const rule = networkCandidate.filter;
    const summary = describeNetwork().text.replace(/^Blocks/, "Now blocking").replace(/\.$/, "");
    const old = await getSettings();
    if (old.customFilters.split(/\r?\n/).includes(rule)) throw new Error("This source is already blocked on this site.");
    const filters = `${old.customFilters}${old.customFilters ? "\n" : ""}${rule}`;
    await saveSettings({ ...old, customFilters: filters });
    previous = { kind: "network", before: old.customFilters, after: filters };
    $("undo").removeAttribute("disabled");
    await chrome.runtime.sendMessage({ type: "CANCEL_NETWORK_PREVIEW", tabId });
    networkCandidate = undefined;
    setStep("edit");
    showStatus(`${summary} in every tab. Undo is here, and the rule is listed in Settings → My rules.`);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
});

$("settings").addEventListener("click", () => void chrome.runtime.openOptionsPage());
if (!new URLSearchParams(location.search).has("tabId")) {
  chrome.tabs.onActivated.addListener(({ tabId: id, windowId }) => {
    void chrome.windows.getCurrent().then((window) => {
      if (window.id === windowId && id !== tabId) location.reload();
    });
  });
}
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  const url = change.url ?? (change.status ? tab.url : undefined);
  if (tabId < 0 && id === waitingTab && url && /^https?:/.test(url)) return location.reload();
  if (id !== tabId) return;
  if (change.status === "loading" || change.url) {
    snapshot++;
    resetBreakdownRetries();
  }
  // A different site gets a fresh panel; same-site navigation keeps drafts and counts in place.
  const next = tabChange(change, tab.url, page);
  if (next.action === "reload") return location.reload();
  if (next.action === "same-site") {
    page = next.page;
    if (panelSettings) applyState(panelSettings);
  }
  if (change.status === "complete") void showBreakdown();
});
renderNetwork();
void start();
