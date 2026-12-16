import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, getSettings } from "../../src/shared/settings.js";

afterEach(() => vi.unstubAllGlobals());

describe("local settings", () => {
  it("uses Balanced defaults on a fresh install", async () => {
    vi.stubGlobal("chrome", { storage: { local: { get: vi.fn().mockResolvedValue({}) } } });
    const settings = await getSettings();
    expect(settings.setupComplete).toBe(false);
    expect(settings.preset).toBe("balanced");
    expect(settings.lists).toEqual({ ads: true, trackers: true, cookies: false });
  });

  it("preserves nested defaults and existing overrides across reads", async () => {
    vi.stubGlobal("chrome", {
      storage: { local: { get: vi.fn().mockResolvedValue({
        settings: { lists: { ads: false }, features: { youtube: true }, pausedSites: ["news.example"] },
      }) } },
    });
    const settings = await getSettings();
    expect(settings.lists).toEqual({ ads: false, trackers: true, cookies: false });
    expect(settings.features).toEqual({ cosmetic: true, youtube: true });
    expect(settings.pausedSites).toEqual(["news.example"]);
    expect(settings.customFilters).toBe(DEFAULT_SETTINGS.customFilters);
  });
});
