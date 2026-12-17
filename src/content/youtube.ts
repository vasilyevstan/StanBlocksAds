import { getSettings, siteExcluded } from "../shared/settings.js";
import { youtubeEnabled } from "../shared/youtube.js";

let style: HTMLStyleElement | undefined;
let observer: MutationObserver | undefined;

function stop(): void {
  observer?.disconnect();
  observer = undefined;
  style?.remove();
  style = undefined;
}

function start(): void {
  if (style) return;
  style = document.createElement("style");
  style.textContent = [
    "ytd-ad-slot-renderer",
    "ytd-promoted-sparkles-web-renderer",
    "ytd-promoted-video-renderer",
    ".ytp-ad-overlay-container",
  ].join(",") + "{display:none!important}";
  (document.head ?? document.documentElement).append(style);
  let clicked: HTMLButtonElement | undefined;
  const skipAd = () => {
    const skip = document.querySelector<HTMLButtonElement>(
      ".html5-video-player.ad-showing button:is(.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button)",
    );
    if (!skip || skip.disabled || skip.getAttribute("aria-disabled") === "true" ||
        !skip.getClientRects().length || getComputedStyle(skip).visibility !== "visible") {
      clicked = undefined;
      return;
    }
    if (clicked === skip) return;
    clicked = skip;
    skip.click();
  };
  observer = new MutationObserver(skipAd);
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["class", "disabled", "aria-disabled", "hidden"],
  });
  skipAd();
}

function update() {
  void getSettings().then((settings) => youtubeEnabled(settings, location.hostname) &&
    !siteExcluded(settings, new URL(location.href)) ? start() : stop())
    .catch((error: unknown) => console.error("Could not update YouTube filtering:", error));
}
update();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  update();
});
