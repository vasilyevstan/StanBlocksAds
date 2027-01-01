import { convertFilters, hidingOff, networkPath, networkPathHelp } from "../shared/filters.js";
import { domainMatches, getSettings, pausedEntry, pauseTime, saveSettings, siteExcluded, type Settings } from "../shared/settings.js";
import { countBlocks, sortBlocks, type BlockedHost, type BlockedSource, type Group, type HiddenSection, type ListInfo, type SortedBlocks } from "../shared/stats.js";
import { blockedWhat, categoryPhrases, describeHost, groupByService, oftenNeeded, type Entities, type HostInfo } from "../shared/entities.js";
import { addLine, hideSources, hidingOffEntry, insertLine, lineIndex, readRules, removeLine, type RuleItem } from "../shared/my-rules.js";
import { toolbarTitle } from "../shared/toolbar.js";
import { tabChange } from "./tab-change.js";
import { validUserSelector } from "./selectors.js";
import { showRelease } from "./footer.js";
import { pageChecks } from "./page-checks.js";

showRelease();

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
// A few words of the picked item, saved with the hide so My rules can name it.
let draftText = "";
let previewing = false;
let inferred = false;
let live = false;
// This page opened before StanBlocksAds was installed or updated: it has no counts until it loads again.
let stale = false;
// Counts the next page load: results read for an earlier page are dropped.
let pageGen = 0;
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
const resetPageChecks = pageChecks(() => ready() ? { tabId, url: page!.href, generation: pageGen } : undefined);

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
    draftText = typeof response?.text === "string" ? response.text.slice(0, 60) : "";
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
  const until = entry && settings.pauseExpires[entry] ? ` until ${pauseTime(settings.pauseExpires[entry])}` : "";
  if (!paused) {
    $("switch-label").textContent = "Blocking on this site";
    $("switch-note").textContent = "Pauses blocking and hiding here, then reloads the page.";
  } else if (entry === hostname) {
    $("switch-label").textContent = `Paused on this site${until}`;
    $("switch-note").textContent = "Resumes blocking and hiding, then reloads the page.";
  } else if (entry) {
    $("switch-label").textContent = `Paused on ${entry}${until}`;
    $("switch-note").textContent = `The pause covers ${entry} and its subdomains. Turning it on resumes all of them.`;
  } else {
    $("switch-label").textContent = "Skipped by My rules";
    $("switch-note").textContent = "Your rules turn blocking off here. Change them in Settings → My rules.";
  }
  $("pick").toggleAttribute("disabled", paused);
  $("stop-pick").toggleAttribute("disabled", paused);
  // List hiding can be off here while blocking stays on; your own hides still apply.
  const hidingEntry = hidingOffEntry(settings.customFilters, hostname);
  // Other forms, such as @@$elemhide,domain=a|b, are changed in My rules.
  const otherForm = !hidingEntry && hidingOff(convertFilters(settings.customFilters.split(/\r?\n/)
    .filter((line) => /\$.*\b(?:elemhide|ehide)\b/i.test(line)).join("\n")).cosmetic, hostname) === "all";
  $("site-options").hidden = paused;
  $("hiding-box").hidden = !settings.features.cosmetic;
  $<HTMLButtonElement>("pause-hour").disabled = false;
  const hiding = $<HTMLInputElement>("hiding-switch");
  hiding.checked = !hidingEntry && !otherForm;
  hiding.disabled = otherForm;
  $("hiding-label").textContent = otherForm ? "Hide sections from filter lists (off by a rule in My rules)"
    : hidingEntry && hidingEntry.site !== hostname ? `Hide sections from filter lists (off on ${hidingEntry.site})`
      : "Hide sections from filter lists";
  // While paused there is nothing to hide or block here; the switch explains the state.
  $("hide").hidden = paused;
  $("network").hidden = paused;
  $("page-tools").hidden = paused;
  if (paused) {
    picking = false;
    showSelection(false);
  }
  $("health").textContent = `Level: ${settings.preset}. Threat list: ${settings.subscriptions.some((s) => s.id === "threats") ? "on" : "off"}. Change protection in Settings.`;
  resetPageChecks();
  renderNetwork();
  renderBlocks();
  renderHidden();
}

async function switchSite(button: HTMLElement, minutes?: number) {
  if (!ready()) return;
  button.setAttribute("disabled", "");
  const response = await chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId, url: page!.href, minutes });
  if (response?.error) {
    button.removeAttribute("disabled");
    return showStatus(response.error, true);
  }
  await chrome.tabs.reload(tabId);
  location.reload();
}
$("site-switch").addEventListener("click", () => void switchSite($("site-switch")));
$("pause-hour").addEventListener("click", () => void switchSite($("pause-hour"), 60));

$("hiding-switch").addEventListener("change", async () => {
  if (!ready()) return;
  const input = $<HTMLInputElement>("hiding-switch");
  input.disabled = true;
  const response = await chrome.runtime.sendMessage({ type: "TOGGLE_HIDING", tabId, url: page!.href });
  if (response?.error) {
    input.checked = !input.checked;
    input.disabled = false;
    return showStatus(response.error, true);
  }
  await chrome.tabs.reload(tabId);
  location.reload();
});

// --- Counts and blocked sources ---------------------------------------------

function allowFilter(host: string): string {
  return `@@||${host}^$${topDomains ? "top" : "domain"}=${hostname}`;
}

