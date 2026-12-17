export function validUserSelector(selector: string): boolean {
  if (!selector || selector.length > 1000 || /[{};@]|\/\*/.test(selector) || /:has\(|:has-text|:-abp-|:xpath|url\s*\(/i.test(selector)) return false;
  try {
    return !document.documentElement.matches(selector) && !document.body.matches(selector);
  } catch {
    return false;
  }
}
