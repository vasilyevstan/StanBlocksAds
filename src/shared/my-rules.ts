// My rules in plain words: reads the user's own rule text into items a person can recognise and
// remove one at a time, and turns a typed address into a rule. The text stays the single source of
// truth; Advanced mode shows and edits it directly.
import { convertFilters, domain, type NetworkRule } from "./filters.js";
import { domainMatches } from "./settings.js";

export type RuleItem =
  | { kind: "off"; site: string; line: string }
  | { kind: "off-page"; url: string; line: string }
  | { kind: "hiding-off"; site: string; line: string }
  | { kind: "allow"; host: string; site?: string; line: string }
  | { kind: "block"; host: string; path?: string; site?: string; type?: string; line: string }
  | { kind: "hide"; site: string; selector: string; line: string }
  | { kind: "show"; site: string; selector: string; line: string }
  | { kind: "other"; line: string };

const types = new Set(["script", "image", "stylesheet", "xmlhttprequest", "subdocument", "media", "font", "websocket", "ping", "other", "object"]);
const host = String.raw`([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)`;
const offRule = new RegExp(String.raw`^@@\|\|${host}(?:\^|\/\*\^?)\$document$`, "i");
const hidingRule = new RegExp(String.raw`^@@\|\|${host}\^\$(?:elemhide|ehide)$`, "i");
const pageRule = /^@@\|(https?:\/\/[^|]+)\|\$document(?:,match-case)?$/;
const serverRule = new RegExp(String.raw`^(@@)?\|\|${host}(\^|\/[^$^*|]*)(?:\$(.+))?$`, "i");
const addressRule = /^\|(https?:\/\/[^$^*|]+)\|?$/;
const hideRule = /^([a-z0-9.-]+)(##|#@#)(.+)$/i;

// Only the options this app writes are understood: one site, and for a block at most one file type.
function options(text: string | undefined): { site?: string; type?: string } | undefined {
  const result: { site?: string; type?: string } = {};
  for (const option of text ? text.split(",") : []) {
    const site = option.match(/^(?:top|domain)=([a-z0-9.-]+)$/i)?.[1];
    if (site && !result.site && domain.test(site)) result.site = site.toLowerCase();
    else if (types.has(option) && !result.type) result.type = option;
    else return undefined;
  }
  return result;
}

export function readRules(text: string): RuleItem[] {
  return text.split(/\r?\n/).map((raw) => raw.trim()).filter((line) => line && !line.startsWith("!")).map((line): RuleItem => {
    const off = line.match(offRule);
    if (off) return { kind: "off", site: off[1].toLowerCase(), line };
    const page = line.match(pageRule);
    if (page) return { kind: "off-page", url: page[1], line };
    const hiding = line.match(hidingRule);
    if (hiding) return { kind: "hiding-off", site: hiding[1].toLowerCase(), line };
    const hide = line.match(hideRule);
    if (hide && domain.test(hide[1])) {
      return { kind: hide[2] === "##" ? "hide" : "show", site: hide[1].toLowerCase(), selector: hide[3].trim(), line };
    }
    const server = line.match(serverRule);
    const scope = server && options(server[4]);
    if (server && scope && domain.test(server[2])) {
      const path = server[3] === "^" ? undefined : server[3];
      if (server[1]) return !path && !scope.type ? { kind: "allow", host: server[2].toLowerCase(), site: scope.site, line } : { kind: "other", line };
      return { kind: "block", host: server[2].toLowerCase(), path, ...scope, line };
    }
    const address = line.match(addressRule);
    if (address) {
      try {
        const url = new URL(address[1]);
        return { kind: "block", host: url.hostname, path: url.pathname === "/" ? undefined : url.pathname, line };
      } catch { /* listed under other rules */ }
    }
    return { kind: "other", line };
  });
}

// Removes exactly the first line equal to `line`, keeping every other line, comment and blank as written.
export function removeLine(text: string, line: string): string {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((entry) => entry.trim() === line);
  if (index < 0) return text;
  lines.splice(index, 1);
  return lines.join("\n");
}

export function addLine(text: string, line: string): string {
  if (text.split(/\r?\n/).some((entry) => entry.trim() === line)) return text;
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}`;
}

// Puts a removed line back where it was, so Undo doesn't move it.
export function insertLine(text: string, line: string, at: number): string {
  const lines = text ? text.split(/\r?\n/) : [];
  if (at < 0 || lines.some((entry) => entry.trim() === line)) return addLine(text, line);
  lines.splice(Math.min(at, lines.length), 0, line);
  return lines.join("\n");
}
export const lineIndex = (text: string, line: string) => text.split(/\r?\n/).findIndex((entry) => entry.trim() === line);

// The rule lines that hide `selector` on `site` (or its parent domain) and nowhere else, however they
// are written, and whether other lines still hide it there, such as one line naming several sites.
export function hideSources(text: string, site: string, selector: string): { lines: string[]; shared: boolean } {
  const found: string[] = [];
  let shared = false;
  for (const line of text.split(/\r?\n/).map((entry) => entry.trim())) {
    if (!line.includes("##")) continue;
    const rules = convertFilters(line).cosmetic;
    const hides = (r: (typeof rules)[number]) => !r.exception && r.selector === selector;
    if (!rules.some((r) => hides(r) && r.include.some((host) => domainMatches(site, host)))) continue;
    if (rules.every((r) => hides(r) && r.include.every((host) => domainMatches(site, host)))) found.push(line);
    else shared = true;
  }
  return { lines: found, shared };
}

// "popads.net", "www.popads.net/x" or "https://popads.net/x?y" all name the server popads.net or www.popads.net.
export function hostFromInput(input: string): string {
  let text = input.trim().toLowerCase();
  if (!text) throw new Error("Type a website or server address, such as popads.net.");
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
    let url: URL;
    try { url = new URL(text); } catch { throw new Error(`“${input.trim()}” is not a web address. Type it like popads.net.`); }
    if (!/^https?:$/.test(url.protocol)) throw new Error("Only website addresses (http or https) can be used here.");
    text = url.hostname;
  } else {
    text = text.split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  }
  if (!domain.test(text) || !text.includes(".")) throw new Error(`“${input.trim()}” is not a web address. Type it like popads.net.`);
  return text;
}

export const blockLine = (server: string) => `||${server}^`;
// `top` scopes to the page's site (Chrome 145+); `domain` to the frame or page that loads it.
export const allowLine = (server: string, site?: string, top = false) =>
  site ? `@@||${server}^$${top ? "top" : "domain"}=${site}` : `@@||${server}^`;
export const offLine = (site: string) => `@@||${site}^$document`;
export const hidingOffLine = (site: string) => `@@||${site}^$elemhide`;

// Your rule that turns list hiding off for this host, most specific site first (like a pause).
export function hidingOffEntry(text: string, hostname: string): { site: string; line: string } | undefined {
  return readRules(text).flatMap((item) => item.kind === "hiding-off" && domainMatches(hostname, item.site) ? [item] : [])
    .sort((a, b) => b.site.length - a.site.length)[0];
}

// Which enabled rules already block every request to a server, for "already blocked" before adding a duplicate.
export function blockingRule(rules: Pick<NetworkRule, "action" | "condition">[], server: string): Pick<NetworkRule, "action" | "condition"> | undefined {
  const parents = server.split(".").map((_, i, labels) => labels.slice(i).join(".")).slice(0, -1);
  return rules.find(({ action, condition: c }) => action.type === "block" && !c.initiatorDomains && !c.domainType &&
    !c.resourceTypes && !c.excludedResourceTypes?.some((type) => type !== "main_frame") &&
    !c.excludedRequestDomains?.some((d) => parents.includes(d)) && !c.regexFilter &&
    (c.requestDomains?.some((d) => parents.includes(d)) || parents.some((p) => c.urlFilter === `||${p}^`)));
}