const groupNames: [Group, string][] = [
  ["ads", "Ads"], ["trackers", "Trackers"], ["threats", "Potential threats"], ["other", "Other blocks"], ["unsorted", "Not sorted yet"],
];
// Groups and servers the user opened stay open while live counts update.
const openGroups = new Set<Group>();
const openServers = new Set<string>();
const wholeGroups = new Set<Group | "all">();
const here = (entry: BlockedHost) => allowFrame !== undefined && allowFrame > 0 && entry.frameIds.includes(allowFrame);
const hereFirst = (hosts: BlockedHost[]) => [...hosts].sort((a, b) => Number(here(b)) - Number(here(a)));
const allowedFilters = () => new Set((panelSettings?.customFilters ?? "").split(/\r?\n/));

// Company data is not needed in counts-only mode.
let names: Entities | undefined;
let namesLoad: Promise<void> | undefined;
function loadNames(): void {
  namesLoad ??= fetch("data/entities.json").then((response) => response.ok ? response.json() : undefined).then((db: Entities | undefined) => {
    names = db;
    if (db) renderBlocks();
  }).catch(() => undefined);
}
const regions = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return undefined; } })();
// The registrable part of a host, near enough for "part of the site you're on": news.bbc.co.uk -> bbc.co.uk.
function siteOf(host: string) {
  const labels = host.split(".");
  const short = labels.length > 2 && labels.at(-1)!.length === 2 && labels.at(-2)!.length <= 3;
  return labels.slice(short ? -3 : -2).join(".");
}
// Ad or tracking wording comes from the list that blocked it, otherwise from what the server is.
function wording(group: Group, info?: HostInfo): Group {
  if (group !== "other" && group !== "unsorted") return group;
  if (info?.category === "advertising" || info?.category === "pornvertising") return "ads";
  return info?.category === "site_analytics" ? "trackers" : group;
}
const listReason: Partial<Record<Group, string>> = {
  ads: "Your filter lists block it as an ad server.", trackers: "Your filter lists block it as a tracker.",
  threats: "Your filter lists block it as a potential threat.",
};

function paragraph(...parts: (string | Node)[]) {
  const element = document.createElement("p");
  element.append(...parts);
  return element;
}
function bold(text: string) {
  const element = document.createElement("strong");
  element.textContent = text;
  return element;
}
function hostName(host: string) {
  // A long server name may wrap once, before the site it belongs to: securepubads.g.⏎doubleclick.net.
  const site = siteOf(host);
  return host.length > site.length ? [host.slice(0, -site.length), document.createElement("wbr"), site] : [host];
}

function serverDetail(entry: BlockedHost, info: HostInfo | undefined, group: Group): HTMLElement[] {
  const parts: HTMLElement[] = [paragraph(bold(plural(entry.count, "request", "requests")), " blocked from ", bold(entry.host), ".")];
  const about: HTMLElement[] = [];
  if (info?.company) {
    const country = info.country && regions?.of(info.country);
    about.push(paragraph("Run by ", bold(info.company), country ? ` (${country}).` : "."));
  }
  if (info) {
    about.push(paragraph(`Category: ${info.categoryName}. ${categoryPhrases[info.category] ?? ""}${
      oftenNeeded.has(info.category) ? " Sites sometimes need this to work." : ""}`));
    if (info.about) about.push(paragraph(info.about));
  } else {
    about.push(paragraph(`This server isn’t in Ghostery’s tracker database, so its owner is unknown. ${listReason[group] ?? "Your filter lists block it."}`));
  }
  if (siteOf(entry.host) === siteOf(hostname)) about.push(paragraph(`It’s part of ${siteOf(hostname)}, the site you’re on.`));
  if (group === "threats") parts.push(paragraph("A match does not mean your computer is infected."));
  const requests = [...(entry.requests ?? [])].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path) || a.type.localeCompare(b.type));
  if (requests.length) {
    const files = document.createElement("ul");
    files.className = "files";
    files.setAttribute("aria-label", `Blocked requests from ${entry.host}`);
    files.append(...requests.map((request) => {
      const item = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = request.path;
      const kind = document.createElement("span");
      kind.className = "kind";
      kind.textContent = blockedWhat(wording(group, info), [request.type]);
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = plural(request.count, "request", "requests");
      item.append(code, kind, count);
      return item;
    }));
    parts.push(paragraph(bold("Blocked requests"), " (paths without query strings)"), files);
  } else if (entry.paths.length) {
    const files = document.createElement("ul");
    files.className = "files";
    files.append(...entry.paths.map((path) => {
      const item = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = path;
      item.append(code);
      return item;
    }));
    parts.push(paragraph(bold("Previously recorded paths"), " (counts unavailable)"), files);
  }
  const missing = entry.count - requests.reduce((sum, request) => sum + request.count, 0);
  if (missing > 0) parts.push(paragraph(`${plural(missing, "request has", "requests have")} no recorded paths. Reload to start fresh. Limits: 50 path entries per server and 1,000 per page; frames and request types count separately.`));
  if (info?.link) {
    const link = document.createElement("a");
    link.href = info.link;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = `${info.company ?? info.tracker} ${info.privacy ? "privacy policy" : "website"}`;
    const note = document.createElement("span");
    note.className = "visually-hidden";
    note.textContent = " (opens in a new tab)";
    link.append(note);
    about.push(paragraph(link));
  }
  const details = document.createElement("details");
  details.className = "company-info";
  const summary = document.createElement("summary");
  summary.textContent = "About this server";
  details.append(summary, ...about);
  parts.push(details);
  parts.push(paragraph(`Allow lets ${entry.host} load on ${hostname} only. The page reloads.`));
  return parts;
}

