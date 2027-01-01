import { afterEach, describe, expect, it, vi } from "vitest";
import { convertFilters, cosmeticsForHost, hidingOff, indexCosmetics, networkPath, packNetworkRules } from "../../src/shared/filters.js";
import { compileList, updateSubscriptions } from "../../src/background/subscriptions.js";
import { sources, subscriptionURL } from "../../src/shared/sources.js";
import { DEFAULT_SETTINGS, type Subscription } from "../../src/shared/settings.js";
import { countBlocks, numberRules, recordBlock, sortBlocks, type BlockLog } from "../../src/shared/stats.js";

describe("filter conversion", () => {
  it("counts repeated blocks by source and never counts an allow, pause or missing rule as a threat", () => {
    const [allow, threat, other, tracker] = numberRules([
      { id: "threats", network: convertFilters("@@||safe.test^\n||flagged.test^").network },
      { id: "custom", network: convertFilters("||sample.test^").network },
      { id: "trackers", network: convertFilters("||counter.test^").network },
    ]);
    const hit = (ruleId: number, rulesetId = "_dynamic") => ({ rule: { ruleId, rulesetId }, tabId: 9, timeStamp: 0 });
    expect(countBlocks([hit(1, "ads"), hit(2, "ads"), hit(1), hit(allow.id), hit(threat.id), hit(threat.id),
      hit(other.id), hit(tracker.id), hit(10, "missing")], [{ id: "ads", networkBuilt: 2, nonBlockIds: [2] }]))
      .toEqual({ total: 5, ads: 1, trackers: 1, threats: 2, other: 1 });
  });
  it("sorts each blocked request into the list whose rule blocked it, by the time of the block", () => {
    const at = (rulesetId: string, timeStamp: number) => ({ rule: { ruleId: 1, rulesetId }, tabId: 9, timeStamp });
    const lists = [{ id: "ads", networkBuilt: 5, nonBlockIds: [] }, { id: "trackers", networkBuilt: 5, nonBlockIds: [] }];
    const log = { total: 0, sources: {} as BlockLog["sources"] };
    // Two blocks in the same millisecond, an ad and a tracker: the closest match wins, not the first.
    recordBlock(log, "https://ads.test/banner.png", "image", 0, 1000.2);
    recordBlock(log, "https://pixel.test/p.gif", "image", 0, 1000.5);
    recordBlock(log, "https://ads.test/frame.html", "sub_frame", 4, 1500);
    recordBlock(log, "https://late.test/x.js", "script", 0, 2000);
    // The previous page's unload beacon (a tracker at 900) has no request on this page.
    const matches = [at("trackers", 900), at("trackers", 1000.6), at("ads", 1000.3), at("ads", 1500.1), at("missing", 1700)];
    const sorted = sortBlocks({ total: log.total, sources: Object.values(log.sources) }, matches, lists);
    expect(sorted.counts).toEqual({ ads: 2, trackers: 1, threats: 0, other: 0, unsorted: 1 });
    expect(sorted.groups.ads).toEqual([{ host: "ads.test", count: 2, types: ["image", "sub_frame"], frameIds: [0, 4], paths: ["/banner.png", "/frame.html"],
      requests: [{ path: "/banner.png", type: "image", count: 1 }, { path: "/frame.html", type: "sub_frame", count: 1 }] }]);
    expect(sorted.groups.trackers.map((h) => h.host)).toEqual(["pixel.test"]);
    // Blocked after Chrome's last report: known by server, not yet by list.
    expect(sorted.groups.unsorted.map((h) => h.host)).toEqual(["late.test"]);
    // Negative control: a match too far from any request is never paired.
    expect(sortBlocks({ total: 1, sources: [{ host: "a.test", type: "image", frameId: 0, count: 1, times: [100] }] },
      [at("ads", 200)], lists).counts).toEqual({ ads: 0, trackers: 0, threats: 0, other: 0, unsorted: 1 });
  });
  it("keeps sorted blocks sorted on a busy page and asks for a shield click only when it helps", () => {
    const at = (rulesetId: string, timeStamp: number) => ({ rule: { ruleId: 1, rulesetId }, tabId: 9, timeStamp });
    const lists = [{ id: "ads", networkBuilt: 5, nonBlockIds: [] }, { id: "trackers", networkBuilt: 5, nonBlockIds: [] }];
    const log: BlockLog = { total: 0, sources: {} };
    recordBlock(log, "https://old.test/a.js", "script", 0);
    // Three times are kept per page: three ad blocks fill the limit, two tracker blocks come after it.
    for (const t of [0, 1, 2]) recordBlock(log, "https://ads.test/p.gif", "image", 0, t, 300, 3);
    for (const t of [3, 4]) recordBlock(log, "https://pixel.test/t.gif", "image", 0, t, 300, 3);
    const matches = [at("ads", 0.1), at("ads", 1.1), at("ads", 2.1), at("trackers", 3.1), at("trackers", 4.1)];
    const sorted = sortBlocks({ total: log.total, sources: Object.values(log.sources) }, matches, lists);
    // The ad blocks stay sorted; blocks without a kept time are listed but never ask for a shield click that cannot sort them.
    expect([sorted.counts.ads, sorted.counts.trackers, sorted.counts.unsorted, sorted.waiting]).toEqual([3, 0, 3, 0]);
    expect(sorted.groups.unsorted.map((h) => [h.host, h.count])).toEqual([["pixel.test", 2], ["old.test", 1]]);
    // A kept block without Chrome's match yet is waiting: a later read can sort it.
    expect(sortBlocks({ total: log.total, sources: Object.values(log.sources) }, matches.slice(0, 2), lists).waiting).toBe(1);
  });
  it("preserves closest-first pairing and stable ties against the all-pairs reference", () => {
    const lists = ["ads", "trackers"].map((id) => ({ id, networkBuilt: 1, nonBlockIds: [] }));
    let seed = 17;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let sample = 0; sample < 300; sample++) {
      const log: BlockLog = { total: 0, sources: {} };
      for (let i = 0, n = 1 + Math.floor(random() * 55); i < n; i++) {
        recordBlock(log, `https://h${i}.test/p`, "image", 0, Math.floor(random() * 30));
      }
      const matches = Array.from({ length: 1 + Math.floor(random() * 55) }, () => ({
        rule: { ruleId: 1, rulesetId: random() < 0.5 ? "ads" : "trackers" }, tabId: 1, timeStamp: Math.floor(random() * 30),
      })).sort((a, b) => a.timeStamp - b.timeStamp);
      const requests = Object.values(log.sources).map((source) => ({ host: source.host, at: source.times![0] }))
        .sort((a, b) => a.at - b.at);
      const tolerance = [0, 1, 25][sample % 3];
      const pairs: [number, number, number][] = [];
      requests.forEach((request, i) => matches.forEach((match, j) => {
        const distance = Math.abs(request.at - match.timeStamp);
        if (match.timeStamp >= request.at - tolerance && match.timeStamp <= request.at + tolerance) pairs.push([distance, i, j]);
      }));
      pairs.sort((a, b) => a[0] - b[0]);
      const expected = new Map(requests.map(({ host }) => [host, "unsorted"]));
      const used = new Set<number>();
      for (const [, i, j] of pairs) {
        if (expected.get(requests[i].host) !== "unsorted" || used.has(j)) continue;
        expected.set(requests[i].host, matches[j].rule.rulesetId);
        used.add(j);
      }
      const sorted = sortBlocks({ total: log.total, sources: Object.values(log.sources) }, matches, lists, tolerance);
      const actual = new Map(Object.entries(sorted.groups).flatMap(([group, hosts]) => hosts.map(({ host }) => [host, group])));
      expect(actual, `sample ${sample}`).toEqual(expected);
      expect(sorted.waiting).toBe(requests.length - used.size);
    }
  });
  it("keeps the original inclusive decimal-time window for both sparse and dense matching", () => {
    for (const count of [1, 40]) {
      const log = { total: count, sources: [{ host: "boundary.test", type: "image", frameId: 0, count,
        times: Array.from({ length: count }, () => 7.2) }] };
      const matches = Array.from({ length: count }, () => ({
        rule: { ruleId: 1, rulesetId: "ads" }, tabId: 1, timeStamp: 32.2,
      }));
      const lists = [{ id: "ads", networkBuilt: 1, nonBlockIds: [] }];
      const sorted = sortBlocks(log, matches, lists);
      expect([sorted.counts.ads, sorted.waiting]).toEqual([count, 0]);
      const outside = sortBlocks(log, matches.map((match) => ({ ...match, timeStamp: 32.20000000000001 })), lists);
      expect([outside.counts.ads, outside.waiting]).toEqual([0, count]);
    }
  });
  it("sorts a full retained burst without building its nine million possible pairs", () => {
    const log: BlockLog = { total: 0, sources: {} };
    const matches = Array.from({ length: 3000 }, (_, i) => {
      recordBlock(log, "https://shared.test/p", "image", 0, 1000);
      return { rule: { ruleId: 1, rulesetId: i % 2 ? "ads" : "trackers" }, tabId: 1, timeStamp: 1001 };
    });
    const sorted = sortBlocks({ total: log.total, sources: Object.values(log.sources) }, matches,
      ["ads", "trackers"].map((id) => ({ id, networkBuilt: 1, nonBlockIds: [] })));
    expect(sorted.counts).toEqual({ ads: 1500, trackers: 1500, threats: 0, other: 0, unsorted: 0 });
    expect(sorted.waiting).toBe(0);
    expect(sorted.groups.ads[0].requests).toEqual([{ path: "/p", type: "image", count: 1500 }]);
    expect(sorted.groups.trackers[0].requests).toEqual([{ path: "/p", type: "image", count: 1500 }]);
  });
  it("keeps endpoint counts in their matched category, without borrowing paths or double-counting untimed requests", () => {
    const at = (rulesetId: string, timeStamp: number) => ({ rule: { ruleId: 1, rulesetId }, tabId: 9, timeStamp });
    const lists = [{ id: "ads", networkBuilt: 5, nonBlockIds: [] }, { id: "trackers", networkBuilt: 5, nonBlockIds: [] }];
    const log: BlockLog = { total: 0, sources: {} };
    for (const [path, time] of [["/ad.png", 1000], ["/collect", 1100], ["/collect", 1200], ["/ad.png", 1300]] as const) {
      recordBlock(log, `https://shared.test${path}?visitor=secret`, "image", 0, time, 300, 2);
    }
    const sorted = sortBlocks({ total: log.total, sources: Object.values(log.sources) },
      [at("ads", 1000.1), at("trackers", 1100.1), at("trackers", 1200.1), at("ads", 1300.1)], lists);
    expect(sorted.counts).toEqual({ ads: 1, trackers: 1, threats: 0, other: 0, unsorted: 2 });
    expect(sorted.groups.ads[0]).toMatchObject({ paths: ["/ad.png"], requests: [{ path: "/ad.png", type: "image", count: 1 }] });
    expect(sorted.groups.trackers[0]).toMatchObject({ paths: ["/collect"], requests: [{ path: "/collect", type: "image", count: 1 }] });
    expect(sorted.groups.unsorted[0].requests).toEqual([
      { path: "/ad.png", type: "image", count: 1 }, { path: "/collect", type: "image", count: 1 },
    ]);
    expect(Object.values(sorted.groups).flatMap((hosts) => hosts.flatMap((host) => host.requests))
      .reduce((sum, request) => sum + request.count, 0)).toBe(log.total);
  });
  it("preserves URL protocols and compound attribute selectors and anchors document exceptions", () => {
    const rule = 'DIV[id="block1"][class="one two"]';
    const parsed = convertFilters(`http://ads.test/files/\nnews.test##${rule}\n@@||safe.test/*^$document`);
    expect(parsed.lineErrors).toEqual([]);
    expect(parsed.network.map((r) => r.condition.urlFilter)).toEqual(["http://ads.test/files/", "||safe.test^"]);
    expect(cosmeticsForHost(parsed.cosmetic, "news.test")).toEqual([rule]);
  });

  it("rejects cosmetic rules that would hide the page root or body, even inside a group", () => {
    for (const selector of ["html,body", "body, .ad", ".ad ,html", ":root", "*"]) {
      expect(convertFilters(`news.test##${selector}`).lineErrors, selector).toHaveLength(1);
    }
    const kept = convertFilters('news.test##.card, .sponsor\nnews.test##body > .ad\nnews.test##[title="a, body"]');
    expect(kept.lineErrors).toEqual([]);
    expect(kept.cosmetic).toHaveLength(3);
  });

  it("skips unsupported Chrome host wildcards and imports only narrow exceptions from advertising allowlists", () => {
    const { data, skipped } = compileList("[Adblock Plus 3.1]\n||*/loader.js|\n||ad.test^\n@@||images.test^$image\n@@||safe.test^$document\n##.slot\nnews.test#@#.slot", "privacy");
    expect(data.network.map((r) => r.action.type)).toEqual(["allow"]);
    expect(data.cosmetic.map((r) => r.exception)).toEqual([true]);
    expect(skipped).toBe(4);
    expect(() => compileList("<html>Invalid</html>", "custom")).toThrow();
    expect(() => subscriptionURL("http://lists.test/list")).toThrow();
    expect(() => subscriptionURL("https://user@lists.test/list")).toThrow();
  });
  it("groups hosts only under equal constraints and keeps exceptions separate", () => {
    const { network } = convertFilters("||a.test^$image\n||b.test^$image\n@@||b.test^$image\n||a.test^$script\n||a.test/path");
    const packed = packNetworkRules(network);
    expect(packed).toHaveLength(4);
    expect(packed.find((rule) => rule.condition.requestDomains?.length === 2)).toMatchObject({
      action: { type: "block" }, condition: { resourceTypes: ["image"], requestDomains: ["a.test", "b.test"] },
    });
    expect(packed.find((rule) => rule.action.type === "allow")?.condition.requestDomains).toEqual(["b.test"]);
    expect(packed.map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });

  it("retains exclusions, skips duplicates and accepts only simple anchored regexes", () => {
    const result = convertFilters(String.raw`~news.test##.box
||a.test^
||a.test^
/^https:\/\/ad\.test\/.*$/$image
/^(?!bad)/`);
    expect(cosmeticsForHost(result.cosmetic, "news.test")).toEqual([]);
    expect(cosmeticsForHost(result.cosmetic, "else.test")).toEqual([".box"]);
    expect(result.network[1].condition.regexFilter).toBe(String.raw`^https:\/\/ad\.test\/.*$`);
    expect(result.skipped).toEqual({ duplicate: 1, unsupported_regex: 1 });
  });
  it("translates common network filters and retains conditions", () => {
    const result = convertFilters([
      "||ads.example^$script,third-party,domain=news.example|~safe.news.example",
      "@@||cdn.example^$image",
      "||important.example^$important",
    ].join("\n"));
    expect(result.network).toHaveLength(3);
    expect(result.network[0]).toMatchObject({
      action: { type: "block" },
      condition: {
        urlFilter: "||ads.example^",
        resourceTypes: ["script"],
        domainType: "thirdParty",
        initiatorDomains: ["news.example"],
        excludedInitiatorDomains: ["safe.news.example"],
      },
    });
    expect(result.network[1]).toMatchObject({ action: { type: "allow" }, priority: 2 });
    expect(result.network[2]).toMatchObject({ action: { type: "block" }, priority: 3 });
  });

  it("uses document exceptions for the main frame only", () => {
    const result = convertFilters("@@||example.org^$document");
    expect(result.network[0]).toMatchObject({
      action: { type: "allowAllRequests" },
      condition: { resourceTypes: ["main_frame"] },
    });
  });

  it("maps subdocument filters to Chrome's sub_frame type", () => {
    const result = convertFilters("||frame.example^$subdocument");
    expect(result.network[0]?.condition.resourceTypes).toEqual(["sub_frame"]);
  });

  it("does not broaden unsupported rules", () => {
    const result = convertFilters([
      "||ads.example^$redirect=noopjs",
      "||ads.example^$removeparam=campaign",
      "/complex(regex)/",
      "||ads.example^$unknown",
      "||ads.example^$script,image,~image",
    ].join("\n"));
    expect(result.network).toHaveLength(0);
    expect(result.skipped).toMatchObject({
      unsupported_modifier: 2,
      unsupported_regex: 1,
      unsupported_option: 1,
      conflicting_resource_options: 1,
    });
  });

  it("applies cosmetic exceptions only to their domain scope", () => {
    const rules = convertFilters([
      "##.ad-slot",
      "news.example##.sponsored",
      "news.example#@#.sponsored",
      "other.example#@#.ad-slot",
    ].join("\n")).cosmetic;
    expect(cosmeticsForHost(rules, "news.example")).toEqual([".ad-slot"]);
    expect(cosmeticsForHost(rules, "other.example")).toEqual([]);
    expect(cosmeticsForHost(rules, "blog.news.example")).toEqual([".ad-slot"]);
  });

  it("files a many-site cosmetic rule under each site with only that site, with the same page results", () => {
    const rules = convertFilters([
      "a.test,b.test,c.test##.promo",
      "b.test#@#.promo",
      "##.banner",
    ].join("\n")).cosmetic;
    const index = indexCosmetics(rules);
    expect(Object.values(index).flat().filter((rule) => rule.include.length > 1)).toEqual([]);
    expect(index["@c.test"]).toEqual([expect.objectContaining({ selector: ".promo", include: ["c.test"] })]);
    for (const host of ["www.a.test", "b.test", "c.test", "d.test"]) {
      const labels = host.split(".");
      const keys = ["*", ...labels.map((_, i) => `@${labels.slice(i).join(".")}`), ".promo", ".banner"];
      expect(cosmeticsForHost(keys.flatMap((key) => index[key] ?? []), host).sort(), host)
        .toEqual(cosmeticsForHost(rules, host).sort());
    }
    expect(cosmeticsForHost(rules, "b.test")).toEqual([".banner"]);
  });

  it("keeps native :has() only on named sites, where Chrome evaluates it for those pages alone", () => {
    const result = convertFilters("news.test##.rail:has(> .ad)\n##.rail:has(> .ad)\n~news.test##.rail:has(> .ad)");
    expect(result.cosmetic.map((rule) => rule.include)).toEqual([["news.test"]]);
    expect(result.skipped.unsupported_cosmetic).toBe(2);
    expect(cosmeticsForHost(result.cosmetic, "www.news.test")).toContain(".rail:has(> .ad)");
  });

  it("accepts CDN path characters for a tested network rule but never filter syntax or a query", () => {
    for (const path of ["/", "/ads/300x250.png", "/c/@v2/a+b~c;d=1/", "/%E2%82%AC/x"]) expect(networkPath.test(path), path).toBe(true);
    for (const path of ["ads", "/a?b", "/a#b", "/a*b", "/a^", "/a|b", "/$image", "/a b"]) expect(networkPath.test(path), path).toBe(false);
  });

  it("counts unsupported and unsafe cosmetic selectors", () => {
    const result = convertFilters("##.ad { display:none }\n##div:has-text(ad)");
    expect(result.cosmetic).toHaveLength(0);
    expect(result.skipped.unsupported_cosmetic).toBe(2);
  });

  it("turns $generichide and $elemhide site exceptions into hiding switches, whichever order they come in", () => {
    const lines = [
      "##.ad",
      "news.test##.promo",
      "@@||news.test^$generichide",
      "@@||shop.test^$ghide",
      "@@||shop.test^$elemhide",
      "@@$generichide,domain=a.test|b.test|~c.a.test",
    ];
    for (const text of [lines.join("\n"), [...lines].reverse().join("\n")]) {
      const result = convertFilters(text);
      expect(result.lineErrors).toEqual([]);
      expect(hidingOff(result.cosmetic, "www.news.test")).toBe("generic");
      expect(hidingOff(result.cosmetic, "shop.test")).toBe("all");
      expect(hidingOff(result.cosmetic, "b.test")).toBe("generic");
      expect(hidingOff(result.cosmetic, "x.c.a.test")).toBeUndefined();
      expect(hidingOff(result.cosmetic, "fakenews.test")).toBeUndefined();
      expect(cosmeticsForHost(result.cosmetic, "news.test").sort()).toEqual([".ad", ".promo"]);
      const index = indexCosmetics(result.cosmetic);
      expect(hidingOff(index["@news.test"], "news.test")).toBe("generic");
      expect(hidingOff(index["@a.test"], "x.c.a.test")).toBeUndefined();
    }
    for (const text of ["@@||x.test/path^$generichide", "@@||x.test^$generichide,third-party", "@@||x.test^$generichide,elemhide",
      "@@$generichide", "@@$elemhide,domain=~x.test", "@@||x.test^$generichide,domain=y.test"]) {
      expect(convertFilters(text).cosmetic, text).toEqual([]);
    }
  });
});

