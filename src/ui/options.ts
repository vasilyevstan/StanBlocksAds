import { convertFilters, domain } from "../shared/filters.js";
import { getSettings, protection, saveSettings, type Preset, type Settings } from "../shared/settings.js";
import { sources, subscriptionURL } from "../shared/sources.js";
import { youtubeHosts } from "../shared/youtube.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const presets: { id: Preset; title: string; detail: string }[] = [
  { id: "conservative", title: "Conservative", detail: "Block ad requests without changing page layouts." },
  { id: "balanced", title: "Balanced", detail: "Block ads and trackers. Hide leftover ad spaces." },
  { id: "strict", title: "Strict", detail: "Also hide many cookie banners and some YouTube ads. May break sites." },
];
let settings: Awaited<ReturnType<typeof getSettings>>;
const text = (id: string) => $<HTMLTextAreaElement>(id);
const control = (id: string) => $<HTMLInputElement>(id);
const groups = {
  extras: { summaries: "Google AI overviews", distractions: "Pop-ups and floating video ads" },
  controls: { badge: "Show the blocked count on the shield", panelCount: "Show per-tab statistics in the panel",
    contextMenu: "Add StanBlocksAds to the right-click menu: block, allow, pause" },
  updates: { automatic: "Update lists daily" },
  developer: { devtools: "Page controls in DevTools", debug: "Debug console counts" },
};
const pageOrigins = ["http://*/*", "https://*/*"];
let pageAccess = false;
let protectionDirty = false;
let rulesDirty = false;
let pendingSaves = 0;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const protectionOf = (value: Settings) =>
  JSON.stringify([value.preset, value.lists, value.features, { ...value.controls, automatic: false }]);
const rulesOf = (value: Settings) =>
  JSON.stringify([value.customFilters, value.disabledFilters, value.onlySites, value.customCosmetic, value.importedCosmetic]);

// Track this page's own writes so they are not mistaken for changes made elsewhere.
async function save(next: Settings) {
  pendingSaves++;
  try { await saveSettings(next); } finally { pendingSaves--; }
}

function markRulesChanged() {
  rulesDirty = true;
  status("rule-status", "Unsaved changes. Choose Save rules to apply them.");
}

window.addEventListener("beforeunload", (event) => {
  if (protectionDirty || rulesDirty) event.preventDefault();
});

function summary() {
  const next = readControls();
  const base = protection(next.preset);
  const modified = JSON.stringify(base.lists) !== JSON.stringify(next.lists) ||
    JSON.stringify(base.features) !== JSON.stringify(next.features);
  $("level").textContent = modified ? "Customized" : "";
  $("access").textContent = next.features.cosmetic && !pageAccess
    ? "Chrome will ask for page access to hide ad spaces. Decline to keep network blocking only."
    : "Choose a level and save. Your extra filters and personal rules stay as they are.";
  $("scope").hidden = !settings.onlySites.length;
  $("scope").textContent = `Filtering only on ${settings.onlySites.length} selected domains and their subdomains. Change this in My rules.`;
  $("extra-note").classList.toggle("warning", !next.features.cosmetic && (next.controls.distractions || next.controls.summaries));
}

function status(id: string, message: string, error = false) {
  $(id).hidden = false;
  $(id).textContent = message;
  $(id).classList.toggle("error", error);
}

function render(): void {
  renderProtection();
  renderRules();
}

function renderRules(): void {
  text("rules").value = settings.customFilters;
  text("disabled").value = settings.disabledFilters;
  text("only").value = settings.onlySites.join("\n");
  savedVisual = JSON.stringify(settings.customCosmetic);
  summary();
  renderSaved();
  renderPaused();
}

