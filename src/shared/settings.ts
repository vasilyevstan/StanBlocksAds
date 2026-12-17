export type Preset = "conservative" | "balanced" | "strict";

export function protection(preset: Preset) {
  return {
    preset,
    lists: { ads: true, trackers: preset !== "conservative", cookies: preset === "strict" },
    features: { cosmetic: preset !== "conservative", youtube: preset === "strict" },
  };
}

export interface CustomCosmetic {
  hostname: string;
  selector: string;
}

export interface Subscription {
  id: string;
  url: string;
  key: string;
  updated: number;
  network: number;
  cosmetic: number;
  skipped: number;
}

export interface Settings {
  revision: number;
  setupComplete: boolean;
  preset: Preset;
  lists: { ads: boolean; trackers: boolean; cookies: boolean };
  features: { cosmetic: boolean; youtube: boolean };
  pausedSites: string[];
  customCosmetic: CustomCosmetic[];
  importedCosmetic: CustomCosmetic[];
  customFilters: string;
  disabledFilters: string;
  onlySites: string[];
  subscriptions: Subscription[];
  controls: {
    contextMenu: boolean; badge: boolean; panelCount: boolean; devtools: boolean;
    advanced: boolean; debug: boolean; automatic: boolean; summaries: boolean; distractions: boolean;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  revision: 0,
  setupComplete: false,
  ...protection("balanced"),
  pausedSites: [],
  customCosmetic: [],
  importedCosmetic: [],
  customFilters: "",
  disabledFilters: "",
  onlySites: [],
  subscriptions: [],
  controls: {
    contextMenu: true, badge: true, panelCount: true, devtools: false,
    advanced: false, debug: false, automatic: false, summaries: false, distractions: false,
  },
};

// The stored pause covering a host, most specific first, so resuming never drops a broader pause silently.
export function pausedEntry(settings: Settings, hostname: string): string | undefined {
  return settings.pausedSites.filter((site) => domainMatches(hostname, site))
    .sort((a, b) => b.length - a.length)[0];
}

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  const saved = settings as Partial<Settings> | undefined;
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...saved,
    lists: { ...DEFAULT_SETTINGS.lists, ...saved?.lists },
    features: { ...DEFAULT_SETTINGS.features, ...saved?.features },
    controls: { ...DEFAULT_SETTINGS.controls, ...saved?.controls },
    pausedSites: saved?.pausedSites ?? [],
    customCosmetic: saved?.customCosmetic ?? [],
    customFilters: saved?.customFilters ?? "",
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  const result = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings });
  if (!result?.ok) throw new Error(result?.error ?? "Could not apply settings.");
  settings.revision = result.revision;
}

export function domainMatches(host: string, site: string) {
  return host === site || host.endsWith(`.${site}`);
}

export function siteExcluded(settings: Settings, url: URL): boolean {
  const matches = (site: string) => domainMatches(url.hostname, site);
  if (settings.pausedSites.some(matches) || (settings.onlySites.length && !settings.onlySites.some(matches))) return true;
  return settings.customFilters.split(/\r?\n/).some((raw) => {
    const line = raw.trim();
    const site = line.match(/^@@\|\|([a-z0-9.-]+)(?:\^|\/\*\^?)\$document$/i)?.[1];
    if (site) return matches(site.toLowerCase());
    const exact = line.match(/^@@\|(https?:\/\/[^|]+)\|\$document(,match-case)?$/);
    if (!exact) return false;
    const href = url.href.split("#")[0];
    return exact[2] ? href === exact[1] : href.toLowerCase() === exact[1].toLowerCase();
  });
}
