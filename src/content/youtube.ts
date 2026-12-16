import { getSettings } from "../shared/settings.js";

const styleId = "stanblocksads-youtube";
let observer: MutationObserver | undefined;

function stop(): void {
  observer?.disconnect();
  observer = undefined;
  document.getElementById(styleId)?.remove();
}

function start(): void {
  if (!["www.youtube.com", "m.youtube.com", "youtube.com"].includes(location.hostname)) return;
  if (document.getElementById(styleId)) return;
  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = [
    "ytd-ad-slot-renderer",
    "ytd-promoted-sparkles-web-renderer",
    "ytd-promoted-video-renderer",
    ".ytp-ad-overlay-container",
    ".ytp-ad-player-overlay",
  ].join(",") + "{display:none!important}";
  (document.head ?? document.documentElement).append(style);
  observer = new MutationObserver(() => {
    if (!document.querySelector(".ad-showing")) return;
    const skip = document.querySelector<HTMLButtonElement>(
      ".ytp-ad-skip-button, .ytp-ad-skip-button-modern",
    );
    if (skip && !skip.disabled && skip.getClientRects().length) skip.click();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

void getSettings().then((settings) => settings.features.youtube ? start() : stop());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  void getSettings().then((settings) => settings.features.youtube ? start() : stop())
    .catch((error: unknown) => console.error("Could not update YouTube filtering:", error));
});
