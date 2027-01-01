import { convertFilters, domain, type NetworkRule } from "../shared/filters.js";
import { domainMatches, getSettings, pausedEntry, pauseTime, protection, ruleLimits, saveSettings, type CustomCosmetic, type Preset, type Settings } from "../shared/settings.js";
import { listURL, sources, subscriptionURL } from "../shared/sources.js";
import { youtubeHosts } from "../shared/youtube.js";
import { addLine, allowLine, blockingRule, blockLine, hostFromInput, insertLine, lineIndex, readRules, removeLine, type RuleItem } from "../shared/my-rules.js";
import { describeHost, type Entities } from "../shared/entities.js";
import { validUserSelector } from "./selectors.js";
import { showRelease } from "./footer.js";

showRelease();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const presets: { id: Preset; title: string; detail: string }[] = [
  { id: "conservative", title: "Conservative", detail: "Block ad requests without changing page layouts." },
  { id: "balanced", title: "Balanced", detail: "Block ads and trackers. Hide leftover ad spaces." },
  { id: "strict", title: "Strict", detail: "Also hide many cookie banners and some YouTube ads. May break sites." },
];
let settings: Awaited<ReturnType<typeof getSettings>>;
const text = (id: string) => $<HTMLTextAreaElement>(id);
const control = (id: string) => $<HTMLInputElement>(id);
const switchNames = {
  "lists.ads": "Block ads", "lists.trackers": "Block trackers",
  "features.cosmetic": "Hide empty ad spaces", "lists.cookies": "Hide cookie banners",
  "features.youtube": "Hide and skip YouTube ads",
  "features.pings": "Block background reports to other companies",
  "features.params": "Remove tracking codes from opened links",
} as const;
const groups = {
  extras: { summaries: "Google AI overviews", distractions: "Sign-up and notification pop-ups" },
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

// Track this page's own writes so they are not mistaken for changes made elsewhere.
async function save(next: Settings) {
  pendingSaves++;
  try { await saveSettings(next); } finally { pendingSaves--; }
}

function markRulesChanged() {
  rulesDirty = true;
  status("rule-status", "Unsaved changes. Choose Save rules to apply them.");
  showDraftState();
}
function showDraftState() {
  $("editor-state").textContent = rulesDirty ? "Unsaved changes" : "";
  $("draft-note").hidden = !rulesDirty;
  $<HTMLButtonElement>("discard-rules").disabled = !rulesDirty;
}

window.addEventListener("beforeunload", (event) => {
  if (protectionDirty || rulesDirty) event.preventDefault();
});

function summary() {
  const next = readControls();
  const base = protection(next.preset);
  const changed = Object.entries(switchNames).flatMap(([key, name]) => {
    const [group, field] = key.split(".") as ["lists" | "features", string];
    const value = (next[group] as Record<string, boolean>)[field];
    return value === (base[group] as Record<string, boolean>)[field] ? [] : [`${name} is ${value ? "on" : "off"}`];
  });
  $("level").textContent = changed.length ? "Customized" : "";
  const title = presets.find((preset) => preset.id === next.preset)?.title ?? "This level";
  $("custom-level").hidden = !changed.length;
  $("custom-level-text").textContent = `${title} is customized: ${changed.join("; ")}. Choosing a level replaces this.`;
  $("access").textContent = (next.features.cosmetic || next.features.params) && !pageAccess
    ? "Chrome will ask for access to websites to hide ad spaces. Decline to keep network blocking only."
    : "Choose a level and save. Your extra filters and personal rules stay as they are.";
  const only = settings.onlySites;
  $("scope").hidden = !only.length;
  $("scope-text").textContent = `Filtering only on ${only.length === 1 ? "1 site" : `${only.length} sites`}: ${only.slice(0, 5).join(", ")}${only.length > 5 ? "…" : ""}. Nothing is blocked anywhere else.`;
  const developer = Object.entries(groups.developer).filter(([key]) => next.controls[key as keyof Settings["controls"]]).map(([, label]) => label);
  $("developer-on").hidden = !developer.length;
  $("developer-text").textContent = `Developer tools are on: ${developer.join(", ")}.`;
  const needsCleanup = !next.features.cosmetic && (next.controls.distractions || next.controls.summaries);
  $("extra-note").classList.toggle("warning", needsCleanup);
  $("extra-note").textContent = needsCleanup
    ? "These need ad-space hiding, which is off at this level. Choose Balanced or Strict."
    : "Pop-ups include newsletter, survey and “allow notifications” prompts. Hiding works on Balanced and Strict.";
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
  if (!rulesDirty) {
    text("rules").value = settings.customFilters;
    text("disabled").value = settings.disabledFilters;
    text("only").value = settings.onlySites.join("\n");
  }
  savedVisual = JSON.stringify(settings.customCosmetic);
  summary();
  renderMyRules();
}

function renderProtection(): void {
  $("presets").innerHTML = presets.map((preset) =>
    `<label class="preset"><input type="radio" name="preset" value="${preset.id}" ${settings.preset === preset.id ? "checked" : ""}><span><strong>${preset.title}</strong><span>${preset.detail}</span></span></label>`,
  ).join("");
  $("switches").innerHTML = Object.entries(switchNames).map(([key, title]) => {
    const [group, field] = key.split(".") as ["lists" | "features", string];
    return `<label><input type="checkbox" data-group="${group}" data-field="${field}" ${settings[group][field as keyof typeof settings[typeof group]] ? "checked" : ""}>${title}</label>`;
  }).join("");
  for (const [id, entries] of Object.entries(groups)) {
    $(id).innerHTML = Object.entries(entries).map(([key, label]) =>
      `<label><input type="checkbox" id="${key}" data-control ${settings.controls[key as keyof Settings["controls"]] ? "checked" : ""}>${label}</label>`).join("");
  }
  applyMode(settings.mode);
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
      if (toggle.checked && !await grantLists(settings)) throw new Error("List access was not granted.");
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
$("editor-box").addEventListener("input", (event) => {
  if (event.target instanceof HTMLTextAreaElement) markRulesChanged();
});

// --- My rules ------------------------------------------------------------------

const topDomains = Boolean(chrome.declarativeNetRequest.RuleConditionKeys?.TOP_DOMAINS);
const rulesKeys = ["customFilters", "ruleLabels", "disabledFilters", "onlySites", "customCosmetic", "importedCosmetic", "pausedSites", "pauseExpires"] as const;
function adopt(latest: Settings) {
  Object.assign(settings, Object.fromEntries(rulesKeys.map((key) => [key, latest[key]])), { revision: latest.revision });
}
const lines = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

let entities: Promise<Entities | undefined> | undefined;
let names: Entities | undefined;
function loadNames() {
  entities ??= fetch("data/entities.json").then((response) => response.ok ? response.json() : undefined).catch(() => undefined);
  void entities.then((db) => {
    if (db && !names) {
      names = db;
      renderMyRules();
    }
  });
}
const company = (host: string) => {
  const info = names && describeHost(names, host);
  return info ? ` (${info.company && info.company !== info.tracker ? `${info.tracker}, ${info.company}` : info.tracker})` : "";
};

// A few words a person can recognise a hidden section by: its saved label, or words from its class or id.
const noise = new Set(["div", "span", "ytd", "is", "js", "the", "has", "nth", "child", "of", "type", "el"]);
function sectionName(rule: { selector: string; label?: string }, nth: string): string {
  if (rule.label) return `“${rule.label}”`;
  // Class and id names first, then attribute names, then custom element names such as ytd-rich-shelf.
  const names = [/[#.]([A-Za-z][\w-]*)/g, /\[([A-Za-z][\w-]*)/g, /(?:^|[\s>+~,])([a-z]+-[a-z][\w-]*)/g]
    .flatMap((pattern) => [...rule.selector.matchAll(pattern)].map((match) => match[1]));
  const words = [...new Set(names.flatMap((name) => name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[-_]+/))
    .filter((word) => word.length > 1 && /[a-z]/.test(word) && !/\d{3}/.test(word) && !noise.has(word)))].slice(0, 3);
  return words.length ? `a section named “${words.join(" ")}”` : nth ? `a section (${nth})` : "a section";
}
const typeWords: Record<string, string> = {
  image: "images", script: "scripts", subdocument: "frames", media: "video and audio", xmlhttprequest: "data requests",
  stylesheet: "style sheets", font: "fonts", websocket: "live connections", ping: "reports", object: "plugins", other: "other files",
};

type Row = {
  key: string; parts: (string | [string])[]; detail?: string; line?: string;
  action: string; label: string; run: () => Promise<Done | undefined>; edit?: () => Promise<void>;
};
type Done = { text: string; undo: () => Promise<void>; undone?: string };
// Actions done on this page, shown in place of their row with Undo until the page is left or the mode changes.
const done = new Map<string, Done & { list: string; index: number }>();

function strong(parts: Row["parts"]): Node[] {
  return parts.map((part) => {
    if (typeof part === "string") return document.createTextNode(part);
    const element = document.createElement("strong");
    element.textContent = part[0];
    return element;
  });
}

function renderList(id: string, rows: Row[], empty: string) {
  const list = $(id);
  const items: HTMLLIElement[] = rows.map((row) => {
    const item = document.createElement("li");
    item.className = "rule";
    item.dataset.key = row.key;
    const body = document.createElement("div");
    const title = document.createElement("p");
    title.append(...strong(row.parts));
    body.append(title);
    if (row.detail) {
      const detail = document.createElement("p");
      detail.className = "hint";
      detail.textContent = row.detail;
      body.append(detail);
    }
    if (row.line) {
      const code = document.createElement("code");
      code.dataset.advanced = "";
      code.textContent = row.line;
      body.append(code);
    }
    const actions = document.createElement("div");
    actions.className = "rule-actions";
    if (row.edit) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "quiet";
      edit.dataset.advanced = "";
      edit.textContent = "Edit as text";
      edit.setAttribute("aria-label", `Edit as text: ${row.label}`);
      edit.onclick = () => void row.edit!().catch((error: unknown) => status("paused-status", errorText(error), true));
      actions.append(edit);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = row.action;
    button.setAttribute("aria-label", `${row.action}: ${row.label}`);
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await row.run();
        if (result) {
          done.set(row.key, { undone: `${row.label} is back as it was.`, ...result, list: id, index: rows.indexOf(row) });
          announce(result.text);
        }
        renderMyRules();
        $(id).querySelector<HTMLButtonElement>(`li[data-key="${CSS.escape(row.key)}"] button`)?.focus();
      } catch (error) {
        button.disabled = false;
        status("paused-status", `Nothing changed: ${errorText(error)}`, true);
      }
    };
    actions.append(button);
    item.append(body, actions);
    return item;
  });
  for (const [key, entry] of done) {
    if (entry.list !== id || rows.some((row) => row.key === key)) continue;
    const item = document.createElement("li");
    item.className = "rule done";
    item.dataset.key = key;
    const text = document.createElement("p");
    text.textContent = entry.text;
    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = "Undo";
    undo.setAttribute("aria-label", `Undo: ${entry.text}`);
    undo.onclick = async () => {
      undo.disabled = true;
      try {
        await entry.undo();
        done.delete(key);
        announce(`Undone. ${entry.undone ?? ""}`.trim());
        renderMyRules();
        $(id).querySelector<HTMLButtonElement>(`li[data-key="${CSS.escape(key)}"] button:not([data-advanced])`)?.focus();
      } catch (error) {
        undo.disabled = false;
        status("paused-status", `Could not undo: ${errorText(error)}`, true);
      }
    };
    item.append(text, undo);
    items.splice(Math.min(entry.index, items.length), 0, item);
  }
  if (!items.length) {
    const item = document.createElement("li");
    item.className = "empty";
    item.textContent = empty;
    items.push(item);
  }
  list.replaceChildren(...items);
}

// One exact change, applied to the latest saved rules so changes from other windows are kept, and to
// the editor draft so unsaved edits are kept too.
async function changeRules(edit: (latest: Settings) => Settings, draft?: (value: string) => string): Promise<void> {
  pendingSaves++;
  try {
    const next = edit(structuredClone(await getSettings()));
    await save(next);
    adopt(next);
    if (rulesDirty && draft) {
      const before = text("rules").value;
      const after = draft(before);
      text("rules").value = after;
      if (after === before) status("rule-status", "Kept your edited version of this rule in the editor.");
    }
    renderRules();
  } finally { pendingSaves--; }
}
const dropLine = (line: string) => changeRules((s) => ({ ...s, customFilters: removeLine(s.customFilters, line),
  importedCosmetic: withoutHide(s.importedCosmetic, line) }), (value) => removeLine(value, line));
const putLine = (line: string, hide?: CustomCosmetic) => changeRules((s) => ({ ...s, customFilters: addLine(s.customFilters, line),
  importedCosmetic: hide && !s.importedCosmetic.some((r) => same(r, hide)) ? [...s.importedCosmetic, hide] : s.importedCosmetic }),
(value) => addLine(value, line));
const same = (a: CustomCosmetic, b: CustomCosmetic) => a.hostname === b.hostname && a.selector === b.selector;
function withoutHide(list: CustomCosmetic[], line: string) {
  const [item] = readRules(line);
  return item?.kind === "hide" ? list.filter((r) => !same(r, { hostname: item.site, selector: item.selector })) : list;
}
// The row already shows what changed; screen readers hear it here. Errors stay visible in #paused-status.
function announce(message: string) {
  $("paused-status").hidden = true;
  $("rules-announce").textContent = message;
}
async function removeRow(line: string, text: string): Promise<Done> {
  const at = lineIndex((await getSettings()).customFilters, line);
  await dropLine(line);
  return { text, undo: () => restoreLine(line, at) };
}
function restoreLine(line: string, at: number) {
  const hide = hideOf(line);
  return changeRules((s) => ({ ...s, customFilters: insertLine(s.customFilters, line, at),
    importedCosmetic: hide && !s.importedCosmetic.some((r) => same(r, hide)) ? [...s.importedCosmetic, hide] : s.importedCosmetic }),
  (value) => insertLine(value, line, at));
}
const putAt = <T>(list: T[], item: T, at: number) => at < 0 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)];
async function setPaused(site: string, paused: boolean, at = -1, until?: number) {
  if (!paused) {
    const result = await chrome.runtime.sendMessage({ type: "RESUME_SITE", site });
    if (!result?.ok) throw new Error(result?.error ?? "Could not change this site.");
    adopt(await getSettings());
    return renderRules();
  }
  if (until !== undefined && until <= Date.now()) throw new Error(`The pause on ${site} has already ended.`);
  await changeRules((s) => ({ ...s, pausedSites: s.pausedSites.includes(site) ? s.pausedSites : putAt(s.pausedSites, site, at),
    pauseExpires: until === undefined || s.pausedSites.includes(site) ? s.pauseExpires : { ...s.pauseExpires, [site]: until } }));
}

