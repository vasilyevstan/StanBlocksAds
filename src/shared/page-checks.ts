import type { NetworkRule } from "./filters.js";

export type PageSignals = {
  hosts: string[];
  passwordOnHttp: boolean;
  insecurePasswordHosts: string[];
  passwordUsingGet: boolean;
  limited: boolean;
};

// Chrome serializes this function into the selected page, so it has no module dependencies.
export function collectPageSignals(): PageSignals {
  // Named controls can shadow a form's properties and methods.
  const formProperty = <K extends "action" | "method" | "elements">(form: HTMLFormElement, name: K): HTMLFormElement[K] =>
    Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name)!.get!.call(form);
  const hosts = new Set<string>();
  const insecure = new Set<string>();
  let passwordUsingGet = false;
  let limited = false;
  const flagInsecure = (url: URL | undefined) => {
    if (url?.protocol !== "http:") return;
    if (insecure.size < 200 || insecure.has(url.hostname)) insecure.add(url.hostname);
    else limited = true;
  };
  const add = (value: string): URL | undefined => {
    if (value.length > 4096) { limited = true; return; }
    try {
      const url = new URL(value, document.baseURI);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (hosts.size < 200 || hosts.has(host)) hosts.add(host);
      else limited = true;
      return url;
    } catch { return; }
  };
  add(location.href);
  const elements = document.querySelectorAll<HTMLAnchorElement | HTMLScriptElement | HTMLIFrameElement | HTMLLinkElement | HTMLImageElement | HTMLFormElement>(
    "a[href],script[src],iframe[src],link[href],img[src],form",
  );
  for (let i = 0; i < Math.min(elements.length, 1000); i++) {
    const element = elements[i];
    if (element instanceof HTMLFormElement) {
      const destination = add(formProperty(element, "action"));
      if (Element.prototype.querySelector.call(element, 'input[type="password"][name]:not(:disabled)')) {
        const controls = formProperty(element, "elements");
        flagInsecure(destination);
        if (formProperty(element, "method").toLowerCase() === "get") passwordUsingGet = true;
        for (let j = 0; j < Math.min(controls.length, 100); j++) {
          const control = controls[j];
          if (!(control instanceof HTMLButtonElement || control instanceof HTMLInputElement)) continue;
          if (control.matches(":disabled") || (control.type !== "submit" && control.type !== "image")) continue;
          if (control.hasAttribute("formaction")) {
            flagInsecure(add(control.formAction));
          }
          if (control.hasAttribute("formmethod") && control.formMethod.toLowerCase() === "get") passwordUsingGet = true;
        }
        if (controls.length > 100) limited = true;
      }
    } else {
      add(element.getAttribute("href") ?? element.getAttribute("src") ?? "");
    }
  }
  return {
    hosts: [...hosts],
    passwordOnHttp: location.protocol === "http:" && Boolean(document.querySelector('input[type="password"]')),
    insecurePasswordHosts: [...insecure],
    passwordUsingGet,
    limited: limited || elements.length > 1000,
  };
}

export function matchThreatHosts(hosts: string[], network: NetworkRule[]) {
  const domains = new Set<string>();
  const allowed = new Set<string>();
  const permitted = new Set(["urlFilter", "requestDomains", "resourceTypes", "excludedResourceTypes"]);
  for (const { action, condition } of network) {
    if ((action.type !== "block" && action.type !== "allow") || Object.keys(condition).some((key) => !permitted.has(key))) continue;
    const filtered = condition.urlFilter?.match(/^\|\|([a-z0-9.-]+)\^$/i)?.[1];
    if (condition.urlFilter && (!filtered || condition.requestDomains)) continue;
    for (const value of condition.requestDomains ?? (filtered ? [filtered] : [])) {
      const host = value.toLowerCase().replace(/\.$/, "");
      if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) && host.includes(".") && !host.includes("..")) {
        (action.type === "block" ? domains : allowed).add(host);
      }
    }
  }
  const checked = [...new Set(hosts.slice(0, 200).map((host) => host.toLowerCase().replace(/\.$/, "")))];
  const matches = checked.filter((host) => {
    for (let suffix = host; suffix.includes("."); suffix = suffix.slice(suffix.indexOf(".") + 1)) {
      if (allowed.has(suffix)) return false;
    }
    for (let suffix = host; suffix.includes("."); suffix = suffix.slice(suffix.indexOf(".") + 1)) {
      if (domains.has(suffix)) return true;
    }
    return false;
  });
  return { checked: checked.length, listed: domains.size, matches };
}
