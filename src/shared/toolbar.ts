import { domainMatches, siteExcluded, type Settings } from "./settings.js";
import type { countBlocks } from "./stats.js";

type Check = ReturnType<typeof countBlocks> | "limited" | "unavailable";

export function toolbarTitle(page: URL, settings: Settings, check?: Check): string {
  const heading = page.hostname.length <= 32 ? `StanBlocksAds · ${page.hostname}` : "StanBlocksAds";
  if (siteExcluded(settings, page)) {
    return settings.pausedSites.some((site) => domainMatches(page.hostname, site))
      ? `${heading}\nFiltering paused. Click and choose “Resume this site”.`
      : `${heading}\nYour rules skip this page. Review them in My rules.`;
  }

  const lines = [heading];
  if (!settings.controls.panelCount) {
    lines.push("Statistics are off. Click for page controls.");
  } else if (check === "limited") {
    lines.push("Chrome limits frequent checks. Try Refresh later.");
  } else if (check === "unavailable") {
    lines.push("Counts unavailable. Click the shield to check again.");
  } else if (!check) {
    lines.push("Click to see what the shield caught.");
  } else {
    const threatsOn = settings.subscriptions.some((s) => s.id === "threats");
    if (check.total === 0) {
      lines.push("No requests blocked at last check.", threatsOn ? "Threat list on" : "Threat list off");
    } else {
      const threats = threatsOn || check.threats ? check.threats : "Off";
      lines.push(`${check.total} ${check.total === 1 ? "request" : "requests"} blocked at last check`,
        `Ads: ${check.ads} · Trackers: ${check.trackers}`,
        `Potential threats: ${threats} · Other: ${check.other}`);
    }
  }
  lines.push(settings.controls.contextMenu
    ? "Still see an ad? Right-click the shield to pick it."
    : "Still see an ad? Click and choose “Pick on page”.");
  return lines.join("\n");
}
