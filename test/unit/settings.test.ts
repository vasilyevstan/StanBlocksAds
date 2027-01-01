import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, getSettings, pauseDeadlines, pausedEntry, protection, siteExcluded } from "../../src/shared/settings.js";
import { blockedHosts, completeLog, recordBlock, type BlockLog } from "../../src/shared/stats.js";
import { blockedWhat, compactTrackerDb, describeHost, groupByService } from "../../src/shared/entities.js";
import { addLine, blockingRule, hideSources, hidingOffEntry, hostFromInput, insertLine, readRules, removeLine } from "../../src/shared/my-rules.js";
import { convertFilters } from "../../src/shared/filters.js";
import { toolbarTitle } from "../../src/shared/toolbar.js";
import { youtubeEnabled } from "../../src/shared/youtube.js";
import { tabChange } from "../../src/ui/tab-change.js";
import { releaseLine } from "../../src/ui/footer.js";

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
    expect(title).toContain("Potential threats: not checked");
    expect(title).not.toMatch(/: Off\b/);
    const listed = { ...DEFAULT_SETTINGS, subscriptions: [{ id: "threats", url: "x", network: 1, cosmetic: 0, updated: 0 }] } as typeof DEFAULT_SETTINGS;
    expect(toolbarTitle(page, listed, one)).toContain("Potential threats: 0");
    expect(toolbarTitle(page, DEFAULT_SETTINGS, "unavailable")).toContain("Counts unavailable");
    // Chrome's read limit never applies to a click on the shield, so that is what the tip offers.
    const limited = toolbarTitle(page, DEFAULT_SETTINGS, "limited");
    expect(limited).toContain("Click the shield to count this page.");
    expect(limited).not.toMatch(/Refresh|paused/i);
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
  it("is complete only with access to all sites, for a page that began loading after that access", () => {
    const log: BlockLog = { total: 2, sources: {}, since: 2000 };
    expect(completeLog(true, log, 0)).toBe(true);
    expect(completeLog(true, log, 1999)).toBe(true);
    // Access to one site, or a log begun before access to all sites, misses other sites' blocks.
    expect(completeLog(false, log, 0)).toBe(false);
    expect(completeLog(true, log, 2000)).toBe(false);
    expect(completeLog(true, log, 2500)).toBe(false);
    // A page opened before this version (or before the worker saw it load) has no start time.
    expect(completeLog(true, { total: 0, sources: {} }, 0)).toBe(false);
  });

  it("counts every block and keeps host, type, frame and file paths, never query strings", () => {
    const log: BlockLog = { total: 0, sources: {} };
    recordBlock(log, "https://ads.example/banner.png?user=secret#frag", "image", 0);
    recordBlock(log, "https://ads.example/b.png", "image", 0);
    recordBlock(log, "https://ads.example/frame", "sub_frame", 7);
    recordBlock(log, "https://track.example/p", "ping", 0);
    recordBlock(log, "not a url", "image", 0);
    expect(log.total).toBe(4);
    expect(JSON.stringify(log)).not.toMatch(/secret|user=|frag/);
    expect(blockedHosts(log)).toEqual([
      { host: "ads.example", count: 3, types: ["image", "sub_frame"], frameIds: [0, 7], paths: ["/banner.png", "/b.png", "/frame"],
        requests: [{ path: "/banner.png", type: "image", count: 1 }, { path: "/b.png", type: "image", count: 1 },
          { path: "/frame", type: "sub_frame", count: 1 }] },
      { host: "track.example", count: 1, types: ["ping"], frameIds: [0], paths: ["/p"],
        requests: [{ path: "/p", type: "ping", count: 1 }] },
    ]);
  });

  it("explains nine blocks from one tracker with endpoint and resource-type counts across frames", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (let i = 0; i < 6; i++) recordBlock(log, `https://tracker.example/collect?visitor=secret&n=${i}#private`, "image", i % 2);
    for (let i = 0; i < 2; i++) recordBlock(log, `https://tracker.example/collect?visitor=secret&n=${i}`, "xmlhttprequest", 0);
    recordBlock(log, "https://tracker.example/insight.js?visitor=secret", "script", 0);
    const hosts = blockedHosts(JSON.parse(JSON.stringify(log)));
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({
      count: 9, paths: ["/collect", "/insight.js"],
      requests: [{ path: "/collect", type: "image", count: 6 }, { path: "/collect", type: "xmlhttprequest", count: 2 },
        { path: "/insight.js", type: "script", count: 1 }],
    });
    expect(JSON.stringify(log)).not.toMatch(/visitor|secret|private/);
  });

  it("counts root requests and repeats of a kept path even after the detail limit is reached", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (const path of ["/?private=1", "/a", "/b", "/c", "/a?private=2", "/?private=3"]) {
      recordBlock(log, `https://tracker.example${path}`, "ping", 0, undefined, 300, 3000, 2);
    }
    expect(blockedHosts(log)[0]).toMatchObject({
      count: 6, morePaths: true,
      requests: [{ path: "/", type: "ping", count: 2 }, { path: "/a", type: "ping", count: 2 }],
    });
    expect(JSON.stringify(log)).not.toContain("private");
  });

  it("omits semicolon-delimited tracking values and combines their endpoint counts", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (let i = 0; i < 60; i++) {
      recordBlock(log, `https://ad.doubleclick.net/ddm/activity/src=123;type=sale;u1=secret;ord=ORDER-${i}?visitor=private#hidden`, "image", 0);
    }
    expect(blockedHosts(log)[0]).toMatchObject({
      count: 60, paths: ["/ddm/activity/src=123"],
      requests: [{ path: "/ddm/activity/src=123", type: "image", count: 60 }],
    });
    expect(JSON.stringify(log)).not.toMatch(/secret|ORDER|visitor|private|hidden|type=sale/);
  });

  it("bounds paths across the whole page while counting omitted and repeated requests after a restart", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (let host = 0; host < 30; host++) {
      for (let path = 0; path < 50; path++) recordBlock(log, `https://h${host}.example/${path}`, "image", 0);
    }
    const restored: BlockLog = JSON.parse(JSON.stringify(log));
    recordBlock(restored, "https://h0.example/0?again", "image", 0);
    recordBlock(restored, "https://new.example/omitted", "image", 0);
    expect(restored.total).toBe(1502);
    expect(Object.values(restored.sources).flatMap((source) => source.paths ?? [])).toHaveLength(1000);
    expect(blockedHosts(restored).flatMap((host) => host.requests).reduce((sum, request) => sum + request.count, 0)).toBe(1001);
    expect(blockedHosts(restored).find((host) => host.host === "h0.example")?.requests[0]).toMatchObject({ path: "/0", count: 2 });
  });

  it("preserves older logs without inventing endpoint counts or associating old times with new paths", () => {
    const log: BlockLog = { total: 2, sources: {
      "tracker.example image 0": { host: "tracker.example", type: "image", frameId: 0, count: 2,
        times: [100, 200], paths: ["/collect"] },
    }, timed: 2, pathCount: { "tracker.example": 1 } };
    expect(blockedHosts(log)[0]).toMatchObject({ count: 2, paths: ["/collect"], requests: [] });
    recordBlock(log, "https://tracker.example/new", "image", 0, 300);
    expect(log.sources["tracker.example image 0"].timePaths).toEqual([-1, -1, 1]);
    expect(blockedHosts(log)[0]).toMatchObject({ count: 3, requests: [{ path: "/new", type: "image", count: 1 }] });
  });

  it("keeps a few distinct, shortened paths per server across its sources, even after block times stop", () => {
    const log: BlockLog = { total: 0, sources: {} };
    const long = `/${"x".repeat(200)}`;
    for (const path of ["/", "/a.js", "/a.js", long, "/c.js", "/d.js"]) recordBlock(log, `https://cdn.example${path}`, "script", 0, 1, 300, 0, 3);
    const source = log.sources["cdn.example script 0"];
    expect(source.times).toBeUndefined();
    expect(source.paths).toEqual(["/", "/a.js", `${long.slice(0, 119)}…`]);
    expect(source.morePaths).toBe(true);
    recordBlock(log, "https://cdn.example/e.gif", "image", 7, undefined, 300, 3000, 3);
    expect(log.sources["cdn.example image 7"].paths).toBeUndefined();
    expect(log.sources["cdn.example image 7"].morePaths).toBe(true);
    for (let i = 0; i < 9; i++) recordBlock(log, `https://cdn.example/${i}.gif`, "image", 0, undefined, 300, 3000, 9);
    expect(Object.values(log.sources).flatMap((s) => s.paths ?? [])).toHaveLength(9);
    const [server] = blockedHosts(log);
    expect(server.paths).toEqual(["/", "/a.js", `${long.slice(0, 119)}…`, ...[0, 1, 2, 3, 4, 5].map((i) => `/${i}.gif`)]);
    expect(server.morePaths).toBe(true);
    const few: BlockLog = { total: 0, sources: {} };
    recordBlock(few, "https://cdn.example/a.js", "script", 0);
    recordBlock(few, "https://cdn.example/a.js?again", "script", 0);
    expect(blockedHosts(few)[0]).toMatchObject({ paths: ["/a.js"] });
    expect(blockedHosts(few)[0].morePaths).toBeUndefined();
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

  it("omits endpoint aggregation for toolbar counts without changing server totals or ordering", () => {
    const log: BlockLog = { total: 0, sources: {} };
    recordBlock(log, "https://ads.example/banner", "image", 0);
    recordBlock(log, "https://ads.example/script", "script", 1);
    recordBlock(log, "https://tracker.example/collect", "ping", 0);
    expect(blockedHosts(log, false)).toEqual([
      { host: "ads.example", count: 2, types: ["image", "script"], frameIds: [0, 1], paths: [], requests: [] },
      { host: "tracker.example", count: 1, types: ["ping"], frameIds: [0], paths: [], requests: [] },
    ]);
    expect(blockedHosts(log)[0].requests).toHaveLength(2);
  });
});

