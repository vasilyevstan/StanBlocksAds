import { getSettings, siteExcluded } from "../shared/settings.js";

function restoreScroll(): boolean {
  const root = [document.documentElement, document.body];
  const locked = root.filter((node) => node && getComputedStyle(node).overflowY === "hidden");
  if (!locked.length) return false;
  const banners = document.querySelectorAll('[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],[data-testid*="consent" i]');
  if (![...banners].some((node) => {
    const style = getComputedStyle(node);
    return style.display === "none" && style.getPropertyValue("--sba-cookie-hidden").trim() === "1";
  })) return false;
  if ([...document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"]')]
    .some((node) => node.getClientRects().length)) return false;
  for (const node of locked) node.style.setProperty("overflow-y", "auto", "important");
  return true;
}

async function start() {
  const settings = await getSettings();
  if (!settings.features.cosmetic || siteExcluded(settings, new URL(location.href))) return;
  if (settings.controls.contextMenu) {
    const world = globalThis as typeof globalThis & { __sbaTarget?: WeakRef<Element> };
    document.addEventListener("contextmenu", (event) => {
      if (event.isTrusted && event.target instanceof Element) world.__sbaTarget = new WeakRef(event.target);
    }, true);
  }
  const seen = new Set<string>();
  const pending = new Set<string>();
  let checkScroll = settings.lists.cookies;
  let scheduled = false;
  function collect(node: Element) {
    if (node.id && !seen.has(`#${node.id}`)) pending.add(`#${node.id}`);
    for (const name of node.classList) if (!seen.has(`.${name}`)) pending.add(`.${name}`);
  }
  function scan(node: Element) {
    collect(node);
    node.querySelectorAll("[class],[id]").forEach(collect);
  }
  async function flush(initial: boolean) {
    scheduled = false;
    const tokens = [...pending];
    pending.clear();
    if (initial || tokens.length) {
      tokens.forEach((token) => seen.add(token));
      const result: { error?: string; selectors: string[]; cookies: string[] } =
        await chrome.runtime.sendMessage({ type: "PAGE_RULES", tokens, initial });
      if (result.error) throw new Error(result.error);
      // A rule that matches the root or body would blank the whole page; skip it.
      const selectors = result.selectors.filter((s) => {
        try { return !document.documentElement.matches(s) && !document.body?.matches(s); } catch { return false; }
      });
      if (selectors.length) {
        const style = document.createElement("style");
        const cookies = new Set(result.cookies);
        style.textContent = selectors.map((s) =>
          `${s}{display:none!important;${cookies.has(s) ? "--sba-cookie-hidden:1!important" : ""}}`).join("\n");
        (document.head ?? document.documentElement).append(style);
      }
    }
    if (checkScroll && restoreScroll()) checkScroll = false;
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof Element) collect(record.target);
      for (const node of record.addedNodes) if (node instanceof Element) scan(node);
    }
    if (!scheduled && (pending.size || checkScroll)) {
      scheduled = true;
      requestAnimationFrame(() => void flush(false).catch(reportError));
    }
  });
  const observe = () => observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: checkScroll ? ["class", "id", "style"] : ["class", "id"],
  });
  scan(document.documentElement);
  observe();
  if (checkScroll) setTimeout(() => { checkScroll = false; observe(); }, 10_000);
  await flush(true);
}

function reportError(error: unknown) {
  console.error("Could not apply page filtering:", error);
}
void start().catch(reportError);
