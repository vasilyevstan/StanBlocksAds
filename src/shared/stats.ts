import type { NetworkRule } from "./filters.js";

const buckets = ["other", "ads", "trackers", "threats"] as const;
const stride = 100000;

// Keep a match's category stable even if the subscribed lists are reordered.
export function numberRules(groups: { id: string; network: NetworkRule[] }[]): NetworkRule[] {
  const offsets = [0, 0, 0, 0, 0];
  return groups.flatMap(({ id, network }) => {
    const category = buckets.findIndex((name) => name === id);
    return network.map((rule) => {
      const bucket = rule.action.type === "block" ? Math.max(0, category) : buckets.length;
      return { ...rule, id: (bucket + 1) * stride + offsets[bucket]++ };
    });
  });
}

export type Category = "ads" | "trackers" | "threats" | "other";
export type ListInfo = { id: string; networkBuilt: number; nonBlockIds: number[] };

function category({ ruleId, rulesetId }: { ruleId: number; rulesetId: string }, lists: ListInfo[]): Category | undefined {
  if (rulesetId === "_dynamic") return buckets[Math.floor(ruleId / stride) - 1];
  if (rulesetId === "_session") return "other";
  const list = lists.find((l) => l.id === rulesetId);
  if (!list || ruleId > list.networkBuilt || list.nonBlockIds.includes(ruleId)) return undefined;
  return rulesetId === "ads" || rulesetId === "trackers" ? rulesetId : "other";
}

export function countBlocks(matches: chrome.declarativeNetRequest.MatchedRuleInfo[], lists: ListInfo[]) {
  const counts = { ads: 0, trackers: 0, threats: 0, other: 0, total: 0 };
  for (const match of matches) {
    const kind = category(match.rule, lists);
    if (!kind) continue;
    counts[kind]++;
    counts.total++;
  }
  return counts;
}

// `times` holds when each request was blocked, so it can be paired with the rule that blocked it.
// Path counts and timed path indexes keep request details in the category that blocked them.
export type BlockedSource = { host: string; type: string; frameId: number; count: number; times?: number[]; paths?: string[];
  pathCounts?: number[]; timePaths?: number[]; morePaths?: boolean };
// `timed` counts the times kept across all sources; `pathCount` the paths kept per server; `since` is when this page's log began.
export type BlockLog = { total: number; sources: Record<string, BlockedSource>; timed?: number; pathCount?: Record<string, number>;
  keptPaths?: number; since?: number };
// Chrome reports blocks only from sites StanBlocksAds can access. A page's log is complete, so it can be shown
// as the live count, only when it began after StanBlocksAds last gained access to all sites.
export function completeLog(allSites: boolean, log: BlockLog, accessChangedAt: number): boolean {
  return allSites && log.since !== undefined && log.since > accessChangedAt;
}
// `morePaths` is set when other files were blocked than the paths kept.
export type BlockedRequest = { path: string; type: string; count: number };
export type BlockedHost = { host: string; count: number; types: string[]; frameIds: number[]; paths: string[];
  requests: BlockedRequest[]; morePaths?: boolean };

// Keep only what the panel shows: host, resource type, frame and up to `pathCap` file paths per
// server across its sources and 1,000 per page, never query strings, fragments or semicolon parameters.
// The log lives in memory and session
// storage for the current page only. Keeps the first `timeCap` block times of a page. A kept time is never dropped,
// so a sorted block stays sorted; later blocks are listed under "Not sorted yet".
export function recordBlock(log: BlockLog, url: string, type: string, frameId: number, at?: number, cap = 300, timeCap = 3000, pathCap = 50): void {
  let host: string;
  let path: string;
  try { ({ hostname: host, pathname: path } = new URL(url)); } catch { return; }
  if (!host) return;
  log.total++;
  const key = `${host} ${type} ${frameId}`;
  let source = log.sources[key];
  if (source) source.count++;
  else if (Object.keys(log.sources).length < cap) source = log.sources[key] = { host, type, frameId, count: 1 };
  if (!source) return;
  path = path.split(";", 1)[0];
  path = path.length > 120 ? `${path.slice(0, 119)}…` : path;
  let pathIndex = source.paths?.indexOf(path) ?? -1;
  if (pathIndex < 0) {
    const kept = log.pathCount?.[host] ?? 0;
    log.keptPaths ??= Object.values(log.sources).reduce((sum, source) => sum + (source.paths?.length ?? 0), 0);
    if (kept < pathCap && log.keptPaths < 1000) {
      (source.paths ??= []).push(path);
      pathIndex = source.paths.length - 1;
      (log.pathCount ??= {})[host] = kept + 1;
      log.keptPaths++;
    } else source.morePaths = true;
  }
  if (pathIndex >= 0) {
    const counts = source.pathCounts ??= [];
    counts[pathIndex] = (counts[pathIndex] ?? 0) + 1;
  }
  if (at === undefined || (log.timed ?? 0) >= timeCap) return;
  (source.timePaths ??= Array<number>(source.times?.length ?? 0).fill(-1)).push(pathIndex);
  (source.times ??= []).push(at);
  log.timed = (log.timed ?? 0) + 1;
}

