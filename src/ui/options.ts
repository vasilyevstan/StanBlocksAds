import { convertFilters } from "../shared/filters.js";
import { getSettings, saveSettings, type Preset } from "../shared/settings.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const presets: { id: Preset; title: string; detail: string }[] = [
  { id: "conservative", title: "Conservative", detail: "Ads only, with no automatic page changes." },
  { id: "balanced", title: "Balanced", detail: "Standard ad and tracker lists plus tested page cleanup." },
  { id: "strict", title: "Strict", detail: "Broader filtering; some sites may need an exception." },
];
let settings: Awaited<ReturnType<typeof getSettings>>;

function render(): void {
  $("presets").innerHTML = presets.map((preset) =>
    `<label class="preset"><input type="radio" name="preset" value="${preset.id}" ${settings.preset === preset.id ? "checked" : ""}><span><strong>${preset.title}</strong><span>${preset.detail}</span></span></label>`,
  ).join("");
  const switches = [
    ["lists.ads", "Block ads"], ["lists.trackers", "Block trackers"],
    ["features.cosmetic", "Hide page elements"], ["lists.cookies", "Hide cookie banners"],
    ["features.youtube", "YouTube cleanup"],
  ] as const;
  $("switches").innerHTML = switches.map(([key, title]) => {
    const [group, field] = key.split(".") as ["lists" | "features", string];
    return `<label><input type="checkbox" data-group="${group}" data-field="${field}" ${settings[group][field as keyof typeof settings[typeof group]] ? "checked" : ""}>${title}</label>`;
  }).join("");
  ($("rules") as HTMLTextAreaElement).value = settings.customFilters;
  const savedRules = $("saved-rules");
  savedRules.replaceChildren();
  settings.customCosmetic.forEach((rule, index) => {
    const row = document.createElement("div");
    row.className = "row";
    const description = document.createElement("span");
    description.textContent = `${rule.hostname}  ${rule.selector}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${rule.selector} on ${rule.hostname}`);
    remove.addEventListener("click", async () => {
      settings = { ...settings, customCosmetic: settings.customCosmetic.filter((_, i) => i !== index) };
      await saveSettings(settings);
      render();
    });
    row.append(description, remove);
    savedRules.append(row);
  });
  document.querySelectorAll<HTMLInputElement>('input[name="preset"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (!input.checked) return;
      const selected = input.value as Preset;
      const defaults = selected === "conservative"
        ? { ads: true, trackers: false, cookies: false, cosmetic: false, youtube: false }
        : selected === "strict"
          ? { ads: true, trackers: true, cookies: true, cosmetic: true, youtube: true }
          : { ads: true, trackers: true, cookies: true, cosmetic: true, youtube: false };
      settings = {
        ...settings, preset: selected,
        lists: { ads: defaults.ads, trackers: defaults.trackers, cookies: defaults.cookies },
        features: { cosmetic: defaults.cosmetic, youtube: defaults.youtube },
      };
      document.querySelectorAll<HTMLInputElement>("[data-group]").forEach((toggle) => {
        const key = `${toggle.dataset.group}.${toggle.dataset.field}`;
        toggle.checked = key === "lists.ads" ? defaults.ads
          : key === "lists.trackers" ? defaults.trackers
            : key === "lists.cookies" ? defaults.cookies
              : key === "features.cosmetic" ? defaults.cosmetic : defaults.youtube;
      });
    });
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
  return next;
}

$("save").addEventListener("click", async () => {
  try {
    settings = readControls();
    if (settings.features.cosmetic && !await chrome.permissions.contains({
      origins: ["http://*/*", "https://*/*"],
    })) {
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      if (!granted) {
        settings.features.cosmetic = false;
        const toggle = document.querySelector<HTMLInputElement>('[data-group="features"][data-field="cosmetic"]');
        if (toggle) toggle.checked = false;
      }
    }
    if (settings.features.youtube && !await chrome.permissions.contains({
      origins: ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://youtube.com/*"],
    })) {
      const granted = await chrome.permissions.request({
        origins: ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://youtube.com/*"],
      });
      if (!granted) {
        settings.features.youtube = false;
        const toggle = document.querySelector<HTMLInputElement>('[data-group="features"][data-field="youtube"]');
        if (toggle) toggle.checked = false;
      }
    }
    await saveSettings(settings);
    const status = $("status");
    status.textContent = settings.features.cosmetic
      ? "Settings saved on this device. Reload open pages to apply page-cleanup changes."
      : "Settings saved on this device. Network filtering remains active; page cleanup needs site access.";
    status.classList.remove("error");
  } catch (error) {
    $("status").textContent = `Could not save settings: ${String(error)}`;
    $("status").classList.add("error");
  }
});

$("preview-rules").addEventListener("click", () => {
  const conversion = convertFilters(($("rules") as HTMLTextAreaElement).value);
  const unsupported = Object.entries(conversion.skipped).map(([reason, count]) => `${reason}: ${count}`).join(", ");
  $("rule-status").textContent = `${conversion.network.length} network and ${conversion.cosmetic.length} cosmetic rules parsed.${unsupported ? ` Not imported: ${unsupported}.` : ""}`;
});

$("save-rules").addEventListener("click", async () => {
  const conversion = convertFilters(($("rules") as HTMLTextAreaElement).value, 100000);
  if (Object.keys(conversion.skipped).length) {
    $("rule-status").textContent = `Rules not saved. Correct unsupported lines: ${conversion.lineErrors.slice(0, 5).map((error) => `${error.reason}: ${error.line}`).join(" | ")}`;
    $("rule-status").classList.add("error");
    return;
  }
  if (conversion.network.length > 30000) {
    $("rule-status").textContent = "Custom rules exceed Chrome's 30,000 dynamic rule limit.";
    $("rule-status").classList.add("error");
    return;
  }
  const old = await getSettings();
  if (conversion.cosmetic.some((rule) => !rule.include.length || rule.exception)) {
    $("rule-status").textContent = "Generic cosmetic rules and cosmetic exceptions need a page selection. Use the visual picker instead.";
    $("rule-status").classList.add("error");
    return;
  }
  const newCosmetic = conversion.cosmetic.flatMap((rule) => {
    return rule.include.map((hostname) => ({ hostname, selector: rule.selector }));
  });
  const origins = [...new Set(newCosmetic.flatMap(({ hostname }) => [`https://${hostname}/*`, `http://${hostname}/*`]))];
  if (origins.length && !await chrome.permissions.request({ origins })) {
    $("rule-status").textContent = "Site access was not granted; the imported rules were not saved.";
    $("rule-status").classList.add("error");
    return;
  }
  try {
    const oldNetwork = convertFilters(old.customFilters, 100000).network;
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: oldNetwork.map((rule) => rule.id),
      addRules: conversion.network,
    });
    settings = { ...old, customFilters: ($("rules") as HTMLTextAreaElement).value, customCosmetic: newCosmetic };
    await saveSettings(settings);
    $("rule-status").textContent = `${conversion.network.length + newCosmetic.length} rules saved locally.`;
    $("rule-status").classList.remove("error");
  } catch (error) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: conversion.network.map((rule) => rule.id),
      addRules: convertFilters(old.customFilters, 100000).network,
    }).catch((rollbackError: unknown) => console.error("Could not roll back failed rule import:", rollbackError));
    $("rule-status").textContent = `Could not apply rules: ${String(error)}. Previous settings remain.`;
    $("rule-status").classList.add("error");
  }
});

void getSettings().then((value) => { settings = value; render(); });