describe("blocked server descriptions", () => {
  const raw = {
    categories: { advertising: { name: "Advertising" }, site_analytics: { name: "Site Analytics" } },
    organizations: {
      big: { name: "Big Ads", description: "Big Ads runs a large ad exchange. It also sells data.", country: "US",
        privacy_policy_url: "javascript:alert(1)", website_url: "https://big.example/" },
      unused: { name: "Unused Co", description: "Never referenced." },
    },
    patterns: {
      exchange: { name: "Big Exchange", category: "advertising", organization: "big" },
      stats: { name: "Big Stats", category: "site_analytics", organization: "big" },
      orphan: { name: "Orphan Pixel", category: "advertising", organization: null },
    },
    domains: { "big.example": "exchange", "stats.big.example": "stats", "orphan.example": "orphan", "gone.example": "missing" },
  };
  const db = compactTrackerDb(raw);

  it("keeps only referenced companies, safe web links and the first sentence", () => {
    expect(Object.keys(db.o)).toEqual(["big"]);
    expect(db.o.big).toEqual(["Big Ads", "Big Ads runs a large ad exchange.", "US", "https://big.example/", 0]);
    expect(describeHost(db, "big.example")).toMatchObject({ link: "https://big.example/", privacy: false });
    expect(db.d["gone.example"]).toBeUndefined();
  });

  it("finds the closest listed domain, never a look-alike or a bare top-level domain", () => {
    expect(describeHost(db, "cdn.big.example")).toMatchObject({ tracker: "Big Exchange", company: "Big Ads", categoryName: "Advertising" });
    expect(describeHost(db, "a.stats.big.example")).toMatchObject({ tracker: "Big Stats", category: "site_analytics" });
    expect(describeHost(db, "orphan.example")).toEqual({ tracker: "Orphan Pixel", category: "advertising", categoryName: "Advertising" });
    expect(describeHost(db, "notbig.example")).toBeUndefined();
    expect(describeHost({ ...db, d: { example: "exchange" } }, "x.example")).toBeUndefined();
  });

  it("says what was blocked in plain words", () => {
    expect(blockedWhat("trackers", ["image", "xmlhttprequest", "image"])).toBe("Tracking pixel and data sent about your visit");
    expect(blockedWhat("ads", ["script", "image", "sub_frame"])).toBe("Ad script, ad image and ad frame");
    expect(blockedWhat("unsorted", ["csp_report"])).toBe("Other file");
  });
  it("keeps a service-based overview without inventing categories for unknown or omitted requests", () => {
    const log: BlockLog = { total: 0, sources: {} };
    for (const host of ["big.example", "big.example", "big.example", "stats.big.example", "stats.big.example", "notbig.example"]) {
      recordBlock(log, `https://${host}/p`, "image", 0);
    }
    const hosts = blockedHosts(log);
    const sorted = groupByService(9, hosts, db);
    expect(sorted.counts).toEqual({ ads: 3, trackers: 2, threats: 0, other: 0, unsorted: 4 });
    expect(sorted.groups.ads[0].host).toBe("big.example");
    expect(sorted.groups.trackers[0].requests).toEqual([{ path: "/p", type: "image", count: 2 }]);
    expect(sorted.groups.unsorted.map((host) => host.host)).toEqual(["notbig.example"]);
    expect(Object.values(sorted.counts).reduce((sum, count) => sum + count, 0)).toBe(9);
    expect(groupByService(9, hosts).counts).toEqual({ ads: 0, trackers: 0, threats: 0, other: 0, unsorted: 9 });
    expect(sorted.waiting).toBe(0);
  });
});

