import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const cache = new URL("../lists/cache/", import.meta.url);
const sources = [
  ["easylist", "https://easylist.to/easylist/easylist.txt"],
  ["easyprivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  ["cookies", "https://secure.fanboy.co.nz/fanboy-cookiemonster.txt"],
  ["notifications", "https://secure.fanboy.co.nz/fanboy-notifications.txt"],
];
await mkdir(cache, { recursive: true });

for (const [name, url] of sources) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const content = await response.text();
  if (content.length < 1000 || !/^\[Adblock Plus (?:1\.1|2\.0)\]/.test(content)) {
    throw new Error(`${name}: response is not a valid filter list`);
  }
  const hash = createHash("sha256").update(content).digest("hex");
  const old = await readFile(new URL(`${name}.sha256`, cache), "utf8").catch(() => "");
  const oldHash = old.trim();
  const oldContent = oldHash ? await readFile(new URL(`${name}.txt`, cache), "utf8").catch(() => "") : "";
  const oldValid = oldContent && createHash("sha256").update(oldContent).digest("hex") === oldHash;
  await writeFile(new URL(`${name}.txt`, cache), content);
  await writeFile(new URL(`${name}.sha256`, cache), `${hash}\n`);
  await writeFile(new URL(`${name}.source.json`, cache), JSON.stringify({
    source: url, fetchedAt: new Date().toISOString(), sha256: hash,
    previousSha256: oldValid ? oldHash : null,
  }, null, 2) + "\n");
  console.log(`${name}: ${content.split(/\r?\n/).length - 1} lines, sha256 ${hash}`);
}

// Ghostery's Tracker Database names who runs a blocked server (CC BY-NC-SA 4.0, see CREDITS).
const trackerdb = "https://github.com/ghostery/trackerdb/releases/latest/download/trackerdb.json";
const response = await fetch(trackerdb, { signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`trackerdb: HTTP ${response.status}`);
const content = await response.text();
const parsed = JSON.parse(content);
if (Object.keys(parsed.domains ?? {}).length < 1000 || !parsed.patterns || !parsed.organizations || !parsed.categories) {
  throw new Error("trackerdb: response is not the Ghostery Tracker Database");
}
const hash = createHash("sha256").update(content).digest("hex");
await writeFile(new URL("trackerdb.json", cache), content);
// Record the stable release address, not the signed, expiring download it redirects to.
await writeFile(new URL("trackerdb.source.json", cache), JSON.stringify({
  source: trackerdb, fetchedAt: new Date().toISOString(), sha256: hash,
}, null, 2) + "\n");
console.log(`trackerdb: ${Object.keys(parsed.domains).length} domains, sha256 ${hash}`);
