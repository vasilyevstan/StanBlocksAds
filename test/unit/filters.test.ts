import { describe, expect, it } from "vitest";
import { convertFilters, cosmeticsForHost } from "../../src/shared/filters.js";

describe("filter conversion", () => {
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
