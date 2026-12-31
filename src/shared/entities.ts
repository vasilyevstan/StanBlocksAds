// Who runs a blocked server and what kind of service it is. The data is an adaptation of Ghostery's
// Tracker Database (CC BY-NC-SA 4.0, see CREDITS), compacted at build time into data/entities.json.
// The plain-language wording below is StanBlocksAds' own.
import type { BlockedHost, Group, SortedBlocks } from "./stats.js";

export type Entities = {
  /** category id -> category name */
  c: Record<string, string>;
  /** organization id -> [name, first sentence of its description, country code, privacy or website link, 1 if privacy] */
  o: Record<string, [string, string, string, string, number]>;
  /** tracker id -> [name, category id, organization id] */
  p: Record<string, [string, string, string]>;
  /** domain -> tracker id */
  d: Record<string, string>;
};

export type HostInfo = {
  tracker: string; category: string; categoryName: string;
  company?: string; about?: string; country?: string; link?: string; privacy?: boolean;
};

type RawTrackerDb = {
  categories: Record<string, { name: string }>;
  organizations: Record<string, { name: string; description?: string | null; country?: string | null;
    privacy_policy_url?: string | null; website_url?: string | null }>;
  patterns: Record<string, { name: string; category: string; organization?: string | null }>;
  domains: Record<string, string>;
};

function firstSentence(text: string | null | undefined, max = 170): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  const sentence = clean.match(/^.{20,}?[.!?](?=\s|$)/)?.[0] ?? clean;
  return sentence.length > max ? `${sentence.slice(0, max).replace(/\s+\S*$/, "")}…` : sentence;
}
const webLink = (url: string | null | undefined) => url && /^https?:\/\/[^\s"<>]+$/i.test(url) ? url : "";

export function compactTrackerDb(raw: RawTrackerDb): Entities {
  const used = new Set<string>();
  const p: Entities["p"] = {};
  for (const [id, tracker] of Object.entries(raw.patterns)) {
    p[id] = [tracker.name, tracker.category, tracker.organization ?? ""];
    if (tracker.organization) used.add(tracker.organization);
  }
  const o: Entities["o"] = {};
  for (const id of used) {
    const org = raw.organizations[id];
    if (!org) continue;
    const privacy = webLink(org.privacy_policy_url);
    o[id] = [org.name, firstSentence(org.description), org.country ?? "", privacy || webLink(org.website_url), privacy ? 1 : 0];
  }
  const d: Entities["d"] = {};
  for (const [domain, id] of Object.entries(raw.domains)) if (p[id]) d[domain.toLowerCase()] = id;
  return { c: Object.fromEntries(Object.entries(raw.categories).map(([id, c]) => [id, c.name])), o, p, d };
}

// The closest listed domain wins: ads.example.com before example.com.
export function describeHost(db: Entities, host: string): HostInfo | undefined {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const id = db.d[labels.slice(i).join(".")];
    const tracker = id ? db.p[id] : undefined;
    if (!tracker) continue;
    const [name, category, orgId] = tracker;
    const org = db.o[orgId];
    return {
      tracker: name, category, categoryName: db.c[category] ?? category,
      ...(org ? { company: org[0], about: org[1] || undefined, country: org[2] || undefined, link: org[3] || undefined,
        privacy: org[3] ? org[4] === 1 : undefined } : {}),
    };
  }
  return undefined;
}

export function groupByService(total: number, hosts: BlockedHost[], db?: Entities): SortedBlocks {
  const counts = { ads: 0, trackers: 0, threats: 0, other: 0, unsorted: 0 };
  const groups: SortedBlocks["groups"] = { ads: [], trackers: [], threats: [], other: [], unsorted: [] };
  let retained = 0;
  for (const host of hosts) {
    const info = db && describeHost(db, host.host);
    const group: Group = !info ? "unsorted" : info.category === "advertising" || info.category === "pornvertising" ? "ads"
      : info.category === "site_analytics" ? "trackers" : "other";
    counts[group] += host.count;
    groups[group].push(host);
    retained += host.count;
  }
  counts.unsorted += Math.max(0, total - retained);
  return { counts, groups, waiting: 0 };
}

export const categoryPhrases: Record<string, string> = {
  advertising: "Shows ads and records which ads you see, often across many sites.",
  site_analytics: "Measures how visitors use the site: pages, clicks and time spent.",
  social_media: "Social network buttons and embeds, which also report your visit.",
  consent: "Shows the cookie pop-up and stores your choice.",
  customer_interaction: "Chat, feedback or support tools.",
  audio_video_player: "Plays video or audio, sometimes with ads.",
  hosting: "Stores files or speeds up delivery for the site.",
  utilities: "Helper services such as maps, fonts, payments or sign-in.",
  extensions: "Used by browser extensions.",
  pornvertising: "Adult advertising.",
  misc: "Another company's service on this site.",
};
// Blocking these sometimes breaks a page, so the panel suggests allowing them first.
export const oftenNeeded = new Set(["consent", "customer_interaction", "audio_video_player", "hosting", "utilities"]);

const things: Record<string, [string, string, string]> = {
  // [ads, trackers, anything else]
  script: ["ad script", "tracking script", "script"],
  image: ["ad image", "tracking pixel", "image"],
  sub_frame: ["ad frame", "tracking frame", "embedded frame"],
  xmlhttprequest: ["ad data request", "data sent about your visit", "background data request"],
  ping: ["ad report", "visit report", "report"],
  media: ["video ad", "tracked video", "video or audio"],
  stylesheet: ["ad styles", "tracking styles", "style sheet"],
  font: ["ad font", "tracking font", "font"],
  websocket: ["ad connection", "live tracking connection", "live connection"],
  object: ["ad plugin", "tracking plugin", "plugin"],
  other: ["ad request", "tracking request", "other file"],
};

// "Tracking pixel and data sent about your visit" — what was blocked, in the words a visitor uses.
export function blockedWhat(group: Group, types: string[]): string {
  const column = group === "ads" ? 0 : group === "trackers" ? 1 : 2;
  const names = [...new Set(types.map((type) => (things[type] ?? things.other)[column]))];
  const text = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "request";
  return text.charAt(0).toUpperCase() + text.slice(1);
}
