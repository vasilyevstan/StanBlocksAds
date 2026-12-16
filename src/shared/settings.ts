export type Preset = "conservative" | "balanced" | "strict";

export interface CustomCosmetic {
  hostname: string;
  selector: string;
}

export interface Settings {
  setupComplete: boolean;
  preset: Preset;
  lists: { ads: boolean; trackers: boolean; cookies: boolean };
  features: { cosmetic: boolean; youtube: boolean };
  pausedSites: string[];
  customCosmetic: CustomCosmetic[];
  importedCosmetic: CustomCosmetic[];
  customFilters: string;
}

export const DEFAULT_SETTINGS: Settings = {
  setupComplete: false,
  preset: "balanced",
  lists: { ads: true, trackers: true, cookies: false },
  features: { cosmetic: true, youtube: false },
  pausedSites: [],
  customCosmetic: [],
  importedCosmetic: [],
  customFilters: "",
};

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  const saved = settings as Partial<Settings> | undefined;
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...saved,
    lists: { ...DEFAULT_SETTINGS.lists, ...saved?.lists },
    features: { ...DEFAULT_SETTINGS.features, ...saved?.features },
    pausedSites: saved?.pausedSites ?? [],
    customCosmetic: saved?.customCosmetic ?? [],
    customFilters: saved?.customFilters ?? "",
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}