function selectLine(line: string) {
  const editor = text("rules");
  const start = editor.value.split(/\r?\n/).reduce((offset, entry, i, all) =>
    offset >= 0 ? offset : entry.trim() === line ? all.slice(0, i).join("\n").length + (i ? 1 : 0) : -1, -1);
  editor.focus();
  if (start >= 0) {
    editor.setSelectionRange(start, start + editor.value.slice(start).split(/\r?\n/)[0].length);
    editor.scrollIntoView({ block: "center" });
  }
}

function renderMyRules() {
  if (!settings) return;
  loadNames();
  const items = readRules(settings.customFilters).reverse();
  const lineRow = (item: RuleItem, row: Omit<Row, "key" | "line" | "edit">): Row =>
    ({ ...row, key: `line:${item.line}`, line: item.line, edit: async () => selectLine(item.line) });

  renderList("off-sites", [
    ...[...settings.pausedSites].reverse().map((site): Row => ({
      key: `paused:${site}`, label: site, action: "Turn blocking back on",
      parts: [[site], settings.pauseExpires[site] ? ` · Turned off until ${pauseTime(settings.pauseExpires[site])}` : " · Turned off from the shield"],
      run: async () => {
        const at = settings.pausedSites.indexOf(site);
        const until = settings.pauseExpires[site];
        await setPaused(site, false);
        return { text: `Blocking is on again for ${site}. Reload its open pages to see it.`, undo: () => setPaused(site, true, at, until) };
      },
    })),
    ...items.flatMap((item) => item.kind === "off" || item.kind === "off-page" ? [lineRow(item, {
      parts: item.kind === "off" ? [[item.site], " · Turned off by a rule"] : [[item.url], " · This page only"],
      label: item.kind === "off" ? item.site : item.url, action: "Turn blocking back on",
      run: () => removeRow(item.line, `Blocking is on again for ${item.kind === "off" ? item.site : item.url}. Reload its open pages to see it.`),
    })] : []),
    ...items.flatMap((item) => item.kind === "hiding-off" ? [lineRow(item, {
      parts: [[item.site], " · Hiding off, blocking on"], label: item.site, action: "Turn hiding back on",
      run: () => removeRow(item.line, `Filter lists hide sections on ${item.site} again. Reload its open pages to see it.`),
    })] : []),
  ], "Blocking is on everywhere. To turn it off for one site, open it, click the shield and use the switch.");

  renderList("allowed", items.flatMap((item) => item.kind === "allow" ? [lineRow(item, {
    parts: item.site ? ["Allowed on ", [item.site], ": ", [item.host], company(item.host)] : ["Allowed everywhere: ", [item.host], company(item.host)],
    label: item.site ? `${item.host} on ${item.site}` : item.host, action: "Block again",
    run: () => removeRow(item.line, `${item.host} is blocked again${item.site ? ` on ${item.site}` : ""}.`),
  })] : []), "None. If a site is missing something, click the shield there and choose Allow next to the server it needs.");

  renderList("blocked-by-you", items.flatMap((item) => {
    if (item.kind !== "block") return [];
    const where = `${item.host}${item.path ?? ""}`;
    const parts: Row["parts"] = item.site
      ? ["Blocked on ", [item.site], `: ${item.type ? typeWords[item.type] ?? item.type : "everything"} from `, [where]]
      : item.line.startsWith("|") && !item.line.startsWith("||")
        ? ["Blocked everywhere: addresses starting with ", [item.line.slice(1).replace(/\|$/, "")]]
        : ["Blocked everywhere: ", [where], company(item.host)];
    return [lineRow(item, {
      parts, label: item.site ? `${where} on ${item.site}` : where, action: "Stop blocking",
      run: () => removeRow(item.line, `${where} is no longer blocked by you. Your lists may still block it.`),
    })];
  }), "None. Use the shield on a site to block where an ad comes from, or add a rule below.");

  const hides: { rule: CustomCosmetic; item?: RuleItem & { kind: "hide" } }[] = [
    ...[...settings.customCosmetic].reverse().map((rule) => ({ rule })),
    ...items.flatMap((item) => item.kind === "hide" ? [{ rule: { hostname: item.site, selector: item.selector }, item }] : []),
  ];
  renderList("hidden-sections", hides.map(({ rule, item }, i): Row => {
    const onSite = hides.filter((h) => h.rule.hostname === rule.hostname);
    const name = sectionName(rule, onSite.length > 1 ? `${onSite.findIndex((h) => h === hides[i]) + 1} of ${onSite.length} on this site` : "");
    const common = { parts: ["Hidden on ", [rule.hostname], ": ", name] as Row["parts"], label: `${name} on ${rule.hostname}`, action: "Show again" };
    if (item) {
      return lineRow(item, { ...common, run: () => removeRow(item.line, `Showing ${name} again on ${rule.hostname}.`) });
    }
    const picked = rule as CustomCosmetic;
    return {
      ...common, key: `picked:${rule.hostname}:${rule.selector}`, line: `${rule.hostname}##${rule.selector}`,
      run: async () => {
        const at = settings.customCosmetic.findIndex((r) => same(r, picked));
        await changeRules((s) => ({ ...s, customCosmetic: s.customCosmetic.filter((r) => !same(r, picked)) }));
        return { text: `Showing ${name} again on ${rule.hostname}.`, undo: () => changeRules((s) => ({ ...s,
          customCosmetic: s.customCosmetic.some((r) => same(r, picked)) ? s.customCosmetic : putAt(s.customCosmetic, picked, at) })) };
      },
      // Picked hides move into the rule text first, so the editor can change them.
      edit: async () => {
        const line = `${rule.hostname}##${rule.selector}`;
        await changeRules((s) => ({ ...s, customCosmetic: s.customCosmetic.filter((r) => !same(r, picked)),
          customFilters: addLine(s.customFilters, line),
          importedCosmetic: s.importedCosmetic.some((r) => same(r, picked)) ? s.importedCosmetic : [...s.importedCosmetic, { hostname: picked.hostname, selector: picked.selector }] }),
        (value) => addLine(value, line));
        selectLine(line);
      },
    };
  }), "None. To hide an ad, right-click it on the website and choose Block this ad…");

  const showItems = items.filter((item): item is RuleItem & { kind: "show" } => item.kind === "show");
  const shown = showItems.map((item) => {
    const onSite = showItems.filter((other) => other.site === item.site);
    const name = sectionName({ ...item, label: settings.ruleLabels[item.line] },
      onSite.length > 1 ? `${onSite.indexOf(item) + 1} of ${onSite.length} on this site` : "");
    return lineRow(item, { parts: ["Shown on ", [item.site], `: ${name}`], label: `${name} on ${item.site}`,
      action: "Hide again", run: () => removeRow(item.line, `Hiding it again on ${item.site}.`) });
  });
  $("shown-box").hidden = !shown.length && ![...done.values()].some((entry) => entry.list === "shown");
  renderList("shown", shown, "None.");

  const others = items.filter((item) => item.kind === "other").length;
  $("other-rules").hidden = !others;
  $("other-text").textContent = `${others === 1 ? "1 more rule is" : `${others} more rules are`} written in filter syntax and active.`;
  showDraftState();
  renderAdded();
  filterRules();
}

