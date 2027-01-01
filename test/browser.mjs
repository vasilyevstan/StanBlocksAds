import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { benchmark, fixtureResponse, localResources } from "./benchmark.mjs";
import { compactTrackerDb } from "../src/shared/entities.ts";
import { convertFilters, indexCosmetics, packNetworkRules, safeNetworkRules } from "../src/shared/filters.ts";

const scratchRoot = tmpdir();
await mkdir(scratchRoot, { recursive: true });
const scratch = await mkdtemp(join(scratchRoot, "e2e-"));
const extensionPath = join(scratch, "extension");
// A build from the real lists lacks the synthetic servers and owners some checks
// use. Add the fixture ones to each test copy only, converted like the build does.
const realLists = !JSON.parse(await readFile(resolve("dist/report.json"), "utf8")).fixtures;
async function copyBuild(dir) {
  await cp(resolve("dist"), dir, { recursive: true });
  if (!realLists) return;
  const readJson = async (path) => JSON.parse(await readFile(join(dir, path), "utf8"));
  const report = await readJson("report.json");
  const entities = await readJson("data/entities.json");
  const extra = compactTrackerDb(JSON.parse(await readFile(resolve("test/fixtures/trackerdb.json"), "utf8")));
  for (const key of Object.keys(extra)) entities[key] = { ...entities[key], ...extra[key] };
  await writeFile(join(dir, "data/entities.json"), JSON.stringify(entities));
  const notifications = await readFile(resolve("test/fixtures/notifications.txt"), "utf8");
  for (const [id, text] of [["ads", "||adserver.test^"], ["trackers", "||tracker.test^"], ["notifications", notifications]]) {
    const rules = await readJson(`rules/${id}.json`);
    const conversion = convertFilters(text, rules.length + 1);
    rules.push(...packNetworkRules(safeNetworkRules(conversion)).map((rule, i) => ({ ...rule, id: rules.length + i + 1 })));
    await writeFile(join(dir, `rules/${id}.json`), JSON.stringify(rules));
    const list = report.lists.find((list) => list.id === id);
    list.networkBuilt = rules.length;
    list.nonBlockIds = rules.filter((rule) => rule.action.type !== "block").map((rule) => rule.id);
    if (!conversion.cosmetic.length) continue;
    const index = await readJson(`rules/${id}-cosmetics.json`);
    for (const [key, list] of Object.entries(indexCosmetics(conversion.cosmetic))) index[key] = [...(index[key] ?? []), ...list];
    await writeFile(join(dir, `rules/${id}-cosmetics.json`), JSON.stringify(index));
  }
  await writeFile(join(dir, "report.json"), JSON.stringify(report));
}
// The copyright line names the installed version and when this copy was built: the moment in report.json.
async function assertRelease(page, scope) {
  await page.locator(`${scope} [data-release] time`).waitFor({ state: "attached" });
  const seen = await page.evaluate(async (scope) => ({
    text: document.querySelector(`${scope} [data-release]`).closest("p").textContent,
    time: document.querySelector(`${scope} [data-release] time`).dateTime,
    year: document.querySelector(`${scope} [data-build-year]`).textContent,
    version: chrome.runtime.getManifest().version,
    built: (await (await fetch("report.json")).json()).generatedAt,
  }), scope);
  assert.equal(seen.time, seen.built, `${scope}: the footer time is this build's`);
  assert.equal(seen.year, String(new Date(seen.built).getUTCFullYear()));
  assert.match(seen.text, new RegExp(`^© \\d{4} Stan Vasilyev · Version ${seen.version.replaceAll(".", "\\.")} · built\\s.*\\d{2}:\\d{2}.* · github\\.com/vasilyevstan`), `${scope}: ${seen.text}`);
}
// Evaluates in the extension's real side panel over the browser's DevTools port (the profile needs
// --remote-debugging-port=0), and reads what the panel shows.
async function panelTools(profileDir, extId) {
  const debugPort = (await readFile(join(profileDir, "DevToolsActivePort"), "utf8")).split("\n")[0];
  // A gesture lets the panel's own calls skip Chrome's limits, so only simulated clicks get one.
  const panelEval = async (expression, userGesture = true) => {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
    const target = targets.find((t) => t.url.startsWith(`chrome-extension://${extId}/panel.html`));
    if (!target) return undefined;
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    try {
      return await new Promise((done) => {
        socket.onmessage = (event) => {
          const data = JSON.parse(event.data);
          if (data.id === 1) done(data.result?.result?.value);
        };
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true, userGesture } }));
      });
    } finally { socket.close(); }
  };
  const panelView = () => panelEval(`({ site: document.querySelector("#site").textContent,
    total: document.querySelector("#total").textContent, hidden: document.querySelector("#blocked").hidden,
    hosts: [...document.querySelectorAll("#blocked li[data-host]")].map((n) => n.dataset.host),
    names: [...document.querySelectorAll("#blocked .server")].map((n) => [n.querySelector(".host").textContent, n.querySelector(".kind").textContent]),
    grouped: [...document.querySelectorAll("#breakdown li[data-group]:has(details)")].map((li) => li.dataset.group).join(","),
    flat: !document.querySelector("#sources-box").hidden, note: document.querySelector("#count-note").textContent,
    switchLabel: document.querySelector("#switch-label").textContent,
    checked: document.querySelector("#site-switch").getAttribute("aria-checked"),
    hiding: document.querySelector("#hiding-switch").checked, hidingShown: !document.querySelector("#site-options").hidden,
    refresh: Boolean(document.querySelector("#refresh-count")), keep: globalThis.__keep ?? null,
    status: document.querySelector("#status").textContent,
    seeBlocked: !document.querySelector("#see-blocked-box").hidden, reload: Boolean(document.querySelector("#reload-box:not([hidden])")),
    serviceBased: document.querySelector("#classification-note").checkVisibility(),
    overview: { ads: Number(document.querySelector("#ads-count")?.textContent ?? 0),
      trackers: Number(document.querySelector("#trackers-count")?.textContent ?? 0),
      other: Number(document.querySelector("#other-count")?.textContent ?? 0),
      unclassified: Number(document.querySelector("#unsorted-count")?.textContent ?? 0) },
    checkText: document.querySelector("#page-check-result").textContent,
    breakdown: !document.querySelector("#breakdown").hidden,
    detail: Boolean(document.querySelector("#blocked .server-detail:not([hidden])")?.checkVisibility()) })`, false);
  const waitPanel = async (check, label) => {
    const deadline = Date.now() + 10000;
    let view;
    do {
      view = await panelView().catch(() => undefined);
      if (view && check(view)) return view;
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail(`${label}: ${JSON.stringify(view)}`);
  };
  return { panelEval, panelView, waitPanel };
}
const profile = join(scratch, "profile");
await copyBuild(extensionPath);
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
// While holdImages is set, /held.png stays unanswered so its page keeps loading.
let holdImages = false;
const heldImages = [];
function sendImage(response) {
  response.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" });
  response.end(Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"));
}
// Requests that reach the fixture server under /ping, as host + path + query.
const pings = [];
const server = createServer((request, response) => {
  if (fixtureResponse(request, response)) return;
  if (request.url.startsWith("/ping")) {
    pings.push(`${request.headers.host.split(":")[0]}${request.url}`);
    response.writeHead(204, { "access-control-allow-origin": "*" });
    response.end();
    return;
  }
  if (request.url === "/notice.png") {
    response.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" });
    response.end(Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"));
    return;
  }
  if (request.url === "/page-risks") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><title>Page check fixture</title>
      <a href="https://malware.test/private-path?token=private-token">Example link</a>
      <form method="get" action="http://unsafe-form.test/send?token=private-token">
        <input type="password" name="password" value="private-password">
      </form>
      <form method="post" action="https://safe-form.test/send">
        <input type="password" name="password" value="private-message">
        <button disabled formaction="http://disabled-override.test/send">Disabled</button>
        <button type="button" formaction="http://non-submit.test/send">Not a submit control</button>
      </form>
      <form method="post" action="http://clobbered-form.test/send">
        <input type="password" name="password" value="private-password">
        <input type="hidden" name="action"><input type="hidden" name="elements"><input type="hidden" name="querySelector">
      </form>
      <form method="get" action="https://safe-form.test/send">
        <input type="password" name="password" value="private-password"><select name="method"></select>
      </form>`);
    return;
  }
  if (request.url === "/held.png") {
    if (holdImages) heldImages.push(response);
    else sendImage(response);
    return;
  }
  if (request.url === "/pixel.png" || request.url === "/count.png" || request.url === "/banner.png") {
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
  if (request.url === "/notices") {
    response.end(`<html><body><main id="content">Article</main><div class="push-prompt-box">Get notifications from us</div><img id="notice" src="http://push-prompt.test:${address?.port ?? 0}/notice.png"></body></html>`);
    return;
  }
  if (request.url === "/beacon") {
    response.end(`<html><body><main>Leaving soon</main><script>addEventListener("pagehide", () => navigator.sendBeacon("http://beacon.test:${address?.port ?? 0}/bye", "x"));</script></body></html>`);
    return;
  }
  if (request.url === "/trackers") {
    response.end("<html><body><main>Article with nine tracking requests</main></body></html>");
    return;
  }
  if (request.url === "/cards") {
    response.end(`<html><body><main><div class="card"><h2>Story</h2><p>Real news</p></div><div class="card"><p>Lead</p><h2 id="promo">Sponsored</h2><img id="banner" src="http://cdn.test:${address?.port ?? 0}/banner.png" width="20" height="20"></div></main></body></html>`);
    return;
  }
  if (request.url === "/strip" || request.url === "/strip-clicked") {
    if (request.url === "/strip-clicked") stripClicks++;
    response.end(`<html><body style="margin:0"><a id="cta" href="/strip-clicked" style="display:block;height:60px;background:#ffd400">Join</a></body></html>`);
    return;
  }
  // At /?late the test sets the pixel's source after the page commits; /held.png keeps the page loading meanwhile.
  const late = request.url.startsWith("/?late");
  const pixel = late ? `<img id="pixel"><img src="/held.png" alt="">` : `<img id="pixel" src="http://ads.test:${address?.port ?? 0}/pixel.png">`;
  response.end(`<html><body style="overflow:hidden"><main id="content">Legitimate article</main><article class="sba-e2e-target">Promoted item</article><div id="CookieConsentContainer">Cookie choices</div><div class="ad-slot">Advertisement</div>${pixel}</body></html>`);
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
const menuIds = ["block-visible", "allow-blocked", "toggle-site", "pick-on-page", "toggle-site-action"];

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

// Chrome can drop the matched rule of an image a new page requests while it is still being parsed, so its
// count reads 0. Open a /?late page and block its pixel from the committed document while /held.png keeps the
// page loading: the tab completes with the block recorded.
async function gotoWithLateBlock(target, url) {
  holdImages = true;
  try {
    await target.goto(url, { waitUntil: "domcontentloaded" });
    const hit = target.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
    await target.evaluate((port) => { document.querySelector("#pixel").src = `http://ads.test:${port}/pixel.png`; }, address.port);
    assert.equal((await hit).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  } finally {
    holdImages = false;
    for (const response of heldImages.splice(0)) sendImage(response);
  }
  await target.waitForLoadState("load");
}

try {
  const original = join(scratch, "unmodified");
  await copyBuild(original);
  const restricted = await chromium.launchPersistentContext(join(scratch, "no-grant"), {
    channel: "chromium", headless: true, args: [
      `--disable-extensions-except=${original}`, `--load-extension=${original}`, "--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP * 127.0.0.1", "--no-proxy-server", "--remote-debugging-port=0",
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
    assert.equal(await options.locator("#rules").isVisible(), false, "the rule editor is part of Advanced");
    await options.check('#mode input[value="advanced"]');
    await options.fill("#rules", "||ads.test^$image");
    await options.click("#save-rules");
    await options.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 1 rule."));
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
    assert.match(firstHover, /Right-click it and choose StanBlocksAds/);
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
    const title = await waitForTitle(worker, id, `Potential threats: not checked · Other: ${custom}\n`);
    assert.match(title, /news\.test\n\d+ requests? blocked at last check/);

    // Issue #21: automatic reads use up Chrome's limit on reading matched rules (about 20 per 10 minutes for the
    // whole extension). A click on the shield is exempt, so it must count the page anyway: with the panel
    // already open, and when the click opens the panel.
    const { panelEval, waitPanel } = await panelTools(join(scratch, "no-grant"), new URL(worker.url()).host);
    const shown = await waitPanel((v) => /^\d+ requests? blocked on this page$/.test(v.total) && v.seeBlocked, "first click counts");
    const before = Number(shown.total.split(" ")[0]);
    let reads = 0;
    let refusal = "";
    while (!refusal && reads++ < 40) {
      refusal = await worker.evaluate((tabId) => chrome.declarativeNetRequest.getMatchedRules({ tabId })
        .then(() => "", (error) => error.message), id);
    }
    assert.match(refusal, /MAX_GETMATCHEDRULES/, "negative control: automatic reads are refused now");
    // Count the panel's own reads. Whether Chrome lets a panel read just after a click varies (this harness gives
    // the panel a user activation), so the panel must use the read the worker made during the click.
    await panelEval(`(() => { const api = chrome.declarativeNetRequest; const read = api.getMatchedRules.bind(api);
      globalThis.__reads = 0; api.getMatchedRules = (...args) => { globalThis.__reads++; return read(...args); }; return true; })()`, false);
    const blockOne = async (n) => {
      const hit = site.waitForEvent("requestfailed", (r) => r.url().endsWith(`/count.png?n=${n}`));
      await site.evaluate(([port, n]) => document.body.append(Object.assign(new Image(), { src: `http://ads.test:${port}/count.png?n=${n}` })),
        [address.port, n]);
      assert.equal((await hit).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
    };
    await blockOne(1);
    await browserSession.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: target.targetId });
    let counted = await waitPanel((v) => v.total === `${before + 1} requests blocked on this page`, "click with the panel open");
    assert.doesNotMatch(`${counted.total} ${counted.note}`, /paused|last check|Click the shield/);
    assert.equal(await panelEval("globalThis.__reads", false), 0, "the panel showed the click's own read");
    assert.match(await waitForTitle(worker, id, `${before + 1} requests blocked at last check`), /Other: /);
    // Close the panel; the next click opens it and must show that click's counts without reading again.
    await panelEval("window.close()");
    await options.waitForFunction(async () =>
      (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length === 0, null, { timeout: 10000 });
    await blockOne(2);
    await browserSession.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: target.targetId });
    counted = await waitPanel((v) => v.total === `${before + 2} requests blocked on this page`, "click that opens the panel");
    assert.ok(counted.breakdown && counted.seeBlocked);
    assert.doesNotMatch(counted.note, /paused|last check/);
    const panel = await restricted.newPage();
    let companyLoads = 0;
    panel.on("request", (request) => { if (request.url().endsWith("/data/entities.json")) companyLoads++; });
    await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html?tabId=${id}`);
    await panel.locator("#breakdown").waitFor();
    await assertRelease(panel, ".panel-footer");
    assert.ok(await panel.locator("#see-blocked").isVisible(), "without site access the panel offers to show what was blocked");
    assert.equal(companyLoads, 0, "counts-only mode does not fetch or parse the company database");
    assert.equal(await panel.locator("#count-note").isHidden(), true, "explanations are optional instead of a wall of text");
    assert.equal(await panel.locator("#page-tools").evaluate((element) => element.open), false, "editing tools start collapsed");
    await panel.locator("#count-help > summary").click();
    assert.ok(await panel.locator("#count-note").isVisible(), "the full count explanation remains available");
    await panel.locator("#count-help > summary").click();
    assert.equal(await panel.locator("#breakdown details").count(), 0, "without addresses no type can be opened");
    assert.ok(await panel.locator("#sources-box").isHidden());
    await mkdir(resolve("test-results"), { recursive: true });
    for (const { width, zoom, name } of [
      { width: 360, zoom: 1, name: "360" }, { width: 300, zoom: 1, name: "300" }, { width: 720, zoom: 2, name: "zoom" },
    ]) {
      await panel.setViewportSize({ width, height: 900 });
      await panel.evaluate((zoom) => { document.body.style.zoom = String(zoom); }, zoom);
      assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overview fits at ${name}`);
      await panel.screenshot({ path: resolve(`test-results/panel-overview-${name}.png`), fullPage: true });
    }
    await panel.close();
    // Page check: the shield click's one-time access is enough, without a prompt. On another site without a click,
    // the panel explains first and asks only on the next click; a new shield click resets that.
    const sideReady = async () => {
      const deadline = Date.now() + 10000;
      while (await panelEval(`location.search === "" && !document.querySelector("#page-checks").hidden`, false) !== true &&
        Date.now() < deadline) await delay(100);
      // Count access requests and decline them; a cross-site navigation gives a fresh panel, so install again.
      await panelEval(`globalThis.__requests = 0; chrome.permissions.request = async () => { globalThis.__requests++; return false; }; true`, false);
    };
    await sideReady();
    assert.equal(await panelEval(`(() => {
      document.querySelector("#page-checks > details").open = true;
      document.querySelector("#check-page").click();
      return document.querySelector("#page-check-result").textContent;
    })()`), "Checking page references and password forms...", "the side panel (reloaded when the tab was focused again) runs the check");
    await waitPanel((v) => v.checkText.startsWith("Checked at"), "page check with the shield click's access");
    const requests = () => panelEval("globalThis.__requests", false);
    const checkLabel = () => panelEval(`document.querySelector("#check-page").textContent`, false);
    assert.equal(await requests(), 0, "no permission prompt after a shield click");
    await site.goto(`http://othernews.test:${address.port}/`);
    await waitPanel((v) => v.site === "othernews.test" && v.checkText === "", "another site without a shield click");
    await sideReady();
    await panelEval(`document.querySelector("#check-page").click()`);
    await waitPanel((v) => v.checkText.startsWith("Chrome needs your permission"), "a check without access explains first");
    assert.deepEqual([await checkLabel(), await requests()], ["Allow and check", 0]);
    await panelEval(`document.querySelector("#check-page").click()`);
    await waitPanel((v) => v.checkText.startsWith("Page access was not granted"), "declined access");
    assert.equal(await requests(), 1, "the second click asks once");
    await browserSession.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: target.targetId });
    await waitPanel((v) => v.checkText === "", "a new shield click resets the request for access");
    assert.equal(await checkLabel(), "Run check");
    await browserSession.detach();
    console.log("PASS unmodified toolbar grant, real side panel, statistics, menu registration and page check with one-time access");
  } finally {
    await restricted.close();
  }

  // Save settings from an extension page, retrying while install-time setup saves concurrently.
  const saveFrom = (page, change) => page.evaluate(async (change) => {
    for (let attempt = 0; ; attempt++) {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const next = { ...settings, ...change, lists: { ...settings.lists, ...change.lists } };
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: next });
      if (response?.ok) return;
      if (attempt > 10) throw new Error(response?.error);
      await new Promise((done) => setTimeout(done, 200));
    }
  }, change);
  const launchWith = (dir, profileDir) => chromium.launchPersistentContext(profileDir, {
    channel: "chromium", headless: true, args: [
      `--disable-extensions-except=${dir}`, `--load-extension=${dir}`, "--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP * 127.0.0.1", "--no-proxy-server", "--remote-debugging-port=0",
    ],
  });
  const optionsOf = async (browserContext, extId) => {
    const page = browserContext.pages().find((p) => p.url().endsWith("/options.html")) ?? await browserContext.newPage();
    if (!page.url().endsWith("/options.html")) await page.goto(`chrome-extension://${extId}/options.html`);
    return page;
  };

  // Issues #20 and #21: with access to one site only (saving a hide asks for it), Chrome reports that site's own
  // blocked requests but not other servers'. That partial log must never replace the counts from the shield.
  const siteOnlyDir = join(scratch, "site-only");
  await copyBuild(siteOnlyDir);
  const siteOnlyManifest = JSON.parse(await readFile(join(siteOnlyDir, "manifest.json"), "utf8"));
  siteOnlyManifest.host_permissions = ["http://news.test/*"];
  await writeFile(join(siteOnlyDir, "manifest.json"), JSON.stringify(siteOnlyManifest));
  const siteOnlyProfile = join(scratch, "site-only-profile");
  const siteOnly = await launchWith(siteOnlyDir, siteOnlyProfile);
  try {
    const worker = siteOnly.serviceWorkers()[0] ?? await siteOnly.waitForEvent("serviceworker");
    const extId = new URL(worker.url()).host;
    const { panelView, waitPanel } = await panelTools(siteOnlyProfile, extId);
    const setup = await optionsOf(siteOnly, extId);
    await saveFrom(setup, { setupComplete: true, customFilters: "||ads.test^$image\n/promo.png$image" });
    const site = await siteOnly.newPage();
    await site.goto(origin);
    await site.bringToFront();
    const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, site.url());
    const addImage = async (url) => {
      const hit = site.waitForEvent("requestfailed", (r) => r.url() === url);
      await site.evaluate((src) => document.body.append(Object.assign(new Image(), { src })), url);
      assert.equal((await hit).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
    };
    const logTotal = () => worker.evaluate(async (id) => (await chrome.storage.session.get(`blocks:${id}`))[`blocks:${id}`]?.total ?? 0, tabId);
    // Three explicit matches avoid depending on the parser-time image's navigation attribution.
    await addImage(`http://ads.test:${address.port}/count.png?n=1`);
    await addImage(`http://ads.test:${address.port}/count.png?n=2`);
    await addImage(`http://news.test:${address.port}/promo.png?n=1`);
    const deadline = Date.now() + 5000;
    while (await logTotal() < 1 && Date.now() < deadline) await delay(100);
    assert.equal(await logTotal(), 1, "negative control: Chrome reported only the first-party block");
    const browserSession = await siteOnly.browser().newBrowserCDPSession();
    const target = (await browserSession.send("Target.getTargets", { filter: [{ type: "tab" }] })).targetInfos.find((t) => t.url === site.url());
    await browserSession.send("Extensions.triggerAction", { id: extId, targetId: target.targetId });
    await waitPanel((v) => v.site === "news.test", "panel opens");
    const matchedNow = (await worker.evaluate((id) => chrome.declarativeNetRequest.getMatchedRules({ tabId: id }), tabId)).rulesMatchedInfo.length;
    assert.ok(matchedNow >= 3, `the click shares all matched rules (${matchedNow})`);
    const clicked = `${matchedNow} requests blocked on this page`;
    let view = await waitPanel((v) => v.total === clicked && v.seeBlocked && v.breakdown, "counts from the click");
    // Another first-party block reaches the open panel as a partial log; it stays on the click's counts.
    await addImage(`http://news.test:${address.port}/promo.png?n=2`);
    while (await logTotal() < 2 && Date.now() < deadline + 5000) await delay(100);
    await delay(600);
    view = await panelView();
    assert.deepEqual([view.total, view.seeBlocked, view.breakdown, view.flat], [clicked, true, true, false], "a partial log is not live");
    // Same-site navigation keeps Chrome's grant from the click: the panel counts the new page by itself.
    await gotoWithLateBlock(site, `${origin}/?late`);
    view = await waitPanel((v) => v.total === "1 request blocked on this page", "same-site navigation counts");
    assert.ok(view.seeBlocked && view.breakdown, JSON.stringify(view));
    for (const until = Date.now() + 3000; await logTotal() !== 0 && Date.now() < until;) await delay(100);
    assert.equal(await logTotal(), 0, "negative control: the partial log of the new page saw nothing");
    // Another site: Chrome withholds counts until a click, which then counts it.
    await gotoWithLateBlock(site, `http://othernews.test:${address.port}/?late`);
    view = await waitPanel((v) => v.site === "othernews.test" && v.total === "Click the shield to count", "other site");
    assert.match(view.note, /after you click the StanBlocksAds shield/);
    const other = (await browserSession.send("Target.getTargets", { filter: [{ type: "tab" }] })).targetInfos.find((t) => t.url === site.url());
    await browserSession.send("Extensions.triggerAction", { id: extId, targetId: other.targetId });
    await waitPanel((v) => v.total === "1 request blocked on this page" && v.breakdown, "click on the other site");
    await browserSession.detach();
    console.log("PASS access to one site: partial logs never replace the shield's counts; same-site and cross-site navigation");
  } finally {
    await siteOnly.close();
  }

  // Issue #20: an update turns the bundled lists back to the manifest's defaults and drops page scripts until the
  // new version starts. Protection follows the user's settings again, and a page opened before the update says to
  // reload it instead of "Nothing blocked on this page yet".
  const updateDir = join(scratch, "update");
  await copyBuild(updateDir);
  const updateManifest = JSON.parse(await readFile(join(updateDir, "manifest.json"), "utf8"));
  assert.deepEqual(updateManifest.declarative_net_request.rule_resources.filter((r) => r.enabled).map((r) => r.id),
    ["ads", "trackers"], "the default lists are on before the worker starts");
  updateManifest.host_permissions = updateManifest.optional_host_permissions;
  delete updateManifest.optional_host_permissions;
  await writeFile(join(updateDir, "manifest.json"), JSON.stringify(updateManifest));
  const updating = await launchWith(updateDir, join(scratch, "update-profile"));
  try {
    const oldWorker = updating.serviceWorkers()[0] ?? await updating.waitForEvent("serviceworker");
    const extId = new URL(oldWorker.url()).host;
    const rulesets = (worker) => worker.evaluate(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).sort().join());
    // A user who turned the tracker list off: the manifest's default would turn it back on.
    await saveFrom(await optionsOf(updating, extId), { setupComplete: true, customFilters: "||ads.test^$image", lists: { trackers: false } });
    assert.equal(await rulesets(oldWorker), "ads");
    const old = await updating.newPage();
    await old.goto(origin);
    const oldTab = await oldWorker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, old.url());
    updateManifest.version = `${updateManifest.version}.1`;
    await writeFile(join(updateDir, "manifest.json"), JSON.stringify(updateManifest));
    const browserSession = await updating.browser().newBrowserCDPSession();
    await browserSession.send("Extensions.loadUnpacked", { path: updateDir });
    let worker;
    for (let i = 0; i < 200 && !worker; i++) {
      for (const w of updating.serviceWorkers()) {
        if (w !== oldWorker && await w.evaluate(() => chrome.runtime.getManifest().version).catch(() => "") === updateManifest.version) worker = w;
      }
      if (!worker) await delay(50);
    }
    assert.ok(worker, "the updated version started");
    const settled = async () => worker.evaluate(async () => ({
      rulesets: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort().join(),
      scripts: (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).sort().join(),
      stale: (await chrome.storage.session.get("staleTabs")).staleTabs ?? [],
      dynamic: (await chrome.declarativeNetRequest.getDynamicRules()).length,
    }));
    let state;
    for (let i = 0; i < 100; i++) {
      state = await settled();
      if (state.rulesets === "ads" && state.scripts.includes("saved-cosmetics") && state.stale.includes(oldTab)) break;
      await delay(100);
    }
    assert.equal(state.rulesets, "ads", `the user's lists again, trackers off: ${JSON.stringify(state)}`);
    assert.ok(state.scripts.includes("saved-cosmetics") && state.dynamic > 0, JSON.stringify(state));
    assert.deepEqual(state.stale, [oldTab], "only the page opened before the update is marked");
    // A page opened after the update: ads blocked, the tracker this user allows loads.
    const fresh = await updating.newPage();
    await fresh.goto(`${origin}/?fresh`);
    const loads = (host) => fresh.evaluate(([host, port]) => new Promise((done) => {
      const img = Object.assign(new Image(), { src: `http://${host}:${port}/pixel.png` });
      img.onload = () => done(true);
      img.onerror = () => done(false);
    }), [host, address.port]);
    assert.equal(await loads("adserver.test"), false, "the ad list blocks after the update");
    assert.equal(await loads("tracker.test"), true, "the tracker list stays off as the user chose");
    const freshTab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, fresh.url());
    const panel = await updating.newPage();
    await panel.goto(`chrome-extension://${extId}/panel.html?tabId=${freshTab}`);
    await panel.waitForFunction(() => document.querySelector("#total").textContent === "2 requests blocked on this page");
    assert.ok(await panel.locator("#reload-page").isHidden(), "negative control: a page opened after the update counts normally");
    await panel.goto(`chrome-extension://${extId}/panel.html?tabId=${oldTab}`);
    await panel.waitForFunction(() => document.querySelector("#total").textContent === "Reload to count this page");
    assert.match(await panel.textContent("#count-note"), /opened before StanBlocksAds was installed or updated/);
    await panel.click("#hidden-here summary");
    await panel.waitForFunction(() => /Reload it to list what is hidden/.test(document.querySelector("#hidden-note").textContent));
    const reloaded = old.waitForEvent("load");
    await panel.click("#reload-page");
    await reloaded;
    await panel.waitForFunction(() => document.querySelector("#total").textContent === "1 request blocked on this page");
    assert.ok(await panel.locator("#reload-box").isHidden());
    await panel.waitForFunction(() => /^\(\d+\)$/.test(document.querySelector("#hidden-count").textContent));
    await browserSession.detach();
    console.log("PASS update: the user's lists restored, saved rules kept, pages opened before the update say to reload and count after it");
  } finally {
    await updating.close();
  }

  // Release permissions plus granted site access (what Settings asks for), no feedback permission:
  // the real side panel must show live counts without another click after any navigation.
  const releaseDir = join(scratch, "release");
  await copyBuild(releaseDir);
  const releaseManifest = JSON.parse(await readFile(join(releaseDir, "manifest.json"), "utf8"));
  releaseManifest.host_permissions = releaseManifest.optional_host_permissions;
  delete releaseManifest.optional_host_permissions;
  await writeFile(join(releaseDir, "manifest.json"), JSON.stringify(releaseManifest));
  const releaseProfile = join(scratch, "release-profile");
  const live = await chromium.launchPersistentContext(releaseProfile, {
    channel: "chromium", headless: true, args: [
      `--disable-extensions-except=${releaseDir}`, `--load-extension=${releaseDir}`, "--enable-unsafe-extension-debugging",
      "--host-resolver-rules=MAP * 127.0.0.1", "--no-proxy-server", "--remote-debugging-port=0",
    ],
  });
  try {
    let worker = live.serviceWorkers()[0] ?? await live.waitForEvent("serviceworker");
    const extId = new URL(worker.url()).host;
    const { panelEval, panelView, waitPanel } = await panelTools(releaseProfile, extId);
    const setup = live.pages().find((p) => p.url().endsWith("/options.html")) ?? await live.newPage();
    if (!setup.url().endsWith("/options.html")) await setup.goto(`chrome-extension://${extId}/options.html`);
    await assertRelease(setup, "footer .made");
    await mkdir(resolve("test-results"), { recursive: true });
    const manager = await live.newPage();
    await manager.goto(`chrome://extensions/?id=${extId}`);
    const description = manager.locator("extensions-detail-view").getByText(releaseManifest.description, { exact: true });
    await description.waitFor();
    assert.match(await description.textContent(), /© 2026 Stan Vasilyev/, "Chrome's Extensions page displays the copyright");
    await manager.screenshot({ path: resolve("test-results/extension-copyright.png"), fullPage: true });
    await manager.close();
    await setup.evaluate(async () => {
      // Install-time setup may save concurrently; retry on a revision conflict.
      for (let attempt = 0; ; attempt++) {
        const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
        const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS",
          settings: { ...settings, setupComplete: true, customFilters: "||ads.test^$image\n||beacon.test^" } });
        if (response?.ok) return;
        if (attempt > 10) throw new Error(response?.error);
        await new Promise((done) => setTimeout(done, 200));
      }
    });
    const guard = await setup.evaluate(() => chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId: -1 }));
    assert.match(guard.error, /still loading/, "a panel that is not ready cannot toggle a site");
    assert.deepEqual(await setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.pausedSites), []);
    const site = await live.newPage();
    await gotoWithLateBlock(site, `${origin}/?late`);
    await site.bringToFront();
    const tabOf = (url) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
    const siteTab = await tabOf(site.url());
    const browserSession = await live.browser().newBrowserCDPSession();
    const tabTarget = async () => (await browserSession.send("Target.getTargets", { filter: [{ type: "tab" }] }))
      .targetInfos.find((t) => t.url === site.url());
    await browserSession.send("Extensions.triggerAction", { id: extId, targetId: (await tabTarget()).targetId });
    let view = await waitPanel((v) => v.total === "1 request blocked on this page" && v.grouped &&
      v.names[0]?.[0] === "Example Ad Server", "first open");
    assert.deepEqual(view.hosts, ["ads.test"]);
    // The shield click lets Chrome share matched rules: blocks are grouped by type, without a second flat list.
    assert.deepEqual([view.grouped, view.flat], ["other", false], "the custom block is grouped under Other blocks");
    assert.equal(view.checked, "true");
    assert.equal(view.refresh, false, "live counts replace the Refresh button");
    assert.match(await waitForTitle(worker, siteTab, "1 request blocked on this page"), /Most from ads\.test \(1\)/);
    // Each blocked server says who runs it and what was blocked; details open in place.
    assert.deepEqual(view.names, [["Example Ad Server", "Ad image · ads.test"]]);
    await panelEval(`document.querySelector('#blocked li[data-host="ads.test"]').closest("details").open = true`);
    await panelEval(`document.querySelector('#blocked li[data-host="ads.test"] .server').click()`);
    const detail = await waitPanel((v) => v.detail, "server details").then(() => panelEval(`(() => {
      const li = document.querySelector('#blocked li[data-host="ads.test"]');
      return { expanded: li.querySelector(".server").getAttribute("aria-expanded"), text: li.querySelector(".server-detail").textContent,
        link: li.querySelector(".server-detail a")?.href, linkText: li.querySelector(".server-detail a")?.textContent,
        focus: document.activeElement === li.querySelector(".server") };
    })()`));
    assert.equal(detail.expanded, "true");
    assert.match(detail.text, /^1 request blocked from ads\.test\./);
    assert.match(detail.text, /Run by Example Ads Ltd \(Estonia\)\.Category: Advertising\. Shows ads/);
    assert.match(detail.text, /Blocked requests \(paths without query strings\)\/pixel\.pngAd image1 request/);
    assert.match(detail.text, /Allow lets ads\.test load on news\.test only\./);
    assert.equal(detail.link, "https://ads.test/privacy");
    assert.equal(detail.linkText, "Example Ads Ltd privacy policy (opens in a new tab)");
    assert.equal(await panelEval(`document.querySelector(".server-detail:not([hidden]) .company-info").open`), false,
      "company background stays collapsed so request paths come first");
    await panelEval(`document.querySelector('#blocked li[data-host="ads.test"] .server').click()`);

    await site.goto(`${origin}/trackers`);
    // Keep requests after navigation and paced, independent of parser attribution and burst timing.
    await site.evaluate(async (port) => {
      const tracker = `http://tracker.test:${port}`;
      const load = (tag, path) => new Promise((done) => {
        const element = document.createElement(tag);
        element.onload = element.onerror = () => done();
        element.src = `${tracker}${path}`;
        document.body.append(element);
      });
      for (let i = 0; i < 6; i++) await load("img", `/collect?visitor=secret&n=${i}`);
      await load("script", "/insight.js?visitor=secret");
      for (let i = 0; i < 2; i++) await fetch(`${tracker}/events?visitor=secret&n=${i}`).catch(() => {});
    }, address.port);
    await waitPanel((v) => v.total === "9 requests blocked on this page", "nine tracking requests");
    await browserSession.send("Extensions.triggerAction", { id: extId, targetId: (await tabTarget()).targetId });
    view = await waitPanel((v) => v.total === "9 requests blocked on this page" && v.grouped === "trackers", "nine requests grouped as trackers");
    assert.deepEqual(view.hosts, ["tracker.test"], "nine requests can come from one tracker server");
    assert.match(view.note, /not unique trackers or companies; repeated requests count separately/);
    await panelEval(`document.querySelector('#breakdown summary[data-group="trackers"]').closest("details").open = true`);
    await panelEval(`document.querySelector('#blocked li[data-host="tracker.test"] .server').click()`);
    await waitPanel((v) => v.detail, "tracker endpoint details");
    const tracking = await panelEval(`(() => {
      const li = document.querySelector('#blocked li[data-host="tracker.test"]');
      return { text: li.querySelector(".server-detail").textContent,
        note: li.closest("details").querySelector(".group-note").textContent,
        requests: [...li.querySelectorAll(".files li")].map((file) => ({
          path: file.querySelector("code").textContent, kind: file.querySelector(".kind").textContent,
          count: Number(file.querySelector(".count").textContent.split(" ")[0]),
        })) };
    })()`);
    assert.equal(tracking.note, "9 requests blocked across 1 server.");
    assert.match(tracking.text, /^9 requests blocked from tracker\.test\./);
    assert.deepEqual(tracking.requests, [
      { path: "/collect", kind: "Tracking pixel", count: 6 },
      { path: "/events", kind: "Data sent about your visit", count: 2 },
      { path: "/insight.js", kind: "Tracking script", count: 1 },
    ]);
    assert.equal(tracking.requests.reduce((sum, request) => sum + request.count, 0), 9);
    assert.doesNotMatch(tracking.text, /visitor=|secret/);
    const detailsPage = await live.newPage();
    await detailsPage.goto(`chrome-extension://${extId}/panel.html?tabId=${siteTab}`);
    await detailsPage.waitForFunction(() => document.querySelector("#trackers-count")?.textContent === "9");
    await detailsPage.locator('#breakdown summary[data-group="trackers"]').click();
    await detailsPage.locator('#blocked li[data-host="tracker.test"] .server').click();
    await detailsPage.locator(".server-detail:not([hidden]) .files").waitFor();
    for (const { width, zoom, name } of [
      { width: 360, zoom: 1, name: "360" }, { width: 300, zoom: 1, name: "300" }, { width: 720, zoom: 2, name: "zoom" },
    ]) {
      await detailsPage.setViewportSize({ width, height: 1400 });
      await detailsPage.evaluate((zoom) => { document.body.style.zoom = String(zoom); }, zoom);
      assert.ok(await detailsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `tracker details fit at ${name}`);
      await detailsPage.screenshot({ path: resolve(`test-results/tracker-details-${name}.png`), fullPage: true });
    }
    await detailsPage.close();
    await site.bringToFront();
    await waitPanel((v) => v.site === "news.test" && v.total === "9 requests blocked on this page", "return from detail captures");
    await panelEval(`document.querySelector('#breakdown summary[data-group="trackers"]').focus()`);
    await site.evaluate(async (port) => {
      for (let i = 0; i < 7; i++) await new Promise((done) => {
        const image = new Image();
        image.onload = image.onerror = () => done();
        image.src = `http://tracker.test:${port}/extra/${i}.png?visitor=secret`;
        document.body.append(image);
      });
    }, address.port);
    await waitPanel((v) => v.total === "16 requests blocked on this page", "more than five tracker paths");
    await browserSession.send("Extensions.triggerAction", { id: extId, targetId: (await tabTarget()).targetId });
    await waitPanel((v) => v.grouped === "trackers", "all tracker paths sorted");
    assert.equal(await panelEval(`document.activeElement?.dataset.focusKey`), "group:trackers",
      "category header retains keyboard focus when its live count changes");
    await panelEval(`document.querySelector('#breakdown summary[data-group="trackers"]').closest("details").open = true`);
    await panelEval(`(() => {
      const button = document.querySelector('#blocked li[data-host="tracker.test"] .server');
      if (button.getAttribute("aria-expanded") !== "true") button.click();
    })()`);
    await waitPanel((v) => v.detail, "all tracker paths visible");
    const expanded = await panelEval(`(() => {
      const files = [...document.querySelectorAll('#blocked li[data-host="tracker.test"] .files li')];
      return { paths: files.map((file) => file.querySelector("code").textContent),
        count: files.reduce((sum, file) => sum + Number(file.querySelector(".count").textContent.split(" ")[0]), 0) };
    })()`);
    assert.equal(expanded.paths.length, 10, "all recorded paths are shown, not only the first five");
    assert.equal(expanded.count, 16, "all endpoint counts add up after more requests arrive");
    console.log("PASS request details: nine blocks from one tracker, endpoint/type counts add up, more than five paths shown, query strings omitted, narrow/zoomed layouts fit; Chrome Extensions copyright");

    await site.goto(`${origin}/page-risks`);
    await waitPanel((v) => v.total === "Nothing blocked on this page yet", "page-risk fixture");
    await panelEval(`(() => {
      document.querySelector("#page-checks > details").open = true;
      const api = chrome.scripting;
      globalThis.__execute = api.executeScript.bind(api);
      api.executeScript = async (...args) => {
        const result = await globalThis.__execute(...args);
        globalThis.__pageSignals = result[0]?.result;
        return result;
      };
      document.querySelector("#check-page").click();
    })()`);
    let checked = await waitPanel((v) => v.checkText.includes("Known-threat domains were not checked"), "limited check without a threat list");
    assert.match(checked.checkText, /page uses HTTP and contains a password field/);
    assert.match(checked.checkText, /Password forms target insecure HTTP: unsafe-form\.test/);
    assert.match(checked.checkText, /password form is configured to use GET/);
    assert.doesNotMatch(checked.checkText, /page is safe|safe to use/i);
    const signals = await panelEval("globalThis.__pageSignals");
    assert.deepEqual(signals.insecurePasswordHosts, ["unsafe-form.test", "clobbered-form.test"],
      "named controls cannot shadow form accessors; secure forms and inactive overrides are not flagged");
    assert.doesNotMatch(JSON.stringify(signals), /private-password|private-message|private-token|private-path|token=/,
      "page checks return domains and form flags, never field values or private URL components");
    await panelEval("chrome.scripting.executeScript = globalThis.__execute; delete globalThis.__execute; delete globalThis.__pageSignals;");
    const cacheKey = "https://filters.invalid/page-risk-fixture";
    const threatData = { network: packNetworkRules(convertFilters("||malware.test^").network), cosmetic: [] };
    const subscriptions = await setup.evaluate(async ({ key, data }) => {
      await (await caches.open("filter-data")).put(key, Response.json(data));
      return (await chrome.storage.local.get("settings")).settings.subscriptions;
    }, { key: cacheKey, data: threatData });
    await saveFrom(setup, { subscriptions: [...subscriptions, { id: "threats",
      url: "https://hagezi-mirror.dnsbunker.org/adblock/tif.mini.txt",
      key: cacheKey, updated: Date.now(), network: threatData.network.length, cosmetic: 0, skipped: 0 }] });
    await waitPanel((v) => v.checkText === "", "settings changes invalidate earlier page checks");
    await panelEval('document.querySelector("#check-page").click()');
    checked = await waitPanel((v) => /1 of \d+ inspected domains match/.test(v.checkText), "local known-threat lookup");
    assert.match(checked.checkText, /malware\.test/);
    assert.doesNotMatch(checked.checkText, /private-password|private-message|private-token|token=/);
    const riskView = await live.newPage();
    await riskView.goto(`chrome-extension://${extId}/panel.html?tabId=${siteTab}`);
    await riskView.setViewportSize({ width: 360, height: 900 });
    await riskView.locator("#page-checks > details > summary").click();
    await riskView.locator("#check-page").click();
    await riskView.waitForFunction(() => /1 of \d+ inspected domains match/.test(document.querySelector("#page-check-result").textContent));
    assert.ok(await riskView.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "page-check results fit a narrow panel");
    await riskView.screenshot({ path: resolve("test-results/page-checks-360.png"), fullPage: true });
    await riskView.close();
    await site.bringToFront();
    await saveFrom(setup, { subscriptions });
    console.log("PASS on-demand page checks: local known-threat lookup, explicit limited coverage without a list, insecure password forms, no field values or private URL components");

    // The reported bug: after a cross-site navigation the panel showed "Counts unavailable".
    // The previous page sends a blocked beacon while unloading; it must not count against the next page.
    await site.goto(`${origin}/beacon`);
    await waitPanel((v) => v.total === "Nothing blocked on this page yet", "beacon page");
    assert.equal((await panelView()).checkText, "", "navigation clears the previous page's safety result");
    await worker.evaluate(() => chrome.webRequest.onErrorOccurred.addListener((d) => {
      if (d.url.includes("beacon.test")) globalThis.beaconSeen = d.error;
    }, { urls: ["<all_urls>"] }));
    await site.goto(`http://othernews.test:${address.port}/`);
    view = await waitPanel((v) => v.site === "othernews.test" && v.total === "1 request blocked on this page", "cross-site navigation");
    await delay(600);
    view = await panelView();
    assert.equal(await worker.evaluate(() => globalThis.beaconSeen), "net::ERR_BLOCKED_BY_CLIENT", "the unload beacon was sent and blocked");
    assert.deepEqual([view.total, view.hosts], ["1 request blocked on this page", ["ads.test"]], "the unload beacon is not counted here");
    // Chrome still withholds rules, but the service-based overview remains available and is labeled.
    view = await waitPanel((v) => v.grouped === "ads" && v.serviceBased, "service-based overview without matched rules");
    assert.deepEqual([view.grouped, view.flat], ["ads", false]);
    assert.deepEqual(view.overview, { ads: 1, trackers: 0, other: 0, unclassified: 0 });
    assert.match(view.note, /known service roles, not matched filter rules/);
    await assert.rejects(worker.evaluate((tabId) => chrome.declarativeNetRequest.getMatchedRules({ tabId }), siteTab), /activeTab/,
      "negative control: Chrome withholds matched rules here, so the count must come from the live log");
    await panelEval("globalThis.__keep = 1");
    await site.evaluate(() => history.pushState({}, "", "/spa-route"));
    await site.goto(`http://othernews.test:${address.port}/nested`);
    view = await waitPanel((v) => v.total === "1 request blocked on this page" && v.keep === 1, "same-site navigation");
    // Chrome still withholds them here, without the panel asking again: the hint stays.
    assert.match(view.note, /known service roles, not matched filter rules/);

    // Stop only the extension worker, then block a new request: the panel reconnects and keeps counting.
    const swTarget = (await browserSession.send("Target.getTargets")).targetInfos
      .find((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${extId}/`));
    await browserSession.send("Target.closeTarget", { targetId: swTarget.targetId }).catch(() => undefined);
    await delay(500);
    const restarted = live.waitForEvent("serviceworker", { timeout: 10000 }).catch(() => undefined);
    await site.evaluate((port) => { document.querySelector("#pixel").src = `http://ads.test:${port}/count.png`; }, address.port);
    worker = (await restarted) ?? live.serviceWorkers()[0];
    view = await waitPanel((v) => v.total === "2 requests blocked on this page" && v.keep === 1, "after worker restart");
    assert.match(await waitForTitle(worker, siteTab, "2 requests blocked on this page"), /ads\.test \(2\)/);

    // A new tab: the panel follows it, shows no website, then starts as soon as the tab loads one.
    const other = await live.newPage();
    await other.bringToFront();
    await waitPanel((v) => v.site === "No website in this tab", "new tab");
    await other.goto(origin);
    view = await waitPanel((v) => v.site === "news.test" && v.total === "1 request blocked on this page", "new tab loads a site");
    await site.bringToFront();
    await waitPanel((v) => v.site === "othernews.test" && v.total === "2 requests blocked on this page", "back to the first tab");

    // Allow the blocked source on this site only; another site keeps blocking it; Undo restores the block.
    const loaded = (target) => target.locator("#pixel").evaluate((img) => img.complete && img.naturalWidth > 0);
    const afterLoad = async (target, action) => {
      const load = target.waitForEvent("load", { timeout: 10000 });
      const result = await action();
      await load.catch(async (error) => {
        console.log("no reload:", result, JSON.stringify(await panelView()),
          await panelEval(`[...document.querySelectorAll("#blocked button")].map((b) => b.getAttribute("aria-label") + ":" + b.disabled)`));
        throw error;
      });
      await target.waitForFunction(() => document.querySelector("#pixel").complete);
    };
    await afterLoad(site, () => panelEval(`document.querySelector('#blocked button[aria-label="Allow ads.test on othernews.test"]').click(), true`));
    assert.equal(await committedImageLoads(site), true, "the allowed source loads on this site");
    await afterLoad(other, () => other.reload());
    assert.equal(await loaded(other), false, "negative control: the allow does not leak to other sites");
    assert.match(await setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters),
      /^\|\|ads\.test\^\$image\n\|\|beacon\.test\^\n@@\|\|ads\.test\^\$(top|domain)=othernews\.test$/);
    // Settings, open in another tab without unsaved edits, shows the panel's change immediately.
    await setup.getByRole("link", { name: "My rules" }).click();
    await setup.waitForFunction(() => document.querySelector("#allowed").textContent.startsWith("Allowed on othernews.test: ads.test"));
    // The panel keeps what was allowed here, with Block again; focus waits on Undo after Allow.
    assert.deepEqual(await panelEval(`({ text: document.querySelector("#allowed-here").textContent,
      hidden: document.querySelector("#allowed-box").hidden, focus: document.activeElement?.id })`),
    { text: "ads.test · Example Ad ServerBlock again", hidden: false, focus: "undo" });
    // Live count updates leave keyboard focus on Block again.
    await panelEval(`document.querySelector("#allowed-here button").focus()`);
    const countBefore = (await panelView()).total;
    await site.evaluate((port) => document.body.append(Object.assign(new Image(), { src: `http://beacon.test:${port}/focus.png` })), address.port);
    await waitPanel((v) => v.total !== countBefore, "count after another block");
    assert.equal(await panelEval(`document.activeElement?.getAttribute("aria-label")`), "Block ads.test again on othernews.test");
    await afterLoad(site, () => panelEval(`document.querySelector('#allowed-here button[aria-label="Block ads.test again on othernews.test"]').click(), true`));
    assert.equal(await loaded(site), false, "Block again blocks the source again");
    await waitPanel((v) => v.status.startsWith("ads.test is blocked again."), "block again");
    assert.equal(await panelEval(`document.querySelector("#allowed-box").hidden`), true);
    await setup.waitForFunction(() => document.querySelector("#allowed").textContent.startsWith("None."));

    // Site switch: off pauses blocking for this site only, on restores it.
    await afterLoad(site, () => panelEval(`document.querySelector("#site-switch").click(), true`));
    view = await waitPanel((v) => v.checked === "false" && v.switchLabel === "Paused on this site", "switch off");
    assert.equal(view.hidden, true, "a paused site shows no block counts");
    assert.equal(await committedImageLoads(site), true, "paused site loads its ads");
    assert.match(await waitForTitle(worker, siteTab, "Paused on this site"), /turn blocking back on/);
    await setup.waitForFunction(() => document.querySelector("#off-sites").textContent.startsWith("othernews.test · Turned off from the shield"));
    await afterLoad(other, () => other.reload());
    assert.equal(await loaded(other), false, "negative control: other sites stay filtered while one is paused");
    await afterLoad(site, () => panelEval(`document.querySelector("#site-switch").click(), true`));
    assert.equal(await loaded(site), false, "resuming blocks again");
    await waitPanel((v) => v.checked === "true" && v.total === "1 request blocked on this page", "switch on");
    assert.deepEqual(await setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.pausedSites), []);
    await setup.waitForFunction(() => document.querySelector("#off-sites").textContent.startsWith("Blocking is on everywhere."));

    // Settings > Paused sites turns blocking back on; the panel and the tooltip follow without a panel click.
    await afterLoad(site, () => panelEval(`document.querySelector("#site-switch").click(), true`));
    await waitPanel((v) => v.checked === "false", "paused again");
    const resume = '#off-sites button[aria-label="Turn blocking back on: othernews.test"]';
    await setup.waitForSelector(resume, { state: "attached" });
    await setup.evaluate((selector) => document.querySelector(selector).click(), resume);
    await setup.waitForFunction(() => document.querySelector("#rules-announce").textContent.startsWith("Blocking is on again for othernews.test"));
    assert.equal(await setup.locator("#paused-status").isVisible(), false, "the row says it; the status line is for screen readers");
    await waitPanel((v) => v.checked === "true", "panel follows a resume from Settings");
    assert.doesNotMatch(await worker.evaluate((id) => chrome.action.getTitle({ tabId: id }), siteTab), /Paused/);
    await afterLoad(site, () => site.reload());
    assert.equal(await loaded(site), false, "a site resumed from Settings is filtered again");
    assert.deepEqual(await setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.pausedSites), []);
    // Undo, in place of the row, turns blocking off again; the panel follows.
    const undoResume = '#off-sites li.done button[aria-label^="Undo: Blocking is on again for othernews.test"]';
    await setup.evaluate((selector) => document.querySelector(selector).click(), undoResume);
    await setup.waitForFunction(() => document.querySelector("#off-sites").textContent.startsWith("othernews.test · Turned off from the shield"));
    assert.equal(await setup.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Turn blocking back on: othernews.test",
      "focus returns to the restored row");
    await waitPanel((v) => v.checked === "false", "panel follows an undo in Settings");
    await afterLoad(site, () => panelEval(`document.querySelector("#site-switch").click(), true`));
    await waitPanel((v) => v.checked === "true", "on again");

    // Hiding off, blocking on: list hides stop on this site only; its requests stay blocked and your own hides stay.
    const customFilters = () => setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters);
    const saveOwnHides = (hides) => setup.evaluate(async (customCosmetic) => {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customCosmetic } });
      if (!response?.ok) throw new Error(response?.error);
    }, hides);
    const display = (target, selector) => target.locator(selector).evaluate((node) => getComputedStyle(node).display);
    await saveOwnHides([{ hostname: "othernews.test", selector: ".sba-e2e-target" }]);
    await afterLoad(site, () => site.reload());
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".sba-e2e-target")).display === "none" &&
      getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    await waitPanel((v) => v.hidingShown && v.hiding, "hiding switch shown and on");
    await afterLoad(site, () => panelEval(`document.querySelector("#hiding-switch").click(), true`));
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display !== "none");
    assert.equal(await display(site, ".sba-e2e-target"), "none", "your own hide stays with list hiding off");
    assert.equal(await loaded(site), false, "requests stay blocked with list hiding off");
    assert.match(await customFilters(), /\n@@\|\|othernews\.test\^\$elemhide$/);
    await setup.waitForFunction(() => document.querySelector("#off-sites").textContent.includes("othernews.test · Hiding off, blocking on"));
    await afterLoad(other, () => other.reload());
    await other.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    await waitPanel((v) => v.hidingShown && !v.hiding, "panel shows list hiding off");
    await afterLoad(site, () => panelEval(`document.querySelector("#hiding-switch").click(), true`));
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    assert.doesNotMatch(await customFilters(), /elemhide/);
    // Another form of the rule is changed in My rules: the switch shows hiding off and can't remove that rule.
    const saveFilters = (text) => setup.evaluate(async (filters) => {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customFilters: filters } });
      if (!response?.ok) throw new Error(response?.error);
    }, text);
    const filtersBefore = await customFilters();
    await saveFilters(`${filtersBefore}\n@@$elemhide,domain=othernews.test`);
    await waitPanel((v) => v.hidingShown && !v.hiding, "panel shows hiding off by another rule form");
    assert.deepEqual(await panelEval(`[document.querySelector("#hiding-switch").disabled, document.querySelector("#hiding-label").textContent]`),
      [true, "Hide sections from filter lists (off by a rule in My rules)"]);
    await saveFilters(filtersBefore);
    await waitPanel((v) => v.hidingShown && v.hiding, "switch on again without that rule");
    await saveOwnHides([]);
    await afterLoad(site, () => site.reload());

    // Pause 1 hour: the switch says until when, Settings lists it and one alarm ends it without a click.
    const pauseState = () => setup.evaluate(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      return { sites: settings.pausedSites, expires: settings.pauseExpires };
    });
    await afterLoad(site, () => panelEval(`document.querySelector("#pause-hour").click(), true`));
    await waitPanel((v) => v.checked === "false" && /^Paused on this site until \d/.test(v.switchLabel), "timed pause");
    const timed = await pauseState();
    assert.deepEqual(timed.sites, ["othernews.test"]);
    const until = timed.expires["othernews.test"];
    assert.ok(Math.abs(until - Date.now() - 3600_000) < 60_000, "the pause ends in an hour");
    assert.ok(Math.abs(await worker.evaluate(async () => (await chrome.alarms.get("resume-sites"))?.scheduledTime) - until) < 1000);
    // Pause 1 hour from a panel that hadn't seen this pause keeps the pause as it is.
    assert.deepEqual(await setup.evaluate(([tabId, url]) => chrome.runtime.sendMessage({ type: "TOGGLE_SITE", tabId, url, minutes: 60 }),
      [siteTab, site.url()]), { paused: true });
    assert.deepEqual(await pauseState(), timed, "a second timed pause changes nothing");
    await setup.waitForFunction(() => document.querySelector("#off-sites").textContent.startsWith("othernews.test · Turned off until"));
    await setup.evaluate(async () => {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS",
        settings: { ...settings, pauseExpires: { "othernews.test": Date.now() - 1 } } });
      if (!response?.ok) throw new Error(response?.error);
    });
    await waitPanel((v) => v.checked === "true", "an ended pause resumes by itself");
    assert.deepEqual(await pauseState(), { sites: [], expires: {} });
    assert.equal(await worker.evaluate(() => chrome.alarms.get("resume-sites")), undefined);
    await afterLoad(site, () => site.reload());
    assert.equal(await loaded(site), false, "blocking is back after the pause ends");

    // Hidden on this page: a list's hide can be peeked at, shown again and hidden again without a reload.
    const slot = () => site.locator(".ad-slot").evaluate((node) => getComputedStyle(node).display);
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    await site.evaluate(() => { globalThis.__sameDocument = 1; });
    await panelEval(`document.querySelector("#hidden-here").open = true`);
    const hiddenRows = () => panelEval(`[...document.querySelectorAll("#hidden-list li")].map((li) => li.textContent)`);
    const waitRows = async (check, label) => {
      const deadline = Date.now() + 10000;
      let rows;
      do {
        rows = await hiddenRows();
        if (rows && check(rows)) return rows;
        await delay(100);
      } while (Date.now() < deadline);
      assert.fail(`${label}: ${JSON.stringify(rows)}`);
    };
    await waitRows((rows) => rows.some((r) => r.startsWith("Section: “Advertisement”Hidden by your filter lists")), "list hide listed");
    const press = (label) => panelEval(`document.querySelector('#hidden-list button[aria-label="${label}"]').click()`);
    await press("Peek: Section: “Advertisement”");
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display !== "none");
    assert.match(await site.locator(".ad-slot").evaluate((node) => getComputedStyle(node).outlineStyle), /dashed/);
    await press("Peek: Section: “Advertisement”");
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    await press("Show again: Section: “Advertisement”");
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display !== "none");
    await waitRows((rows) => rows.some((r) => r.startsWith("Shown again · Section: “Advertisement”")), "shown row");
    const shownRule = async () => (await setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters))
      .split("\n").filter((line) => line.includes("#@#"));
    assert.deepEqual(await shownRule(), ["othernews.test#@#.ad-slot"]);
    await press("Hide again: Section: “Advertisement”");
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    assert.deepEqual(await shownRule(), []);
    assert.equal(await site.evaluate(() => globalThis.__sameDocument), 1, "no reload was needed");
    // Shown again stays after a reload, only on this site; Settings > My rules can hide it again.
    await press("Show again: Section: “Advertisement”");
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display !== "none");
    await site.reload();
    await delay(300);
    assert.notEqual(await slot(), "none", "a shown section stays visible after a reload");
    await other.reload();
    await other.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    // My rules names it by the words seen in the panel, not by its CSS class; the label goes with its line.
    const labels = () => setup.evaluate(async () => (await chrome.storage.local.get("settings")).settings.ruleLabels);
    assert.deepEqual(await labels(), { "othernews.test#@#.ad-slot": "Advertisement" });
    await setup.waitForFunction(() => document.querySelector("#shown").textContent.startsWith("Shown on othernews.test: “Advertisement”"));
    await setup.evaluate(() => document.querySelector('#shown button[aria-label="Hide again: “Advertisement” on othernews.test"]').click());
    await setup.waitForFunction(() => document.querySelector("#shown li.done"));
    assert.deepEqual(await shownRule(), []);
    assert.deepEqual(await labels(), {});
    await site.reload();
    await site.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    // Your own hide typed in another case: Show again removes that line, Hide again puts it back in place.
    const typed = "||ads.test^$image\nOtherNews.test##.sba-e2e-target\n||beacon.test^";
    const ownRules = () => setup.evaluate(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      return [settings.customFilters, settings.importedCosmetic.map((r) => `${r.hostname}##${r.selector}`)];
    });
    await setup.evaluate(async (customFilters) => {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customFilters,
        importedCosmetic: [{ hostname: "othernews.test", selector: ".sba-e2e-target" }] } });
      if (!response?.ok) throw new Error(response?.error);
    }, typed);
    await site.reload();
    await site.locator(".sba-e2e-target").waitFor({ state: "hidden" });
    await waitRows((rows) => rows.some((r) => r.startsWith("Section: “Promoted item”Hidden by you")), "typed hide listed");
    await press("Show again: Section: “Promoted item”");
    await site.locator(".sba-e2e-target").waitFor({ state: "visible" });
    assert.deepEqual(await ownRules(), ["||ads.test^$image\n||beacon.test^", []]);
    await press("Hide again: Section: “Promoted item”");
    await site.locator(".sba-e2e-target").waitFor({ state: "hidden" });
    assert.deepEqual(await ownRules(), [typed, ["othernews.test##.sba-e2e-target"]]);
    await browserSession.detach();
    console.log("PASS real side panel with site access: live counts after navigation and worker restart, server details, allow, allowed list and Block again, site switch, Settings sync, resume and undo, hidden sections peek/show/hide, tab guard");
  } finally {
    await live.close();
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
  // Everyone starts in Simple; Fine-tune and Developer tools are in Advanced.
  assert.equal(await extensionPage.isChecked('#mode input[value="simple"]'), true);
  assert.equal(await extensionPage.locator("#adjust").isVisible(), false);
  await extensionPage.check('#mode input[value="advanced"]');
  await extensionPage.waitForFunction(async () => (await chrome.storage.local.get("settings")).settings.mode === "advanced");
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
  assert.match(await waitForTitle(worker, tabId, "Right-click it and choose StanBlocksAds"), /blocked on this page/);
  const configured = await extensionPage.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: "GET_STATE" })).settings);
  assert.equal(configured.preset, "strict", "first-run settings should persist the chosen preset");
  assert.equal(configured.features.youtube, true, "strict enables optional YouTube filtering");
  assert.equal(configured.controls.distractions && configured.controls.devtools && !configured.controls.badge, true);
  assert.deepEqual([configured.features.pings, configured.features.params], [true, true], "strict blocks pings and tracking codes");
  // Simple mode says when an Advanced-only setting is on, and takes you to it.
  await extensionPage.check('#mode input[value="simple"]');
  await extensionPage.locator("#developer-on").waitFor();
  assert.match(await extensionPage.textContent("#developer-text"), /^Developer tools are on: /);
  assert.equal(await extensionPage.locator("#tools").isVisible(), false);
  await extensionPage.locator("#developer-on button").click();
  await extensionPage.locator("#tools[open]").waitFor();
  assert.equal(await extensionPage.isChecked('#mode input[value="advanced"]'), true);
  await extensionPage.waitForFunction(async () => (await chrome.storage.local.get("settings")).settings.mode === "advanced");
  // A quick switch back, before the first save finishes, is the mode shown and kept.
  await extensionPage.evaluate(() => {
    document.querySelector('#mode input[value="simple"]').click();
    document.querySelector('#mode input[value="advanced"]').click();
  });
  await delay(1000);
  assert.deepEqual(await extensionPage.evaluate(async () => [document.body.dataset.mode,
    (await chrome.storage.local.get("settings")).settings.mode]), ["advanced", "advanced"]);

  // Strict removes tracking codes from opened pages and blocks third-party pings. Negative controls:
  // other parameters stay, first-party pings and other request types still arrive.
  await page.goto(`${origin}/?utm_source=newsletter&fbclid=abc&id=5`);
  assert.equal(page.url(), `${origin}/?id=5`, "tracking codes are removed, other parameters kept");
  await page.goto(`${origin}/?id=6`);
  assert.equal(page.url(), `${origin}/?id=6`);
  await page.evaluate((port) => {
    navigator.sendBeacon(`http://pingsink.test:${port}/ping-third`, "x");
    navigator.sendBeacon("/ping-first", "x");
    void fetch(`http://pingsink.test:${port}/ping-fetch?utm_source=x`, { mode: "no-cors" });
  }, address.port);
  for (let wait = 0; pings.length < 2 && wait < 50; wait++) await delay(100);
  await delay(300);
  assert.deepEqual(pings.sort(), ["news.test/ping-first", "pingsink.test/ping-fetch?utm_source=x"],
    "the third-party ping is blocked; subrequests keep their parameters");

  // Sign-up and notification pop-ups: the bundled list blocks and hides only while its switch is on.
  const notices = await context.newPage();
  const noticeBlocked = notices.waitForEvent("requestfailed", (r) => r.url().endsWith("/notice.png"));
  await notices.goto(`${origin}/notices`);
  assert.equal((await noticeBlocked).failure().errorText, "net::ERR_BLOCKED_BY_CLIENT");
  await notices.locator(".push-prompt-box").waitFor({ state: "hidden" });
  assert.ok(await notices.locator("#content").isVisible());
  await extensionPage.uncheck("#distractions");
  await saveOptions();
  await extensionPage.waitForFunction(async () => !(await chrome.declarativeNetRequest.getEnabledRulesets()).includes("notifications"));
  // The bundled list follows the switch and has no Turn off button of its own.
  const noticeList = () => extensionPage.evaluate(() => ({
    row: [...document.querySelectorAll("#active-lists .row")].map((row) => row.textContent).find((text) => text.startsWith("Fanboy’s Notifications")),
    extra: document.querySelector("#extra-lists").textContent.includes("Notifications") }));
  assert.match((await noticeList()).row, /^Fanboy’s NotificationsOff · /);
  assert.equal((await noticeList()).extra, false);
  const noticeLoaded = notices.waitForEvent("requestfinished", (r) => r.url().endsWith("/notice.png"));
  await notices.reload();
  await noticeLoaded;
  await delay(300);
  assert.ok(await notices.locator(".push-prompt-box").isVisible(), "negative control: switch off, nothing hidden");
  await extensionPage.check("#distractions");
  await saveOptions();
  await extensionPage.waitForFunction(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).includes("notifications"));
  assert.match((await noticeList()).row, /^Fanboy’s NotificationsOn · /);
  // Sources and rule counts: the rule space in use, as Chrome counts it, against Chrome's own limits.
  const ruleSpaceShown = () => extensionPage.waitForFunction(async () => {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    const regex = rules.filter((rule) => rule.condition.regexFilter).length;
    const space = document.querySelector("#rule-space");
    return !space.hidden && space.textContent === `Chrome rule space: ${rules.length.toLocaleString()} of 30,000 added rules, ` +
      `${regex.toLocaleString()} of 1,000 pattern rules.`;
  });
  await ruleSpaceShown();
  // Turning the extension off and on empties session storage: Settings then reads the rules once.
  await extensionPage.evaluate(() => {
    document.querySelector("#rule-space").textContent = "";
    return chrome.storage.session.remove("ruleSpace");
  });
  await ruleSpaceShown();
  await notices.close();
  await page.goto(origin);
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
  await extensionPage.setInputFiles("#import", { name: "example.txt", mimeType: "text/plain",
    buffer: Buffer.from("||ads.test^$image\n@@||news.test/*^$document\nnews.test##.sba-e2e-target") });
  await extensionPage.waitForFunction(() => document.querySelector("#rules").value.includes("$document"));
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 3 rules."));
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
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 2 rules."));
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
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 2 rules."));
  await page.reload();
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<p class="local-rule">Late item</p>'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".local-rule")).display === "none");
  // A saved hide covers the site's subdomains, but no other site. Page cleanup must have run before each check.
  const nearby = await context.newPage();
  for (const [host, display] of [["www.news.test", "none"], ["othernews.test", "block"]]) {
    await nearby.goto(`http://${host}:${address.port}/`);
    await nearby.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
    await nearby.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<p class="local-rule">Late item</p>'));
    await delay(300);
    assert.equal(await nearby.locator(".local-rule").evaluate((node) => getComputedStyle(node).display), display, host);
  }
  await nearby.close();
  await extensionPage.fill("#rules", "||bad.test^$unknown");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent ===
    "Rules not saved. Line 1 isn’t supported: ||bad.test^$unknown. It uses an option StanBlocksAds can’t apply.");
  assert.match(await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters),
    /private-fixture\.test/);
  await extensionPage.fill("#rules", "");
  await extensionPage.click("#save-rules");
  await extensionPage.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 0 rules."));
  // Settings follows rules saved elsewhere (the panel, another window) and merges them into unsaved edits.
  const saveElsewhere = (customFilters, more = {}) => extensionPage.evaluate(async ([filters, extra]) => {
    const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customFilters: filters, ...extra } });
    if (!response?.ok) throw new Error(response?.error);
  }, [customFilters, more]);
  const secondSettings = await context.newPage();
  await secondSettings.goto(extensionPage.url());
  await secondSettings.waitForFunction(() => document.querySelector("#rules").value === "");
  await saveElsewhere("||elsewhere.test^");
  for (const view of [extensionPage, secondSettings]) await view.waitForFunction(() => document.querySelector("#rules").value === "||elsewhere.test^");
  await secondSettings.getByRole("link", { name: "My rules" }).click();
  await secondSettings.fill("#rules", "||draft.test^");
  await saveElsewhere("||elsewhere2.test^");
  await secondSettings.waitForFunction(() => document.querySelector("#rule-status").textContent ===
    "Your rules changed in the side panel or another window: 1 added. Your unsaved edits are kept.");
  assert.equal(await secondSettings.inputValue("#rules"), "||draft.test^\n||elsewhere2.test^", "unsaved edits stay, the other change is merged");
  // Turned-off filters changed elsewhere are merged too, so Save rules doesn't write the older text back.
  await saveElsewhere("||elsewhere2.test^", { disabledFilters: "||off.test^" });
  await secondSettings.waitForFunction(() => document.querySelector("#disabled").value === "||off.test^");
  await secondSettings.click("#save-rules");
  await secondSettings.waitForFunction(() => document.querySelector("#rule-status").textContent.startsWith("Saved 2 rules."));
  const savedFilters = () => extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customFilters);
  assert.equal(await savedFilters(), "||draft.test^\n||elsewhere2.test^");
  assert.equal(await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.disabledFilters), "||off.test^");
  await secondSettings.getByRole("button", { name: "Undo saving the rule editor" }).click();
  await secondSettings.waitForFunction(() => document.querySelector("#rule-status").textContent === "Your previous rules are back.");
  assert.equal(await savedFilters(), "||elsewhere2.test^");
  await secondSettings.close();
  await saveElsewhere("", { disabledFilters: "" });
  await extensionPage.waitForFunction(() => document.querySelector("#rules").value === "");
  await extensionPage.fill("#rules", "||discard.test^");
  await extensionPage.click("#discard-rules");
  assert.equal(await extensionPage.inputValue("#rules"), "");
  assert.equal(await extensionPage.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Undo discarding your changes");
  await extensionPage.getByRole("button", { name: "Undo discarding your changes" }).click();
  assert.equal(await extensionPage.inputValue("#rules"), "||discard.test^");
  assert.equal(await extensionPage.textContent("#editor-state"), "Unsaved changes");
  await extensionPage.click("#discard-rules");

  // My rules in Simple mode: add a rule in plain words, refuse duplicates, remove and undo in place.
  // Switching in another Settings window does the same full switch here, Advanced-only kind included.
  await extensionPage.check('input[name="kind"][value="prefix"]');
  const otherSettings = await context.newPage();
  await otherSettings.goto(extensionPage.url());
  await otherSettings.waitForFunction(() => document.body.dataset.mode === "advanced");
  await otherSettings.check('#mode input[value="simple"]');
  await extensionPage.waitForFunction(() => document.body.dataset.mode === "simple");
  assert.equal(await extensionPage.isChecked('input[name="kind"][value="block"]'), true, "an Advanced-only kind resets in Simple");
  assert.equal(await extensionPage.textContent("#mode-status"), "Simple settings shown, as chosen in another Settings window.");
  await otherSettings.close();
  await extensionPage.locator("#editor-box").waitFor({ state: "hidden" });
  await extensionPage.fill("#server", "not a site");
  assert.equal(await extensionPage.textContent("#add-error"), "", "no error while typing");
  await extensionPage.locator("#server").press("Tab");
  assert.equal(await extensionPage.textContent("#add-error"), "“not a site” is not a web address. Type it like popads.net.");
  assert.equal(await extensionPage.getAttribute("#server", "aria-invalid"), "true");
  assert.ok(await extensionPage.locator("#add-button").isDisabled());
  await extensionPage.fill("#server", "https://popads.test/banner?id=1");
  assert.equal(await extensionPage.textContent("#add-preview"), "Blocks everything from popads.test and its subdomains, on every site.");
  await extensionPage.getByRole("button", { name: "Block popads.test" }).click();
  await extensionPage.locator("#add-done li", { hasText: "Added: Blocked everywhere: popads.test." }).waitFor();
  assert.equal(await savedFilters(), "||popads.test^");
  assert.match(await extensionPage.textContent("#blocked-by-you"), /^Blocked everywhere: popads\.test/);
  // Already blocked: said before the click, and Add stays off.
  await extensionPage.fill("#server", "popads.test");
  await extensionPage.waitForFunction(() => document.querySelector("#add-preview").textContent === "popads.test is already blocked everywhere.");
  assert.ok(await extensionPage.locator("#add-button").isDisabled());
  await extensionPage.fill("#server", "adserver.test");
  await extensionPage.waitForFunction(() => document.querySelector("#add-preview").textContent ===
    "adserver.test is already blocked everywhere by your filter lists (EasyList). Nothing to add.");
  assert.ok(await extensionPage.locator("#add-button").isDisabled());
  await extensionPage.fill("#server", "");
  assert.equal(await savedFilters(), "||popads.test^", "refused additions change nothing");
  await extensionPage.getByRole("button", { name: "Stop blocking: popads.test" }).click();
  await extensionPage.locator("#blocked-by-you li.done", { hasText: "popads.test is no longer blocked by you." }).waitFor();
  assert.equal(await savedFilters(), "");
  await extensionPage.getByRole("button", { name: /^Undo: popads\.test is no longer blocked/ }).click();
  await extensionPage.getByRole("button", { name: "Stop blocking: popads.test" }).waitFor();
  assert.equal(await extensionPage.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Stop blocking: popads.test");
  assert.equal(await extensionPage.textContent("#rules-announce"), "Undone. popads.test is back as it was.");
  assert.equal(await savedFilters(), "||popads.test^");
  await extensionPage.getByRole("button", { name: "Undo: Added: Blocked everywhere: popads.test." }).click();
  await extensionPage.waitForFunction(async () => (await chrome.storage.local.get("settings")).settings.customFilters === "");
  // Find a rule: shown with 6 or more rules; matches what a row says or its rule text; an emptied list says so.
  const saveRuleText = (customFilters) => extensionPage.evaluate(async (customFilters) => {
    // The Undo just above may still be saving; retry on a revision conflict.
    for (let attempt = 0; ; attempt++) {
      const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      const response = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customFilters } });
      if (response?.ok) return;
      if (attempt > 10) throw new Error(response?.error);
      await new Promise((done) => setTimeout(done, 200));
    }
  }, customFilters);
  const shownRules = () => extensionPage.evaluate(() => [...document.querySelectorAll("#customize .rules li:not([hidden])")]
    .filter((li) => li.matches(".rule, .no-match")).map((li) => `${li.closest("ul").id}: ${li.querySelector("p")?.textContent ?? li.textContent}`));
  await saveRuleText(["||one.test^", "||two.test^", "||three.test^", "@@||cdn.test^$domain=news.test", "news.test##.promo", "@@||off.test^$document"].join("\n"));
  await extensionPage.locator("#rule-search").waitFor();
  await extensionPage.fill("#rule-search", "TWO");
  assert.deepEqual(await shownRules(), ["off-sites: No rules match.", "allowed: No rules match.", "blocked-by-you: Blocked everywhere: two.test",
    "hidden-sections: No rules match."]);
  await extensionPage.fill("#rule-search", "$domain=");
  assert.deepEqual((await shownRules()).filter((row) => !row.endsWith("No rules match.")), ["allowed: Allowed on news.test: cdn.test (Example CDN)"]);
  await extensionPage.fill("#rule-search", "");
  assert.equal((await shownRules()).length, 6);
  await saveRuleText("");
  await extensionPage.locator("#rule-search-box").waitFor({ state: "hidden" });
  await extensionPage.check('#mode input[value="advanced"]');

  const secondTab = await context.newPage();
  await secondTab.goto(`${origin}/control`);
  const before = imageRequests;
  assert.ok(before > 0, "control image should be fetched before the test");
  // Keep the panel's port, so the test can deliver a right-click menu action the way the worker does.
  await worker.evaluate((id) => chrome.runtime.onConnect.addListener((port) => {
    if (port.name === `editor:${id}`) globalThis.panelPort = port;
  }), tabId);
  const panelPage = await context.newPage();
  await panelPage.goto(`chrome-extension://${extensionId}/panel.html?tabId=${tabId}`);
  panelPage.on("dialog", (dialog) => dialog.accept());
  await panelPage.locator("#breakdown").waitFor();
  assert.equal(await panelPage.textContent("#threats-count"), "Not checked");
  assert.equal(await panelPage.locator("#stop-pick").isHidden(), true, "nothing to cancel before picking");
  await panelPage.getByRole("switch", { name: "Blocking on this site" }).click();
  await panelPage.getByRole("switch", { name: "Paused on this site" }).waitFor();
  await page.waitForLoadState();
  assert.ok(await page.locator(".ad-slot").isVisible());
  assert.ok(await panelPage.locator("#pick").isDisabled());
  assert.match(await waitForTitle(worker, tabId, "Paused on this site"), /turn blocking back on/);
  await panelPage.getByRole("switch", { name: "Paused on this site" }).click();
  await panelPage.getByRole("switch", { name: "Blocking on this site" }).waitFor();
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".ad-slot")).display === "none");
  await panelPage.locator("#page-tools > summary").click();
  await page.locator(".sba-e2e-target").click({ button: "right" });
  const picked = await panelPage.evaluate(async (id) => {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ["picker.js"] });
    return chrome.tabs.sendMessage(id, { type: "PICK_CONTEXT" });
  }, tabId);
  assert.equal(picked.selected, true);
  await panelPage.waitForFunction(() => document.querySelector("#selector").value.includes("sba-e2e-target"));
  assert.ok(await page.locator(".sba-e2e-target").isVisible());
  // A right-click selection can be cancelled; then nothing is left to cancel and focus returns to Pick an ad.
  assert.equal(await panelPage.textContent("#stop-pick"), "Cancel selection");
  await panelPage.click("#stop-pick");
  assert.equal(await panelPage.locator("#stop-pick").isHidden(), true);
  assert.equal(await panelPage.evaluate(() => document.activeElement?.id), "pick");
  await panelPage.click("#pick");
  await panelPage.waitForFunction(() => document.querySelector("#status").textContent.includes("Click an item"));
  assert.equal(await panelPage.textContent("#stop-pick"), "Stop picking");
  // Escape on the page stops picking, and the button goes away again.
  await page.keyboard.press("Escape");
  await panelPage.waitForFunction(() => document.querySelector("#status").textContent === "Picking cancelled." &&
    document.querySelector("#stop-pick").hidden);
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
  await panelPage.getByRole("button", { name: "Pick an ad" }).click();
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
  // The panel lists the user's own hide first; Show again removes it, Hide again restores it, without a reload.
  await panelPage.locator("#hidden-here > summary").click();
  const ownRow = panelPage.locator("#hidden-list li").first();
  await ownRow.filter({ hasText: "Section: “Promoted item”Hidden by you" }).waitFor();
  await panelPage.getByRole("button", { name: "Show again: Section: “Promoted item”" }).click();
  await page.locator(".sba-e2e-target").waitFor({ state: "visible" });
  assert.equal((await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customCosmetic)).length, 0);
  await panelPage.getByRole("button", { name: "Hide again: Section: “Promoted item”" }).click();
  await page.locator(".sba-e2e-target").waitFor({ state: "hidden" });
  assert.deepEqual((await extensionPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings.customCosmetic))
    .map((rule) => [rule.hostname, rule.selector, rule.label]), [["news.test", "article.sba-e2e-target", "Promoted item"]]);
  await panelPage.locator("#hidden-here > summary").click();
  await panelPage.getByRole("button", { name: "Undo", exact: true }).click();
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
  await framedPanel.locator("#page-tools > summary").click();
  await framedPanel.getByRole("button", { name: "Pick an ad" }).click();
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
  // Chrome routes a click to a cross-site frame using the last composited hit-test data; let a
  // fresh frame render after the style change, and retry if the first click was routed stale.
  for (let attempt = 0; !stripClicks && attempt < 3; attempt++) {
    await framed.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await framed.mouse.click(...stripPoint);
    for (let wait = 0; !stripClicks && wait < 10; wait++) await framed.waitForTimeout(100);
  }
  assert.equal(stripClicks, 1, "frames are clickable again once picking stops");
  assert.equal(await framedPanel.inputValue("#selector"), "", "the stopped picker did not capture the click");
  await framedPanel.close();
  await framed.close();

  // Container and Narrow stay on the picked card; a new pick never inherits the previous ad server.
  const cards = await context.newPage();
  await cards.goto(`${origin}/cards`);
  const cardsTab = await worker.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, `${origin}/cards`);
  const cardsPanel = await context.newPage();
  await cardsPanel.goto(`chrome-extension://${extensionId}/panel.html?tabId=${cardsTab}`);
  await cardsPanel.locator("#page-tools > summary").click();
  const pickOn = async (selector) => {
    await cardsPanel.getByRole("button", { name: "Pick an ad" }).click();
    await cardsPanel.waitForFunction(() => document.querySelector("#status").textContent.includes("Click an item"));
    await cards.bringToFront();
    await cards.locator(selector).click();
    await cardsPanel.waitForFunction(() => document.querySelector("#selector").value);
    assert.match(await cardsPanel.textContent("#status"), /^Selection ready/);
  };
  await pickOn("#banner");
  assert.equal(await cardsPanel.inputValue("#hostname"), "cdn.test", "picking an image fills in its server");
  await cardsPanel.click("#stop-pick");
  await pickOn("#promo");
  assert.equal(await cardsPanel.inputValue("#selector"), "#promo");
  assert.equal(await cardsPanel.inputValue("#hostname"), "", "a text pick clears the server inferred from the image");
  assert.equal(await cardsPanel.textContent("#network-summary"), "Enter the ad server to continue.");
  await cardsPanel.click("#wider");
  await cardsPanel.waitForFunction(() => document.querySelector("#selector").value !== "#promo");
  assert.equal(await cardsPanel.textContent("#matches"), "1 matching element");
  await cardsPanel.click("#before-after");
  await cards.locator(".card").nth(1).waitFor({ state: "hidden" });
  assert.ok(await cards.locator(".card").first().isVisible(), "negative control: the real story stays visible");
  await cardsPanel.click("#narrower");
  await cardsPanel.waitForFunction(() => document.querySelector("#selector").value === "#promo");
  await cards.locator(".card").nth(1).waitFor({ state: "visible" });
  await cardsPanel.click("#stop-pick");
  await cardsPanel.close();
  await cards.close();

  await panelPage.locator("#network summary").click();
  assert.ok(await panelPage.locator("#test-network").isDisabled(), "no server, nothing to try");
  await panelPage.locator("#hostname").fill("ads.test/");
  assert.match(await panelPage.textContent("#network-summary"), /Use only the server name/);
  assert.ok(await panelPage.locator("#test-network").isDisabled());
  await panelPage.locator("#hostname").fill("ads.test");
  assert.equal(await panelPage.textContent("#network-summary"), "Blocks images from ads.test on news.test.");
  assert.ok(await panelPage.locator("#save-network").isHidden(), "Keep appears only after a try");
  const beforeTest = imageRequests;
  const blockedImage = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/pixel.png"));
  await panelPage.getByRole("button", { name: "Try it: reload this tab" }).click();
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
  assert.ok(await panelPage.locator("#tried-question").isVisible());
  assert.equal(await panelPage.textContent("#cancel-network"), "Discard");
  await panelPage.getByRole("button", { name: "Keep blocking on news.test" }).click();
  await panelPage.waitForFunction(() =>
    document.getElementById("status")?.textContent?.includes("Now blocking images from ads.test on news.test in every tab"),
  );
  assert.ok(await panelPage.locator("#test-network").isVisible(), "the form is ready for another source");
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
  await panelPage.waitForFunction(() => /^\d+ requests? blocked on this page$/.test(document.querySelector("#total").textContent) &&
    Boolean(document.querySelector('#blocked li[data-host="ads.test"]')));
  assert.ok(await panelPage.locator("#breakdown").isVisible(), await panelPage.innerText("#blocked"));
  const split = await panelPage.evaluate(() => {
    const n = (id) => Number(document.getElementById(id)?.textContent) || 0;
    return { sum: n("ads-count") + n("trackers-count") + n("threats-count") + n("other-count") + n("unsorted-count"),
      total: Number(document.getElementById("total").textContent.match(/^\d+/)[0]) };
  });
  assert.equal(split.sum, split.total, `the groups add up to the live total: ${JSON.stringify(split)}`);
  assert.ok(await panelPage.locator("#sources-box").isHidden(), "grouped servers replace the flat list");
  const group = await panelPage.evaluate(() => [...document.querySelectorAll("#breakdown li[data-group]")]
    .find((li) => li.querySelector('li[data-host="ads.test"]'))?.dataset.group);
  assert.ok(group, "ads.test is listed under a type");
  const allowInGroup = panelPage.locator(`#breakdown li[data-group="${group}"]`).getByRole("button", { name: "Allow ads.test on news.test" });
  assert.ok(await allowInGroup.isHidden(), "groups start closed");
  await panelPage.locator(`#breakdown summary[data-group="${group}"]`).focus();
  await panelPage.keyboard.press("Enter");
  await allowInGroup.waitFor();
  const inGroup = await panelPage.evaluate((g) => {
    const li = document.querySelector(`#breakdown li[data-group="${g}"]`);
    return { row: Number(li.querySelector(".n").textContent),
      items: [...li.querySelectorAll(".sources .count")].reduce((sum, n) => sum + Number(n.textContent), 0) };
  }, group);
  assert.equal(inGroup.items, inGroup.row, "a type's servers add up to its count");
  // Right-click "Allow this ad" on the page: the panel opens a type again and focuses its first Allow button.
  await panelPage.locator(`#breakdown summary[data-group="${group}"]`).click();
  assert.ok(await allowInGroup.isHidden());
  await worker.evaluate(() => globalThis.panelPort.postMessage({ type: "ALLOW_CONTEXT", frameId: 0 }));
  await panelPage.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Allow "));
  assert.ok(await allowInGroup.isVisible(), "the type holding the blocked server opens");
  assert.match(await panelPage.textContent("#status"), /^Choose what to allow on this site\./);
  const tooltip = await waitForTitle(worker, tabId, "Most from ads.test");
  assert.match(tooltip, /news\.test\n\d+ requests? blocked on this page\nMost from ads\.test \(\d+\)/);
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
  console.log("PASS setup, Simple/Advanced, tracking codes, third-party pings, notification pop-ups, cookie toggle/scroll unlock, rule editor merge and undo, My rules add/refuse/undo, visual select/preview/save, hidden by you, tab-scoped network test, persistent site rule and undo");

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
  // YouTube's newer player names the button .ytp-skip-ad-button.
  await video.evaluate(() => {
    document.querySelector("#skip").remove();
    document.querySelector(".html5-video-player").insertAdjacentHTML("beforeend",
      '<button id="skip-new" class="ytp-skip-ad-button" onclick="this.textContent=Number(this.textContent)+1">0</button>');
  });
  await video.waitForFunction(() => document.querySelector("#skip-new").textContent === "1");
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
