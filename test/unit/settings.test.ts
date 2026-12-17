import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, getSettings, protection, siteExcluded } from "../../src/shared/settings.js";
import { toolbarTitle } from "../../src/shared/toolbar.js";
import { youtubeEnabled } from "../../src/shared/youtube.js";

afterEach(() => vi.unstubAllGlobals());

describe("shield tooltip", () => {
  const page = new URL("https://news.example/article?private=1");
  const one = { total: 1, ads: 0, trackers: 1, other: 0, threats: 0 };

  it("distinguishes a snapshot from missing counts without exposing the page path", () => {
    const title = toolbarTitle(page, DEFAULT_SETTINGS, one);
    expect(title).toContain("news.example\n1 request blocked at last check");
    expect(title).toContain("Trackers: 1");
    expect(title).not.toMatch(/article|private/);
    expect(toolbarTitle(page, DEFAULT_SETTINGS, { ...one, total: 0, trackers: 0 })).toContain("No requests blocked");
    expect(toolbarTitle(page, DEFAULT_SETTINGS, "unavailable")).toContain("Counts unavailable");
    expect(toolbarTitle(page, DEFAULT_SETTINGS, "limited")).toContain("Try Refresh later");
  });

  it("never advertises unavailable controls or reports blocks on excluded pages", () => {
    const controls = { ...DEFAULT_SETTINGS.controls, contextMenu: false, panelCount: false };
    const title = toolbarTitle(page, { ...DEFAULT_SETTINGS, controls }, one);
    expect(title).toContain("Pick on page");
    expect(title).not.toMatch(/Right-click|last check/);
    const skipped = toolbarTitle(page, { ...DEFAULT_SETTINGS, onlySites: ["other.example"] }, one);
    expect(skipped).toContain("My rules");
    expect(skipped).not.toMatch(/Resume|pick|last check/);
  });
});

describe("local settings", () => {
  it("combines domain exceptions, exact pages and selected-site mode without suffix leaks", () => {
    const exclude = (href: string) => siteExcluded({ ...DEFAULT_SETTINGS, onlySites: ["example.org"],
      customFilters: "@@||safe.example.org/*^$document\n@@|https://example.org/news|$document" }, new URL(href));
    expect(exclude("https://safe.example.org/")).toBe(true);
    expect(exclude("https://www.safe.example.org/path")).toBe(true);
    expect(exclude("https://unsafe.example.org/path")).toBe(false);
    expect(exclude("https://example.org/news#top")).toBe(true);
    expect(exclude("https://example.org/news/other")).toBe(false);
    expect(exclude("https://notexample.org/news")).toBe(true);
  });

  it("extends the core levels without overwriting separate controls or private rules", () => {
    const local = { ...DEFAULT_SETTINGS, customFilters: "||sample.test^", controls: { ...DEFAULT_SETTINGS.controls, distractions: true } };
    const strict = { ...local, ...protection("strict") };
    expect(strict.features.youtube && strict.lists.cookies).toBe(true);
    const low = { ...strict, ...protection("conservative") };
    expect(low.features.cosmetic || low.lists.trackers || low.lists.cookies).toBe(false);
    expect(low.controls.distractions).toBe(true);
    expect(low.customFilters).toBe(local.customFilters);
  });
  it("limits YouTube cleanup to allowed hosts and respects exact and parent pauses", () => {
    const on = { ...DEFAULT_SETTINGS, features: { cosmetic: false, youtube: true } };
    expect(youtubeEnabled(DEFAULT_SETTINGS, "www.youtube.com")).toBe(false);
    expect(youtubeEnabled(on, "www.youtube.com")).toBe(true);
    expect(youtubeEnabled(on, "notyoutube.com")).toBe(false);
    expect(youtubeEnabled({ ...on, pausedSites: ["youtube.com"] }, "m.youtube.com")).toBe(false);
    expect(youtubeEnabled({ ...on, pausedSites: ["www.youtube.com"] }, "www.youtube.com")).toBe(false);
    expect(youtubeEnabled({ ...on, pausedSites: ["m.youtube.com"] }, "www.youtube.com")).toBe(true);
  });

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
