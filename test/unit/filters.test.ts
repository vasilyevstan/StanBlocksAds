import { describe, expect, it } from "vitest";
import { convertFilters, cosmeticsForHost, packNetworkRules } from "../../src/shared/filters.js";

describe("filter conversion", () => {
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

  it("counts unsupported and unsafe cosmetic selectors", () => {
    const result = convertFilters("##.ad { display:none }\n##div:has-text(ad)");
    expect(result.cosmetic).toHaveLength(0);
    expect(result.skipped.unsupported_cosmetic).toBe(2);
  });
});
