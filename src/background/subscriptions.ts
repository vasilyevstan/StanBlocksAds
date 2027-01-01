import { convertFilters, packNetworkRules, safeNetworkRules, type CosmeticRule, type NetworkRule } from "../shared/filters.js";
import { listURL, sources, subscriptionURL } from "../shared/sources.js";
import type { Settings, Subscription } from "../shared/settings.js";

export type ListData = { network: NetworkRule[]; cosmetic: CosmeticRule[] };
const cacheName = "filter-data";
const limit = 24 * 1024 * 1024;

export function core(id: string): id is keyof Settings["lists"] {
  return id === "ads" || id === "trackers" || id === "cookies";
}

export function compileList(text: string, id: string) {
  if (/^\s*</.test(text) || text.includes("\0") || !/^\s*(?:\[Adblock|!|@@|\|\||https?:\/\/|[\w.-]*##)/i.test(text)) {
    throw new Error("Expected a plain-text filter list.");
  }
  const converted = convertFilters(text);
  const allowOnly = id === "acceptable" || id === "privacy";
  const safe = safeNetworkRules(converted).filter((r) => !allowOnly || r.action.type === "allow");
  const cosmetic = converted.cosmetic.filter((r) => !allowOnly || r.exception);
  const network = packNetworkRules(safe);
  if ((!network.length && !cosmetic.length) || (core(id) && (!text.startsWith("[Adblock") || text.length < 1000 ||
      (id !== "cookies" && !network.length)))) throw new Error("The source has no usable list or is incomplete.");
  const skipped = converted.lineErrors.length + converted.network.length - safe.length + converted.cosmetic.length - cosmetic.length;
  return { data: { network, cosmetic }, skipped };
}

async function download(id: string, url: string): Promise<Subscription> {
  const source = subscriptionURL(url);
  // Only hosts the user allowed are contacted; a daily refresh can't ask, e.g. after a list moved to a new host.
  const { hostname } = new URL(source);
  if (!await chrome.permissions.contains({ origins: [`https://${hostname}/*`] })) {
    throw new Error(`Allow access to ${hostname}: choose Update now.`);
  }
  const response = await fetch(source, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status}).`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("List exceeds 24 MiB.");
    }
    text += decoder.decode(value, { stream: true });
  }
  const { data, skipped } = compileList(text + decoder.decode(), id);
  const key = `https://filters.invalid/${crypto.randomUUID()}`;
  const cache = await caches.open(cacheName);
  await cache.put(key, Response.json(data));
  return { id, url, key, updated: Date.now(), network: data.network.length, cosmetic: data.cosmetic.length, skipped };
}

export async function readLists(settings: Settings, keep: (list: Subscription) => boolean = () => true): Promise<(ListData & { id: string })[]> {
  const wanted = settings.subscriptions.filter((list) => (!core(list.id) || settings.lists[list.id]) && keep(list));
  if (!wanted.length) return [];
  const cache = await caches.open(cacheName);
  return Promise.all(wanted.map(async ({ key, id }) => {
    const response = await cache.match(key);
    if (!response) throw new Error("Missing local list. Update now or turn off this list.");
    const data: ListData = await response.json();
    if (core(id)) for (const rule of data.cosmetic) rule.list = id;
    return { ...data, id };
  }));
}

export type ListFailure = { id: string; message: string };

// Refresh downloads 3 lists at a time; a list that fails keeps its last downloaded copy (if still stored)
// while the others update. Only when every list fails does the refresh fail.
export async function updateSubscriptions(settings: Settings, operation: "refresh" | "add" | "remove", id: string, input?: string,
  failures: ListFailure[] = []) {
  let lists = settings.subscriptions;
  if (operation === "remove") {
    lists = lists.filter((s) => s.id !== id);
  } else if (operation === "add") {
    const url = subscriptionURL(input ?? sources[id][1]);
    if (lists.some((s) => s.url === url)) throw new Error("This list is already on.");
    const item = await download(input ? crypto.randomUUID() : id, url);
    if (id === "acceptable" || id === "privacy") lists = lists.filter((s) => s.id !== "acceptable" && s.id !== "privacy");
    lists = [...lists, item];
  } else {
    const targets = new Map(lists.map((s) => [s.id, listURL(s)]));
    for (const [key, on] of Object.entries(settings.lists)) if (on) targets.set(key, sources[key][1]);
    if (!targets.size) throw new Error("Enable a list first.");
    const previous = new Map(lists.map((s) => [s.id, s]));
    const queue = [...targets];
    const results: (Subscription | undefined)[] = [];
    const failed: (ListFailure & { gone: string })[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (next < queue.length) {
        const at = next++;
        const [key, url] = queue[at];
        try { results[at] = await download(key, url); }
        catch (error) {
          const old = previous.get(key);
          let stored = false;
          try { stored = Boolean(old && await (await caches.open(cacheName)).match(old.key)); }
          catch { /* No stored copy to keep. */ }
          if (stored) results[at] = old;
          const gone = !old || stored ? "" : core(key) ? "Its saved copy is missing; the built-in copy is used."
            : "Its saved copy is missing, so it was turned off; turn it on again in Extra filters.";
          failed.push({ id: key, gone,
            message: `${sources[key]?.[0] ?? `Custom list (${url})`}: ${error instanceof Error ? error.message : String(error)}` });
        }
      }
    }));
    // When every list fails nothing is saved, so no list loses its saved copy.
    const all = failed.length === targets.size;
    failures.push(...failed.map(({ id, message, gone }) =>
      ({ id, message: gone && !all ? `${message.replace(/[^.!?]$/, "$&.")} ${gone}` : message })));
    if (all) throw new Error(failed.map((failure) => failure.message).join(" "));
    lists = results.filter((list): list is Subscription => Boolean(list));
  }
  return { ...settings, subscriptions: lists };
}

export async function pruneLists(keep: Subscription[]) {
  const cache = await caches.open(cacheName);
  const retained = new Set(keep.map((s) => s.key));
  for (const request of await cache.keys()) if (!retained.has(request.url)) await cache.delete(request);
}