function renderProtection(): void {
  $("presets").innerHTML = presets.map((preset) =>
    `<label class="preset"><input type="radio" name="preset" value="${preset.id}" ${settings.preset === preset.id ? "checked" : ""}><span><strong>${preset.title}</strong><span>${preset.detail}</span></span></label>`,
  ).join("");
  const switches = [
    ["lists.ads", "Block ads"], ["lists.trackers", "Block trackers"],
    ["features.cosmetic", "Page cleanup"], ["lists.cookies", "Filter cookie banners"],
    ["features.youtube", "YouTube cleanup"],
  ] as const;
  $("switches").innerHTML = switches.map(([key, title]) => {
    const [group, field] = key.split(".") as ["lists" | "features", string];
    return `<label><input type="checkbox" data-group="${group}" data-field="${field}" ${settings[group][field as keyof typeof settings[typeof group]] ? "checked" : ""}>${title}</label>`;
  }).join("");
  for (const [id, entries] of Object.entries(groups)) {
    $(id).innerHTML = Object.entries(entries).map(([key, label]) =>
      `<label><input type="checkbox" id="${key}" data-control ${settings.controls[key as keyof Settings["controls"]] ? "checked" : ""}>${label}</label>`).join("");
  }
  $<HTMLDetailsElement>("tools").open = settings.controls.advanced;
  summary();
  document.querySelectorAll<HTMLInputElement>('input[name="preset"]').forEach((input) => {
    input.addEventListener("change", () => {
      const base = protection(input.value as Preset);
      const defaults: Record<string, boolean> = { ...base.lists, ...base.features };
      document.querySelectorAll<HTMLInputElement>("[data-field]").forEach((toggle) => {
        toggle.checked = defaults[toggle.dataset.field!];
      });
    });
  });
  control("automatic").onchange = async () => {
    const toggle = control("automatic");
    toggle.disabled = true;
    try {
      if (toggle.checked) await grantLists(settings);
      const current = await getSettings();
      current.controls.automatic = toggle.checked;
      await save(current);
      settings.controls.automatic = toggle.checked;
      settings.revision = current.revision;
      status("list-status", toggle.checked ? "Daily updates are on." : "Daily updates are off.");
    } catch (error) {
      toggle.checked = settings.controls.automatic;
      status("list-status", `Update schedule unchanged: ${errorText(error)}`, true);
    } finally { toggle.disabled = false; }
  };
  $<HTMLButtonElement>("save").disabled = false;
}
$("general").addEventListener("change", () => {
  protectionDirty = true;
  status("status", "Unsaved changes");
  summary();
});
$("customize").addEventListener("input", (event) => {
  if (event.target instanceof HTMLTextAreaElement) markRulesChanged();
});

function renderPaused() {
  const list = $("paused-sites");
  list.replaceChildren();
  if (!settings.pausedSites.length) {
    list.textContent = "None. To pause a site, click the shield on it and turn off the switch.";
    return;
  }
  for (const site of settings.pausedSites) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = site;
    const resume = document.createElement("button");
    resume.type = "button";
    resume.textContent = "Turn blocking back on";
    resume.setAttribute("aria-label", `Turn blocking back on for ${site}`);
    resume.onclick = async () => {
      resume.disabled = true;
      pendingSaves++;
      try {
        const result = await chrome.runtime.sendMessage({ type: "RESUME_SITE", site });
        if (!result?.ok) throw new Error(result?.error ?? "Could not change this site.");
        settings.pausedSites = settings.pausedSites.filter((entry) => entry !== site);
        settings.revision = result.revision;
        renderPaused();
        status("paused-status", `Blocking is on again for ${site}. Reload its open pages to apply it.`);
      } catch (error) {
        resume.disabled = false;
        status("paused-status", `Still paused: ${errorText(error)}`, true);
      } finally { pendingSaves--; }
    };
    row.append(name, resume);
    list.append(row);
  }
}

