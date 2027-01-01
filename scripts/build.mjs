import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { compactTrackerDb } from "../src/shared/entities.ts";
import { convertFilters, indexCosmetics, packNetworkRules, safeNetworkRules } from "../src/shared/filters.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(root, "lists/cache");
const stage = join(root, ".stage");
const dist = join(root, "dist");
const previous = join(root, ".previous");
const definitions = [
  ["ads", "easylist", "EasyList", "https://easylist.to/easylist/easylist.txt"],
  ["trackers", "easyprivacy", "EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  ["cookies", "cookies", "EasyList Cookie List", "https://secure.fanboy.co.nz/fanboy-cookiemonster.txt"],
  ["notifications", "notifications", "Fanboy's Notifications", "https://secure.fanboy.co.nz/fanboy-notifications.txt"],
];
// Lists whose hiding rules get their own index, loaded only while their switch is on.
const separate = new Set(["notifications"]);

function hash(text) {
  return createHash("sha256").update(text).digest("hex");
}

const fixtures = process.argv.includes("--fixtures");
if (!fixtures) await import("./fetch-lists.mjs");
await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, "rules"), { recursive: true });
const ruleResources = [];
const reports = [];
let cosmeticRules = [];
const separateRules = new Map();
let regexCount = 0;

for (const [id, file, title, source] of definitions) {
  const text = await readFile(join(fixtures ? join(root, "test/fixtures") : cache, `${file}.txt`), "utf8");
  const conversion = convertFilters(text);
  const safe = safeNetworkRules(conversion);
  const selected = packNetworkRules(safe);
  if (!selected.length && (id !== "cookies" || !conversion.cosmetic.length)) {
    throw new Error(`${title}: no usable filters`);
  }
  for (const [i, rule] of selected.entries()) {
    const c = rule.condition;
    if (c.regexFilter) regexCount++;
    if (rule.id !== i + 1 || !rule.action.type || !(c.urlFilter || c.requestDomains?.length || c.regexFilter) ||
        (c.urlFilter && /[^\x20-\x7e]/.test(c.urlFilter))) throw new Error(`${id}: invalid rule ${rule.id}`);
  }
  if (separate.has(id)) separateRules.set(id, conversion.cosmetic);
  else if (conversion.cosmetic.length) {
    cosmeticRules.push(...conversion.cosmetic.map((rule) => ({ ...rule, list: id })));
  }
  if (selected.length) {
    await writeFile(join(stage, "rules", `${id}.json`), JSON.stringify(selected));
    // Chrome resets enabled lists to these flags on every update, before the worker runs: keep the
    // default protection on through that gap. The worker then applies the user's own choice.
    ruleResources.push({ id, enabled: id === "ads" || id === "trackers", path: `rules/${id}.json` });
  }
  reports.push({
    id, title, source: fixtures ? `test/fixtures/${file}.txt` : source,
    sha256: hash(text), sourceLines: text.split(/\r?\n/).length,
    networkParsed: conversion.network.length, networkBuilt: selected.length,
    nonBlockIds: selected.filter((rule) => rule.action.type !== "block").map((rule) => rule.id),
    networkCovered: safe.length, withheldForExceptions: conversion.network.length - safe.length,
    cosmeticsParsed: conversion.cosmetic.length, skipped: conversion.skipped,
  });
}
const total = reports.reduce((sum, item) => sum + item.networkBuilt, 0);
if (total > 30_000 || regexCount > 1000) throw new Error(`Chrome allocation exceeded: ${total} static, ${regexCount} regex`);
cosmeticRules = [...new Map(cosmeticRules.map((rule) =>
  [`${rule.list}\0${rule.selector}\0${rule.include.join(",")}\0${rule.exclude.join(",")}\0${rule.exception}\0${rule.off ?? ""}`, rule],
)).values()];

const index = indexCosmetics(cosmeticRules);
await writeFile(join(stage, "rules/cosmetics.json"), JSON.stringify(index));
let separateCount = 0;
for (const [id, rules] of separateRules) {
  const unique = [...new Map(rules.map((rule) =>
    [`${rule.selector}\0${rule.include.join(",")}\0${rule.exclude.join(",")}\0${rule.exception}\0${rule.off ?? ""}`, rule])).values()];
  separateCount += unique.length;
  await writeFile(join(stage, "rules", `${id}-cosmetics.json`), JSON.stringify(indexCosmetics(unique)));
}