// Search My rules by what each row says and its rule text; Undo rows always stay.
function filterRules() {
  const ruleLists = ["off-sites", "allowed", "blocked-by-you", "hidden-sections", "shown"];
  const query = control("rule-search").value.trim().toLowerCase();
  const rows = ruleLists.flatMap((id) => [...$(id).querySelectorAll<HTMLLIElement>("li.rule:not(.done)")]);
  $("rule-search-box").hidden = rows.length < 6 && !query;
  for (const id of ruleLists) {
    const list = $(id);
    list.querySelector("li.no-match")?.remove();
    const items = [...list.querySelectorAll<HTMLLIElement>("li.rule:not(.done)")];
    for (const item of items) item.hidden = Boolean(query) && !item.firstElementChild?.textContent?.toLowerCase().includes(query);
    if (query && items.length && items.every((item) => item.hidden) && !list.querySelector("li.done")) {
      const none = document.createElement("li");
      none.className = "empty no-match";
      none.textContent = "No rules match.";
      list.append(none);
    }
  }
}
control("rule-search").addEventListener("input", filterRules);
function hideOf(line: string): CustomCosmetic | undefined {
  const [item] = readRules(line);
  return item?.kind === "hide" ? { hostname: item.site, selector: item.selector } : undefined;
}

// The side panel and other Settings windows save too. Follow their changes; merge rule changes into an
// unsaved draft line by line instead of replacing it.
chrome.storage.onChanged.addListener((changes, area) => {
  const incoming = changes.settings?.newValue as Settings | undefined;
  if (area !== "local" || !incoming || !settings || pendingSaves || incoming.revision === settings.revision) return;
  void getSettings().then((latest) => {
    if (rulesDirty) {
      // Merge into each unsaved draft line by line, so Save rules never writes the older text back.
      const merge = (id: string, before: string, after: string): [number, number] => {
        if (before === after) return [0, 0];
        const old = new Set(lines(before));
        const now = new Set(lines(after));
        let draft = id === "only" ? lines(text(id).value.replace(/\s+/g, "\n")).join("\n") : text(id).value;
        let added = 0;
        let removed = 0;
        for (const line of now) if (!old.has(line) && !lines(draft).includes(line)) { draft = addLine(draft, line); added++; }
        for (const line of old) {
          if (now.has(line)) continue;
          const next = removeLine(draft, line);
          if (next !== draft) removed++;
          draft = next;
        }
        text(id).value = draft;
        return [added, removed];
      };
      const merged = [merge("rules", settings.customFilters, latest.customFilters),
        merge("disabled", settings.disabledFilters, latest.disabledFilters),
        merge("only", settings.onlySites.join("\n"), latest.onlySites.join("\n"))];
      const changed = latest.customFilters !== settings.customFilters || latest.disabledFilters !== settings.disabledFilters ||
        latest.onlySites.join("\n") !== settings.onlySites.join("\n");
      const added = merged.reduce((sum, [a]) => sum + a, 0);
      const removed = merged.reduce((sum, [, r]) => sum + r, 0);
      const counts = [added ? `${added} added` : "", removed ? `${removed} removed` : ""].filter(Boolean).join(", ");
      if (changed) status("rule-status", `Your rules changed in the side panel or another window${counts ? `: ${counts}` : ""}. Your unsaved edits are kept.`);
    }
    adopt(latest);
    renderRules();
    if (protectionOf(latest) !== protectionOf(settings)) {
      if (protectionDirty) {
        status("status", "Protection was changed in another window. Reload Settings, then make your change again.", true);
      } else {
        Object.assign(settings, { preset: latest.preset, lists: latest.lists, features: latest.features, controls: latest.controls });
        renderProtection();
      }
    }
    if (latest.mode !== settings.mode) {
      settings.mode = latest.mode;
      if (document.body.dataset.mode !== latest.mode) {
        showMode(latest.mode, `${latest.mode === "advanced" ? "Advanced" : "Simple"} settings shown, as chosen in another Settings window.`);
      }
    }
    settings.controls.automatic = latest.controls.automatic;
    if (document.getElementById("automatic")) control("automatic").checked = latest.controls.automatic;
    settings.subscriptions = latest.subscriptions;
    void renderLists();
  }).catch((error: unknown) => console.error("Could not refresh settings:", error));
});