// The side panel and other Settings windows save too. Follow their changes, but never replace unsaved edits.
chrome.storage.onChanged.addListener((changes, area) => {
  const incoming = changes.settings?.newValue as Settings | undefined;
  if (area !== "local" || !incoming || !settings || pendingSaves || incoming.revision === settings.revision) return;
  void getSettings().then((latest) => {
    if (rulesOf(latest) !== rulesOf(settings)) {
      if (rulesDirty) {
        status("rule-status", "Your rules were changed in the side panel or another window. Copy your unsaved edits, then reload Settings.", true);
      } else {
        Object.assign(settings, { customFilters: latest.customFilters, disabledFilters: latest.disabledFilters,
          onlySites: latest.onlySites, customCosmetic: latest.customCosmetic, importedCosmetic: latest.importedCosmetic });
        renderRules();
      }
    }
    if (protectionOf(latest) !== protectionOf(settings)) {
      if (protectionDirty) {
        status("status", "Protection was changed in another window. Reload Settings, then make your change again.", true);
      } else {
        Object.assign(settings, { preset: latest.preset, lists: latest.lists, features: latest.features, controls: latest.controls });
        renderProtection();
      }
    }
    settings.controls.automatic = latest.controls.automatic;
    if (document.getElementById("automatic")) control("automatic").checked = latest.controls.automatic;
    settings.subscriptions = latest.subscriptions;
    settings.pausedSites = latest.pausedSites;
    settings.revision = latest.revision;
    renderPaused();
    void renderLists();
  }).catch((error: unknown) => console.error("Could not refresh settings:", error));
});

function renderSaved() {
  const savedRules = $("saved-rules");
  savedRules.replaceChildren();
  if (!settings.customCosmetic.length) savedRules.textContent = "No items saved with the picker yet.";
  settings.customCosmetic.forEach((rule) => {
    const row = document.createElement("div");
    row.className = "row";
    const description = document.createElement("span");
    description.textContent = `${rule.hostname}  ${rule.selector}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${rule.selector} on ${rule.hostname}`);
    const edit = document.createElement("button");
    edit.textContent = "Move to editor";
    edit.addEventListener("click", () => {
      append("rules", `${rule.hostname}##${rule.selector}`);
      remove.click();
    });
    remove.addEventListener("click", () => {
      settings.customCosmetic = settings.customCosmetic.filter((r) => r !== rule);
      renderSaved();
      markRulesChanged();
    });
    row.append(description, edit, remove);
    savedRules.append(row);
  });
}

function readControls(): typeof settings {
  const preset = document.querySelector<HTMLInputElement>('input[name="preset"]:checked')?.value as Preset;
  const next = structuredClone(settings);
  next.preset = preset || "balanced";
  document.querySelectorAll<HTMLInputElement>("[data-group]").forEach((input) => {
    const group = input.dataset.group as "lists" | "features";
    const field = input.dataset.field as keyof typeof next[typeof group];
    (next[group] as Record<string, boolean>)[field as string] = input.checked;
  });
  next.setupComplete = true;
  for (const input of document.querySelectorAll<HTMLInputElement>("#general [data-control]")) {
    next.controls[input.id as keyof Settings["controls"]] = input.checked;
  }
  return next;
}

$("save").addEventListener("click", async () => {
  try {
    status("status", "Saving…");
    $("save").setAttribute("disabled", "");
    const next = readControls();
    const youtubeOrigins = youtubeHosts.map((host) => `https://${host}/*`);
    const origins = next.features.cosmetic ? pageOrigins : next.features.youtube ? youtubeOrigins : [];
    const declined = origins.length > 0 && !await chrome.permissions.request({ origins });
    if (next.features.cosmetic) pageAccess = !declined;
    if (declined) {
      next.features.cosmetic = false;
      next.features.youtube = next.features.youtube && await chrome.permissions.contains({ origins: youtubeOrigins });
      for (const input of document.querySelectorAll<HTMLInputElement>('[data-group="features"]')) {
        input.checked = next.features[input.dataset.field as keyof Settings["features"]];
      }
    }
    const current = await getSettings();
    // Never write this window's older view of protection over a newer save from another window.
    if (protectionOf(current) !== protectionOf(settings)) {
      throw new Error("Protection was changed in another window. Reload Settings, then make your change again.");
    }
    next.controls.automatic = current.controls.automatic;
    const updated = { ...current, setupComplete: true, lists: next.lists, features: next.features, controls: next.controls, preset: next.preset };
    await save(updated);
    Object.assign(settings, { lists: updated.lists, features: updated.features, controls: updated.controls,
      preset: updated.preset, revision: updated.revision });
    protectionDirty = false;
    await renderLists();
    status("status", declined ? "Settings saved. Page access declined. Network filters still apply." : settings.features.cosmetic
      ? "Settings saved on this device. Reload open pages to apply page-cleanup changes."
      : "Settings saved on this device. Page cleanup is off.");
  } catch (error) {
    status("status", `Could not save settings: ${errorText(error)}`, true);
  } finally {
    $("save").removeAttribute("disabled");
  }
});