function addHost(hosts: Map<string, BlockedHost>, source: BlockedSource, count: number, requests?: BlockedRequest[]): void {
  const { host, type, frameId } = source;
  const entry = hosts.get(host) ?? { host, count: 0, types: [], frameIds: [], paths: [], requests: [] };
  entry.count += count;
  if (!entry.types.includes(type)) entry.types.push(type);
  if (!entry.frameIds.includes(frameId)) entry.frameIds.push(frameId);
  for (const path of requests?.map((request) => request.path) ?? source.paths ?? []) {
    if (entry.paths.includes(path)) continue;
    if (entry.paths.length < 50) entry.paths.push(path);
    else entry.morePaths = true;
  }
  if (requests === undefined) {
    requests = (source.paths ?? []).flatMap((path, i) => {
      const count = source.pathCounts?.[i] ?? 0;
      return count ? [{ path, type, count }] : [];
    });
    if (source.morePaths) entry.morePaths = true;
  }
  for (const request of requests) {
    const kept = entry.requests.find((r) => r.path === request.path && r.type === request.type);
    if (kept) kept.count += request.count;
    else entry.requests.push({ ...request });
  }
  hosts.set(host, entry);
}
const byCount = (hosts: Map<string, BlockedHost>) =>
  [...hosts.values()].sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));

export function blockedHosts(log: BlockLog, withDetails = true): BlockedHost[] {
  const hosts = new Map<string, BlockedHost>();
  for (const source of Object.values(log.sources)) addHost(hosts, source, source.count, withDetails ? undefined : []);
  return byCount(hosts);
}

export type Group = Category | "unsorted";
/** A section hidden on the open page: `text` is a few of its words, for the panel only, never stored. */
export type HiddenSection = { selector: string; count: number; text: string; tag: string; mine: boolean; cookie: boolean };
// `waiting` counts the unsorted requests a later read of matched rules can still sort.
export type SortedBlocks = { counts: Record<Group, number>; groups: Record<Group, BlockedHost[]>; waiting: number };

// Chrome says which rule (and so which list) blocked a request, but not its address; the live log has
// the address but not the rule. Both record the time of the block, a fraction of a millisecond apart,
// so each blocked request is paired with the closest matched rule. Matches without a request (the
// previous page's unload beacons) are left out; requests without a match yet stay "unsorted".
export function sortBlocks(log: { total: number; sources: BlockedSource[] }, matches: chrome.declarativeNetRequest.MatchedRuleInfo[],
  lists: ListInfo[], tolerance = 25): SortedBlocks {
  const requests = log.sources.flatMap((source) => (source.times ?? []).map((at, i) => ({
    source, at, path: source.paths?.[source.timePaths?.[i] ?? -1],
  })))
    .sort((a, b) => a.at - b.at);
  const rules = matches.flatMap((match) => {
    const kind = category(match.rule, lists);
    return kind ? [{ kind, at: match.timeStamp }] : [];
  }).sort((a, b) => a.at - b.at);
  const pairs: [number, number, number][] = [];
  let first = 0;
  requests.forEach((request, i) => {
    while (first < rules.length && rules[first].at < request.at - tolerance) first++;
    for (let j = first; j < rules.length && rules[j].at <= request.at + tolerance; j++) {
      pairs.push([Math.abs(rules[j].at - request.at), i, j]);
    }
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const kinds: (Category | undefined)[] = [];
  const taken = new Set<number>();
  for (const [, i, j] of pairs) {
    if (kinds[i] || taken.has(j)) continue;
    kinds[i] = rules[j].kind;
    taken.add(j);
  }
  const names: Group[] = ["ads", "trackers", "threats", "other", "unsorted"];
  const hosts = Object.fromEntries(names.map((name) => [name, new Map<string, BlockedHost>()])) as Record<Group, Map<string, BlockedHost>>;
  const counts = Object.fromEntries(names.map((name) => [name, 0])) as Record<Group, number>;
  requests.forEach(({ source, path }, i) => {
    const group = kinds[i] ?? "unsorted";
    addHost(hosts[group], source, 1, path === undefined ? [] : [{ path, type: source.type, count: 1 }]);
    counts[group]++;
  });
  // Requests without a kept time retain path counts, but cannot be sorted by list.
  for (const source of log.sources) {
    const untimed = source.count - (source.times?.length ?? 0);
    if (untimed <= 0) continue;
    const timedCounts = new Map<number, number>();
    for (const i of source.timePaths ?? []) {
      if (i >= 0) timedCounts.set(i, (timedCounts.get(i) ?? 0) + 1);
    }
    const details = (source.paths ?? []).flatMap((path, i) => {
      const count = (source.pathCounts?.[i] ?? 0) - (timedCounts.get(i) ?? 0);
      return count > 0 ? [{ path, type: source.type, count }] : [];
    });
    addHost(hosts.unsorted, source, untimed, details);
  }
  counts.unsorted = Math.max(0, log.total - counts.ads - counts.trackers - counts.threats - counts.other);
  const groups = Object.fromEntries(names.map((name) => [name, byCount(hosts[name])])) as Record<Group, BlockedHost[]>;
  return { counts, groups, waiting: requests.length - taken.size };
}
