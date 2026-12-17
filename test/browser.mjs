import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { benchmark, fixtureResponse, localResources } from "./benchmark.mjs";

const scratchRoot = tmpdir();
await mkdir(scratchRoot, { recursive: true });
const scratch = await mkdtemp(join(scratchRoot, "e2e-"));
const extensionPath = join(scratch, "extension");
const profile = join(scratch, "profile");
await cp(resolve("dist"), extensionPath, { recursive: true });
await mkdir(profile, { recursive: true });
const manifestPath = join(extensionPath, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.host_permissions = ["http://*/*", "https://*/*"];
// The editor harness below runs panel.html in a separate tab. Test the real
// toolbar grant first in the unmodified extension, without this permission.
manifest.permissions.push("declarativeNetRequestFeedback");
delete manifest.optional_host_permissions;
await writeFile(manifestPath, JSON.stringify(manifest));
let imageRequests = 0;
let stripClicks = 0;
const server = createServer((request, response) => {
  if (fixtureResponse(request, response)) return;
  if (request.url === "/pixel.png" || request.url === "/count.png") {
    imageRequests++;
    response.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" });
    response.end(Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"));
    return;
  }
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  if (request.url === "/framed") {
    response.end(`<html><body style="margin:0"><main id="content">Framed article</main><div class="sticky-strip" style="position:fixed;left:0;right:0;bottom:0;height:60px;z-index:95"><iframe id="strip-1-ge1X8" src="http://widgets.test:${address?.port ?? 0}/strip" style="border:0;width:100%;height:60px"></iframe></div></body></html>`);
    return;
  }
  if (request.url === "/strip" || request.url === "/strip-clicked") {
    if (request.url === "/strip-clicked") stripClicks++;
    response.end(`<html><body style="margin:0"><a id="cta" href="/strip-clicked" style="display:block;height:60px;background:#ffd400">Join</a></body></html>`);
    return;
  }
  response.end(`<html><body style="overflow:hidden"><main id="content">Legitimate article</main><article class="sba-e2e-target">Promoted item</article><div id="CookieConsentContainer">Cookie choices</div><div class="ad-slot">Advertisement</div><img id="pixel" src="http://ads.test:${address?.port ?? 0}/pixel.png"></body></html>`);
});
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://news.test:${address.port}`;
let context;
let resources;
async function menuExists(worker, menuId) {
  return worker.evaluate((id) => new Promise((resolve, reject) => {
    chrome.contextMenus.update(id, {}, () => {
      const error = chrome.runtime.lastError;
      if (!error) resolve(true);
      else if (error.message.includes("Cannot find menu item")) resolve(false);
      else reject(new Error(error.message));
    });
  }), menuId);
}
const menuIds = ["block-visible", "pick-on-page"];

async function waitForTitle(worker, tabId, expected) {
  const deadline = Date.now() + 10000;
  let title;
  do {
    title = await worker.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId);
    if (title.includes(expected)) return title;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Expected ${expected} in toolbar title: ${title}`);
}

// On the 2-vCPU Linux CI runner, Chrome occasionally (about 6% of loads, with
// or without this extension's navigation hooks) blocks a parser-time
// subresource before the page's allowAllRequests rule takes effect. Check that
// the exception applies to a request made by the committed document instead.
function committedImageLoads(target) {
  return target.locator("#pixel").evaluate((img, port) => new Promise((done) => {
    img.onload = () => done(img.naturalWidth > 0);
    img.onerror = () => done(false);
    img.src = `http://ads.test:${port}/count.png`;
  }), address.port);
}