describe("my rules in plain words", () => {
  const text = [
    "@@||www.apollo.ee^$document",
    "@@|https://news.test/a|$document,match-case",
    "@@||googletagmanager.com^$domain=www.rimi.ee",
    "@@||cdn.test^$top=news.test",
    "@@||cdn.test^",
    "||popads.net^",
    "|https://track.adform.net/|",
    "||cdn.test/ads/b.png$top=news.test,image",
    "news.test##.ad-box",
    "news.test#@#.sponsor",
    "! a note",
    "",
    "||x.test^$third-party",
    "@@||y.test^$domain=a.test|b.test",
    "@@||Shop.test^$elemhide",
    "@@||news.test^$generichide",
  ].join("\n");

  it("lists each rule the way a person would describe it, and leaves the rest as other rules", () => {
    expect(readRules(text).map(({ line: _line, ...item }) => item)).toEqual([
      { kind: "off", site: "www.apollo.ee" },
      { kind: "off-page", url: "https://news.test/a" },
      { kind: "allow", host: "googletagmanager.com", site: "www.rimi.ee" },
      { kind: "allow", host: "cdn.test", site: "news.test" },
      { kind: "allow", host: "cdn.test", site: undefined },
      { kind: "block", host: "popads.net", path: undefined },
      { kind: "block", host: "track.adform.net", path: undefined },
      { kind: "block", host: "cdn.test", path: "/ads/b.png", site: "news.test", type: "image" },
      { kind: "hide", site: "news.test", selector: ".ad-box" },
      { kind: "show", site: "news.test", selector: ".sponsor" },
      { kind: "other" },
      { kind: "other" },
      { kind: "hiding-off", site: "shop.test" },
      { kind: "other" },
    ]);
    expect(hidingOffEntry(`${text}\n@@||www.shop.test^$ehide`, "a.www.shop.test")?.site).toBe("www.shop.test");
    expect(hidingOffEntry(text, "a.shop.test")?.line).toBe("@@||Shop.test^$elemhide");
    expect(hidingOffEntry(text, "fakeshop.test")).toBeUndefined();
  });

  it("removes one exact line and keeps notes, blanks and duplicates of other lines", () => {
    const removed = removeLine(`${text}\n||popads.net^`, "||popads.net^");
    expect(removed.split("\n").filter((line) => line === "||popads.net^")).toHaveLength(1);
    expect(removed).toContain("! a note\n\n||x.test^");
    expect(removeLine(text, "||absent.test^")).toBe(text);
    expect(addLine("a", "b")).toBe("a\nb");
    expect(addLine("a\nb\n", "b")).toBe("a\nb\n");
  });

  it("puts an undone line back in its place", () => {
    const before = "a\nb\nc";
    expect(insertLine(removeLine(before, "b"), "b", 1)).toBe(before);
    expect(insertLine("a", "b", 9)).toBe("a\nb");
    expect(insertLine("a\nb", "b", 0)).toBe("a\nb");
    expect(insertLine("", "b", 0)).toBe("b");
  });

  it("finds the rule lines behind your own hide however they are written, and keeps lines for other sites", () => {
    const text = "||ads.test^\nExample.com##.x\nexample.com##.y\na.com,example.com##.x\nexample.com#@#.x\n##.x";
    expect(hideSources(text, "www.example.com", ".x")).toEqual({ lines: ["Example.com##.x"], shared: true });
    expect(hideSources("Example.com##.x", "www.example.com", ".x")).toEqual({ lines: ["Example.com##.x"], shared: false });
    expect(hideSources(text, "other.test", ".x")).toEqual({ lines: [], shared: false });
  });

  it("accepts an address the way people type it and explains a mistake without code words", () => {
    expect(hostFromInput("popads.net")).toBe("popads.net");
    expect(hostFromInput(" https://www.PopAds.net/x?y ")).toBe("www.popads.net");
    expect(hostFromInput("popads.net/path:8080")).toBe("popads.net");
    for (const bad of ["", "popads", "ftp://files.test", "https://", "not a site!"]) {
      expect(() => hostFromInput(bad)).toThrow(/address/);
    }
    expect(() => hostFromInput("https://")).not.toThrow(/construct|Invalid URL/);
  });

  it("finds the list rule that already blocks every request to a server, never a narrower one", () => {
    const block = (condition: object) => ({ action: { type: "block" as const }, condition });
    expect(blockingRule([block({ requestDomains: ["a.test", "popads.net"] })], "cdn.popads.net")).toBeDefined();
    expect(blockingRule([block({ urlFilter: "||popads.net^" })], "popads.net")).toBeDefined();
    expect(blockingRule([block({ requestDomains: ["popads.net"], resourceTypes: ["script"] })], "popads.net")).toBeUndefined();
    expect(blockingRule([block({ requestDomains: ["popads.net"], initiatorDomains: ["news.test"] })], "popads.net")).toBeUndefined();
    expect(blockingRule([{ action: { type: "allow" as const }, condition: { requestDomains: ["popads.net"] } }], "popads.net")).toBeUndefined();
    expect(blockingRule([block({ requestDomains: ["popads.net"] })], "notpopads.net")).toBeUndefined();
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

  it("ends only timed pauses that are due, keeps the earliest future one for the alarm and drops deadlines of resumed sites", () => {
    const settings = { pausedSites: ["a.test", "b.test", "c.test", "d.test"],
      pauseExpires: { "a.test": 1000, "b.test": 3000, "c.test": 2000, "gone.test": 500 } };
    expect(pauseDeadlines(settings, 1000)).toEqual({ ended: ["a.test"], pauseExpires: { "b.test": 3000, "c.test": 2000 }, next: 2000 });
    expect(pauseDeadlines(settings, 999).ended).toEqual([]);
    expect(pauseDeadlines(settings, 5000)).toEqual({ ended: ["a.test", "b.test", "c.test"], pauseExpires: {}, next: undefined });
    expect(pauseDeadlines({ pausedSites: ["d.test"], pauseExpires: {} }, 5000)).toEqual({ ended: [], pauseExpires: {}, next: undefined });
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
    const on = { ...DEFAULT_SETTINGS, features: { ...DEFAULT_SETTINGS.features, cosmetic: false, youtube: true } };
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
    expect(settings.features).toEqual({ cosmetic: true, youtube: true, pings: true, params: false });
    expect(settings.pausedSites).toEqual(["news.example"]);
    expect(settings.customFilters).toBe(DEFAULT_SETTINGS.customFilters);
  });

  it("starts new switches as the saved level sets them and opens every install in Simple until Advanced is chosen", async () => {
    const read = async (saved: object) => {
      vi.stubGlobal("chrome", { storage: { local: { get: vi.fn().mockResolvedValue({ settings: saved }) } } });
      return getSettings();
    };
    const old = { setupComplete: true, preset: "conservative", features: { cosmetic: false, youtube: false } };
    expect(await read(old)).toMatchObject({ mode: "simple", features: { pings: false, params: false } });
    expect((await read({ ...old, preset: "strict" })).features).toMatchObject({ pings: true, params: true });
    expect((await read({ ...old, features: { ...old.features, pings: true } })).features.pings).toBe(true);
    expect((await read({ ...old, mode: "advanced" })).mode).toBe("advanced");
    expect((await read({ ...old, mode: "expert" })).mode).toBe("simple");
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

describe("footer release line", () => {
  it("shows the version and the build time in the reader's time zone", () => {
    expect(releaseLine("1.5.2", "2026-12-19T12:40:00.000Z", "en-GB", "Europe/Tallinn")).toEqual({
      version: "Version 1.5.2", when: "19 Dec 2026, 14:40", iso: "2026-12-19T12:40:00.000Z", year: "2026" });
  });

  it("shows the version alone without a valid build time", () => {
    expect(releaseLine("1.5.2", undefined)).toEqual({ version: "Version 1.5.2" });
    expect(releaseLine("1.5.2", "not a date")).toEqual({ version: "Version 1.5.2" });
  });
});