// Who runs each server, for the side panel and My rules (adapted from Ghostery's Tracker Database).
const trackerDbFile = fixtures ? join(root, "test/fixtures/trackerdb.json") : join(cache, "trackerdb.json");
const trackerDbText = await readFile(trackerDbFile, "utf8");
const entities = compactTrackerDb(JSON.parse(trackerDbText));
if (!fixtures && Object.keys(entities.d).length < 1000) throw new Error("Tracker Database: too few domains");
await mkdir(join(stage, "data"));
await writeFile(join(stage, "data/entities.json"), JSON.stringify(entities));
const entitiesSource = fixtures ? "test/fixtures/trackerdb.json"
  : JSON.parse(await readFile(join(cache, "trackerdb.source.json"), "utf8")).source;

const manifest = JSON.parse(await readFile(join(root, "src/manifest.json"), "utf8"));
manifest.declarative_net_request.rule_resources = ruleResources;
await mkdir(join(stage, "icons"));
for (const file of new Set([...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)])) {
  await copyFile(join(root, "src", file), join(stage, file));
}
await writeFile(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
// One build time for the report and the version line in the page footers.
const builtAt = new Date().toISOString();
await writeFile(join(stage, "report.json"), JSON.stringify({
  generatedAt: builtAt,
  chromeMinimumVersion: manifest.minimum_chrome_version,
  totalStaticRules: total, regexCount, remainingStaticRules: 30_000 - total, fixtures,
  guaranteedStaticRuleBudget: 30_000,
  genericCosmeticSelectors: cosmeticRules.filter((rule) => !rule.include.length && !rule.exception).length,
  lists: reports,
  entities: {
    source: entitiesSource, sha256: hash(trackerDbText), license: "CC BY-NC-SA 4.0",
    domains: Object.keys(entities.d).length, trackers: Object.keys(entities.p).length,
    organizations: Object.keys(entities.o).length,
  },
}, null, 2) + "\n");
await copyFile(join(root, "CREDITS"), join(stage, "CREDITS"));
await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
for (const file of ["panel.html", "options.html", "devtools.html", "ui.css"]) {
  await copyFile(join(root, "src", file), join(stage, file));
}
const entries = {
  background: join(root, "src/background/sw.ts"),
  panel: join(root, "src/ui/panel.ts"),
  options: join(root, "src/ui/options.ts"),
  picker: join(root, "src/content/picker.ts"),
  cosmetic: join(root, "src/content/cosmetic.ts"),
  youtube: join(root, "src/content/youtube.ts"),
};
await build({
  entryPoints: { background: entries.background },
  bundle: true,
  outdir: stage,
  platform: "browser",
  target: "chrome120",
  format: "esm",
  sourcemap: false,
});
await build({
  entryPoints: {
    panel: entries.panel, options: entries.options, devtools: join(root, "src/ui/devtools.ts"),
    picker: entries.picker, cosmetic: entries.cosmetic, youtube: entries.youtube,
  },
  bundle: true,
  outdir: stage,
  platform: "browser",
  target: "chrome120",
  format: "iife",
  sourcemap: false,
  define: { __BUILD_TIME__: JSON.stringify(builtAt) },
});
await rm(previous, { recursive: true, force: true });
await rename(dist, previous).catch((error) => {
  if (error.code !== "ENOENT") throw error;
});
try {
  await rename(stage, dist);
} catch (error) {
  await rename(previous, dist).catch(() => undefined);
  throw error;
}
await rm(previous, { recursive: true, force: true });
console.log(`Built ${reports.reduce((sum, item) => sum + item.networkBuilt, 0)} network rules and ${cosmeticRules.length + separateCount} cosmetic rules.`);
console.log(`Server owners: ${Object.keys(entities.d).length} domains, ${Object.keys(entities.o).length} organizations.`);
console.log(`Cosmetics: ${Object.keys(index).length} host and selector keys.`);
for (const item of reports) {
  console.log(`${item.title}: ${item.networkCovered}/${item.networkParsed} filters in ${item.networkBuilt} rules, ${item.cosmeticsParsed} cosmetic; skipped ${JSON.stringify(item.skipped)}`);
}
console.log(`Manifest contains ${ruleResources.length} non-empty network rulesets; build report: dist/report.json`);
