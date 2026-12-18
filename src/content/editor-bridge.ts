import { validUserSelector } from "../ui/selectors.js";
import { sectionText } from "./section-text.js";

export function selectorFor(element: Element): string {
  // Ad and paywall scripts give their frames a new random id on every load.
  if (element.id && !(element instanceof HTMLIFrameElement) && !/\d{4,}/.test(element.id)) return `#${CSS.escape(element.id)}`;
  const classes = [...element.classList].filter((c) => !/\d{4,}/.test(c)).slice(0, 2);
  const piece = `${element.tagName.toLowerCase()}${classes.map((c) => `.${CSS.escape(c)}`).join("")}`;
  const parent = element.parentElement;
  if (!parent) return piece;
  const siblings = [...parent.children].filter((s) => s.matches(piece));
  const sameTypeIndex = [...parent.children].filter((s) => s.tagName === element.tagName).indexOf(element) + 1;
  return `${parent === document.body ? "" : `${selectorFor(parent)} > `}${piece}${siblings.length > 1 ? `:nth-of-type(${sameTypeIndex})` : ""}`;
}

// Selections visited on the way out with "Select container", so narrowing returns to them.
let trail: string[] = [];
export function resetTrail(): void {
  trail = [];
}

function count(selector: string): number {
  if (!validUserSelector(selector)) return 0;
  return document.querySelectorAll(selector).length;
}

function selectionElement(selector: string): Element | null {
  if (!validUserSelector(selector)) return null;
  return document.querySelector(selector);
}

// The picker is injected again for each pick; answer editor messages from one listener only.
const bridge = globalThis as { sbaEditorBridge?: boolean };
if (!bridge.sbaEditorBridge) chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!["COUNT_SELECTOR", "ANCESTOR_SELECTOR", "NARROW_SELECTOR", "SIMILAR_SELECTOR"].includes(message.type)) return;
  const element = selectionElement(message.selector);
  if (!element) return sendResponse({ count: 0 });
  if (message.type === "COUNT_SELECTOR") return sendResponse({ count: count(message.selector), text: sectionText(element) });
  if (message.type === "ANCESTOR_SELECTOR") {
    const parent = element.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) return sendResponse({ selector: message.selector });
    trail.push(message.selector);
    return sendResponse({ selector: selectorFor(parent) });
  }
  if (message.type === "NARROW_SELECTOR") {
    const back = trail.at(-1);
    const previous = back ? selectionElement(back) : null;
    if (back && previous && element.contains(previous) && previous !== element) {
      trail.pop();
      return sendResponse({ selector: back });
    }
    trail = [];
    const child = element.firstElementChild;
    return sendResponse({ selector: child ? selectorFor(child) : message.selector });
  }
  if (message.type === "SIMILAR_SELECTOR") {
    const className = [...element.classList].find((c) => !/\d{4,}/.test(c));
    const selector = className ? `.${CSS.escape(className)}` : element.tagName.toLowerCase();
    return sendResponse({ selector });
  }
});
bridge.sbaEditorBridge = true;