// Check and Save share one validation so Check never approves what Save rejects.
function rulesProblem(conversion: ReturnType<typeof convertFilters>): string | undefined {
  if (conversion.lineErrors.length) {
    return `Correct unsupported lines: ${conversion.lineErrors.slice(0, 5).map((error) => `${error.reason}: ${error.line}`).join(" | ")}`;
  }
  if (conversion.cosmetic.some((rule) => !rule.include.length || rule.exception || rule.exclude.length)) {
    return "Use explicit hostnames for cosmetic rules, such as news.example##.ad. Exceptions and exclusions are not supported here.";
  }
  if (text("only").value.toLowerCase().split(/\s+/).filter(Boolean).some((site) => !domain.test(site))) {
    return "Under Block only on selected domains, use domain names only, without paths or protocols.";
  }
  return undefined;
}

$("preview-rules").addEventListener("click", () => {
  const conversion = convertFilters(($("rules") as HTMLTextAreaElement).value);
  const problem = rulesProblem(conversion);
  if (problem) return status("rule-status", `These rules cannot be saved yet. ${problem}`, true);
  const unsupported = Object.entries(conversion.skipped).map(([reason, count]) => `${reason}: ${count}`).join(", ");
  status("rule-status", `${conversion.network.length} network and ${conversion.cosmetic.length} cosmetic rules parsed.${unsupported ? ` Not imported: ${unsupported}.` : ""}`);
});

async function saveRules() {
  const conversion = convertFilters(text("rules").value, 100000);
  const problem = rulesProblem(conversion);
  if (problem) {
    $("rule-status").textContent = `Rules not saved. ${problem}`;
    $("rule-status").classList.add("error");
    return;
  }
  const old = await getSettings();
  if (old.customFilters !== settings.customFilters || old.disabledFilters !== settings.disabledFilters ||
      old.onlySites.join("\n") !== settings.onlySites.join("\n") || JSON.stringify(old.customCosmetic) !== savedVisual) {
    throw new Error("Rules changed elsewhere. Copy any edits, then reload Settings.");
  }
  const newCosmetic = conversion.cosmetic.flatMap((rule) => {
    return rule.include.map((hostname) => ({ hostname, selector: rule.selector }));
  });
  const origins = [...new Set(newCosmetic.flatMap(({ hostname }) => [`https://*.${hostname}/*`, `http://*.${hostname}/*`]))];
  if (origins.length && !await chrome.permissions.request({ origins })) {
    $("rule-status").textContent = "Site access was not granted; the imported rules were not saved.";
    $("rule-status").classList.add("error");
    return;
  }
  const onlySites = [...new Set(text("only").value.toLowerCase().split(/\s+/).filter(Boolean))];
  const next = { ...old, onlySites, customFilters: text("rules").value, importedCosmetic: newCosmetic,
    customCosmetic: settings.customCosmetic, disabledFilters: text("disabled").value };
  await save(next);
  settings = next;
  savedVisual = JSON.stringify(settings.customCosmetic);
  renderPaused();
  rulesDirty = false;
  summary();
  status("rule-status", `${conversion.network.length + newCosmetic.length} rules saved locally. Reload open pages to apply.`);
}
$("save-rules").addEventListener("click", () => {
  status("rule-status", "Saving…");
  void saveRules().catch((error: unknown) => status("rule-status", `Rules not saved: ${errorText(error)}`, true));
});

