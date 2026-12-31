import { describe, expect, it } from "vitest";
import { convertFilters, packNetworkRules } from "../../src/shared/filters.js";
import { matchThreatHosts } from "../../src/shared/page-checks.js";

describe("on-demand page checks", () => {
  it("checks packed threat domains and subdomains, without flagging look-alikes or scoped URL rules", () => {
    const network = packNetworkRules(convertFilters([
      "||malware.test^",
      "||phishing.test^",
      "@@||safe.malware.test^",
      "||scoped.test^$domain=elsewhere.test",
      "||path.test/dangerous.js",
    ].join("\n")).network);
    const result = matchThreatHosts([
      "MALWARE.test.", "malware.test", "cdn.malware.test", "phishing.test", "notmalware.test",
      "malware.test.safe.test", "safe.malware.test", "cdn.safe.malware.test", "scoped.test", "path.test",
    ], network);
    expect(result.matches).toEqual(["malware.test", "cdn.malware.test", "phishing.test"]);
    expect(result.checked).toBe(9);
    expect(result.listed).toBe(2);
  });
  it("does not claim domain coverage from unsupported conditions or an absent threat list", () => {
    const [rule] = convertFilters("||malware.test^").network;
    expect(matchThreatHosts(["malware.test"], []).listed).toBe(0);
    expect(matchThreatHosts(["malware.test"], [
      { ...rule, condition: { ...rule.condition, requestDomains: ["another.test"] } },
      { ...rule, condition: { ...rule.condition, excludedRequestDomains: ["safe.malware.test"] } },
    ])).toEqual({ checked: 1, listed: 0, matches: [] });
  });
});
