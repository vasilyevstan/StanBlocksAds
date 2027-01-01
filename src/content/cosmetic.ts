import { getSettings, siteExcluded } from "../shared/settings.js";
import type { HiddenSection } from "../shared/stats.js";
import { sectionText } from "./section-text.js";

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

// Applied hides, kept with the style element that carries them, so the side panel can list them and
// show one again without reloading the page.
// `peek` shows a section for a moment, outlined, while it stays on the panel's list.
const hides = { sheets: [] as { style: HTMLStyleElement; selectors: string[] }[], cookies: new Set<string>(),
  mine: new Set<string>(), shown: new Set<string>(), peek: new Set<string>(), outline: undefined as HTMLStyleElement | undefined };
const css = (selectors: string[]) => selectors.filter((s) => !hides.shown.has(s) && !hides.peek.has(s)).map((s) =>
  `${s}{display:none!important;${hides.cookies.has(s) ? "--sba-cookie-hidden:1!important" : ""}}`).join("\n");
function addSheet(selectors: string[]) {
  if (!selectors.length) return;
  const style = document.createElement("style");
  style.textContent = css(selectors);
  (document.head ?? document.documentElement).append(style);
  hides.sheets.push({ style, selectors });
}

function hiddenSections(limit = 60): HiddenSection[] {
  const found: (HiddenSection & { first: Element })[] = [];
  for (const selector of new Set(hides.sheets.flatMap((sheet) => sheet.selectors))) {
    if (hides.shown.has(selector)) continue;
    let matches: NodeListOf<Element>;
    try { matches = document.querySelectorAll(selector); } catch { continue; }
    if (!matches.length) continue;
    found.push({ selector, count: matches.length, text: sectionText(matches[0]), tag: matches[0].localName,
      mine: hides.mine.has(selector), cookie: hides.cookies.has(selector), first: matches[0] });
  }
  // Top of the page first, as the visitor reads it.
  found.sort((a, b) => a.first === b.first ? 0 : a.first.compareDocumentPosition(b.first) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  return found.slice(0, limit).map(({ first: _first, ...section }) => section);
}

function restyle(selector: string) {
  const sheets = hides.sheets.filter((sheet) => sheet.selectors.includes(selector));
  for (const sheet of sheets) sheet.style.textContent = css(sheet.selectors);
  return sheets.length;
}
function showSection(selector: string, show: boolean) {
  if (show) hides.shown.add(selector);
  else hides.shown.delete(selector);
  if (!restyle(selector) && !show) addSheet([selector]);
}
function peekSection(selector: string, on: boolean) {
  if (on) hides.peek.add(selector);
  else hides.peek.delete(selector);
  restyle(selector);
  hides.outline ??= (document.head ?? document.documentElement).appendChild(document.createElement("style"));
  hides.outline.textContent = [...hides.peek].map((s) => `${s}{outline:3px dashed #2f7dff!important;outline-offset:2px!important}`).join("\n");
  if (on) document.querySelector(selector)?.scrollIntoView({ block: "center", behavior: "smooth" });
}

async function start() {
  const settings = await getSettings();
  if (!settings.features.cosmetic || siteExcluded(settings, new URL(location.href))) return;
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === "HIDDEN_SECTIONS") respond({ sections: hiddenSections() });
    else if (message?.type === "SHOW_SECTION" && typeof message.selector === "string") {
      // A hide the user just saved in the panel arrives as mine, so it's listed and can be shown again.
      if (message.mine === true) hides.mine.add(message.selector);
      peekSection(message.selector, false);
      showSection(message.selector, message.show !== false);
      respond({ ok: true });
    } else if (message?.type === "PEEK_SECTION" && typeof message.selector === "string") {
      peekSection(message.selector, message.on === true);
      respond({ ok: true });
    }
  });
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
  // Off when hiding rules for every site don't apply here ($generichide or $elemhide).
  let generic = true;
  function collect(node: Element) {
    if (!generic) return;
    if (node.id && !seen.has(`#${node.id}`)) pending.add(`#${node.id}`);
    for (const name of node.classList) if (!seen.has(`.${name}`)) pending.add(`.${name}`);
  }
  function scan(node: Element) {
    if (!generic) return;
    collect(node);
    node.querySelectorAll("[class],[id]").forEach(collect);
  }
  async function flush(initial: boolean) {
    scheduled = false;
    const tokens = [...pending];
    pending.clear();
    if (initial || tokens.length) {
      tokens.forEach((token) => seen.add(token));
      const result: { error?: string; selectors: string[]; cookies: string[]; mine?: string[]; generic?: boolean } =
        await chrome.runtime.sendMessage({ type: "PAGE_RULES", tokens, initial });
      if (result.error) throw new Error(result.error);
      if (result.generic === false && generic) {
        generic = false;
        pending.clear();
        if (!checkScroll) observer.disconnect();
      }
      result.cookies.forEach((s) => hides.cookies.add(s));
      result.mine?.forEach((s) => hides.mine.add(s));
      // A rule that matches the root or body would blank the whole page; skip it.
      addSheet(result.selectors.filter((s) => {
        try { return !document.documentElement.matches(s) && !document.body?.matches(s); } catch { return false; }
      }));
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
  if (checkScroll) setTimeout(() => {
    checkScroll = false;
    if (generic) observe();
    else observer.disconnect();
  }, 10_000);
  await flush(true);
}

function reportError(error: unknown) {
  console.error("Could not apply page filtering:", error);
}
void start().catch(reportError);