function sourceItem(entry: BlockedHost, allowed: Set<string>, group: Group): HTMLLIElement {
  loadNames();
  const info = names ? describeHost(names, entry.host) : undefined;
  const key = `${group}|${entry.host}`;
  const open = openServers.has(key);
  const item = document.createElement("li");
  const toggle = document.createElement("button");
  toggle.className = "server";
  toggle.dataset.focusKey = `server:${key}`;
  toggle.setAttribute("aria-expanded", String(open));
  const detailId = `server-${group}-${entry.host.replace(/[^a-z0-9-]/gi, "-")}`;
  toggle.setAttribute("aria-controls", detailId);
  const name = document.createElement("span");
  name.className = "host";
  name.append(...(info ? [info.tracker] : hostName(entry.host)));
  const kind = document.createElement("span");
  kind.className = "kind";
  kind.append(`${here(entry) ? "In the item you right-clicked · " : ""}${blockedWhat(wording(group, info), entry.types)} · `,
    ...(info ? hostName(entry.host) : ["Owner unknown"]));
  toggle.append(name, kind);
  toggle.addEventListener("click", () => {
    if (openServers.has(key)) openServers.delete(key);
    else openServers.add(key);
    renderBlocks();
  });
  const count = document.createElement("span");
  count.className = "count";
  count.textContent = String(entry.count);
  count.setAttribute("aria-label", plural(entry.count, "request", "requests"));
  const button = document.createElement("button");
  button.className = "allow";
  const done = allowed.has(allowFilter(entry.host));
  button.textContent = done ? "Allowed" : "Allow";
  button.disabled = done || !ready();
  button.setAttribute("aria-label", done ? `${entry.host} is allowed on ${hostname}` : `Allow ${entry.host} on ${hostname}`);
  button.addEventListener("click", () => void allowSource(entry.host));
  const detail = document.createElement("div");
  detail.className = "server-detail";
  detail.id = detailId;
  detail.hidden = !open;
  if (open) detail.append(...serverDetail(entry, info, group));
  item.dataset.host = entry.host;
  item.toggleAttribute("data-here", here(entry));
  item.append(toggle, count, button, detail);
  return item;
}

// Live counts re-render these lists several times a second while a page loads; keep focus on the same
// control in the same group (a server can be listed under two types).
function keepFocus(render: () => void): void {
  const active = document.activeElement;
  const key = (el: Element) => (el as HTMLElement).dataset.focusKey ??
    `${el.closest<HTMLElement>("[data-group]")?.dataset.group ?? ""}|${el.tagName}|${el.getAttribute("aria-label") ?? ""}`;
  const focused = active && $("blocked").contains(active) ? key(active) : undefined;
  render();
  if (!focused || active?.isConnected) return;
  [...$("blocked").querySelectorAll<HTMLElement>("button, summary")]
    .find((el) => key(el) === focused && el.checkVisibility())?.focus();
}

function moreButton(group: Group | "all", total: number, label: string) {
  const button = document.createElement("button");
  button.className = "quiet more";
  button.dataset.focusKey = `more:${group}`;
  const whole = wholeGroups.has(group);
  button.textContent = whole ? "Show fewer" : `Show all ${total} ${label}`;
  button.addEventListener("click", () => {
    if (whole) wholeGroups.delete(group);
    else wholeGroups.add(group);
    renderBlocks();
  });
  return button;
}

function renderBreakdown(counts: Record<Group, number>, groups?: SortedBlocks["groups"]): void {
  const threatsOn = panelSettings?.subscriptions.some((s) => s.id === "threats") ?? false;
  const allowed = allowedFilters();
  $("breakdown").replaceChildren(...groupNames.flatMap(([group, label]) => {
    const count = counts[group];
    if (group === "unsorted" && !count) return [];
    const item = document.createElement("li");
    item.dataset.group = group;
    item.hidden = !count && group !== "ads" && group !== "trackers";
    if (group === "unsorted" && !matched) label = "Unclassified";
    const name = document.createElement("span");
    name.className = "label";
    name.textContent = label;
    const value = document.createElement("span");
    value.className = "n";
    value.id = `${group}-count`;
    // Without the optional threat list nothing is checked; "Off" read as protection being off.
    const unchecked = group === "threats" && !threatsOn && !count;
    value.textContent = unchecked ? "Not checked" : String(count);
    value.toggleAttribute("data-unchecked", unchecked);
    value.toggleAttribute("data-hit", group === "threats" && count > 0);
    const hosts = groups?.[group] ?? [];
    if (!hosts.length) {
      item.className = "group-row";
      item.append(name, value);
      return [item];
    }
    const details = document.createElement("details");
    details.open = openGroups.has(group);
    details.addEventListener("toggle", () => {
      if (details.open) openGroups.add(group);
      else openGroups.delete(group);
    });
    const summary = document.createElement("summary");
    summary.className = "group-row";
    summary.dataset.group = group;
    summary.dataset.focusKey = `group:${group}`;
    summary.setAttribute("aria-label", `${label}: ${plural(count, "blocked request", "blocked requests")}`);
    summary.append(name, value);
    const note = paragraph(`${plural(count, "request", "requests")} blocked across ${plural(hosts.length, "server", "servers")}.`);
    note.className = "hint group-note";
    const missing = count - hosts.reduce((sum, host) => sum + host.count, 0);
    if (missing > 0) note.append(` ${plural(missing, "request has", "requests have")} no recorded server details.`);
    const list = document.createElement("ul");
    list.className = "sources";
    list.setAttribute("aria-label", `${label} blocked on ${hostname}`);
    const ordered = hereFirst(hosts);
    list.append(...(wholeGroups.has(group) ? ordered : ordered.slice(0, 8)).map((entry) => sourceItem(entry, allowed, group)));
    details.append(summary, note, list);
    if (ordered.length > 8) details.append(moreButton(group, ordered.length, "servers"));
    item.append(details);
    return [item];
  }));
}

