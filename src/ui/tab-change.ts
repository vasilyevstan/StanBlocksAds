// What the panel must do after a change to its tab. Chrome does not always put the new address in
// `change.url` (seen when leaving one news site for another), so the tab's current address decides.
export function tabChange(change: { url?: string; status?: string }, tabUrl: string | undefined, page: URL | undefined):
  { action: "reload" } | { action: "same-site"; page: URL } | { action: "none" } {
  const url = change.url ?? tabUrl;
  if (!url || url === page?.href) return { action: "none" };
  const next = /^https?:/.test(url) ? new URL(url) : undefined;
  if (!next || !page || next.hostname !== page.hostname) return { action: "reload" };
  return { action: "same-site", page: next };
}
