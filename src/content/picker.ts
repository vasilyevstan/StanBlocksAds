import { resetTrail, selectorFor } from "./editor-bridge.js";
import { validUserSelector } from "../ui/selectors.js";

let active = false;
let draftStyle: HTMLStyleElement | undefined;
let savedStyle: HTMLStyleElement | undefined;
// Saved hides by selector: page cleanup takes them over, so drop ours when one is shown again.
const savedStyles = new Map<string, HTMLStyleElement>();
let hovered: Element | undefined;
let frameStyle: HTMLStyleElement | undefined;
const probe = "data-sba-frame-probe";

// While picking, frames ignore the pointer so events reach this page; find the frame under it.
function frameAt(x: number, y: number): HTMLIFrameElement | undefined {
  const frames = [...document.querySelectorAll("iframe")].filter((frame) => {
    const box = frame.getBoundingClientRect();
    return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  });
  if (!frames.length) return undefined;
  for (const frame of frames) frame.setAttribute(probe, "");
  const hit = document.elementFromPoint(x, y);
  for (const frame of frames) frame.removeAttribute(probe);
  return hit instanceof HTMLIFrameElement && frames.includes(hit) ? hit : undefined;
}

function pointed(event: MouseEvent): EventTarget | null {
  return frameAt(event.clientX, event.clientY) ?? event.target;
}

function onMove(event: MouseEvent): void {
  const target = pointed(event);
  if (!(target instanceof Element) || target.closest("#stanblocksads-overlay")) return;
  if (hovered) hovered.removeAttribute("data-sba-picker-outline");
  hovered = target;
  target.setAttribute("data-sba-picker-outline", "1");
}

function onFocus(event: FocusEvent): void {
  if (!(event.target instanceof Element)) return;
  if (hovered) hovered.removeAttribute("data-sba-picker-outline");
  hovered = event.target;
  hovered.setAttribute("data-sba-picker-outline", "1");
}

function onClick(event: MouseEvent): void {
  const target = pointed(event);
  if (!(target instanceof Element) || target.closest("#stanblocksads-overlay")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  select(target);
}

function select(target: Element) {
  resetTrail();
  const selector = selectorFor(target);
  const source = target instanceof HTMLImageElement ? target.currentSrc :
    target instanceof HTMLIFrameElement ? target.src : "";
  const url = /^https?:\/\//.test(source) ? new URL(source) : undefined;
  chrome.runtime.sendMessage({
    type: "PICKED_ELEMENT",
    tabId: -1,
    selector,
    resource: url ? { hostname: url.hostname, path: url.port ? "" : url.pathname,
      resourceType: target instanceof HTMLImageElement ? "image" : "subdocument" } : undefined,
    count: document.querySelectorAll(selector).length,
  });
  stopPicker();
}

function stopPicker(): void {
  active = false;
  document.removeEventListener("mousemove", onMove, true);
  document.removeEventListener("click", onClick, true);
  document.removeEventListener("keydown", onKey, true);
  document.removeEventListener("focusin", onFocus, true);
  frameStyle?.remove();
  frameStyle = undefined;
  if (hovered) hovered.removeAttribute("data-sba-picker-outline");
  hovered = undefined;
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    stopPicker();
    void chrome.runtime.sendMessage({ type: "PICKER_CANCELLED", tabId: -1 }).catch(() => undefined);
  }
  if (event.key === "Enter" && hovered) {
    event.preventDefault();
    event.stopImmediatePropagation();
    select(hovered);
  }
}

function setDraft(selector: string | null, enabled: boolean): number {
  draftStyle?.remove();
  draftStyle = undefined;
  if (!selector || !validUserSelector(selector)) return 0;
  const style = document.createElement("style");
  style.textContent = enabled
    ? `${selector} { display: none !important; }`
    : `${selector} { outline: 2px solid #418aff !important; outline-offset: 2px !important; }`;
  draftStyle = style;
  (document.head ?? document.documentElement).append(style);
  return document.querySelectorAll(selector).length;
}

function startPicker(): void {
  if (active) return;
  active = true;
  frameStyle = document.createElement("style");
  frameStyle.textContent = `iframe:not([${probe}]){pointer-events:none!important}`;
  (document.head ?? document.documentElement).append(frameStyle);
  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocus, true);
  // The panel shows "Stop picking" only while the page waits for a click.
  void chrome.runtime.sendMessage({ type: "PICKER_STARTED", tabId: -1 }).catch(() => undefined);
}

const singleton = globalThis as typeof globalThis & { __sbaPickerInstalled?: boolean; __sbaTarget?: WeakRef<Element> };
if (!singleton.__sbaPickerInstalled) {
  singleton.__sbaPickerInstalled = true;
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type === "PICK_CONTEXT") {
      const recorded = singleton.__sbaTarget?.deref();
      delete singleton.__sbaTarget;
      // A right-click inside a frame only reaches that frame; select its element when the URL identifies it.
      const frames = message.frameUrl ? [...document.querySelectorAll("iframe")].filter((frame) => frame.src === message.frameUrl) : [];
      const target = message.frame ? (frames.length === 1 ? frames[0] : undefined) : recorded;
      if (target?.isConnected && target !== document.body && target !== document.documentElement &&
          validUserSelector(selectorFor(target))) {
        select(target);
        respond({ selected: true });
      } else {
        startPicker();
        respond({ selected: false });
      }
    }
    if (message.type === "START_PICKER") startPicker();
    if (message.type === "STOP_PICKER") {
      stopPicker();
      setDraft(null, false);
    }
    if (message.type === "COMMIT_COSMETIC") {
      setDraft(message.selector, true);
      savedStyle = draftStyle;
      if (draftStyle) savedStyles.set(message.selector, draftStyle);
      draftStyle = undefined;
    }
    if (message.type === "UNDO_COSMETIC") savedStyle?.remove();
    if (message.type === "SHOW_SECTION" && message.show !== false) {
      savedStyles.get(message.selector)?.remove();
      savedStyles.delete(message.selector);
    }
    if (message.type === "PREVIEW_COSMETIC") {
      try {
        const count = setDraft(message.selector ?? null, Boolean(message.enabled));
        chrome.runtime.sendMessage({ type: "PREVIEW_COUNT", tabId: message.tabId, count });
      } catch {
        void chrome.runtime.sendMessage({ type: "PREVIEW_COUNT", tabId: message.tabId, count: 0 });
      }
    }
  });
  const overlayStyle = document.createElement("style");
  overlayStyle.textContent = `[data-sba-picker-outline="1"]{outline:2px solid #418aff!important;outline-offset:2px!important;cursor:crosshair!important}`;
  (document.head ?? document.documentElement).append(overlayStyle);
}