function renderSourceList(hosts: BlockedHost[]): void {
  const allowed = allowedFilters();
  const ordered = hereFirst(hosts);
  $("sources").replaceChildren(...(showAll ? ordered : ordered.slice(0, 8)).map((entry) => sourceItem(entry, allowed, "unsorted")));
  $("more-sources").hidden = ordered.length <= 8;
  $("more-sources").textContent = showAll ? "Show fewer" : `Show all ${ordered.length} servers`;
}

function renderBlocks(): void {
  renderAllowed();
  const box = $("blocked");
  const stats = panelSettings?.controls.panelCount ?? true;
  box.hidden = !page || paused || (!stats && !allowRequested);
  if (box.hidden) return;
  $("count-help").hidden = !stats;
  $("classification-note").hidden = true;
  countStatus("");
  $("total").hidden = !stats;
  $("reload-box").hidden = !stale;
  if (stale) {
    $("total").textContent = "Reload to count this page";
    $("count-note").textContent = "This page opened before StanBlocksAds was installed or updated, so it has no counts for it.";
    for (const id of ["breakdown", "see-blocked-box", "sources-box"]) $(id).hidden = true;
    return;
  }
  $("see-blocked-box").hidden = live;
  if (!live) {
    $("sources-box").hidden = !allowRequested;
    $("allow-help").textContent = "Choose Enable request details to see servers and paths.";
    $("sources").replaceChildren();
    $("more-sources").hidden = true;
    renderLastCheck();
    return;
  }
  const total = blocks?.total ?? 0;
  $("total").textContent = total ? `${plural(total, "request", "requests")} blocked on this page` : "Nothing blocked on this page yet";
  const hosts = blocks?.hosts ?? [];
  const serviceBased = stats && !matched;
  const sorted = stats ? matched ? sortBlocks({ total, sources: blocks?.sources ?? [] }, matched.matches, matched.lists)
    : groupByService(total, hosts, names) : undefined;
  $("classification-note").hidden = !serviceBased;
  if (sorted?.waiting) refreshBreakdownSoon();
  keepFocus(() => {
    $("breakdown").hidden = !sorted;
    if (sorted) renderBreakdown(sorted.counts, sorted.groups);
    renderSourceList(sorted ? [] : hosts);
  });
  $("sources-box").hidden = Boolean(sorted) || (!hosts.length && !allowRequested);
  $("allow-help").textContent = hosts.length
    ? "Something missing? Allow its source on this site; the page reloads."
    : "Nothing was blocked on this page, so there is nothing to allow. If an ad space is hidden, turn blocking off for this site.";
  $("count-note").textContent = [
    sorted && hosts.length ? "Open a type to see its servers. Allow one if something on the page is missing; the page reloads." : "",
    "Counts are requests, not unique trackers or companies; repeated requests count separately. Hidden items are not counted.",
    total > hosts.reduce((sum, host) => sum + host.count, 0) ? "Some requests have no recorded server details." : "",
    sorted?.waiting ? "Click the shield to sort new blocks." : "",
    serviceBased ? "Categories use known service roles, not matched filter rules. Unknown sources remain unclassified. Click the shield for filter-list categories." : "",
    sorted && panelSettings?.subscriptions.some((s) => s.id === "threats") ? "A threat match does not mean infection." : "",
  ].filter(Boolean).join(" ");
}
function countStatus(text: string): void {
  $("count-status").textContent = text;
  $("count-status").hidden = !text;
}
$("more-sources").addEventListener("click", () => {
  showAll = !showAll;
  renderBlocks();
});
$("reload-page").addEventListener("click", () => {
  if (ready()) void chrome.tabs.reload(tabId).catch((error: unknown) => showStatus(String(error), true));
});

