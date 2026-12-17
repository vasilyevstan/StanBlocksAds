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

export function countBlocks(matches: chrome.declarativeNetRequest.MatchedRuleInfo[],
  lists: { id: string; networkBuilt: number; nonBlockIds: number[] }[]) {
  const counts = { ads: 0, trackers: 0, threats: 0, other: 0, total: 0 };
  for (const { rule: { ruleId, rulesetId } } of matches) {
    if (rulesetId === "_dynamic") {
      const category = buckets[Math.floor(ruleId / stride) - 1];
      if (!category) continue;
      counts[category]++;
    } else if (rulesetId === "_session") {
      counts.other++;
    } else {
      const list = lists.find((l) => l.id === rulesetId);
      if (!list || ruleId > list.networkBuilt || list.nonBlockIds.includes(ruleId)) continue;
      counts[rulesetId === "ads" || rulesetId === "trackers" ? rulesetId : "other"]++;
    }
    counts.total++;
  }
  return counts;
}

export type BlockedSource = { host: string; type: string; frameId: number; count: number };
export type BlockLog = { total: number; sources: Record<string, BlockedSource> };
export type BlockedHost = { host: string; count: number; types: string[]; frameIds: number[] };

// Keep only what the panel shows: host, resource type and frame, never paths or query strings.
export function recordBlock(log: BlockLog, url: string, type: string, frameId: number, cap = 300): void {
  let host: string;
  try { host = new URL(url).hostname; } catch { return; }
  if (!host) return;
  log.total++;
  const key = `${host} ${type} ${frameId}`;
  const source = log.sources[key];
  if (source) source.count++;
  else if (Object.keys(log.sources).length < cap) log.sources[key] = { host, type, frameId, count: 1 };
}

export function blockedHosts(log: BlockLog): BlockedHost[] {
  const hosts = new Map<string, BlockedHost>();
  for (const { host, type, frameId, count } of Object.values(log.sources)) {
    const entry = hosts.get(host) ?? { host, count: 0, types: [], frameIds: [] };
    entry.count += count;
    if (!entry.types.includes(type)) entry.types.push(type);
    if (!entry.frameIds.includes(frameId)) entry.frameIds.push(frameId);
    hosts.set(host, entry);
  }
  return [...hosts.values()].sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}
