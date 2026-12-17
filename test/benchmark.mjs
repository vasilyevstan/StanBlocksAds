import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixtures, heldOut } from "./fixtures/quality.mjs";

export async function localResources(scratch) {
  const key = join(scratch, "fixture.key");
  const cert = join(scratch, "fixture.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", key, "-out", cert], { stdio: "pipe" });
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    if (!fixtureResponse(request, response)) response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return server;
}

export function fixtureResponse(request, response) {
  if (request.url.endsWith(".js")) {
    response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", "timing-allow-origin": "*" });
    response.end("window.loaded = (window.loaded || 0) + 1;");
    return true;
  }
  const fixture = [...fixtures, ...heldOut].find(([name]) => request.url === `/quality/${name}`);
  if (!fixture) return false;
  const [name, ad, tracker, slot] = fixture;
  const scripts = [ad, tracker, "static.test/ui.js"].filter(Boolean);
  const box = slot ? `<aside class="${slot}">Paid placement</aside>` : "";
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(`<!doctype html><title>${name}</title>
    ${scripts.map((s) => `<script src="https://${s}"></script>`).join("")}
    <nav><a href="#end">Details</a></nav>
    <form><input type="search" required><button>Search</button></form>
    <button id="cart" onclick="this.textContent='Added'">Add to cart</button>
    <section class="advertisement-policy">Advertising policy</section>
    <main>${Array.from({ length: 80 }, (_, i) => `<article class="story"><h2>Item ${i}</h2><p>Independent editorial content.</p></article>`).join("")}</main>
    ${name === "feed" ? `<script>setTimeout(()=>document.body.insertAdjacentHTML("afterbegin",'${box}'),10)</script>` : box}
    <footer id="end">Details</footer>
    <script>document.forms[0].onsubmit=e=>{e.preventDefault();document.title=e.target.elements[0].value}</script>`);
  return true;
}

async function verify(page, fixture, port, baseline) {
  const [name, ad, tracker, slot] = fixture;
  const failed = new Map();
  const loaded = new Set();
  const onFailed = (r) => failed.set(r.url(), r.failure().errorText);
  const onResponse = (r) => { if (r.ok()) loaded.add(r.url()); };
  page.on("requestfailed", onFailed);
  page.on("response", onResponse);
  await page.goto(`http://${name}.test:${port}/quality/${name}`);
  page.off("requestfailed", onFailed);
  page.off("response", onResponse);
  const outcome = {};
  for (const [kind, path] of Object.entries({ ad, tracker, content: "static.test/ui.js" })) {
    if (!path) continue;
    const url = `https://${path}`;
    const blocked = failed.get(url) === "net::ERR_BLOCKED_BY_CLIENT";
    assert.ok(loaded.has(url) || (!baseline && blocked), `${name} ${url}: ${failed.get(url) ?? "missing"}`);
    outcome[kind] = blocked;
  }
  if (slot) {
    await page.waitForSelector("aside", { state: "attached" });
    if (!baseline) await page.waitForTimeout(150);
    outcome.hidden = !(await page.locator("aside").isVisible());
    if (baseline) assert.equal(outcome.hidden, false);
  }
  assert.ok(await page.locator("article").first().isVisible());
  assert.ok(await page.locator(".advertisement-policy").isVisible());
  await page.fill("input", "result");
  await page.click("form button", { timeout: 3000 });
  assert.equal(await page.title(), "result");
  await page.click("#cart", { timeout: 3000 });
  assert.equal(await page.textContent("#cart"), "Added");
  await page.click("nav a", { timeout: 3000 });
  await page.waitForFunction(() => location.hash === "#end" && scrollY > 0);
  if (name === "video") {
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = canvas.captureStream();
      document.body.append(video);
      canvas.getContext("2d").fillRect(0, 0, 8, 8);
      await video.play();
      if (video.paused || !video.getClientRects().length) throw new Error("Playback unavailable");
      video.srcObject.getTracks().forEach((track) => track.stop());
    });
  }
  return outcome;
}