// Without access to all sites, Chrome's matched rules are the only count: shown from the last read for this page.
function renderLastCheck(): void {
  // With statistics off the box only appears to allow something, without counts.
  if (!(panelSettings?.controls.panelCount ?? true)) {
    $("breakdown").hidden = true;
    $("count-note").textContent = "";
    return;
  }
  if (!matched) {
    $("breakdown").hidden = true;
    const counting = !countProblem && !readRefused;
    $("total").textContent = counting ? "Counting…" : "Click the shield to count";
    if (!counting) countStatus("Use the shield in Chrome's toolbar to refresh.");
    $("count-note").textContent = counting ? "" : countProblem === "limited"
      ? "Chrome limits how often StanBlocksAds can check by itself. Click the StanBlocksAds shield in the toolbar to count this page."
      : "Chrome shares counts for this page after you click the StanBlocksAds shield in the toolbar. For live counts, give StanBlocksAds access to websites in Settings.";
    return;
  }
  const count = countBlocks(matched.matches, matched.lists);
  const threatsOn = panelSettings?.subscriptions.some((s) => s.id === "threats");
  renderBreakdown({ ...count, unsorted: 0 });
  $("breakdown").hidden = false;
  $("total").textContent = `${plural(count.total, "request", "requests")} blocked on this page`;
  if (countProblem) countStatus("Counts from the last check. Click the shield to refresh.");
  $("count-note").textContent = ["Counts are requests, not unique trackers or companies; repeated requests count separately. Hidden items are not counted.",
    threatsOn ? "A threat match does not mean infection." : "Turn on the threat list in Extra filters for threat counts.",
    countProblem ? "These are the counts from the last check. Click the shield to update them." : ""].filter(Boolean).join(" ");
}

function updateTitle(): void {
  if (!ready() || !panelSettings || !panelSettings.controls.panelCount) return;
  const check = matched ? countBlocks(matched.matches, matched.lists) : countProblem === "limited" ? "limited" : "unavailable";
  void chrome.action.setTitle({ tabId, title: toolbarTitle(page!, panelSettings, check) }).catch(() => undefined);
}

