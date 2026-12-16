import type { Settings } from "./settings.js";

export const youtubeHosts = ["www.youtube.com", "m.youtube.com", "youtube.com"];

export function youtubeEnabled(settings: Settings, hostname: string): boolean {
  return settings.features.youtube && youtubeHosts.includes(hostname) &&
    !settings.pausedSites.some((site) => hostname === site || hostname.endsWith(`.${site}`));
}