function append(id: string, lines: string) {
  const editor = text(id);
  $<HTMLDetailsElement>("editor").open = true;
  editor.value += (editor.value && !editor.value.endsWith("\n") ? "\n" : "") + lines;
  editor.focus();
  markRulesChanged();
}
for (const [id, from, to] of [["disable", "rules", "disabled"], ["enable", "disabled", "rules"]]) {
  $(id).onclick = () => {
    const input = text(from);
    if (!input.value) return;
    const start = input.value.slice(0, input.selectionStart).lastIndexOf("\n") + 1;
    const end = input.value.indexOf("\n", Math.max(input.selectionStart, input.selectionEnd - 1));
    append(to, input.value.slice(start, end < 0 ? undefined : end + 1));
    input.value = input.value.slice(0, start) + (end < 0 ? "" : input.value.slice(end + 1));
  };
}
control("import").onchange = async () => {
  const file = control("import").files?.[0];
  if (!file) return;
  try { append("rules", await file.text()); }
  catch (error) { status("rule-status", errorText(error), true); }
  control("import").value = "";
};
const operation = $<HTMLSelectElement>("operation");
operation.onchange = () => {
  $("css").hidden = operation.value !== "hide";
  $("target-label").textContent = ["domain", "hide"].includes(operation.value) ? "Domain" : "URL";
};
$("append").onclick = () => {
  try {
    const target = control("target").value.trim();
    const mode = operation.value;
    if (mode === "hide" || mode === "domain") {
      if (!domain.test(target)) throw new Error("Enter a domain without a protocol or path.");
      const selector = control("css").value.trim();
      if (mode === "hide" && !selector) throw new Error("Enter a CSS selector.");
      append("rules", mode === "hide" ? `${target}##${selector}` : `@@||${target}^$document`);
    } else {
      const url = new URL(target);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || /[$|*^#]/.test(target)) {
        throw new Error("Use an HTTP(S) URL without credentials, fragments or filter operators.");
      }
      append("rules", mode === "page" ? `@@|${url.href}|$document,match-case` : `|${url.href}`);
    }
  } catch (error) { status("rule-status", errorText(error), true); }
};

