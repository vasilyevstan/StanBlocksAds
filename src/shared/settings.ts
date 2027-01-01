export type Preset = "conservative" | "balanced" | "strict";

export function protection(preset: Preset) {
  return {
    preset,
    lists: { ads: true, trackers: preset !== "conservative", cookies: preset === "strict" },
    features: {
      cosmetic: preset !== "conservative", youtube: preset === "strict",
      pings: preset !== "conservative", params: preset === "strict",
    },
  };
}

export interface CustomCosmetic {
  hostname: string;
  selector: string;
  /** A few words of the hidden section, as the user saw it, for My rules. */
  label?: string;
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
  /** Simple shows the everyday settings; Advanced adds rule text, imports, lists and developer tools. */
  mode: "simple" | "advanced";
  preset: Preset;
  lists: { ads: boolean; trackers: boolean; cookies: boolean };
  /** pings: block third-party background pings; params: remove tracking codes from opened links. */
  features: { cosmetic: boolean; youtube: boolean; pings: boolean; params: boolean };
  pausedSites: string[];
  /** When a timed pause ends (ms since epoch), per paused site. pausedSites stays the source of truth. */
  pauseExpires: Record<string, number>;
  customCosmetic: CustomCosmetic[];
  importedCosmetic: CustomCosmetic[];
  customFilters: string;
  /** Words from the page that name a rule line in My rules, such as a section shown again (up to 80 characters). */
  ruleLabels: Record<string, string>;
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
  mode: "simple",
  ...protection("balanced"),
  pausedSites: [],
  pauseExpires: {},
  customCosmetic: [],
  importedCosmetic: [],
  customFilters: "",
  ruleLabels: {},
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

// Timed pauses: deadlines only for sites still paused, and the sites whose pause has ended by `now`.
export function pauseDeadlines(settings: Pick<Settings, "pausedSites" | "pauseExpires">, now: number) {
  const live = Object.entries(settings.pauseExpires ?? {})
    .filter(([site, until]) => settings.pausedSites.includes(site) && Number.isFinite(until));
  const ended = live.filter(([, until]) => until <= now).map(([site]) => site);
  const kept = live.filter(([, until]) => until > now);
  return { ended, pauseExpires: Object.fromEntries(kept), next: kept.length ? Math.min(...kept.map(([, until]) => until)) : undefined };
}

export const pauseTime = (until: number) => new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  const saved = settings as Partial<Settings> | undefined;
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...saved,
    lists: { ...DEFAULT_SETTINGS.lists, ...saved?.lists },
    // A switch added in a later version starts as the saved level would set it.
    features: { ...protection(saved?.preset ?? DEFAULT_SETTINGS.preset).features, ...saved?.features },
    controls: { ...DEFAULT_SETTINGS.controls, ...saved?.controls },
    pausedSites: saved?.pausedSites ?? [],
    pauseExpires: saved?.pauseExpires ?? {},
    customCosmetic: saved?.customCosmetic ?? [],
    customFilters: saved?.customFilters ?? "",
    ruleLabels: saved?.ruleLabels ?? {},
    mode: saved?.mode === "advanced" ? "advanced" : "simple",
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

// Chrome's limits for rules added at run time (before Chrome 121, one limit of 5,000).
export function ruleLimits() {
  const api = chrome.declarativeNetRequest as Partial<Record<"MAX_NUMBER_OF_DYNAMIC_RULES" | "MAX_NUMBER_OF_REGEX_RULES", number>>;
  return { dynamic: api.MAX_NUMBER_OF_DYNAMIC_RULES ?? 5000, regex: api.MAX_NUMBER_OF_REGEX_RULES ?? 1000 };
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
