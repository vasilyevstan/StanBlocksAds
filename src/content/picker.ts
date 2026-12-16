import "./editor-bridge.js";

let active = false;
let draftStyle: HTMLStyleElement | undefined;
let hovered: Element | undefined;

function selectorFor(element: Element): string {
  if (element.id && !/\d{4,}/.test(element.id)) return `#${CSS.escape(element.id)}`;
  const classes = [...element.classList].filter((c) => !/\d{4,}/.test(c)).slice(0, 2);
  const piece = `${element.tagName.toLowerCase()}${classes.map((c) => `.${CSS.escape(c)}`).join("")}`;
  const parent = element.parentElement;
  if (!parent || parent === document.body) return piece;
  const siblings = [...parent.children].filter((s) => s.matches(piece));
  const sameTypeIndex = [...parent.children].filter((s) => s.tagName === element.tagName).indexOf(element) + 1;
  return `${selectorFor(parent)} > ${piece}${siblings.length > 1 ? `:nth-of-type(${sameTypeIndex})` : ""}`;
}

function onMove(event: MouseEvent): void {
  const target = event.target;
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
  const target = event.target;
  if (!(target instanceof Element) || target.closest("#stanblocksads-overlay")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const selector = selectorFor(target);
  chrome.runtime.sendMessage({
    type: "PICKED_ELEMENT",
    tabId: -1,
    selector,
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
  if (hovered) hovered.removeAttribute("data-sba-picker-outline");
  hovered = undefined;
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") stopPicker();
  if (event.key === "Tab" && document.activeElement instanceof Element) hovered = document.activeElement;
  if (event.key === "Enter" && hovered) {
    const selector = selectorFor(hovered);
    chrome.runtime.sendMessage({ type: "PICKED_ELEMENT", tabId: -1, selector,
      count: document.querySelectorAll(selector).length });
    stopPicker();
  }
}

function setDraft(selector: string | null, enabled: boolean): number {
  draftStyle?.remove();
  draftStyle = undefined;
  if (!selector) return 0;
  const style = document.createElement("style");
  style.textContent = enabled
    ? `${selector} { display: none !important; }`
    : `${selector} { outline: 2px solid #176a78 !important; outline-offset: 2px !important; }`;
  draftStyle = style;
  (document.head ?? document.documentElement).append(style);
  return document.querySelectorAll(selector).length;
}

function startPicker(): void {
  if (active) return;
  active = true;
  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocus, true);
}

const singleton = globalThis as typeof globalThis & { __sbaPickerInstalled?: boolean };
if (!singleton.__sbaPickerInstalled) {
  singleton.__sbaPickerInstalled = true;
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "START_PICKER") startPicker();
    if (message.type === "STOP_PICKER") stopPicker();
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
  overlayStyle.textContent = `[data-sba-picker-outline="1"]{outline:2px solid #e0472f!important;outline-offset:2px!important;cursor:crosshair!important}`;
  (document.head ?? document.documentElement).append(overlayStyle);
}
