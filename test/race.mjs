import { createServer } from "node:http";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

// Temporary measurement: parser-time image loads on a site with a $document exception.
const scratch = await mkdtemp(join(tmpdir(), "race-"));
const ext = join(scratch, "ext");
await cp(resolve("dist"), ext, { recursive: true });
const manifestPath = join(ext, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.host_permissions = ["http://*/*", "https://*/*"];
delete manifest.optional_host_permissions;
await writeFile(manifestPath, JSON.stringify(manifest));
const server = createServer((request, response) => {
  if (request.url.startsWith("/pixel.png")) {
    response.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" });
    response.end(Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64"));
    return;
  }
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(`<html><body><main id="content">Legitimate article</main><div class="ad-slot">Advertisement</div><img id="pixel" src="http://ads.test:${server.address().port}/pixel.png"></body></html>`);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://news.test:${server.address().port}`;
const context = await chromium.launchPersistentContext(join(scratch, "profile"), {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--host-resolver-rules=MAP * 127.0.0.1", "--no-proxy-server"],
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);
  const page = await context.newPage();
  await page.goto(origin);
  const save = (filters) => options.evaluate(async (customFilters) => {
    const { settings } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    const result = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { ...settings, customFilters } });
    if (!result?.ok) throw new Error(result?.error);
  }, filters);
  const loaded = () => page.locator("#pixel").evaluate((img) => img.naturalWidth > 0);
  const afterSave = [0, 0];
  const cycles = 20;
  for (let cycle = 0; cycle < cycles; cycle++) {
    await save("||ads.test^$image");
    await page.goto(origin);
    await save("||ads.test^$image\n@@||news.test/*^$document");
    for (const [index, path] of ["/", "/nested/article"].entries()) {
      await page.goto(origin + path);
      if (!await loaded()) afterSave[index]++;
    }
  }
  let steady = 0;
  const steadyRuns = 40;
  for (let i = 0; i < steadyRuns; i++) {
    await page.goto(`${origin}/${i % 2 ? "nested/article" : ""}`);
    if (!await loaded()) steady++;
  }
  console.log(`RATE ${process.env.VARIANT ?? "?"} after-save "/" ${afterSave[0]}/${cycles}, after-save "/nested/article" ${afterSave[1]}/${cycles}, steady ${steady}/${steadyRuns}`);
} finally {
  await context.close();
  server.close();
}
