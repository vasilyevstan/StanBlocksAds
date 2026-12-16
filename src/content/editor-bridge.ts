import { validUserSelector } from "../ui/selectors.js";

function count(selector: string): number {
  if (!validUserSelector(selector)) return 0;
  return document.querySelectorAll(selector).length;
}

function selectionElement(selector: string): Element | null {
  if (!validUserSelector(selector)) return null;
  return document.querySelector(selector);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!["COUNT_SELECTOR", "ANCESTOR_SELECTOR", "NARROW_SELECTOR", "SIMILAR_SELECTOR"].includes(message.type)) return;
  const element = selectionElement(message.selector);
  if (!element) return sendResponse({ count: 0 });
  if (message.type === "COUNT_SELECTOR") return sendResponse({ count: count(message.selector) });
  if (message.type === "ANCESTOR_SELECTOR") {
    const parent = element.parentElement;
    return sendResponse({ selector: parent ? `${parent.tagName.toLowerCase()}${[...parent.classList].slice(0, 1).map((c) => `.${CSS.escape(c)}`).join("")}` : message.selector });
  }
  if (message.type === "NARROW_SELECTOR") {
    const child = element.firstElementChild;
    return sendResponse({ selector: child ? `${message.selector} > ${child.tagName.toLowerCase()}` : message.selector });
  }
  if (message.type === "SIMILAR_SELECTOR") {
    const className = [...element.classList].find((c) => !/\d{4,}/.test(c));
    const selector = className ? `.${CSS.escape(className)}` : element.tagName.toLowerCase();
    return sendResponse({ selector });
  }
});
