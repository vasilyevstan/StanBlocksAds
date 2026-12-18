// A few words a person would recognise a section of the page by, never script or style text.
export function sectionText(element: Element): string {
  const named = element.getAttribute("aria-label") || element.getAttribute("title") || element.querySelector("img[alt]")?.getAttribute("alt");
  let text = named ?? "";
  if (!text) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest("script,style,noscript,template") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node && text.length < 90; node = walker.nextNode()) text += ` ${node.nodeValue}`;
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}