async function measure(page, url) {
  await page.goto(url);
  return page.evaluate(() => {
    const [nav] = performance.getEntriesByType("navigation");
    const resources = performance.getEntriesByType("resource").filter((r) => r.name.startsWith("https:"));
    return {
      ms: nav.loadEventEnd - nav.startTime,
      heapKB: performance.memory.usedJSHeapSize / 1024,
      requests: resources.length + 1,
      bytes: nav.transferSize + resources.reduce((sum, r) => sum + r.transferSize, 0),
    };
  });
}

function stats(samples) {
  const sorted = (key) => samples.map((s) => s[key]).sort((a, b) => a - b);
  const median = (key) => (sorted(key)[9] + sorted(key)[10]) / 2;
  return { median: median("ms"), p95: sorted("ms")[18], mainThreadMs: median("taskMs"),
    heapKB: median("heapKB"), requests: median("requests"), bytes: median("bytes") };
}

export async function benchmark(page, options, port, report, args) {
  assert.equal(report.fixtures, false, "Benchmark requires a public-list build");
  const browser = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
    viewport: page.viewportSize(), ignoreHTTPSErrors: true, args });
  try {
    const base = await browser.newPage();
    const sessions = new Map();
    for (const target of [base, page]) {
      const session = await target.context().newCDPSession(target);
      await session.send("Performance.enable");
      sessions.set(target, session);
    }
    const taskTime = async (target) => (await sessions.get(target).send("Performance.getMetrics"))
      .metrics.find((m) => m.name === "TaskDuration").value * 1000;
    console.log("quality v1", browser.browser().version(), report.lists.map((r) => [r.id, r.sha256]), "static remaining", report.remainingStaticRules);
    for (const fixture of [...fixtures, ...heldOut]) await verify(base, fixture, port, true);
    for (const preset of ["conservative", "balanced", "strict"]) {
      await options.reload();
      await options.locator(`input[value="${preset}"]`).check();
      await options.click("#save");
      await options.waitForFunction(() => document.querySelector("#status").textContent.includes("Settings saved"));
      await options.waitForFunction(async (level) => {
        const active = await chrome.declarativeNetRequest.getEnabledRulesets();
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        return active.includes("ads") && active.includes("trackers") === (level !== "conservative") &&
          active.includes("cookies") === (level === "strict") &&
          scripts.some((s) => s.id === "saved-cosmetics") === (level !== "conservative");
      }, preset);
      const enabled = await options.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets());
      await page.bringToFront();
      const results = {};
      for (const fixture of fixtures) {
        const [name] = fixture;
        results[name] = await verify(page, fixture, port, false);
        const url = `http://${name}.test:${port}/quality/${name}`;
        const samples = new Map([[base, []], [page, []]]);
        for (let i = -2; i < 20; i++) {
          for (const target of (i % 2 ? [page, base] : [base, page])) {
            const sample = await measure(target, url);
            await target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            sample.taskMs = await taskTime(target);
            if (i >= 0) samples.get(target).push(sample);
          }
        }
        const off = stats(samples.get(base));
        const on = stats(samples.get(page));
        console.log(preset, name, JSON.stringify({ off, on, overhead: (on.median / off.median - 1) * 100 },
          (_, value) => typeof value === "number" ? Number(value.toFixed(2)) : value));
      }
      console.log(preset, enabled, "20 pairs/page; critical journeys passed");
      summarize("regression", results);
      const unseen = {};
      for (const fixture of heldOut) unseen[fixture[0]] = await verify(page, fixture, port, false);
      summarize("previously held-out", unseen);
    }

    function summarize(label, results) {
      for (const kind of ["ad", "tracker", "hidden", "content"]) {
        const cases = Object.keys(results).filter((name) => kind in results[name]);
        const matches = cases.filter((name) => results[name][kind]);
        console.log(`${label} ${kind} ${matches.length}/${cases.length}`, kind === "content" ? "false positives" : "misses",
          kind === "content" ? matches : cases.filter((name) => !matches.includes(name)));
      }
    }
  } finally {
    await browser.close();
  }
}