describe("list refresh", () => {
  afterEach(() => vi.unstubAllGlobals());
  const retired = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/tif.mini.txt";
  const custom = "https://lists.example/custom.txt";
  const saved = (id: string, url: string): Subscription =>
    ({ id, url, key: `https://filters.invalid/${id}`, updated: 0, network: 1, cosmetic: 0, skipped: 0 });
  const withLists = (...subscriptions: Subscription[]) =>
    ({ ...structuredClone(DEFAULT_SETTINGS), lists: { ads: false, trackers: false, cookies: false }, subscriptions });

  it("downloads a catalog list from its current source after it moves, and keeps custom list addresses", async () => {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requested.push(url);
      return new Response("[Adblock Plus]\n||malware.test^\n");
    });
    vi.stubGlobal("caches", { open: async () => ({ put: async () => undefined }) });
    vi.stubGlobal("chrome", { permissions: { contains: async () => true } });
    const result = await updateSubscriptions(withLists(saved("threats", retired), saved("custom-list", custom)), "refresh", "");
    expect(requested).toEqual([sources.threats[1], custom]);
    expect(result.subscriptions.map((list) => list.url)).toEqual([sources.threats[1], custom]);
  });

  it("names the host to allow and doesn't contact it without access, and keeps other download errors", async () => {
    let fetched = 0;
    vi.stubGlobal("fetch", async () => { fetched++; throw new TypeError("Failed to fetch"); });
    let granted = false;
    vi.stubGlobal("chrome", { permissions: { contains: async () => granted } });
    await expect(updateSubscriptions(withLists(saved("threats", retired)), "refresh", ""))
      .rejects.toThrow("Potential threats · HaGeZi TIF Mini: Allow access to hagezi-mirror.dnsbunker.org: choose Update now.");
    expect(fetched).toBe(0);
    granted = true;
    await expect(updateSubscriptions(withLists(saved("threats", retired)), "refresh", ""))
      .rejects.toThrow("Potential threats · HaGeZi TIF Mini: Failed to fetch");
    expect(fetched).toBe(1);
  });

  it("updates 3 lists at a time, keeps a failed list's stored copy and fails only when every list fails", async () => {
    let active = 0;
    let most = 0;
    const down = new Set([sources.threats[1], custom]);
    vi.stubGlobal("fetch", async (url: string) => {
      most = Math.max(most, ++active);
      await new Promise((done) => setTimeout(done, 5));
      active--;
      if (down.has(url)) throw new TypeError("Failed to fetch");
      return new Response("[Adblock Plus]\n||malware.test^\n");
    });
    vi.stubGlobal("chrome", { permissions: { contains: async () => true } });
    vi.stubGlobal("caches", { open: async () => ({ put: async () => undefined,
      match: async (key: string) => key === "https://filters.invalid/threats" ? new Response("{}") : undefined }) });
    const lists = withLists(saved("threats", sources.threats[1]), saved("custom-list", custom),
      ...["ru", "de", "fr", "es"].map((id) => saved(id, sources[id][1])));
    const failures: { id: string; message: string }[] = [];
    const result = await updateSubscriptions(lists, "refresh", "", undefined, failures);
    expect(most).toBe(3);
    expect(result.subscriptions.map((list) => [list.id, list.updated > 0])).toEqual([
      ["threats", false], ["ru", true], ["de", true], ["fr", true], ["es", true]]);
    expect(failures.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "custom-list", message: `Custom list (${custom}): Failed to fetch. Its saved copy is missing, so it was turned off; turn it on again in Extra filters.` },
      { id: "threats", message: "Potential threats · HaGeZi TIF Mini: Failed to fetch" }]);
    for (const id of ["ru", "de", "fr", "es"]) down.add(sources[id][1]);
    // Nothing is saved when every list fails, so no list is said to be turned off.
    const none: { id: string; message: string }[] = [];
    await expect(updateSubscriptions(lists, "refresh", "", undefined, none)).rejects.toThrow(/HaGeZi TIF Mini: Failed to fetch.*Custom list/);
    expect(none.find((failure) => failure.id === "custom-list")?.message).toBe(`Custom list (${custom}): Failed to fetch`);
  });
});
