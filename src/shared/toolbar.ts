import { domainMatches, siteExcluded, type Settings } from "./settings.js";
import type { countBlocks } from "./stats.js";

export type Live = { total: number; top: { host: string; count: number }[] };
type Check = ReturnType<typeof countBlocks> | Live | "limited" | "unavailable";

export function toolbarTitle(page: URL, settings: Settings, check?: Check): string {
  const heading = page.hostname.length <= 32 ? `StanBlocksAds · ${page.hostname}` : "StanBlocksAds";
  if (siteExcluded(settings, page)) {
    return settings.pausedSites.some((site) => domainMatches(page.hostname, site))
      ? `${heading}\nPaused on this site. Click the shield to turn blocking back on.`
      : `${heading}\nYour rules skip this page. Review them in My rules.`;
  }

  const lines = [heading];
  if (!settings.controls.panelCount) {
    lines.push("Statistics are off. Click for page controls.");
  } else if (check === "limited") {
    lines.push("Chrome limits automatic checks. Click the shield to count this page.");
  } else if (check === "unavailable") {
    lines.push("Counts unavailable. Click the shield to check again.");
  } else if (!check) {
    lines.push("Click to see what the shield caught.");
  } else if ("top" in check) {
    if (!check.total) lines.push("Nothing blocked on this page yet.");
    else {
      lines.push(`${check.total} ${check.total === 1 ? "request" : "requests"} blocked on this page`);
      if (check.top.length) lines.push(`Most from ${check.top.slice(0, 2).map(({ host, count }) => `${host} (${count})`).join(", ")}`);
    }
  } else {
    const threatsOn = settings.subscriptions.some((s) => s.id === "threats");
    if (check.total === 0) {
      lines.push("No requests blocked at last check.", threatsOn ? "Threat list on" : "Threat list not turned on");
    } else {
      // "Off" read as protection being off; the optional threat list just isn't checking.
      const threats = threatsOn || check.threats ? check.threats : "not checked";
      lines.push(`${check.total} ${check.total === 1 ? "request" : "requests"} blocked at last check`,
        `Ads: ${check.ads} · Trackers: ${check.trackers}`,
        `Potential threats: ${threats} · Other: ${check.other}`);
    }
  }
  lines.push(settings.controls.contextMenu
    ? "Still see an ad? Right-click it and choose StanBlocksAds."
    : "Still see an ad? Click and choose “Pick an ad”.");
  return lines.join("\n");
}