const catalog = $<HTMLSelectElement>("catalog");
const report = fetch("report.json").then((r): Promise<{
  generatedAt: string; lists: { id: string; networkBuilt: number; cosmeticsParsed: number }[];
}> => r.json());
async function grantLists(current: Settings, url?: string) {
  const urls = url ? [url] : [...Object.keys(current.lists).map((id) => sources[id][1]), ...current.subscriptions.map((s) => s.url)];
  const origins = [...new Set(urls.map((value) => `https://${new URL(value).hostname}/*`))];
  if (!await chrome.permissions.request({ origins })) throw new Error("List access was not granted.");
}
async function renderLists() {
  const build = await report;
  $("active-lists").replaceChildren();
  $("extra-lists").replaceChildren();
  const threats = settings.subscriptions.some((s) => s.id === "threats");
  $("threats").textContent = threats ? "Turn off" : "Turn on";
  $("threats").setAttribute("aria-pressed", String(threats));
  sourceLink();
  let total = 0;
  function row(id: string, url: string, network: number, cosmetic: number, date: number, removable: boolean, skipped = 0) {
    const core = Object.hasOwn(settings.lists, id);
    const active = !core || settings.lists[id as keyof Settings["lists"]];
    if (active) total += network;
    const item = document.createElement("div");
    item.className = "row";
    const link = document.createElement("a");
    link.textContent = sources[id]?.[0] ?? url;
    link.href = url;
    link.target = "_blank";
    link.rel = "noreferrer";
    const info = document.createElement("span");
    info.textContent = `${active ? "On" : "Off"} · ${network} network · ${cosmetic} cosmetic${skipped ? ` · ${skipped} skipped` : ""} · ${new Date(date).toLocaleDateString()}`;
    item.append(link, info);
    if (removable && core) {
      const button = document.createElement("button");
      button.textContent = "Use bundled";
      button.onclick = () => void changeList("remove", id);
      item.append(button);
    } else if (!core && id !== "threats") {
      const extra = document.createElement("div");
      extra.className = "row";
      const name = document.createElement("span");
      name.textContent = sources[id]?.[0] ?? url;
      const button = document.createElement("button");
      button.textContent = "Turn off";
      button.setAttribute("aria-label", `Turn off ${name.textContent}`);
      button.onclick = () => void changeList("remove", id);
      extra.append(name, button);
      $("extra-lists").append(extra);
    }
    $("active-lists").append(item);
  }
  for (const list of build.lists) {
    if (!settings.subscriptions.some((s) => s.id === list.id)) {
      row(list.id, sources[list.id][1], list.networkBuilt, list.cosmeticsParsed, Date.parse(build.generatedAt), false);
    }
  }
  for (const s of settings.subscriptions) row(s.id, s.url, s.network, s.cosmetic, s.updated, true, s.skipped);
  $("totals").textContent = `${total.toLocaleString()} network rules in active lists. These include exceptions, not just blocks.`;
  summary();
}
async function changeList(action: string, id = "", input?: string) {
  const buttons = document.querySelectorAll<HTMLButtonElement>("#lists button");
  buttons.forEach((b) => b.disabled = true);
  status("list-status", action === "remove" ? "Removing list…" : "Downloading rules…");
  try {
    const url = input === undefined ? undefined : subscriptionURL(input);
    if (action !== "remove") await grantLists(settings, url ?? sources[id]?.[1]);
    const result = await chrome.runtime.sendMessage({ type: "SUBSCRIPTIONS", operation: action, id, url });
    if (!result?.ok) throw new Error(result?.error ?? "No response from Chrome.");
    settings.subscriptions = (await getSettings()).subscriptions;
    await renderLists();
    status("list-status", "Lists applied. Reload open pages for cleanup changes.");
  } catch (error) { status("list-status", errorText(error), true); }
  finally {
    buttons.forEach((b) => b.disabled = false);
    sourceLink();
  }
}
for (const [label, ids] of Object.entries({
  "Languages": ["ru", "de", "fr", "es"],
  "Page clutter": ["social", "annoyances", "notifications", "warnings", "circumvention"],
  "Mining protection": ["mining"],
  "Allow some ads": ["acceptable", "privacy"],
})) {
  const group = document.createElement("optgroup");
  group.label = label;
  for (const id of ids) group.append(new Option(sources[id][0], id));
  catalog.append(group);
}
function sourceLink() {
  const source = $<HTMLAnchorElement>("source");
  source.hidden = !catalog.value;
  if (catalog.value) source.href = sources[catalog.value][1];
  else source.removeAttribute("href");
  const active = settings.subscriptions.some((s) => s.id === catalog.value);
  $("add-list").textContent = active ? "On" : "Turn on";
  $<HTMLButtonElement>("add-list").disabled = active || !catalog.value;
  $("list-help").textContent = ["acceptable", "privacy"].includes(catalog.value)
    ? "This allows some ads. Turning it on replaces the other Acceptable Ads list."
    : "Add rules for a language or hide more distractions, like social buttons.";
}
catalog.onchange = sourceLink;
$<HTMLAnchorElement>("threat-source").href = sources.threats[1];
function toggleList(id: string) {
  void changeList(settings.subscriptions.some((s) => s.id === id) ? "remove" : "add", id);
}
$("refresh").onclick = () => void changeList("refresh");
$("threats").onclick = () => toggleList("threats");
$("add-list").onclick = () => toggleList(catalog.value);
$("add-url").onclick = () => void changeList("add", "", control("list-url").value.trim());
let savedVisual: string;
void getSettings().then(async (value) => {
  settings = value;
  pageAccess = await chrome.permissions.contains({ origins: pageOrigins });
  savedVisual = JSON.stringify(value.customCosmetic);
  render();
  await renderLists();
  const { listError } = await chrome.storage.local.get("listError");
  if (typeof listError === "string") status("list-status", listError, true);
}).catch((error: unknown) => status("scope", `Settings unavailable: ${errorText(error)}`, true));

const links = document.querySelectorAll<HTMLAnchorElement>("nav a");
function showSection() {
  const active = [...links].find((link) => link.hash === location.hash) ?? links[0];
  for (const link of links) {
    $(link.hash.slice(1)).hidden = link !== active;
    if (link === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
}
showSection();
window.addEventListener("hashchange", showSection);
void fetch("CREDITS").then((response) => {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}).then((text) => { $("credits").textContent = text; })
  .catch((error: unknown) => { $("credits").textContent = `Could not load credits: ${errorText(error)}`; });