// --- Add a rule -----------------------------------------------------------------

type Addition = { preview: string; button: string; added: string; apply: () => Promise<void>; undo: () => Promise<void> };
const addForm = $<HTMLFormElement>("add-rule");
const kind = () => (addForm.elements.namedItem("kind") as RadioNodeList).value;
// Errors name the field they belong to, so one shows only once the person has left that field.
type FieldError = Error & { field?: string };
const fieldError = (field: string, message: string): FieldError => Object.assign(new Error(message), { field });
function siteFrom(id: string) {
  const value = control(id).value;
  if (id === "site" && !value.trim()) throw fieldError(id, "Enter the site, such as www.rimi.ee.");
  try { return hostFromInput(value); } catch (error) { throw fieldError(id, errorText(error)); }
}
function webAddress(input: string): URL {
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error("Paste the full address, starting with https://"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || /[$|*^#]/.test(input.trim())) {
    throw new Error("Use a website address (http or https) without a password or #.");
  }
  return url;
}

function readAddition(): Addition {
  const mode = kind();
  if (mode === "block") {
    const server = siteFrom("server");
    const line = blockLine(server);
    return { preview: `Blocks everything from ${server} and its subdomains, on every site.`, button: `Block ${server}`,
      added: `Blocked everywhere: ${server}.`, apply: () => putLine(line), undo: () => dropLine(line) };
  }
  if (mode === "allow") {
    const server = siteFrom("server");
    const site = siteFrom("site");
    const line = allowLine(server, site, topDomains);
    return { preview: `Lets ${server} load on ${site} and its subdomains. Your lists still block it elsewhere.`,
      button: `Allow on ${site}`, added: `Allowed on ${site}: ${server}.`, apply: () => putLine(line), undo: () => dropLine(line) };
  }
  if (mode === "off") {
    const site = siteFrom("site");
    return { preview: `Nothing is blocked or hidden on ${site} and its subdomains.`, button: `Turn off on ${site}`,
      added: `Blocking is off on ${site}.`, apply: () => setPaused(site, true), undo: () => setPaused(site, false) };
  }
  if (mode === "hide") {
    const site = siteFrom("site");
    const selector = control("selector").value.trim();
    if (!validUserSelector(selector)) throw fieldError("selector", "Enter a CSS selector for one part of the page, such as .sponsored.");
    const line = `${site}##${selector}`;
    return { preview: `Hides sections matching ${selector} on ${site} and its subdomains.`, button: `Hide on ${site}`,
      added: `Hidden on ${site}: ${selector}.`, undo: () => dropLine(line),
      apply: async () => {
        const origins = [`https://*.${site}/*`, `http://*.${site}/*`];
        if (!await chrome.permissions.request({ origins })) throw new Error("Site access was not granted, so nothing was hidden.");
        await putLine(line, { hostname: site, selector });
      } };
  }
  let url: URL;
  try { url = webAddress(control("server").value); } catch (error) { throw fieldError("server", errorText(error)); }
  const line = mode === "page" ? `@@|${url.href}|$document,match-case` : `|${url.href}`;
  return mode === "page"
    ? { preview: `Nothing is blocked or hidden on this exact page: ${url.href}`, button: "Allow this page",
      added: `Blocking is off on ${url.href}.`, apply: () => putLine(line), undo: () => dropLine(line) }
    : { preview: `Blocks addresses starting with ${url.href}, on every site.`, button: "Block these addresses",
      added: `Blocked everywhere: addresses starting with ${url.href}.`, apply: () => putLine(line), undo: () => dropLine(line) };
}

const listRules = new Map<string, Promise<NetworkRule[]>>();
// Names the list that already blocks every request to a server, so a duplicate rule isn't added.
async function blockedByLists(server: string): Promise<string | undefined> {
  const build = await report;
  for (const id of await chrome.declarativeNetRequest.getEnabledRulesets()) {
    if (!listRules.has(id)) listRules.set(id, fetch(`rules/${id}.json`).then((r) => r.json()).catch(() => []));
    if (blockingRule(await listRules.get(id)!, server)) return `your filter lists (${build.lists.find((list) => list.id === id)?.title ?? sources[id]?.[0] ?? id})`;
  }
  const own = new Set(lines(settings.customFilters));
  const dynamic = (await chrome.declarativeNetRequest.getDynamicRules()).filter((rule) => rule.id >= 200000);
  return blockingRule(dynamic, server) && !own.has(blockLine(server)) ? "an extra filter you turned on" : undefined;
}

async function duplicate(mode: string): Promise<string | undefined> {
  const items = readRules(settings.customFilters);
  if (mode === "block") {
    const server = siteFrom("server");
    if (items.some((i) => i.kind === "block" && i.host === server && !i.path && !i.site && !i.type)) return `${server} is already blocked everywhere.`;
    const allowed = items.find((i) => i.kind === "allow" && i.host === server);
    if (allowed?.kind === "allow") return `You allowed ${server}${allowed.site ? ` on ${allowed.site}` : ""}. Choose Block again under Allowed servers instead.`;
    const list = await blockedByLists(server);
    if (list) return `${server} is already blocked everywhere by ${list}. Nothing to add.`;
  }
  if (mode === "allow") {
    const server = siteFrom("server");
    const site = siteFrom("site");
    if (items.some((i) => i.kind === "allow" && i.host === server && (!i.site || i.site === site))) return `${server} is already allowed on ${site}.`;
  }
  if (mode === "off") {
    const site = siteFrom("site");
    const by = pausedEntry(settings, site) ?? items.find((i) => i.kind === "off" && domainMatches(site, i.site))?.line;
    if (by) return `Blocking is already off on ${site}.`;
  }
  if (mode === "hide") {
    const site = siteFrom("site");
    const selector = control("selector").value.trim();
    if ([...settings.customCosmetic, ...settings.importedCosmetic].some((r) => r.hostname === site && r.selector === selector)) {
      return `That section is already hidden on ${site}.`;
    }
  }
  return undefined;
}

const touched = new Set<string>();
let checking = 0;
function updateAddForm() {
  const mode = kind();
  $("site-label").textContent = mode === "allow" ? "On site" : "Site";
  $("field-server").hidden = mode === "off" || mode === "hide";
  $("field-site").hidden = !["allow", "off", "hide"].includes(mode);
  $("field-selector").hidden = mode !== "hide";
  $("server-label").textContent = mode === "allow" ? "Server" : mode === "page" || mode === "prefix" ? "Web address" : "Server or web address";
  $("server-hint").textContent = mode === "page" || mode === "prefix"
    ? "Paste the full address, starting with https://" : "For example popads.net. You can paste a full link.";
  let addition: Addition | undefined;
  let problem: FieldError | undefined;
  try { addition = readAddition(); } catch (error) { problem = error as FieldError; }
  const shown = problem?.field && touched.has(problem.field) ? problem : undefined;
  $("add-preview").textContent = addition?.preview ?? "";
  if ($("add-error").textContent !== (shown ? errorText(shown) : "")) $("add-error").textContent = shown ? errorText(shown) : "";
  for (const input of addForm.querySelectorAll<HTMLInputElement>("input:not([type=radio])")) {
    if (shown?.field === input.id) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  $("add-button").textContent = addition?.button ?? "Add";
  $<HTMLButtonElement>("add-button").disabled = !addition;
  // Say "already blocked" before the click, not after.
  const check = ++checking;
  if (addition) {
    void duplicate(mode).then((repeat) => {
      if (check !== checking || !repeat) return;
      $("add-preview").textContent = repeat;
      $<HTMLButtonElement>("add-button").disabled = true;
    }).catch(() => undefined);
  }
}
addForm.addEventListener("input", updateAddForm);
addForm.addEventListener("change", updateAddForm);
addForm.addEventListener("focusout", (event) => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.type !== "radio" && input.value.trim()) {
    touched.add(input.id);
    updateAddForm();
  }
});
addForm.addEventListener("keydown", (event) => {
  const input = event.target;
  if (event.key === "Enter" && input instanceof HTMLInputElement && input.type !== "radio" && $<HTMLButtonElement>("add-button").disabled) {
    event.preventDefault();
    touched.add(input.id);
    updateAddForm();
  }
});
addForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $<HTMLButtonElement>("add-button");
  button.disabled = true;
  let repeat: string | undefined;
  try {
    const addition = readAddition();
    repeat = await duplicate(kind());
    if (repeat) {
      $("add-preview").textContent = repeat;
      return;
    }
    await addition.apply();
    for (const input of addForm.querySelectorAll<HTMLInputElement>("input:not([type=radio])")) input.value = "";
    touched.clear();
    done.set(`added:${Date.now()}`, { text: `Added: ${addition.added}`, undo: addition.undo, undone: "The rule you added is removed.",
      list: "add-done", index: 0 });
    renderAdded();
    updateAddForm();
    $("add-done").querySelector<HTMLButtonElement>("button")?.focus();
  } catch (error) {
    $("add-error").textContent = errorText(error);
  } finally {
    button.disabled = Boolean(repeat) || !$("add-preview").textContent;
  }
});
function renderAdded() {
  renderList("add-done", [], "");
  $("add-done").querySelector(".empty")?.remove();
  $("add-done").hidden = !$("add-done").children.length;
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
    const origins = next.features.cosmetic || next.features.params ? pageOrigins : next.features.youtube ? youtubeOrigins : [];
    const declined = origins.length > 0 && !await chrome.permissions.request({ origins });
    if (next.features.cosmetic || next.features.params) pageAccess = !declined;
    if (declined) {
      next.features.cosmetic = false;
      next.features.params = false;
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
const reasonWords: Record<string, string> = {
  unsupported_cosmetic: "Script rules (##+js) and advanced hiding such as :has-text aren’t supported.",
  unsupported_modifier: "It uses an option StanBlocksAds can’t apply.",
  unsupported_option: "It uses an option StanBlocksAds can’t apply.",
  unsupported_regex: "This kind of /pattern/ isn’t supported.",
  unsupported_host_wildcard: "Wildcards in a site name aren’t supported.",
  conflicting_resource_options: "Its file types contradict each other.",
  non_ascii_filter: "Write non-English addresses in their xn-- form.",
  unsafe_page_block: "It would block whole pages.",
  empty_pattern: "It doesn’t say what to block.",
};
function rulesProblem(conversion: ReturnType<typeof convertFilters>): string | undefined {
  if (conversion.lineErrors.length) {
    const all = text("rules").value.split(/\r?\n/);
    const listed = conversion.lineErrors.slice(0, 3).map((error) => {
      const number = all.indexOf(error.line) + 1;
      return `${number ? `Line ${number}` : "A line"} isn’t supported: ${error.line.trim()}. ${reasonWords[error.reason] ?? ""}`.trim();
    });
    const more = conversion.lineErrors.length - listed.length;
    return `${listed.join(" ")}${more > 0 ? ` ${more} more ${more === 1 ? "line isn’t" : "lines aren’t"} supported.` : ""}`;
  }
  if (conversion.cosmetic.some((rule) => !rule.include.length || rule.exclude.length)) {
    return "Name the site in hiding rules, such as news.example##.ad (hide) or news.example#@#.ad (show again). Exclusions with ~ are not supported here.";
  }
  if (text("only").value.toLowerCase().split(/\s+/).filter(Boolean).some((site) => !domain.test(site))) {
    return "Under Block only on selected sites, use domain names only, without paths or protocols.";
  }
  return undefined;
}

$("preview-rules").addEventListener("click", () => {
  const conversion = convertFilters(($("rules") as HTMLTextAreaElement).value);
  const problem = rulesProblem(conversion);
  if (problem) return status("rule-status", `These rules cannot be saved yet. ${problem}`, true);
  const unsupported = Object.entries(conversion.skipped).map(([reason, count]) => `${reason.replace(/_/g, " ")}: ${count}`).join(", ");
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
    throw new Error("Rules changed elsewhere at the same moment. Choose Save rules again.");
  }
  const newCosmetic = conversion.cosmetic.filter((rule) => !rule.exception).flatMap((rule) => {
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
  adopt(next);
  rulesDirty = false;
  renderRules();
  const count = lines(next.customFilters).filter((line) => !line.startsWith("!")).length;
  status("rule-status", `Saved ${count === 1 ? "1 rule" : `${count} rules`}. Reload open pages to apply them.`);
  // A save can empty or rewrite everything at once; keep one step back.
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "quiet";
  undo.textContent = "Undo";
  undo.setAttribute("aria-label", "Undo saving the rule editor");
  undo.onclick = async () => {
    undo.disabled = true;
    try {
      await changeRules((s) => ({ ...s, customFilters: old.customFilters, importedCosmetic: old.importedCosmetic,
        disabledFilters: old.disabledFilters, onlySites: old.onlySites }));
      status("rule-status", "Your previous rules are back.");
    } catch (error) {
      undo.disabled = false;
      status("rule-status", `Could not undo: ${errorText(error)}`, true);
    }
  };
  $("rule-status").append(" ", undo);
}
$("save-rules").addEventListener("click", () => {
  status("rule-status", "Saving…");
  void saveRules().catch((error: unknown) => status("rule-status", `Rules not saved: ${errorText(error)}`, true));
});

function append(id: string, lines: string) {
  const editor = text(id);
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
$("discard-rules").onclick = () => {
  const draft = { rules: text("rules").value, disabled: text("disabled").value, only: text("only").value };
  rulesDirty = false;
  renderRules();
  status("rule-status", "Unsaved changes discarded.");
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "quiet";
  undo.textContent = "Undo";
  undo.setAttribute("aria-label", "Undo discarding your changes");
  undo.onclick = () => {
    text("rules").value = draft.rules;
    text("disabled").value = draft.disabled;
    text("only").value = draft.only;
    markRulesChanged();
    text("rules").focus();
  };
  $("rule-status").append(" ", undo);
  undo.focus();
};

// --- Simple and Advanced ----------------------------------------------------------

function applyMode(mode: Settings["mode"]) {
  document.body.dataset.mode = mode;
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) input.checked = input.value === mode;
}
// Everything a mode switch changes on screen, whether chosen here or in another Settings window:
// Simple has no Advanced-only rule kinds, so one chosen in Advanced goes back to "Block a server".
function showMode(mode: Settings["mode"], message: string) {
  applyMode(mode);
  done.clear();
  $("paused-status").hidden = true;
  if (mode === "simple" && ["hide", "page", "prefix"].includes(kind())) {
    addForm.querySelector<HTMLInputElement>('input[name="kind"][value="block"]')!.checked = true;
    touched.clear();
    updateAddForm();
  }
  renderMyRules();
  renderAdded();
  $("mode-status").textContent = message;
}
let modeSaves = Promise.resolve();
async function setMode(mode: Settings["mode"]) {
  if (document.body.dataset.mode === mode) return;
  showMode(mode, mode === "advanced" ? "Advanced settings shown." : "Simple settings shown.");
  pendingSaves++;
  // Save in the order chosen, so a quick switch back is the mode kept.
  modeSaves = modeSaves.then(async () => {
    try {
      const next = { ...(await getSettings()), mode };
      await save(next);
      settings.mode = mode;
      settings.revision = next.revision;
    } catch (error) {
      if (document.body.dataset.mode !== mode) return;
      applyMode(settings.mode);
      $("mode-status").textContent = `Mode not changed: ${errorText(error)}`;
    } finally { pendingSaves--; }
  });
  await modeSaves;
}
for (const input of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
  input.addEventListener("change", () => void setMode(input.value as Settings["mode"]));
}
// "Change in Advanced" switches mode and takes the user to the setting.
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-reveal]")) {
  button.addEventListener("click", async () => {
    await setMode("advanced");
    const target = $(button.dataset.reveal!);
    const section = target.closest("main > section");
    if (section && location.hash !== `#${section.id}`) {
      location.hash = section.id;
      showSection();
    }
    const details = target instanceof HTMLDetailsElement ? target : target.closest("details");
    if (details) details.open = true;
    (target instanceof HTMLDetailsElement ? target.querySelector("summary")! : target).focus();
    target.scrollIntoView({ block: "center" });
  });
}

const catalog = $<HTMLSelectElement>("catalog");
const report = fetch("report.json").then((r): Promise<{
  generatedAt: string; lists: { id: string; title: string; networkBuilt: number; cosmeticsParsed: number }[];
}> => r.json());
async function grantLists(current: Settings, url?: string): Promise<boolean> {
  const urls = url ? [url] : [...Object.keys(current.lists).map((id) => sources[id][1]), ...current.subscriptions.map(listURL)];
  const origins = [...new Set(urls.map((value) => `https://${new URL(value).hostname}/*`))];
  return chrome.permissions.request({ origins });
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
    // Bundled lists outside the main three (Fanboy's Notifications) follow their switch and can't be removed.
    const bundled = !core && !removable;
    const active = bundled ? id === "notifications" && settings.controls.distractions
      : !core || settings.lists[id as keyof Settings["lists"]];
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
    } else if (!core && !bundled && id !== "threats") {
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
  await showRuleSpace();
  summary();
}
// What this extension adds to Chrome's rule space, as last applied. Session storage is empty after the extension
// is turned off and on again; then read the rules once.
async function showRuleSpace() {
  const stored: { ruleSpace?: { dynamic: number; regex: number } } = await chrome.storage.session.get("ruleSpace").catch(() => ({}));
  let { ruleSpace } = stored;
  if (!ruleSpace) {
    const rules = await chrome.declarativeNetRequest.getDynamicRules().catch(() => undefined);
    if (rules) ruleSpace = { dynamic: rules.length, regex: rules.filter((rule) => rule.condition.regexFilter).length };
  }
  const space = $("rule-space");
  space.hidden = !ruleSpace;
  if (!ruleSpace) return;
  const limits = ruleLimits();
  space.textContent = `Chrome rule space: ${Number(ruleSpace.dynamic).toLocaleString()} of ${limits.dynamic.toLocaleString()} added rules, ` +
    `${Number(ruleSpace.regex).toLocaleString()} of ${limits.regex.toLocaleString()} pattern rules.`;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.ruleSpace) void showRuleSpace();
});
async function changeList(action: string, id = "", input?: string) {
  const buttons = document.querySelectorAll<HTMLButtonElement>("#lists button");
  buttons.forEach((b) => b.disabled = true);
  status("list-status", action === "remove" ? "Removing list…" : "Downloading rules…");
  try {
    const url = input === undefined ? undefined : subscriptionURL(input);
    // A refresh goes on without access: the lists Chrome can't reach are reported one by one.
    if (action !== "remove" && !await grantLists(settings, url ?? sources[id]?.[1]) && action !== "refresh") {
      throw new Error("List access was not granted.");
    }
    const result = await chrome.runtime.sendMessage({ type: "SUBSCRIPTIONS", operation: action, id, url });
    if (!result?.ok) throw new Error(result?.error ?? "No response from Chrome.");
    settings.subscriptions = (await getSettings()).subscriptions;
    await renderLists();
    if (result.warning) status("list-status", `Lists applied. Not updated: ${result.warning}`, true);
    else status("list-status", "Lists applied. Reload open pages for cleanup changes.");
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
  updateAddForm();
  renderAdded();
  await renderLists();
  const { listError } = await chrome.storage.local.get("listError");
  const problem = Array.isArray(listError) ? listError.map((failure: { message?: unknown }) => String(failure.message)).join(" ") : listError;
  if (typeof problem === "string" && problem) status("list-status", `Last update: ${problem}`, true);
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