$("see-blocked").addEventListener("click", async () => {
  try {
    if (!await chrome.permissions.request({ origins: ["http://*/*", "https://*/*"] })) {
      showStatus("Chrome shows only the counts without access to websites. You can allow it later in Settings → Protection.");
      return;
    }
    showStatus("The page is reloading to list what it blocks.");
    if (ready()) await chrome.tabs.reload(tabId);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
});

// Returns whether a click on the shield or a StanBlocksAds menu already read the counts for this page.
async function loadBlocks(): Promise<boolean> {
  if (!ready()) return false;
  const gen = pageGen;
  const id = tabId;
  const response = await chrome.runtime.sendMessage({ type: "GET_TAB_BLOCKS", tabId: id }).catch(() => undefined);
  if (gen !== pageGen || id !== tabId) return false;
  live = Boolean(response?.live);
  blocks = response?.blocks;
  stale = Boolean(response?.stale);
  const check = response?.check as { at: number; matches?: chrome.declarativeNetRequest.MatchedRuleInfo[] } | undefined;
  if (check?.matches) {
    readRefused = false;
    await keepCounts(check.matches, check.at, gen).catch(() => undefined);
  } else if (check) countProblem = "refused";
  renderBlocks();
  return Boolean(check);
}

// Chrome's matched rules from the newest read for this page, used to count and sort blocks by type.
// An older or failed read never replaces them; a new page starts without.
let matched: { at: number; matches: chrome.declarativeNetRequest.MatchedRuleInfo[]; lists: ListInfo[] } | undefined;
// Why the last read failed: Chrome's limit on reads, or no click on the shield for this page.
let countProblem: "limited" | "refused" | undefined;
// Chrome refused a read on this tab. Only a click on the shield or a StanBlocksAds menu lets it share them again,
// so the panel doesn't spend Chrome's limited reads until then.
let readRefused = false;
let reportLists: Promise<ListInfo[]> | undefined;
const listInfo = () => reportLists ??= fetch("report.json").then((response) => response.json())
  .then((report) => report.lists as ListInfo[])
  .catch((error: unknown) => { reportLists = undefined; throw error; });
let breakdownAt = 0;
let breakdownTimer: ReturnType<typeof setTimeout> | undefined;
let breakdownRetries = 0;
// Chrome allows about 20 reads of matched rules per 10 minutes for the whole extension. While a page
// is still loading, re-read them twice; after that a click on the shield sorts new blocks.
function refreshBreakdownSoon(): void {
  if (breakdownTimer || !matched || breakdownRetries >= 2) return;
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

async function keepCounts(matches: chrome.declarativeNetRequest.MatchedRuleInfo[], at: number, gen: number): Promise<void> {
  const lists = await listInfo();
  if (gen !== pageGen || (matched && matched.at > at)) return;
  matched = { at, matches, lists };
  breakdownAt = Math.max(breakdownAt, at);
  countProblem = undefined;
  renderBlocks();
  if (!live) updateTitle();
}

// Chrome only shares matched rules, and so the split by list, after a click on the shield (activeTab).
// Without site access this is also the only source of the total.
async function showBreakdown(): Promise<void> {
  if (!ready() || paused || stale || readRefused || !panelSettings?.controls.panelCount) return;
  const gen = pageGen;
  const id = tabId;
  const at = breakdownAt = Date.now();
  try {
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: id });
    if (id === tabId) await keepCounts(rulesMatchedInfo, at, gen);
  } catch (error) {
    if (id !== tabId) return;
    const limited = /quota|MAX_GETMATCHEDRULES/i.test(String(error));
    if (!limited) readRefused = true;
    if (gen !== pageGen) return;
    // Counts already read for this page stay; the note says they are from the last check.
    countProblem = limited ? "limited" : "refused";
    renderBlocks();
    if (!live && !matched) updateTitle();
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
    $("undo").focus();
    await chrome.tabs.reload(tabId);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

// What the user allowed here stays listed, so it can be blocked again from the panel. Rebuilt only
// when it changes, so live count updates don't take focus from its buttons.
let allowedShown = "";
function renderAllowed(): void {
  const items = readRules(panelSettings?.customFilters ?? "").filter((item): item is RuleItem & { kind: "allow" } =>
    item.kind === "allow" && (!item.site || domainMatches(hostname, item.site)));
  $("allowed-box").hidden = !page || paused || !items.length;
  if (items.length) loadNames();
  const shown = JSON.stringify([hostname, Boolean(names), ready(), items.map((item) => item.line)]);
  if (shown === allowedShown) return;
  allowedShown = shown;
  $("allowed-here").replaceChildren(...items.map((item) => {
    const info = names ? describeHost(names, item.host) : undefined;
    const row = document.createElement("li");
    const text = document.createElement("p");
    text.append(...hostName(item.host), info ? ` · ${info.tracker}` : "", item.site ? "" : " · everywhere");
    const button = document.createElement("button");
    button.className = "allow";
    button.textContent = "Block again";
    button.disabled = !ready();
    button.setAttribute("aria-label", `Block ${item.host} again${item.site ? ` on ${item.site}` : " everywhere"}`);
    button.addEventListener("click", () => void blockAgain(item.line, item.host));
    row.append(text, button);
    return row;
  }));
}
async function blockAgain(line: string, host: string): Promise<void> {
  try {
    if (!ready() || paused) return;
    const old = await getSettings();
    const filters = removeLine(old.customFilters, line);
    if (filters === old.customFilters) return;
    await saveSettings({ ...old, customFilters: filters });
    previous = { kind: "network", before: old.customFilters, after: filters };
    $("undo").removeAttribute("disabled");
    showStatus(`${host} is blocked again. The page is reloading. Undo is here.`);
    $("undo").focus();
    await chrome.tabs.reload(tabId);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
}

// --- Hidden on this page ------------------------------------------------------

let hidden: HiddenSection[] | undefined;
// Sections shown again from this panel stay listed, with Hide again, until the page changes.
const shownHere = new Map<string, { section: HiddenSection; undo: () => Promise<void> }>();
const peeking = new Set<string>();
let allHidden = false;

async function loadHidden(): Promise<void> {
  if (ready() && !paused) {
    const gen = pageGen;
    let sections: HiddenSection[] | undefined;
    try {
      const response = await chrome.tabs.sendMessage(tabId, { type: "HIDDEN_SECTIONS", tabId }, { frameId: 0 });
      sections = Array.isArray(response?.sections) ? response.sections : [];
    } catch { sections = undefined; }
    // A reply from the page before a navigation is not this page's.
    if (gen !== pageGen) return;
    hidden = sections;
  }
  renderHidden();
}
function forgetHidden() {
  hidden = undefined;
  shownHere.clear();
  peeking.clear();
  renderHidden();
}

const sectionKind = (tag: string) =>
  tag === "img" || tag === "picture" ? "Image" : tag === "iframe" ? "Embedded frame" : tag === "video" ? "Video" : "Section";
const sectionLabel = (section: HiddenSection) => `${sectionKind(section.tag)}${section.text ? `: “${section.text}”` : " without text"}`;

function renderHidden(): void {
  const box = $("hidden-box");
  box.hidden = !page || paused;
  if (box.hidden) return;
  const cleanup = panelSettings?.features.cosmetic ?? true;
  // The user's own hides first; otherwise top of the page first.
  const rows = [...(hidden ?? []).filter((s) => !shownHere.has(s.selector)), ...[...shownHere.values()].map((v) => v.section)]
    .sort((a, b) => Number(b.mine) - Number(a.mine));
  $("hidden-count").textContent = hidden ? `(${hidden.length})` : "";
  $("hidden-note").textContent = !cleanup ? "Page cleanup is off, so nothing is hidden. Turn it on in Settings → Protection."
    : stale && !hidden ? "This page opened before StanBlocksAds was installed or updated. Reload it to list what is hidden."
    : !hidden ? "To list hidden sections, let StanBlocksAds access websites in Settings → Protection, then reload the page."
      : !rows.length ? "Nothing is hidden on this page."
        : "Peek outlines a section on the page until you press Peek again. Show again keeps it visible on this site.";
  $("hidden-list").replaceChildren(...(allHidden ? rows : rows.slice(0, 8)).map(sectionRow));
  $("more-hidden").hidden = rows.length <= 8;
  $("more-hidden").textContent = allHidden ? "Show fewer" : `Show all ${rows.length}`;
}

function sectionRow(section: HiddenSection): HTMLLIElement {
  const shown = shownHere.has(section.selector);
  const label = sectionLabel(section);
  const item = document.createElement("li");
  const title = document.createElement("p");
  title.className = "what";
  title.textContent = shown ? `Shown again · ${label}` : label;
  const by = document.createElement("p");
  by.className = "hint";
  by.textContent = `${section.mine ? "Hidden by you" : section.cookie ? "Cookie banner hidden by your filter lists" : "Hidden by your filter lists"}${
    section.count > 1 ? ` · ${section.count} items` : ""}`;
  const actions = document.createElement("div");
  actions.className = "actions";
  if (!shown) {
    const peek = document.createElement("button");
    peek.textContent = "Peek";
    peek.dataset.focusKey = `peek:${section.selector}`;
    peek.setAttribute("aria-pressed", String(peeking.has(section.selector)));
    peek.setAttribute("aria-label", `Peek: ${label}`);
    peek.addEventListener("click", () => void hiddenAction(peek.dataset.focusKey!, async () => {
      const on = !peeking.has(section.selector);
      await chrome.tabs.sendMessage(tabId, { type: "PEEK_SECTION", selector: section.selector, on }, { frameId: 0 });
      if (on) peeking.add(section.selector);
      else peeking.delete(section.selector);
    }));
    actions.append(peek);
  }
  const main = document.createElement("button");
  main.textContent = shown ? "Hide again" : "Show again";
  main.dataset.focusKey = `show:${section.selector}`;
  main.setAttribute("aria-label", `${main.textContent}: ${label}`);
  main.addEventListener("click", () => void hiddenAction(main.dataset.focusKey!, () => shown ? hideAgain(section) : showAgain(section)));
  actions.append(main);
  item.append(title, by, actions);
  return item;
}

async function hiddenAction(focusKey: string, run: () => Promise<void>) {
  try {
    if (!ready() || paused) return;
    await run();
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true);
  }
  renderHidden();
  $("hidden-list").querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
}

async function showAgain(section: HiddenSection) {
  const current = await getSettings();
  const own = (rule: { hostname: string; selector: string }) => rule.selector === section.selector && domainMatches(hostname, rule.hostname);
  let next: Settings;
  let undo: () => Promise<void>;
  if (section.mine) {
    // The user's own hide: remove it, whether it was picked here or written as a rule. A rule line that
    // also hides it on other sites stays, and a site#@#selector line shows it here.
    const picked = current.customCosmetic.filter(own);
    const imported = current.importedCosmetic.filter(own);
    const { lines, shared } = hideSources(current.customFilters, hostname, section.selector);
    const at = lines.map((line) => lineIndex(current.customFilters, line));
    const exception = shared ? `${hostname}#@#${section.selector}` : undefined;
    if (exception && convertFilters(exception).lineErrors.length) throw new Error("This section can’t be shown again from here. Remove its rule in Settings → My rules.");
    const filters = lines.reduce(removeLine, current.customFilters);
    next = { ...current, customCosmetic: current.customCosmetic.filter((r) => !own(r)),
      importedCosmetic: shared ? current.importedCosmetic : current.importedCosmetic.filter((r) => !own(r)),
      customFilters: exception ? addLine(filters, exception) : filters };
    undo = async () => {
      const latest = await getSettings();
      const restored = lines.reduce((text, line, i) => insertLine(text, line, at[i]),
        exception ? removeLine(latest.customFilters, exception) : latest.customFilters);
      const missing = (list: typeof imported, rule: (typeof imported)[number]) => !list.some((r) => r.hostname === rule.hostname && r.selector === rule.selector);
      await saveSettings({ ...latest, customCosmetic: [...latest.customCosmetic, ...picked.filter((r) => missing(latest.customCosmetic, r))],
        importedCosmetic: [...latest.importedCosmetic, ...imported.filter((r) => missing(latest.importedCosmetic, r))], customFilters: restored });
    };
  } else {
    // A list's hide: a site#@#selector rule keeps it visible on this site and shows in My rules.
    const line = `${hostname}#@#${section.selector}`;
    if (convertFilters(line).lineErrors.length) throw new Error("This section can’t be shown again from here. Turn blocking off for this site instead.");
    // Its words name the rule in My rules, instead of its CSS class.
    const label = section.text.slice(0, 80);
    next = { ...current, customFilters: addLine(current.customFilters, line),
      ruleLabels: label ? { ...current.ruleLabels, [line]: label } : current.ruleLabels };
    undo = async () => {
      const latest = await getSettings();
      await saveSettings({ ...latest, customFilters: removeLine(latest.customFilters, line) });
    };
  }
  await saveSettings(next);
  peeking.delete(section.selector);
  await chrome.tabs.sendMessage(tabId, { type: "SHOW_SECTION", selector: section.selector, show: true }, { frameId: 0 }).catch(() => undefined);
  shownHere.set(section.selector, { section, undo });
  showStatus(`Showing it again on ${hostname}. It’s listed in Settings → My rules.`);
}

async function hideAgain(section: HiddenSection) {
  const entry = shownHere.get(section.selector);
  if (!entry) return;
  await entry.undo();
  shownHere.delete(section.selector);
  await chrome.tabs.sendMessage(tabId, { type: "SHOW_SECTION", selector: section.selector, show: false }, { frameId: 0 }).catch(() => undefined);
  showStatus(`Hidden again on ${hostname}.`);
  await loadHidden();
}

$("more-hidden").addEventListener("click", () => {
  allHidden = !allHidden;
  renderHidden();
});
$("hidden-here").addEventListener("toggle", () => {
  if ($<HTMLDetailsElement>("hidden-here").open) void loadHidden();
});

// --- Start and stay connected ------------------------------------------------

function connect(): void {
  const port = chrome.runtime.connect({ name: `editor:${tabId}` });
  editor = port;
  port.onMessage.addListener((message) => {
    // Each of these comes from a click, which also lets Chrome share this page's counts again.
    if (["PICK_CONTEXT", "ALLOW_CONTEXT", "REFRESH_COUNTS"].includes(message.type)) readRefused = false;
    if (message.type === "PICK_CONTEXT") {
      $<HTMLDetailsElement>("page-tools").open = true;
      void pick(message);
      void loadBlocks();
    }
    if (message.type === "ALLOW_CONTEXT") void showAllow(message.frameId);
    if (message.type === "BLOCKS") {
      const wasLive = live;
      blocks = message.blocks;
      live = Boolean(message.live);
      renderBlocks();
      if (wasLive && !live && !matched) void showBreakdown();
    }
    if (message.type === "REFRESH_COUNTS") {
      resetBreakdownRetries();
      resetPageChecks(true);
      // The click already read this page's counts; read again only if that read is missing.
      void loadBlocks().then((checked) => { if (!checked) void showBreakdown(); });
      void loadHidden();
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
  // Grouped by type: open the groups holding the right-clicked item's servers, or the first group.
  const groups = $("breakdown").hidden ? [] : [...$("breakdown").querySelectorAll<HTMLElement>("li[data-group]:has(details)")];
  if (groups.length) {
    const withHere = groups.filter((group) => group.querySelector("li[data-here]"));
    for (const group of withHere.length ? withHere : groups.slice(0, 1)) openGroups.add(group.dataset.group as Group);
    renderBlocks();
  }
  const scope = groups.length ? $("breakdown") : $("sources");
  const first = scope.querySelector<HTMLButtonElement>("li[data-here] button.allow:not(:disabled)")
    ?? scope.querySelector<HTMLButtonElement>(groups.length ? "details[open] button.allow:not(:disabled)" : "button.allow:not(:disabled)");
  (groups.length ? first?.closest("details") ?? $("breakdown") : $("sources-box")).scrollIntoView({ block: "start" });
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
    if (!await loadBlocks()) void showBreakdown();
    void loadHidden();
    const preview = state.preview;
    if (!paused && preview?.tabId === tabId && preview.site === hostname) {
      $<HTMLDetailsElement>("page-tools").open = true;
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
    resetPageChecks();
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

// The second button reads "Stop picking" while the page waits for a click and "Cancel selection"
// while a selection is open. With neither, there is nothing to cancel, so it is hidden.
let picking = false;
function renderPickState(): void {
  const selected = !$("selection").hidden;
  $("stop-pick").hidden = !picking && !selected;
  $("stop-pick").textContent = selected ? "Cancel selection" : "Stop picking";
}
function showSelection(show: boolean): void {
  $("selection").hidden = !show;
  renderPickState();
}

async function pick(context?: { type: string; frame: boolean; frameUrl?: string }) {
  try {
    if (!ready() || paused) return;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
    const result = await chrome.tabs.sendMessage(tabId, context ?? { type: "START_PICKER" });
    if (result?.selected) return;
    picking = true;
    renderPickState();
    showStatus("Click an item on the page, or press Escape to cancel.");
  } catch (error) {
    showStatus(`Picker unavailable: ${String(error)}`, true);
  }
}
$("pick").addEventListener("click", () => void pick());
$("stop-pick").addEventListener("click", async () => {
  if (!ready()) return;
  const selected = !$("selection").hidden;
  picking = false;
  showSelection(false);
  // The button hides itself; keep keyboard focus nearby.
  $("pick").focus();
  selectorInput.value = "";
  await validateDraft();
  await sendToPage({ type: "STOP_PICKER" }).catch(() => undefined);
  showStatus(selected ? "Selection cleared." : "Picking stopped.");
});
selectorInput.addEventListener("input", () => void validateDraft());
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!ready() || (sender.tab?.id !== undefined && sender.tab.id !== tabId) ||
      (message.tabId !== undefined && message.tabId !== tabId)) return;
  if (message.type === "PICKED_ELEMENT") {
    picking = false;
    showSelection(true);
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
  } else if (message.type === "PICKER_STARTED") {
    picking = true;
    renderPickState();
  } else if (message.type === "PICKER_CANCELLED") {
    picking = false;
    renderPickState();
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
    const settings = { ...current, customCosmetic: [...current.customCosmetic, { hostname, selector, ...(draftText ? { label: draftText } : {}) }] };
    await saveSettings(settings);
    previous = { kind: "cosmetic", selector };
    $("undo").removeAttribute("disabled");
    await sendToPage({ type: "COMMIT_COSMETIC", selector });
    await chrome.tabs.sendMessage(tabId, { type: "SHOW_SECTION", selector, show: false, mine: true }, { frameId: 0 }).catch(() => undefined);
    showSelection(false);
    selectorInput.value = "";
    await validateDraft();
    showStatus("Kept hidden on this site. Undo is available here.");
    void loadHidden();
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
    await chrome.tabs.sendMessage(tabId, { type: "SHOW_SECTION", selector, show: true }, { frameId: 0 }).catch(() => undefined);
    void loadHidden();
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
  picking = false;
  showSelection(false);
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
  if (change.status === "loading" || change.url) resetBreakdownRetries();
  // A new document gets new matched rules and hides once it loads.
  if (change.status === "loading") {
    pageGen++;
    resetPageChecks();
    matched = undefined;
    countProblem = undefined;
    stale = false;
    renderBlocks();
    forgetHidden();
    // The new document has no picker running.
    picking = false;
    renderPickState();
  }
  // A different site gets a fresh panel; same-site navigation keeps drafts and counts in place.
  const next = tabChange(change, tab.url, page);
  if (next.action === "reload") return location.reload();
  if (next.action === "same-site") {
    page = next.page;
    if (panelSettings) applyState(panelSettings);
  }
  if (change.status === "complete") {
    void showBreakdown();
    setTimeout(() => void loadHidden(), 400);
  }
});
renderNetwork();
void start();
