import { readLists } from "../background/subscriptions.js";
import { collectPageSignals, matchThreatHosts, type PageSignals } from "../shared/page-checks.js";
import { getSettings } from "../shared/settings.js";

export function pageChecks(context: () => { tabId: number; url: string; generation: number } | undefined): () => void {
  const section = document.getElementById("page-checks")!;
  const button = document.getElementById("check-page") as HTMLButtonElement;
  const result = document.getElementById("page-check-result")!;
  const label = document.getElementById("page-check-state")!;
  let operation = 0;
  const paragraph = (text: string) => {
    const element = document.createElement("p");
    element.textContent = text;
    result.append(element);
  };
  function show(signals: PageSignals, lookup: ReturnType<typeof matchThreatHosts> | undefined, updated: number | undefined, unavailable: boolean) {
    result.replaceChildren();
    const warnings = Number(signals.passwordOnHttp) + signals.insecurePasswordHosts.length + Number(signals.passwordUsingGet) + (lookup?.matches.length ?? 0);
    const complete = !signals.limited && Boolean(lookup?.listed);
    label.textContent = warnings ? ` (${warnings} to review)` : complete ? " (checked)" : " (limited)";
    paragraph(`Checked at ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`);
    if (signals.passwordOnHttp) paragraph("This page uses HTTP and contains a password field.");
    if (signals.insecurePasswordHosts.length) paragraph(`Password forms target insecure HTTP: ${signals.insecurePasswordHosts.join(", ")}.`);
    if (signals.passwordUsingGet) paragraph("A password form is configured to use GET, which can put its values in the address.");
    if (!signals.passwordOnHttp && !signals.insecurePasswordHosts.length && !signals.passwordUsingGet) {
      paragraph("No insecure password-form settings found in the inspected HTML.");
    }
    if (lookup?.listed) {
      paragraph(`${lookup.matches.length} of ${lookup.checked} inspected domains match the enabled threat list.`);
      if (lookup.matches.length) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Matched domains";
        const list = document.createElement("ul");
        for (const host of lookup.matches) {
          const item = document.createElement("li");
          item.textContent = host;
          list.append(item);
        }
        details.append(summary, list);
        result.append(details);
      }
      if (updated && Number.isFinite(updated)) paragraph(`HaGeZi threat list updated ${new Date(updated).toLocaleDateString()}.`);
    } else {
      paragraph(unavailable ? "Known-threat domains were not checked: update the threat list." : "Known-threat domains were not checked: the threat list is off.");
      const link = document.createElement("a");
      link.href = chrome.runtime.getURL("options.html#lists");
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = "Open Extra filters";
      result.append(link);
    }
    if (signals.limited) paragraph("Limited to 1,000 page references and 200 domains; some references were not checked.");
    result.classList.toggle("warning", warnings > 0);
  }
  button.addEventListener("click", async () => {
    const target = context();
    if (!target) return;
    const own = ++operation;
    const current = () => own === operation && context()?.tabId === target.tabId &&
      context()?.generation === target.generation && context()?.url === target.url;
    button.disabled = true;
    result.classList.remove("warning");
    result.textContent = "Checking page references and password forms...";
    try {
      const url = new URL(target.url);
      if (!await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] })) {
        if (current()) result.textContent = "Page access was not granted. No page check was completed.";
        return;
      }
      if (!current()) return;
      const [capture] = await chrome.scripting.executeScript({ target: { tabId: target.tabId, frameIds: [0] }, func: collectPageSignals });
      if (!capture.result || (await chrome.tabs.get(target.tabId)).url !== target.url) {
        if (current()) result.textContent = "The page changed. Run the check again.";
        return;
      }
      const settings = await getSettings();
      const subscription = settings.subscriptions.find((item) => item.id === "threats");
      let lookup: ReturnType<typeof matchThreatHosts> | undefined;
      let unavailable = false;
      if (subscription) {
        try {
          const lists = await readLists(settings, (list) => list.id === "threats");
          lookup = matchThreatHosts(capture.result.hosts, lists.flatMap((list) => list.network));
          unavailable = !lookup.listed;
        } catch { unavailable = true; }
      }
      if (current()) show(capture.result, lookup, subscription?.updated, unavailable);
    } catch {
      if (current()) result.textContent = "Chrome could not inspect this page. Reload it and try again.";
    } finally {
      if (current()) button.disabled = false;
    }
  });
  return () => {
    operation++;
    section.hidden = !context();
    button.disabled = false;
    result.replaceChildren();
    result.classList.remove("warning");
    label.textContent = "";
  };
}
