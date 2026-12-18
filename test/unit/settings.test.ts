import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, getSettings, pausedEntry, protection, siteExcluded } from "../../src/shared/settings.js";
import { blockedHosts, recordBlock, type BlockLog } from "../../src/shared/stats.js";
import { convertFilters } from "../../src/shared/filters.js";
import { toolbarTitle } from "../../src/shared/toolbar.js";
import { youtubeEnabled } from "../../src/shared/youtube.js";
import { tabChange } from "../../src/ui/tab-change.js";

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
    expect(title).toContain("Pick an ad");
    expect(title).not.toMatch(/Right-click|last check/);
    const skipped = toolbarTitle(page, { ...DEFAULT_SETTINGS, onlySites: ["other.example"] }, one);
    expect(skipped).toContain("My rules");
    expect(skipped).not.toMatch(/Resume|pick|last check/);
  });
});

describe("live block log", () => {
  it("counts every block but keeps only host, type and frame, grouped by host", () => {
    const log: BlockLog = { total: 0, sources: {} };
    recordBlock(log, "https://ads.example/banner.png?user=secret", "image", 0);
    recordBlock(log, "https://ads.example/b.png", "image", 0);
    recordBlock(log, "https://ads.example/frame", "sub_frame", 7);
    recordBlock(log, "https://track.example/p", "ping", 0);
    recordBlock(log, "not a url", "image", 0);
    expect(log.total).toBe(4);
    expect(JSON.stringify(log)).not.toMatch(/secret|banner|png/);
    expect(blockedHosts(log)).toEqual([
      { host: "ads.example", count: 3, types: ["image", "sub_frame"], frameIds: [0, 7] },
      { host: "track.example", count: 1, types: ["ping"], frameIds: [0] },
    ]);
  });

  it("stops adding sources at the cap but keeps the total exact", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (let i = 0; i < 5; i++) recordBlock(log, `https://h${i}.example/`, "image", 0, undefined, 3);
    recordBlock(log, "https://h0.example/again", "image", 0, undefined, 3);
    expect(log.total).toBe(6);
    expect(Object.keys(log.sources)).toHaveLength(3);
    expect(blockedHosts(log)[0]).toMatchObject({ host: "h0.example", count: 2 });
  });

  it("describes live counts and the top sources in the tooltip without paths", () => {
    const page = new URL("https://news.example/a?private=1");
    const title = toolbarTitle(page, DEFAULT_SETTINGS, { total: 3, top: [{ host: "ads.example", count: 2 }, { host: "t.example", count: 1 }] });
    expect(title).toContain("3 requests blocked on this page\nMost from ads.example (2), t.example (1)");
    expect(toolbarTitle(page, DEFAULT_SETTINGS, { total: 0, top: [] })).toContain("Nothing blocked on this page yet.");
    expect(title).not.toMatch(/private|last check/);
  });
});

describe("site pause", () => {
  it("resolves the most specific stored pause so resuming a child never drops the parent silently", () => {
    const settings = { ...DEFAULT_SETTINGS, pausedSites: ["news.test", "sub.news.test"] };
    expect(pausedEntry(settings, "sub.news.test")).toBe("sub.news.test");
    expect(pausedEntry(settings, "deep.sub.news.test")).toBe("sub.news.test");
    expect(pausedEntry(settings, "other.news.test")).toBe("news.test");
    expect(pausedEntry(settings, "fakenews.test")).toBeUndefined();
    expect(toolbarTitle(new URL("https://news.test/"), settings)).toContain("Paused on this site");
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

  it("matches a case-sensitive exact-page allow exactly, like Chrome, and keeps older rules case-insensitive", () => {
    const exact = (rule: string, href: string) => siteExcluded({ ...DEFAULT_SETTINGS, customFilters: rule }, new URL(href));
    const strict = "@@|https://example.org/Story?token=A|$document,match-case";
    expect(exact(strict, "https://example.org/Story?token=A#top")).toBe(true);
    expect(exact(strict, "https://example.org/story?token=A")).toBe(false);
    expect(exact(strict, "https://example.org/Story?token=a")).toBe(false);
    expect(exact("@@|https://example.org/Story|$document", "https://example.org/story")).toBe(true);
    const [rule] = convertFilters(strict).network;
    expect(rule.condition.isUrlFilterCaseSensitive).toBe(true);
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

describe("panel after a tab change", () => {
  const page = new URL("https://rus.delfi.ee/");
  it("follows the tab's address when Chrome leaves the new one out of the change", () => {
    // Seen live: leaving rus.delfi.ee for rus.postimees.ee reported only the old address, then none.
    expect(tabChange({ status: "loading", url: "https://rus.delfi.ee/" }, "https://rus.postimees.ee/", page)).toEqual({ action: "none" });
    expect(tabChange({ status: "loading" }, "https://rus.postimees.ee/", page)).toEqual({ action: "reload" });
    expect(tabChange({ status: "complete" }, "https://rus.delfi.ee/", page)).toEqual({ action: "none" });
  });
  it("keeps the panel on the same site and reloads it for another site or a non-web page", () => {
    expect(tabChange({ url: "https://rus.delfi.ee/news/1" }, undefined, page))
      .toEqual({ action: "same-site", page: new URL("https://rus.delfi.ee/news/1") });
    expect(tabChange({ url: "https://www.delfi.ee/" }, undefined, page)).toEqual({ action: "reload" });
    expect(tabChange({ url: "chrome://newtab/" }, undefined, page)).toEqual({ action: "reload" });
    expect(tabChange({ status: "loading" }, undefined, page)).toEqual({ action: "none" });
  });
});
