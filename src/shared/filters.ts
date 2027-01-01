export type NetworkRule = chrome.declarativeNetRequest.Rule;

export interface CosmeticRule {
  selector: string;
  include: string[];
  exclude: string[];
  exception?: boolean;
  list?: "ads" | "trackers" | "cookies";
  /** From `$generichide` (list rules for every site) or `$elemhide` (all list hiding) on the included sites. */
  off?: "generic" | "all";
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
  media: "media", font: "font", websocket: "websocket", ping: "ping", other: "other", object: "object",
};
// Address parts for a tested network rule: CDN paths may use @ + ~ ; = and similar, never filter syntax or a query.
export const networkPath = /^\/[A-Za-z0-9_.~!&'()+,;=:@%/-]*$/;
export const networkPathHelp = "The address part must start with / and cannot contain ? # * ^ | $ or spaces.";
export const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function skip(result: Conversion, reason: string): void {
  result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
}

function validSelector(selector: string): boolean {
  if (!selector || selector.length > 1000 || /[{};@]|\/\*|^\+js\(|(^|,)\s*(\*|body|html|:root)\s*(,|$)|url\s*\(/i.test(selector)) return false;
  if (typeof document === "undefined") return !/url\s*\(|:has-text|:-abp-|:xpath/i.test(selector);
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

// `@@||site^$generichide` / `$elemhide` (uBO: ghide / ehide), or `@@$generichide,domain=a|b`. Forms scoped
// to a path stay unsupported.
function hidingException(line: string): CosmeticRule | undefined {
  const match = line.match(/^@@(?:\|\|([a-z0-9.-]+)\^)?\$([^$]+)$/i);
  if (!match) return undefined;
  const options = match[2].toLowerCase().split(",").map((option) => option.trim());
  const kinds = options.filter((option) => /^(?:generichide|ghide|elemhide|ehide)$/.test(option));
  const scopes = options.filter((option) => option.startsWith("domain="));
  if (kinds.length !== 1 || kinds.length + scopes.length !== options.length || scopes.length > 1 ||
      Boolean(match[1]) === Boolean(scopes.length)) return undefined;
  const hosts = match[1] ? [match[1].toLowerCase()] : scopes[0].slice(7).split("|");
  if (hosts.some((host) => !domain.test(host.replace(/^~/, "")))) return undefined;
  const include = hosts.filter((host) => !host.startsWith("~"));
  if (!include.length) return undefined;
  return { selector: "", include, exclude: hosts.filter((host) => host.startsWith("~")).map((host) => host.slice(1)),
    exception: true, off: /^(?:elemhide|ehide)$/.test(kinds[0]) ? "all" : "generic" };
}

export function convertFilters(text: string, startId = 1): Conversion {
  const result: Conversion = { network: [], cosmetic: [], skipped: {}, lineErrors: [] };
  let nextId = startId;
  const lines = text.split(/\r?\n/);
  const disabled = new Set(lines.filter((line) => /[$,]badfilter(?:,|$)/.test(line))
    .map((line) => line.trim().replace(/([$,])badfilter,/, "$1").replace(/[$,]badfilter$/, "")));
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("[Adblock")) continue;
    if (disabled.has(line)) { skip(result, "disabled"); continue; }
    if (seen.has(line)) { skip(result, "duplicate"); continue; }
    seen.add(line);
    const exception = line.match(/^([^#]*)#@#(.+)$/);
    const cosmetic = line.match(/^([^#]*)##(.+)$/);
    if (exception || cosmetic) {
      const hosts = (exception?.[1] ?? cosmetic?.[1] ?? "").split(",").filter(Boolean);
      const selector = (exception?.[2] ?? cosmetic?.[2] ?? "").trim();
      const scoped = hosts.some((h) => !h.startsWith("~"));
      if (!validSelector(selector) || /:has-text|:-abp-|:xpath/.test(selector) || (!scoped && selector.includes(":has(")) ||
          hosts.some((h) => !domain.test(h.replace(/^~/, "")))) {
        skip(result, "unsupported_cosmetic");
        result.lineErrors.push({ line: raw, reason: "unsupported_cosmetic" });
        continue;
      }
      result.cosmetic.push({
        selector,
        include: hosts.filter((host) => !host.startsWith("~")).map((host) => host.toLowerCase()),
        exclude: hosts.filter((host) => host.startsWith("~")).map((host) => host.slice(1).toLowerCase()),
        exception: Boolean(exception),
      });
      continue;
    }

    const off = hidingException(line);
    if (off) {
      result.cosmetic.push(off);
      continue;
    }
    if (line.startsWith("#") || /#(?:\?#|\$#|%#|\^|@)/.test(line)) {
      skip(result, "unsupported_cosmetic");
      result.lineErrors.push({ line: raw, reason: "unsupported_cosmetic" });
      continue;
    }
    if (/(?:^|[$,])(?:redirect|csp|removeparam|rewrite|replace|header|method|denyallow)(?:=|,|$)/i.test(line)) {
      skip(result, "unsupported_modifier");
      result.lineErrors.push({ line: raw, reason: "unsupported_modifier" });
      continue;
    }
    const regex = line.match(/^(@@)?\/((?:\\.|[^/])+)\/(?:\$(.*))?$/);
    const [pattern, ...optionParts] = regex ? [line, regex[3] ?? ""] : line.split("$");
    let urlFilter = pattern;
    if (!urlFilter) {
      skip(result, "empty_pattern");
      result.lineErrors.push({ line: raw, reason: "empty_pattern" });
      continue;
    }
    const options = optionParts.join("$").split(",").map((value) => value.trim()).filter(Boolean);
    const allow = urlFilter.startsWith("@@");
    if (allow) urlFilter = urlFilter.slice(2);
    if (allow && options.length === 1 && options[0] === "document") {
      urlFilter = urlFilter.replace(/^(\|\|[a-z0-9.-]+)\/\*\^?$/i, "$1^");
    }
    const resource: chrome.declarativeNetRequest.ResourceType[] = [];
    const excludedResource: chrome.declarativeNetRequest.ResourceType[] = [];
    let thirdParty: chrome.declarativeNetRequest.DomainType | undefined;
    let initiatorDomains: string[] | undefined;
    let excludedInitiatorDomains: string[] | undefined;
    let topDomains: string[] | undefined;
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
      else if (option.startsWith("top=") && domain.test(option.slice(4)) && !topDomains &&
        typeof chrome !== "undefined" && Object.hasOwn(chrome.declarativeNetRequest, "RuleConditionKeys") &&
        Object.hasOwn(chrome.declarativeNetRequest.RuleConditionKeys, "TOP_DOMAINS")) {
        topDomains = [option.slice(4)];
      } else if (option.startsWith("domain=")) {
        const domains = option.slice(7).split("|");
        if (initiatorDomains || excludedInitiatorDomains || domains.some((d) => !domain.test(d.replace(/^~/, "")))) {
          supported = false;
          break;
        }
        initiatorDomains = domains.filter((d) => !d.startsWith("~"));
        excludedInitiatorDomains = domains.filter((d) => d.startsWith("~")).map((d) => d.slice(1));
        if (!initiatorDomains.length) initiatorDomains = undefined;
        if (!excludedInitiatorDomains.length) excludedInitiatorDomains = undefined;
      } else if (Object.hasOwn(resourceTypes, option.replace(/^~/, ""))) {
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
    if ((excludedResource.length && resource.length) ||
        (allowAll && (resource.some((type) => type !== "sub_frame") || excludedResource.length))) {
      skip(result, "conflicting_resource_options");
      result.lineErrors.push({ line: raw, reason: "conflicting_resource_options" });
      continue;
    }
    const condition: chrome.declarativeNetRequest.RuleCondition = {
      urlFilter: regex ? undefined : urlFilter,
      regexFilter: regex?.[2],
      topDomains,
      isUrlFilterCaseSensitive: matchCase || undefined,
      domainType: thirdParty,
      initiatorDomains,
      excludedInitiatorDomains,
      excludedResourceTypes: excludedResource.length ? [...new Set([...excludedResource, "main_frame" as chrome.declarativeNetRequest.ResourceType])] : undefined,
      resourceTypes: allowAll ? resource.length ? ["main_frame", "sub_frame"] : ["main_frame"] : resource.length ? [...new Set(resource)] : undefined,
    };
    // Only simple anchored literals and wildcards; no captures, backreferences or repetitions.
    if (regex && (!/^\^https?:\\\/\\\//.test(regex[2]) || regex[2].length > 256 ||
        !/^(?:[a-zA-Z0-9_:/^$-]|\\[./?-]|\.\*)+$/.test(regex[2]))) {
      skip(result, "unsupported_regex");
      result.lineErrors.push({ line: raw, reason: "unsupported_regex" });
      continue;
    }
    if (!allow && (options.includes("document") || options.includes("all"))) {
      skip(result, "unsafe_page_block");
      result.lineErrors.push({ line: raw, reason: "unsafe_page_block" });
      continue;
    }
    if (urlFilter.startsWith("||*")) {
      skip(result, "unsupported_host_wildcard");
      result.lineErrors.push({ line: raw, reason: "unsupported_host_wildcard" });
      continue;
    }
    if (!urlFilter || /[^\x20-\x7e]/.test(urlFilter)) {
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

export function safeNetworkRules(conversion: Conversion): NetworkRule[] {
  const uncertain = conversion.lineErrors.filter(({ line }) => line.startsWith("@@") &&
    !/[$,](generichide|elemhide|popup|csp|redirect-rule|badfilter)(?:,|$|=)/.test(line))
    .map(({ line }) => line.slice(2).split("$")[0].toLowerCase());
  return conversion.network.filter(({ action, condition }) => {
    if (action.type !== "block" || !condition.urlFilter) return true;
    const pattern = condition.urlFilter.toLowerCase().replace(/[|^*]/g, "");
    const host = pattern.split("/")[0];
    return !uncertain.some((exception) => exception.includes(pattern) ||
      (host && exception.startsWith(`||${host}`)));
  });
}

// A rule for many sites is filed under each of them with only that site in its scope. Lookups for a
// page only read the keys of its own host and parent domains, so the result is the same, while the
// stored index no longer repeats every site list once per site (34.6 MB and 87 MB of heap before).
export function indexCosmetics(rules: CosmeticRule[]): Record<string, CosmeticRule[]> {
  const index: Record<string, CosmeticRule[]> = Object.create(null);
  for (const rule of rules) {
    if (rule.include.length) {
      for (const host of new Set(rule.include)) (index[`@${host}`] ??= []).push({ ...rule, include: [host] });
      continue;
    }
    const token = /[,\\]/.test(rule.selector) ? null : rule.selector.match(/^(?:[\w-]+)?([.#][\w-]+)(?=$|[ .#:[>~+])/);
    (index[!rule.exception && token?.[1] || "*"] ??= []).push(rule);
  }
  return index;
}

export function packNetworkRules(rules: NetworkRule[]): NetworkRule[] {
  const groups = new Map<string, Set<string>>();
  const packed: NetworkRule[] = [];
  for (const rule of rules) {
    const { urlFilter, ...condition } = rule.condition;
    const host = urlFilter?.match(/^\|\|([a-z0-9.-]+)\^$/i)?.[1];
    if (!host || !domain.test(host) || !host.includes(".") || condition.isUrlFilterCaseSensitive) {
      packed.push(rule);
      continue;
    }
    const key = JSON.stringify([rule.priority, rule.action, condition]);
    const hosts = groups.get(key) ?? new Set<string>();
    hosts.add(host.toLowerCase());
    groups.set(key, hosts);
  }
  for (const [key, hosts] of groups) {
    const [priority, action, condition] = JSON.parse(key);
    const names = [...hosts].sort();
    for (let i = 0; i < names.length; i += 500) {
      packed.push({ id: 0, priority, action, condition: { ...condition, requestDomains: names.slice(i, i + 500) } });
    }
  }
  return packed.map((rule, index) => ({ ...rule, id: index + 1 }));
}

const appliesTo = (rule: CosmeticRule, hostname: string) =>
  (!rule.include.length || rule.include.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) &&
  !rule.exclude.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));

// Whether `$elemhide` turns all list hiding off on this page, or `$generichide` only the rules for every site.
export function hidingOff(rules: CosmeticRule[], hostname: string): CosmeticRule["off"] {
  const applicable = rules.filter((rule) => rule.off && appliesTo(rule, hostname));
  return applicable.some((rule) => rule.off === "all") ? "all" : applicable.length ? "generic" : undefined;
}

export function cosmeticsForHost(rules: CosmeticRule[], hostname: string): string[] {
  const applicable = rules.filter((rule) => !rule.off && appliesTo(rule, hostname));
  const exceptions = new Set(applicable.filter((rule) => rule.exception).map((rule) => rule.selector));
  return [...new Set(applicable.filter((rule) => !rule.exception && !exceptions.has(rule.selector))
    .map((rule) => rule.selector))];
}
