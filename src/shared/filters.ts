export type NetworkRule = chrome.declarativeNetRequest.Rule;

export interface CosmeticRule {
  selector: string;
  include: string[];
  exclude: string[];
  exception?: boolean;
  list?: "ads" | "trackers" | "cookies";
}

export interface Conversion {
  network: NetworkRule[];
  cosmetic: CosmeticRule[];
  skipped: Record<string, number>;
  lineErrors: { line: string; reason: string }[];
}

const resourceTypes: Record<string, string> = {
  script: "script", image: "image", stylesheet: "stylesheet",
  xmlhttprequest: "xmlhttprequest", subdocument: "sub_frame",
  media: "media", font: "font", websocket: "websocket", ping: "ping", other: "other",
};

function skip(result: Conversion, reason: string): void {
  result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
}

function validSelector(selector: string): boolean {
  if (!selector || selector.length > 1000 || /[{};@]/.test(selector)) return false;
  if (typeof document === "undefined") return !/url\s*\(|:has-text|:-abp-|:xpath/i.test(selector);
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

export function convertFilters(text: string, startId = 1): Conversion {
  const result: Conversion = { network: [], cosmetic: [], skipped: {}, lineErrors: [] };
  let nextId = startId;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("[Adblock")) continue;
    const exception = line.match(/^([^#]*)#@#(.+)$/);
    const cosmetic = line.match(/^([^#]*)##(.+)$/);
    if (exception || cosmetic) {
      const hosts = (exception?.[1] ?? cosmetic?.[1] ?? "").split(",").filter(Boolean);
      const selector = (exception?.[2] ?? cosmetic?.[2] ?? "").trim();
      if (!validSelector(selector) || /:has\(|:has-text|:-abp-|:xpath/.test(selector)) {
        skip(result, "unsupported_cosmetic");
        result.lineErrors.push({ line: raw, reason: "unsupported_cosmetic" });
        continue;
      }
      result.cosmetic.push({
        selector,
        include: hosts,
        exclude: [],
        exception: Boolean(exception),
      });
      continue;
    }

    if (line.startsWith("#")) {
      skip(result, "unsupported_cosmetic");
      result.lineErrors.push({ line: raw, reason: "unsupported_cosmetic" });
      continue;
    }
    if (/(?:^|[$,])(?:redirect|csp|removeparam|rewrite|replace|header|method|denyallow)(?:=|,|$)/i.test(line)) {
      skip(result, "unsupported_modifier");
      result.lineErrors.push({ line: raw, reason: "unsupported_modifier" });
      continue;
    }
    const [pattern, ...optionParts] = line.split("$");
    let urlFilter = pattern;
    if (!urlFilter) {
      skip(result, "empty_pattern");
      result.lineErrors.push({ line: raw, reason: "empty_pattern" });
      continue;
    }
    let options = optionParts.join("$").split(",").map((value) => value.trim()).filter(Boolean);
    const allow = urlFilter.startsWith("@@");
    if (allow) urlFilter = urlFilter.slice(2);
    const resource: chrome.declarativeNetRequest.ResourceType[] = [];
    const excludedResource: chrome.declarativeNetRequest.ResourceType[] = [];
    let thirdParty: chrome.declarativeNetRequest.DomainType | undefined;
    let initiatorDomains: string[] | undefined;
    let excludedInitiatorDomains: string[] | undefined;
    let matchCase = false;
    let important = false;
    let allowAll = false;
    let supported = true;
    for (const option of options) {
      if (option === "third-party") thirdParty = "thirdParty" as chrome.declarativeNetRequest.DomainType;
      else if (option === "~third-party") thirdParty = "firstParty" as chrome.declarativeNetRequest.DomainType;
      else if (option === "match-case") matchCase = true;
      else if (option === "important") important = true;
      else if (option === "document" && allow) allowAll = true;
      else if (option.startsWith("domain=")) {
        const domains = option.slice(7).split("|");
        initiatorDomains = domains.filter((d) => !d.startsWith("~"));
        excludedInitiatorDomains = domains.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
        if (!initiatorDomains.length) initiatorDomains = undefined;
        if (!excludedInitiatorDomains.length) excludedInitiatorDomains = undefined;
      } else if (resourceTypes[option.replace(/^~/, "")]) {
        (option.startsWith("~") ? excludedResource : resource).push(
          resourceTypes[option.replace(/^~/, "")] as chrome.declarativeNetRequest.ResourceType,
        );
      } else {
        supported = false;
        break;
      }
    }
    if (!supported) {
      skip(result, "unsupported_option");
      result.lineErrors.push({ line: raw, reason: "unsupported_option" });
      continue;
    }
    if (excludedResource.length && resource.length) {
      skip(result, "conflicting_resource_options");
      result.lineErrors.push({ line: raw, reason: "conflicting_resource_options" });
      continue;
    }
    const condition: chrome.declarativeNetRequest.RuleCondition = {
      urlFilter: urlFilter.startsWith("/") && urlFilter.endsWith("/")
        ? undefined : urlFilter,
      isUrlFilterCaseSensitive: matchCase || undefined,
      domainType: thirdParty,
      initiatorDomains,
      excludedInitiatorDomains,
      excludedResourceTypes: excludedResource.length ? excludedResource : undefined,
      resourceTypes: allowAll ? ["main_frame"] : resource.length ? resource : undefined,
    };
    if (!condition.urlFilter) {
      skip(result, "unsupported_regex");
      result.lineErrors.push({ line: raw, reason: "unsupported_regex" });
      continue;
    }
    if (!allow && (options.includes("document") || options.includes("all"))) {
      skip(result, "unsafe_page_block");
      result.lineErrors.push({ line: raw, reason: "unsafe_page_block" });
      continue;
    }
    if ([...condition.urlFilter].some((character) => (character.codePointAt(0) ?? 0) > 0x7f)) {
      skip(result, "non_ascii_filter");
      result.lineErrors.push({ line: raw, reason: "non_ascii_filter" });
      continue;
    }
    result.network.push({
      id: nextId++,
      priority: important ? 3 : allow ? 2 : 1,
      action: { type: allowAll ? "allowAllRequests" : allow ? "allow" : "block" },
      condition,
    });
  }
  return result;
}

export function cosmeticsForHost(rules: CosmeticRule[], hostname: string): string[] {
  const applies = (rule: CosmeticRule) =>
    (!rule.include.length || rule.include.some((domain) =>
      hostname === domain || hostname.endsWith(`.${domain}`))) &&
    !rule.exclude.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  const applicable = rules.filter(applies);
  const exceptions = new Set(applicable.filter((rule) => rule.exception).map((rule) => rule.selector));
  return [...new Set(applicable.filter((rule) => !rule.exception && !exceptions.has(rule.selector))
    .map((rule) => rule.selector))];
}
