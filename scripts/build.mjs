import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertFilters } from "../src/shared/filters.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(root, "lists/cache");
const stage = join(root, ".stage");
const dist = join(root, "dist");
const previous = join(root, ".previous");
const budgets = { ads: 20_000, trackers: 9_000, cookies: 1_000 };
const definitions = [
  ["ads", "easylist", "EasyList", "https://easylist.to/easylist/easylist.txt"],
  ["trackers", "easyprivacy", "EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  ["cookies", "cookies", "EasyList Cookie List", "https://secure.fanboy.co.nz/fanboy-cookiemonster.txt"],
];

function hash(text) {
  return createHash("sha256").update(text).digest("hex");
}

await import("./fetch-lists.mjs");
await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, "rules"), { recursive: true });
const ruleResources = [];
const reports = [];
let cosmeticRules = [];

for (const [id, file, title, source] of definitions) {
  const text = await readFile(join(cache, `${file}.txt`), "utf8");
  const conversion = convertFilters(text);
  const ordered = [...conversion.network].sort((a, b) => {
    const score = (rule) => (rule.priority > 1 ? 100 : 0) +
      (rule.condition.urlFilter?.startsWith("||") ? 10 : 0) +
      (rule.condition.initiatorDomains ? 2 : 0) -
      ((rule.condition.urlFilter?.match(/\*/g)?.length ?? 0) * 2);
    return score(b) - score(a);
  });
  const selected = ordered.slice(0, budgets[id]).map((rule, index) => ({ ...rule, id: index + 1 }));
  if (conversion.network.length && !selected.length && id !== "cookies") {
    throw new Error(`${title}: source has network rules but none were convertible`);
  }
  if (conversion.cosmetic.length) {
    cosmeticRules.push(...conversion.cosmetic.map((rule) => ({ ...rule, list: id })));
  }
  if (selected.length) {
    await writeFile(join(stage, "rules", `${id}.json`), JSON.stringify(selected));
    ruleResources.push({ id, enabled: false, path: `rules/${id}.json` });
  }
  reports.push({
    id, title, source,
    sha256: hash(text), sourceLines: text.split(/\r?\n/).length,
    networkParsed: conversion.network.length, networkBuilt: selected.length,
    networkSkippedForCapacity: Math.max(0, conversion.network.length - selected.length),
    cosmeticsParsed: conversion.cosmetic.length, skipped: conversion.skipped,
  });
}
cosmeticRules = [...new Map(cosmeticRules.map((rule) =>
  [`${rule.list}\0${rule.selector}\0${rule.include.join(",")}\0${rule.exclude.join(",")}\0${rule.exception}`, rule],
)).values()];

function hostBucket(hostname) {
  let value = 2166136261;
  for (const character of hostname) {
    value ^= character.charCodeAt(0);
    value = Math.imul(value, 16777619);
  }
  return value >>> 24;
}

const genericExceptions = new Set(cosmeticRules.filter((rule) => rule.exception)
  .map((rule) => rule.selector));
const cosmeticShards = Array.from({ length: 256 }, () => ({}));
for (const rule of cosmeticRules) {
  if (!rule.include.length) {
    continue;
  }
  for (const host of rule.include) {
    const bucket = cosmeticShards[hostBucket(host)];
    bucket[host] ??= [];
    bucket[host].push({ ...rule, include: [host] });
  }
}
await mkdir(join(stage, "rules/cosmetics"), { recursive: true });
const genericSelectors = [...new Set(cosmeticRules
  .filter((rule) => !rule.include.length && !rule.exception && !genericExceptions.has(rule.selector))
  .map((rule) => rule.selector))];
const genericSelectorsByList = {};
for (const id of ["ads", "trackers", "cookies"]) {
  const selectors = [...new Set(cosmeticRules.filter((rule) =>
    rule.list === id && !rule.include.length && !rule.exception &&
    !genericExceptions.has(rule.selector),
  ).map((rule) => rule.selector))];
  genericSelectorsByList[id] = selectors;
  const declarations = id === "cookies"
    ? "display:none!important;--sba-cookie-hidden:1!important"
    : "display:none!important";
  const scope = `:root[data-sba-${id}="enabled"]`;
  await writeFile(join(stage, "rules/cosmetics", `${id}.css`),
    `${selectors.map((selector) => `${scope} ${selector}{${declarations}}`).join("\n")}\n`);
}
for (let index = 0; index < cosmeticShards.length; index++) {
  await writeFile(join(stage, "rules/cosmetics", `host-${index}.json`), JSON.stringify(cosmeticShards[index]));
}

const manifest = JSON.parse(await readFile(join(root, "src/manifest.json"), "utf8"));
manifest.declarative_net_request.rule_resources = ruleResources;
await writeFile(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
await writeFile(join(stage, "report.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  chromeMinimumVersion: manifest.minimum_chrome_version,
  totalStaticRules: reports.reduce((sum, item) => sum + item.networkBuilt, 0),
  guaranteedStaticRuleBudget: 30_000,
  withinGuaranteedBudget: reports.reduce((sum, item) => sum + item.networkBuilt, 0) <= 30_000,
  genericCosmeticSelectors: genericSelectors.length,
  genericCosmeticSelectorsByList: Object.fromEntries(
    Object.entries(genericSelectorsByList).map(([id, selectors]) => [id, selectors.length]),
  ),
  genericSelectorsExcludedToHonorCosmeticExceptions: genericExceptions.size,
  lists: reports,
}, null, 2) + "\n");
await copyFile(join(root, "CREDITS"), join(stage, "CREDITS"));
for (const file of ["panel.html", "options.html", "ui.css"]) {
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
    panel: entries.panel, options: entries.options,
    picker: entries.picker, cosmetic: entries.cosmetic, youtube: entries.youtube,
  },
  bundle: true,
  outdir: stage,
  platform: "browser",
  target: "chrome120",
  format: "iife",
  sourcemap: false,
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
console.log(`Built ${reports.reduce((sum, item) => sum + item.networkBuilt, 0)} network rules and ${cosmeticRules.length} cosmetic rules.`);
console.log(`Cosmetics: ${genericSelectors.length} generic CSS selectors; ${genericExceptions.size} withheld globally to honor site exceptions; ${cosmeticShards.filter((item) => Object.keys(item).length).length} host shards.`);
for (const item of reports) {
  console.log(`${item.title}: ${item.networkBuilt}/${item.networkParsed} network, ${item.cosmeticsParsed} cosmetic; skipped ${JSON.stringify(item.skipped)}`);
}
console.log(`Manifest contains ${ruleResources.length} non-empty network rulesets; build report: dist/report.json`);
