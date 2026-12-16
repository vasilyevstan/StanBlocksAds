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
