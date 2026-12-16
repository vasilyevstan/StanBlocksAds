import { getSettings } from "../shared/settings.js";

void getSettings().then(({ controls }) => {
  if (controls.devtools) {
    chrome.devtools.panels.create("StanBlocksAds", "", `panel.html?tabId=${chrome.devtools.inspectedWindow.tabId}`);
  }
});
