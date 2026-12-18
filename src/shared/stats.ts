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
export type BlockedSource = { host: string; type: string; frameId: number; count: number; times?: number[] };
// `timed` counts the times kept across all sources.
export type BlockLog = { total: number; sources: Record<string, BlockedSource>; timed?: number };
export type BlockedHost = { host: string; count: number; types: string[]; frameIds: number[] };

// Keep only what the panel shows: host, resource type and frame, never paths or query strings.
// Keeps the newest `timeCap` block times, so a long-lived page keeps sorting its new blocks.
export function recordBlock(log: BlockLog, url: string, type: string, frameId: number, at?: number, cap = 300, timeCap = 2000): void {
  let host: string;
  try { host = new URL(url).hostname; } catch { return; }
  if (!host) return;
  log.total++;
  const key = `${host} ${type} ${frameId}`;
  let source = log.sources[key];
  if (source) source.count++;
  else if (Object.keys(log.sources).length < cap) source = log.sources[key] = { host, type, frameId, count: 1 };
  if (!source || at === undefined) return;
  (source.times ??= []).push(at);
  log.timed = (log.timed ?? 0) + 1;
  if (log.timed <= timeCap) return;
  let oldest: number[] | undefined;
  for (const { times } of Object.values(log.sources)) {
    if (times?.length && (!oldest || times[0] < oldest[0])) oldest = times;
  }
  oldest?.shift();
  log.timed--;
}

function addHost(hosts: Map<string, BlockedHost>, { host, type, frameId }: BlockedSource, count: number): void {
  const entry = hosts.get(host) ?? { host, count: 0, types: [], frameIds: [] };
  entry.count += count;
  if (!entry.types.includes(type)) entry.types.push(type);
  if (!entry.frameIds.includes(frameId)) entry.frameIds.push(frameId);
  hosts.set(host, entry);
}
const byCount = (hosts: Map<string, BlockedHost>) =>
  [...hosts.values()].sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));

export function blockedHosts(log: BlockLog): BlockedHost[] {
  const hosts = new Map<string, BlockedHost>();
  for (const source of Object.values(log.sources)) addHost(hosts, source, source.count);
  return byCount(hosts);
}

export type Group = Category | "unsorted";
// `waiting` counts the unsorted requests a later read of matched rules can still sort.
export type SortedBlocks = { counts: Record<Group, number>; groups: Record<Group, BlockedHost[]>; waiting: number };

// Chrome says which rule (and so which list) blocked a request, but not its address; the live log has
// the address but not the rule. Both record the time of the block, a fraction of a millisecond apart,
// so each blocked request is paired with the closest matched rule. Matches without a request (the
// previous page's unload beacons) are left out; requests without a match yet stay "unsorted".
export function sortBlocks(log: { total: number; sources: BlockedSource[] }, matches: chrome.declarativeNetRequest.MatchedRuleInfo[],
  lists: ListInfo[], tolerance = 25): SortedBlocks {
  const requests = log.sources.flatMap((source) => (source.times ?? []).map((at) => ({ source, at })))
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
  requests.forEach(({ source }, i) => {
    const group = kinds[i] ?? "unsorted";
    addHost(hosts[group], source, 1);
    counts[group]++;
  });
  // Requests whose times were not kept are known only by server.
  for (const source of log.sources) {
    const untimed = source.count - (source.times?.length ?? 0);
    if (untimed > 0) addHost(hosts.unsorted, source, untimed);
  }
  counts.unsorted = Math.max(0, log.total - counts.ads - counts.trackers - counts.threats - counts.other);
  const groups = Object.fromEntries(names.map((name) => [name, byCount(hosts[name])])) as Record<Group, BlockedHost[]>;
  return { counts, groups, waiting: requests.length - taken.size };
}
