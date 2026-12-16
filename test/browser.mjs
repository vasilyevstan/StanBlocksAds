import assert from "node:assert/strict";
import { createServer } from "node:http";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const scratchRoot = process.env.CI ? tmpdir() : "/Volumes/BigMac_Ext/antares_tmp/StanBlocksAds";
await mkdir(scratchRoot, { recursive: true });
const scratch = await mkdtemp(join(scratchRoot, "e2e-"));
const extensionPath = join(scratch, "extension");
const profile = join(scratch, "profile");
await cp(resolve("dist"), extensionPath, { recursive: true });
await mkdir(profile, { recursive: true });
const manifestPath = join(extensionPath, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.host_permissions = ["http://*/*", "https://*/*"];
delete manifest.optional_host_permissions;
await writeFile(manifestPath, JSON.stringify(manifest));
await appendFile(join(extensionPath, "rules/cosmetics/cookies.css"),
  '\n:root[data-sba-cookies="enabled"] #sba-e2e-target{display:none!important;--sba-cookie-hidden:1!important}\n');
let imageRequests = 0;
const server = createServer((request, response) => {
  if (request.url === "/pixel.png") {
    imageRequests++;
    response.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" });
    response.end(Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"));
    return;
  }
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(`<html><body style="overflow:hidden"><main id="content">Legitimate article</main><article class="sba-e2e-target">Promoted item</article><div id="sba-e2e-target" class="fixture-banner" data-testid="consent-fixture">Cookie choices</div><img id="pixel" src="http://ads.test:${address?.port ?? 0}/pixel.png"></body></html>`);
});
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://news.test:${address.port}`;
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--host-resolver-rules=MAP news.test 127.0.0.1,MAP ads.test 127.0.0.1",
    ],
  });
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent("serviceworker", { timeout: 30000 });
  const extensionId = new URL(worker.url()).host;
  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/options.html`);
  const page = await context.newPage();
  await page.goto(origin);
  const tabId = await worker.evaluate(async (pageOrigin) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url?.startsWith(pageOrigin))?.id;
  }, origin);
  assert.equal(typeof tabId, "number");

  const state = await extensionPage.evaluate(async () => {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return { enabled: response.enabled, hasSettings: Boolean(response.settings) };
  });
  assert.equal(state.hasSettings, true);
  await extensionPage.locator('input[name="preset"][value="strict"]').check();
  await extensionPage.getByRole("button", { name: "Save settings" }).click();
  const configured = await extensionPage.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: "GET_STATE" })).settings);
  assert.equal(configured.preset, "strict", "first-run settings should persist the chosen preset");
  assert.equal(configured.features.youtube, true, "strict enables optional YouTube filtering");
  await extensionPage.waitForFunction(async () => {
    const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: ["saved-cosmetics"] });
    return scripts[0]?.css?.includes("rules/cosmetics/cookies.css");
  });
  await page.reload();
  await page.waitForLoadState("load");
  await page.waitForFunction(() =>
    getComputedStyle(document.querySelector("#sba-e2e-target")).display === "none",
    null, { timeout: 5000 });
  assert.equal(await page.locator("#sba-e2e-target").evaluate((element) => getComputedStyle(element).display), "none",
    "cookie-list styles hide the consent banner");
  await page.waitForFunction(() => getComputedStyle(document.body).overflowY === "auto", null, { timeout: 5000 });
  assert.equal(await page.locator("body").evaluate((element) => getComputedStyle(element).overflowY), "auto",
    "a hidden cookie banner restores page scrolling");
  await extensionPage.locator('[data-group="lists"][data-field="cookies"]').uncheck();
  await extensionPage.getByRole("button", { name: "Save settings" }).click();
  await extensionPage.waitForFunction(async () => {
    const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: ["saved-cosmetics"] });
    return scripts.length === 1 && !scripts[0].css?.includes("rules/cosmetics/cookies.css");
  });
  const cookieOffPage = await context.newPage();
  await cookieOffPage.goto(origin);
  assert.notEqual(await cookieOffPage.locator("#sba-e2e-target").evaluate((element) => getComputedStyle(element).display), "none",
    "disabling the cookie list restores its page styles");
  await cookieOffPage.close();

  const secondTab = await context.newPage();
  await secondTab.goto(`${origin}/control`);
  const before = imageRequests;
  assert.ok(before > 0, "control image should be fetched before the test");
  const panelPage = await context.newPage();
  await panelPage.goto(`chrome-extension://${extensionId}/panel.html?tabId=${tabId}`);
  await panelPage.getByRole("button", { name: "Pick on page" }).click();
  await panelPage.waitForFunction(() =>
    document.getElementById("status")?.textContent?.includes("Click an item on the page"),
  );
  await page.locator(".sba-e2e-target").click();
  for (let attempt = 0; !await panelPage.locator("#selector").inputValue() && attempt < 20; attempt++) {
    await page.waitForTimeout(100);
  }
  if (!await panelPage.locator("#selector").inputValue()) {
    console.log("picker status:", await panelPage.locator("#status").textContent());
    console.log("page target:", await page.locator(".sba-e2e-target").getAttribute("data-sba-picker-outline"));
  }
  assert.match(await panelPage.locator("#selector").inputValue(), /sba-e2e-target/);
  assert.notEqual(await page.locator(".sba-e2e-target").evaluate((element) => getComputedStyle(element).display), "none",
    "visual preview should leave the target visible before hiding");
  await panelPage.getByRole("button", { name: "Preview hidden" }).click();
  assert.equal(await page.locator(".sba-e2e-target").evaluate((element) => getComputedStyle(element).display), "none",
    "visual preview should hide the selected target");
  await panelPage.getByRole("button", { name: "Show original" }).click();
  assert.notEqual(await page.locator(".sba-e2e-target").evaluate((element) => getComputedStyle(element).display), "none",
    "cancelling the draft preview should restore the page");
  await panelPage.locator("#save-cosmetic").click();
  await panelPage.getByRole("button", { name: "Undo" }).click();
  const cosmeticsAfterUndo = await extensionPage.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: "GET_STATE" })).settings.customCosmetic);
  assert.equal(cosmeticsAfterUndo.length, 0, "undo removes the saved cosmetic rule");

  await panelPage.locator("#hostname").fill("ads.test");
  panelPage.on("dialog", (dialog) => dialog.accept());
  await panelPage.getByRole("button", { name: "Test and reload this tab" }).click();
  await secondTab.reload();
  assert.equal(imageRequests, before + 1, "same-site control tab should load its image");
  await page.waitForLoadState("load");
  await page.waitForTimeout(300);
  assert.equal(imageRequests, before + 1, "the preview should block the image in only the selected tab");
  const pageContent = await page.locator("#content").textContent();
  assert.equal(pageContent, "Legitimate article");
  let rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  for (let attempt = 0; rules.length && attempt < 20; attempt++) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  }
  assert.equal(rules.length, 0, "temporary rule should be removed after the test reload");
  for (let attempt = 0; await panelPage.locator("#save-network").isDisabled() && attempt < 20; attempt++) {
    await page.waitForTimeout(100);
  }
  await panelPage.locator("#save-network").click();
  await panelPage.waitForFunction(() =>
    document.getElementById("status")?.textContent?.includes("Network rule saved"),
  );
  const savedRules = await extensionPage.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  assert.ok(savedRules.some((rule) => rule.condition.urlFilter === "||ads.test^"),
    "saving the tested filter should create a persistent dynamic rule");
  const savedBefore = imageRequests;
  await secondTab.reload();
  assert.equal(imageRequests, savedBefore, "the saved network rule affects other tabs on its site");
  await panelPage.getByRole("button", { name: "Undo" }).click();
  await panelPage.waitForFunction(() =>
    document.getElementById("status")?.textContent?.includes("Last saved change undone"),
  );
  let afterUndoRules = await extensionPage.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  for (let attempt = 0; afterUndoRules.some((rule) => rule.condition.urlFilter === "||ads.test^") && attempt < 20; attempt++) {
    await page.waitForTimeout(100);
    afterUndoRules = await extensionPage.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  }
  assert.ok(!afterUndoRules.some((rule) => rule.condition.urlFilter === "||ads.test^"),
    "undo should remove the persistent rule from Chrome");
  const savedAfterUndo = imageRequests;
  await secondTab.reload();
  assert.equal(imageRequests, savedAfterUndo + 1, "undo removes the persistent network rule");
  console.log("PASS setup, cookie toggle/scroll unlock, visual select/preview/save/undo, tab-scoped network test, persistent site rule and undo");

  if (process.argv.includes("--benchmark")) {
    const baselineBrowser = await chromium.launch({
      channel: "chromium", headless: true,
      args: ["--host-resolver-rules=MAP news.test 127.0.0.1,MAP ads.test 127.0.0.1"],
    });
    try {
      const baselinePage = await baselineBrowser.newPage();
      for (let i = 0; i < 3; i++) {
        await baselinePage.goto(origin);
        await page.goto(origin);
      }
      const baseline = [];
      const filtered = [];
      for (let i = 0; i < 20; i++) {
        const measure = async (target, samples) => {
          const start = performance.now();
          await target.goto(origin);
          samples.push(performance.now() - start);
        };
        if (i % 2 === 0) {
          await measure(baselinePage, baseline);
          await measure(page, filtered);
        } else {
          await measure(page, filtered);
          await measure(baselinePage, baseline);
        }
      }
      const quantile = (samples, ratio) => {
        const sorted = [...samples].sort((a, b) => a - b);
        return sorted[Math.ceil(sorted.length * ratio) - 1];
      };
      const medianBaseline = (quantile(baseline, 0.5) + quantile(baseline, 0.55)) / 2;
      const medianFiltered = (quantile(filtered, 0.5) + quantile(filtered, 0.55)) / 2;
      const overhead = ((medianFiltered / medianBaseline) - 1) * 100;
      console.log(`fixture baseline median: ${medianBaseline.toFixed(2)} ms; filtered median: ${medianFiltered.toFixed(2)} ms; overhead: ${overhead.toFixed(1)}%; filtered p95: ${quantile(filtered, 0.95).toFixed(2)} ms; paired runs=20`);
    } finally {
      await baselineBrowser.close();
    }
  }
} finally {
  await context?.close();
  await new Promise((resolveClose) => server.close(resolveClose));
  await rm(scratch, { recursive: true, force: true });
}