try {
  const original = join(scratch, "unmodified");
  await cp(resolve("dist"), original, { recursive: true });
  const restricted = await chromium.launchPersistentContext(join(scratch, "no-grant"), {
    channel: "chromium", headless: true, args: [
      `--disable-extensions-except=${original}`, `--load-extension=${original}`, "--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP * 127.0.0.1", "--no-proxy-server",
    ],
  });
  try {
    const worker = restricted.serviceWorkers()[0] ?? await restricted.waitForEvent("serviceworker");
    const setup = `chrome-extension://${new URL(worker.url()).host}/options.html`;
    const deadline = Date.now() + 10000;
    while (!restricted.pages().some((p) => p.url() === setup) && Date.now() < deadline) await delay(50);
    const options = restricted.pages().find((p) => p.url() === setup);
    assert.ok(options, "a fresh install opens setup");
    assert.equal(await worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length), 0);
    await options.locator("#presets input:checked").waitFor();
    for (const menu of menuIds) assert.ok(await menuExists(worker, menu), `${menu} registered without cleanup permission`);
    for (const id of ["contextMenu", "badge", "panelCount"]) {
      assert.ok(await options.isChecked(`#${id}`));
    }
    assert.equal(await options.locator("main section:visible").count(), 1);
    await options.getByRole("link", { name: "Extra filters" }).click();
    await options.locator("#lists").waitFor();
    assert.doesNotMatch(await options.innerText("body"), /subscrib|subscription/i);
    assert.equal(await options.textContent("#threats"), "Turn on");
    await options.getByRole("link", { name: "My rules" }).click();
    await options.locator("#editor summary").first().click();
    await options.fill("#rules", "||ads.test^$image");
    await options.click("#save-rules");
    await options.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("saved locally"));
    const site = await restricted.newPage();
    const failure = site.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
    await site.goto(origin);
    assert.equal((await failure).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
    assert.ok(await site.locator(".ad-slot").isVisible());
    assert.ok(await site.locator("#content").isVisible());
    await site.bringToFront();
    const id = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, site.url());
    const firstHover = await waitForTitle(worker, id, "news.test");
    assert.match(firstHover, /news\.test\nClick to see what the shield caught\./);
    assert.match(firstHover, /Right-click the shield/);
    assert.doesNotMatch(firstHover, /last check/);
    await assert.rejects(worker.evaluate((tabId) => chrome.declarativeNetRequest.getMatchedRules({ tabId }), id), /activeTab/);
    const newHit = site.waitForEvent("requestfailed", (r) => r.url().endsWith("/count.png"));
    await site.evaluate((port) => { document.querySelector("#pixel").src = `http://ads.test:${port}/count.png`; }, address.port);
    assert.equal((await newHit).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
    const browserSession = await restricted.browser().newBrowserCDPSession();
    const { targetInfos } = await browserSession.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const target = targetInfos.find((t) => t.url === site.url());
    assert.ok(target);
    await browserSession.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: target.targetId });
    await options.waitForFunction(async () =>
      (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length > 0, null, { timeout: 10000 });
    const matched = await worker.evaluate((tabId) => chrome.declarativeNetRequest.getMatchedRules({ tabId }), id);
    const custom = matched.rulesMatchedInfo.filter(({ rule }) => rule.rulesetId === "_dynamic").length;
    assert.ok(custom > 0);
    const title = await waitForTitle(worker, id, `Potential threats: Off · Other: ${custom}\n`);
    assert.match(title, /news\.test\n\d+ requests? blocked at last check/);
    await browserSession.detach();
    console.log("PASS unmodified toolbar grant, real side panel, statistics and menu registration");
  } finally {
    await restricted.close();
  }
  if (process.argv.includes("--benchmark")) resources = await localResources(scratch);
  const map = resources ? `MAP *:443 127.0.0.1:${resources.address().port},` : "";
  const args = [`--host-resolver-rules=${map}MAP * 127.0.0.1`, "--no-proxy-server", "--autoplay-policy=no-user-gesture-required"];
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreHTTPSErrors: Boolean(resources),
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      ...args,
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
  await extensionPage.locator("summary", { hasText: "Developer tools" }).click();
  await extensionPage.check("#devtools");
  await extensionPage.locator("#adjust summary").click();
  await extensionPage.check("#distractions");
  await extensionPage.uncheck("#badge");
  await extensionPage.uncheck("#contextMenu");
  await extensionPage.uncheck("#panelCount");
  await extensionPage.locator('input[name="preset"][value="strict"]').check();
  async function saveOptions() {
    await extensionPage.getByRole("button", { name: "Save settings" }).click();
    await extensionPage.waitForFunction(() => !document.querySelector("#save").disabled);
    assert.match(await extensionPage.textContent("#status"), /Settings saved/);
  }
  await saveOptions();
  for (const menu of menuIds) assert.equal(await menuExists(worker, menu), false);
  assert.doesNotMatch(await waitForTitle(worker, tabId, "Statistics are off"), /Right-click/);
  await extensionPage.check("#contextMenu");
  await extensionPage.check("#panelCount");
  await saveOptions();
  for (const menu of menuIds) assert.ok(await menuExists(worker, menu));
  assert.match(await waitForTitle(worker, tabId, "Right-click the shield"), /what the shield caught/);
  const configured = await extensionPage.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: "GET_STATE" })).settings);
  assert.equal(configured.preset, "strict", "first-run settings should persist the chosen preset");
  assert.equal(configured.features.youtube, true, "strict enables optional YouTube filtering");
  assert.equal(configured.controls.distractions && configured.controls.devtools && !configured.controls.badge, true);
  await extensionPage.waitForFunction(async () => {
    const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: ["saved-cosmetics"] });
    return scripts[0]?.js?.includes("cosmetic.js");
  });
  await page.reload();
  await page.waitForLoadState("load");
  await page.waitForFunction(() =>
    getComputedStyle(document.querySelector("#CookieConsentContainer")).display === "none",
    null, { timeout: 5000 });
  assert.equal(await page.locator("#CookieConsentContainer").evaluate((element) => getComputedStyle(element).display), "none",
    "cookie-list styles hide the consent banner");
  await page.waitForFunction(() => getComputedStyle(document.body).overflowY === "auto", null, { timeout: 5000 });
  assert.equal(await page.locator("body").evaluate((element) => getComputedStyle(element).overflowY), "auto",
    "a hidden cookie banner restores page scrolling");
  await extensionPage.locator('[data-group="lists"][data-field="cookies"]').uncheck();
  await saveOptions();
  assert.equal(await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.lists.cookies), false);
  await page.reload();
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend",
    '<aside class="adbox">Ad</aside><aside class="advertising">Ad</aside><aside class="advertising-policy">Policy</aside><article class="advertising">News</article>'));
  for (const selector of ["aside.adbox", "aside.advertising"]) {
    await page.locator(selector).waitFor({ state: "hidden" });
    assert.equal(await page.locator(selector).count(), 1);
  }
  assert.ok(await page.locator("aside.advertising-policy").isVisible());
  assert.ok(await page.locator("article.advertising").isVisible());
  if (!await page.locator("#CookieConsentContainer").isVisible()) {
    console.log("Unexpected cookie hiding:", await worker.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()),
      await page.locator("#CookieConsentContainer").evaluate((node) => [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule.selectorText && node.matches(rule.selectorText))
        .map((rule) => rule.selectorText)));
  }
  assert.notEqual(await page.locator("#CookieConsentContainer").evaluate((element) => getComputedStyle(element).display), "none",
    "disabling the cookie list restores its page styles");
  assert.equal(await page.locator("body").evaluate((element) => getComputedStyle(element).overflowY), "hidden");
  const banner = await context.newPage();
  await banner.route("https://*.postimees.ee/**", (route) => route.fulfill({ contentType: "text/html",
    body: '<style>body{margin:0}</style><div class="dfp-ad dfp-ad--super-sitehat" style="height:300px">Ad</div><header>Navigation</header><main>Article</main><div class="survey-popup">Survey</div>' }));
  await banner.goto("https://news.postimees.ee/");
  await banner.locator(".dfp-ad--super-sitehat").waitFor({ state: "hidden" });
  await banner.locator(".survey-popup").waitFor({ state: "hidden" });
  assert.equal((await banner.locator("header").boundingBox()).y, 0);
  assert.ok(await banner.locator("main").isVisible());
  await banner.close();
  await extensionPage.getByRole("link", { name: "My rules" }).click();
  await extensionPage.locator("#editor summary").first().click();
  await extensionPage.setInputFiles("#import", { name: "example.txt", mimeType: "text/plain",
    buffer: Buffer.from("||ads.test^$image\n@@||news.test/*^$document\nnews.test##.sba-e2e-target") });
  await extensionPage.waitForFunction(() => document.querySelector("#rules").value.includes("$document"));
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("3 rules saved"));
  for (const path of ["/", "/nested/article"]) {
    await page.goto(origin + path);
    assert.ok(await committedImageLoads(page), `${path}: the imported site exception should allow ads.test images`);
    assert.ok(await page.locator(".sba-e2e-target").isVisible());
    assert.ok(await page.locator(".ad-slot").isVisible());
  }
  const unrelated = await context.newPage();
  const blockedControl = unrelated.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
  await unrelated.goto(`http://othernews.test:${address.port}/`);
  assert.equal((await blockedControl).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  assert.equal(await committedImageLoads(unrelated), false, "the same post-load request is blocked without an exception");
  await unrelated.locator(".ad-slot").waitFor({ state: "hidden" });
  await extensionPage.locator("summary", { hasText: "Syntax help" }).click();
  await extensionPage.locator("#rules").evaluate((editor) => {
    const start = editor.value.indexOf("@@");
    editor.setSelectionRange(start, start + 2);
  });
  await extensionPage.click("#disable");
  assert.equal(await extensionPage.inputValue("#disabled"), "@@||news.test/*^$document\n");
  await extensionPage.locator("summary", { hasText: "Block only" }).click();
  await extensionPage.fill("#only", "news.test");
  await extensionPage.getByRole("link", { name: "Protection", exact: true }).click();
  await extensionPage.getByRole("link", { name: "My rules" }).click();
  assert.equal(await extensionPage.inputValue("#only"), "news.test");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("2 rules saved"));
  assert.ok(await extensionPage.locator("#scope").isVisible());
  const selectedBlock = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
  await page.reload();
  assert.equal((await selectedBlock).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  await page.locator(".sba-e2e-target").waitFor({ state: "hidden" });
  await unrelated.reload();
  assert.ok(await committedImageLoads(unrelated), "selected-domain mode should not filter other sites");
  assert.ok(await unrelated.locator(".ad-slot").isVisible());
  await extensionPage.locator("#disabled").selectText();
  await extensionPage.click("#enable");
  assert.match(await extensionPage.inputValue("#rules"), /\$document/);
  await extensionPage.fill("#only", "");
  await unrelated.close();
  await page.goto(origin);
  await extensionPage.fill("#rules", "news.test##.local-rule\n||private-fixture.test^");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("2 rules saved locally"));
  await page.reload();
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<p class="local-rule">Late item</p>'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".local-rule")).display === "none");
  await extensionPage.fill("#rules", "||bad.test^$unknown");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("not saved"));
  assert.match(await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters),
    /private-fixture\.test/);
  await extensionPage.fill("#rules", "");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.includes("0 rules saved"));

  const secondTab = await context.newPage();
  await secondTab.goto(`${origin}/control`);
  const before = imageRequests;
  assert.ok(before > 0, "control image should be fetched before the test");
  const panelPage = await context.newPage();
  await panelPage.goto(`chrome-extension://${extensionId}/panel.html?tabId=${tabId}`);
  panelPage.on("dialog", (dialog) => dialog.accept());
  await panelPage.locator("#breakdown").waitFor();
  assert.equal(await panelPage.textContent("#threats-count"), "Off");
  await panelPage.getByRole("button", { name: "Pause this site" }).click();
  await panelPage.getByRole("button", { name: "Resume this site" }).waitFor();
  await page.waitForLoadState();
  assert.ok(await page.locator(".ad-slot").isVisible());
  assert.ok(await panelPage.locator("#pick").isDisabled());
  assert.match(await waitForTitle(worker, tabId, "Filtering paused"), /Resume this site/);
  await panelPage.getByRole("button", { name: "Resume this site" }).click();
  await panelPage.getByRole("button", { name: "Pause this site" }).waitFor();
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
  await page.locator(".sba-e2e-target").click({ button: "right" });
  const picked = await panelPage.evaluate(async (id) => {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ["picker.js"] });
    return chrome.tabs.sendMessage(id, { type: "PICK_CONTEXT" });
  }, tabId);
  assert.equal(picked.selected, true);
  await panelPage.waitForFunction(() => document.querySelector("#selector").value.includes("sba-e2e-target"));
  assert.ok(await page.locator(".sba-e2e-target").isVisible());
  await panelPage.click("#stop-pick");
  await panelPage.click("#pick");
  await panelPage.waitForFunction(() => document.querySelector("#status").textContent.includes("Click an item"));
  await page.locator(".sba-e2e-target").click();
  await panelPage.waitForFunction(() => !document.querySelector("#save-cosmetic").disabled);
  await panelPage.locator("summary", { hasText: "Edit selector" }).click();
  await panelPage.fill("#selector", "body");
  await panelPage.waitForFunction(() => document.querySelector("#matches").textContent === "Invalid selector");
  assert.ok(await panelPage.locator("#save-cosmetic").isDisabled());
  await panelPage.fill("#selector", ".sba-e2e-target");
  await panelPage.waitForFunction(() => !document.querySelector("#save-cosmetic").disabled);
  await panelPage.click("#before-after");
  await page.locator(".sba-e2e-target").waitFor({ state: "hidden" });
  await panelPage.click("#stop-pick");
  await page.locator(".sba-e2e-target").waitFor({ state: "visible" });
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
  await page.locator(".sba-e2e-target").waitFor({ state: "hidden" });
  await panelPage.getByRole("button", { name: "Undo" }).click();
  await page.locator(".sba-e2e-target").waitFor({ state: "visible" });
  const cosmeticsAfterUndo = await extensionPage.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: "GET_STATE" })).settings.customCosmetic);
  assert.equal(cosmeticsAfterUndo.length, 0, "undo removes the saved cosmetic rule");

  // A full-size cross-site frame (like a paywall strip) swallows pointer events unless the picker reroutes them.
  const framed = await context.newPage();
  await framed.goto(`${origin}/framed`);
  const strip = framed.locator(".sticky-strip iframe");
  await framed.frameLocator(".sticky-strip iframe").locator("#cta").waitFor();
  const framedTabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, `${origin}/framed`);
  const framedPanel = await context.newPage();
  await framedPanel.goto(`chrome-extension://${extensionId}/panel.html?tabId=${framedTabId}`);
  await framedPanel.getByRole("button", { name: "Pick on page" }).click();
  await framedPanel.waitForFunction(() => document.querySelector("#status").textContent.includes("Click an item"));
  await framed.bringToFront();
  await framed.locator("#content").hover();
  assert.equal(await framed.locator("#content").getAttribute("data-sba-picker-outline"), "1", "ordinary content is still outlined");
  const stripBox = await strip.boundingBox();
  const stripPoint = [stripBox.x + stripBox.width / 2, stripBox.y + stripBox.height / 2];
  await framed.mouse.move(...stripPoint, { steps: 3 });
  assert.equal(await strip.getAttribute("data-sba-picker-outline"), "1", "hovering a framed ad outlines its frame");
  assert.equal(await framed.locator("#content").getAttribute("data-sba-picker-outline"), null);
  await framed.mouse.click(...stripPoint);
  await framedPanel.waitForFunction(() => document.querySelector("#selector").value);
  assert.equal(await framedPanel.inputValue("#selector"), "div.sticky-strip > iframe", "frame selectors skip random ids");
  assert.equal(await framedPanel.textContent("#matches"), "1 matching element");
  assert.equal(stripClicks, 0, "picking must not click inside the framed ad");
  await framedPanel.getByRole("button", { name: "Preview hidden" }).click();
  await strip.waitFor({ state: "hidden" });
  await framedPanel.getByRole("button", { name: "Show original" }).click();
  await strip.waitFor({ state: "visible" });
  await framedPanel.click("#stop-pick");
  const contextPick = (frameUrl) => framedPanel.evaluate(async ([id, url]) => {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ["picker.js"] });
    return chrome.tabs.sendMessage(id, { type: "PICK_CONTEXT", frame: true, frameUrl: url });
  }, [framedTabId, frameUrl]);
  const stripUrl = `http://widgets.test:${address.port}/strip`;
  assert.equal((await contextPick(stripUrl)).selected, true, "right-clicking inside a frame selects that frame");
  await framedPanel.waitForFunction(() => document.querySelector("#selector").value === "div.sticky-strip > iframe");
  await framedPanel.click("#stop-pick");
  assert.equal((await contextPick(`${stripUrl}?unknown`)).selected, false, "an unmatched frame falls back to picking");
  const stripPointer = () => strip.evaluate((frame) => getComputedStyle(frame).pointerEvents);
  assert.equal(await stripPointer(), "none", "frames ignore the pointer while picking");
  await framedPanel.click("#stop-pick");
  await framed.waitForFunction(() => getComputedStyle(document.querySelector(".sticky-strip iframe")).pointerEvents === "auto");
  await framed.bringToFront();
  await framed.mouse.click(...stripPoint);
  for (let attempt = 0; !stripClicks && attempt < 20; attempt++) await framed.waitForTimeout(100);
  assert.equal(stripClicks, 1, "frames are clickable again once picking stops");
  await framedPanel.close();
  await framed.close();

  await panelPage.locator("#network summary").click();
  await panelPage.locator("#hostname").fill("ads.test");
  const beforeTest = imageRequests;
  const blockedImage = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
  await panelPage.getByRole("button", { name: "Test and reload this tab" }).click();
  assert.equal((await blockedImage).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  await secondTab.reload();
  assert.equal(imageRequests, beforeTest + 1, "same-site control tab should load its image");
  await page.waitForLoadState("load");
  await page.waitForTimeout(300);
  assert.equal(imageRequests, beforeTest + 1, "the preview should block the image in only the selected tab");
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
  const currentFailure = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
  await page.reload();
  assert.equal((await currentFailure).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  // The parser can start an image before navigation commits. Measure a fresh
  // match on the committed document, not a guess about navigation attribution.
  const ruleId = savedRules.find((rule) => rule.condition.urlFilter === "||ads.test^").id;
  const customHits = () => worker.evaluate(async ({ tabId, ruleId }) =>
    (await chrome.declarativeNetRequest.getMatchedRules({ tabId })).rulesMatchedInfo
      .filter(({ rule }) => rule.rulesetId === "_dynamic" && rule.ruleId === ruleId).length, { tabId, ruleId });
  const baseline = await customHits();
  const countFailure = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/count.png"));
  await page.evaluate((port) => { document.querySelector("#pixel").src = `http://ads.test:${port}/count.png`; }, address.port);
  assert.equal((await countFailure).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  assert.equal(await customHits(), baseline + 1, "Chrome attributed one new block to the selected tab");
  await panelPage.click("#refresh-count");
  await panelPage.waitForFunction(() => !document.querySelector("#refresh-count").disabled);
  assert.ok(await panelPage.locator("#breakdown").isVisible(), await panelPage.innerText("#blocked"));
  assert.equal(await panelPage.textContent("#other-count"), String(baseline + 1), await panelPage.innerText("#blocked"));
  const tooltip = await waitForTitle(worker, tabId, `Other: ${baseline + 1}\n`);
  assert.match(tooltip, /blocked at last check/);
  const other = await context.newPage();
  await other.goto(`http://other.test:${address.port}/`);
  assert.equal(imageRequests, savedBefore + 1, "the saved block must not affect unrelated sites");
  await other.close();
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

  await extensionPage.waitForFunction(async () =>
    (await chrome.scripting.getRegisteredContentScripts({ ids: ["youtube-filter"] })).length === 1);
  const video = await context.newPage();
  await video.route("https://www.youtube.com/**", (route) => route.fulfill({
    contentType: "text/html",
    body: `<ytd-ad-slot-renderer style="display:block">Sponsored</ytd-ad-slot-renderer>
      <button id="outside" class="ytp-ad-skip-button" onclick="this.textContent='Wrong'">Outside</button>
      <div class="html5-video-player"><video controls></video>
        <button id="play" onclick="this.textContent='Wrong'">Play</button>
        <button id="skip" class="ytp-ad-skip-button-modern" onclick="this.textContent=Number(this.textContent)+1">0</button>
      </div>`,
  }));
  await video.goto("https://www.youtube.com/watch?v=fixture");
  await video.locator("ytd-ad-slot-renderer").waitFor({ state: "hidden" });
  assert.equal(await video.textContent("#skip"), "0");
  await video.evaluate(() => {
    document.querySelector("#skip").disabled = true;
    document.querySelector(".html5-video-player").classList.add("ad-showing");
  });
  assert.equal(await video.textContent("#skip"), "0");
  await video.evaluate(() => { document.querySelector("#skip").disabled = false; });
  await video.waitForFunction(() => document.querySelector("#skip").textContent === "1");
  await video.evaluate(() => document.body.append(document.createElement("div")));
  assert.equal(await video.textContent("#skip"), "1");
  assert.equal(await video.textContent("#outside"), "Outside");
  assert.equal(await video.textContent("#play"), "Play");
  assert.ok(await video.locator("video").isVisible());
  await extensionPage.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, pausedSites: ["youtube.com"] } });
  });
  await video.locator("ytd-ad-slot-renderer").waitFor({ state: "visible" });
  await extensionPage.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, pausedSites: [] } });
  });
  await video.close();
  console.log("PASS simulated YouTube ad slot, skip eligibility, playback controls and pause");

  if (process.argv.includes("--benchmark")) {
    await extensionPage.getByRole("link", { name: "Protection", exact: true }).click();
    await extensionPage.locator("#general").waitFor();
    await benchmark(page, extensionPage, address.port, JSON.parse(await readFile(join(extensionPath, "report.json"), "utf8")), args);
  }
} finally {
  await context?.close();
  if (resources) await new Promise((resolveClose) => resources.close(resolveClose));
  await new Promise((resolveClose) => server.close(resolveClose));
  await rm(scratch, { recursive: true, force: true });
}
