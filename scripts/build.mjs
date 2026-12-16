import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertFilters, packNetworkRules } from "../src/shared/filters.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(root, "lists/cache");
const stage = join(root, ".stage");
const dist = join(root, "dist");
const previous = join(root, ".previous");
const definitions = [
  ["ads", "easylist", "EasyList", "https://easylist.to/easylist/easylist.txt"],
  ["trackers", "easyprivacy", "EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"],
  ["cookies", "cookies", "EasyList Cookie List", "https://secure.fanboy.co.nz/fanboy-cookiemonster.txt"],
];

function hash(text) {
  return createHash("sha256").update(text).digest("hex");
}

const fixtures = process.argv.includes("--fixtures");
if (!fixtures) await import("./fetch-lists.mjs");
await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, "rules"), { recursive: true });
const ruleResources = [];
const reports = [];
let cosmeticRules = ["adsbygoogle", "advertisement", "ad-container", "ad-banner"].map((name) => ({
  list: "ads", selector: `aside.${name}`, include: [], exclude: [], exception: false,
}));
let regexCount = 0;

for (const [id, file, title, source] of definitions) {
  const text = await readFile(join(fixtures ? join(root, "test/fixtures") : cache, `${file}.txt`), "utf8");
  const conversion = convertFilters(text);
  const uncertain = conversion.lineErrors.filter(({ line }) => line.startsWith("@@") &&
    !/[$,](generichide|elemhide|popup|csp|redirect-rule|badfilter)(?:,|$|=)/.test(line))
    .map(({ line }) => line.slice(2).split("$")[0].toLowerCase());
  const safe = conversion.network.filter(({ action, condition }) => {
    if (action.type !== "block" || !condition.urlFilter) return true;
    const pattern = condition.urlFilter.toLowerCase().replace(/[|^*]/g, "");
    const host = pattern.split("/")[0];
    return !uncertain.some((exception) => exception.includes(pattern) ||
      (host && exception.startsWith(`||${host}`)));
  });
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
  if (conversion.cosmetic.length) {
    cosmeticRules.push(...conversion.cosmetic.map((rule) => ({ ...rule, list: id })));
  }
  if (selected.length) {
    await writeFile(join(stage, "rules", `${id}.json`), JSON.stringify(selected));
    ruleResources.push({ id, enabled: false, path: `rules/${id}.json` });
  }
  reports.push({
    id, title, source: fixtures ? `test/fixtures/${file}.txt` : source,
    sha256: hash(text), sourceLines: text.split(/\r?\n/).length,
    networkParsed: conversion.network.length, networkBuilt: selected.length,
    networkCovered: safe.length, withheldForExceptions: conversion.network.length - safe.length,
    cosmeticsParsed: conversion.cosmetic.length, skipped: conversion.skipped,
  });
}
const total = reports.reduce((sum, item) => sum + item.networkBuilt, 0);
if (total > 30_000 || regexCount > 1000) throw new Error(`Chrome allocation exceeded: ${total} static, ${regexCount} regex`);
cosmeticRules = [...new Map(cosmeticRules.map((rule) =>
  [`${rule.list}\0${rule.selector}\0${rule.include.join(",")}\0${rule.exclude.join(",")}\0${rule.exception}`, rule],
)).values()];

const index = Object.create(null);
for (const rule of cosmeticRules) {
  const token = !/[,\\]/.test(rule.selector) && rule.selector.match(/^(?:[\w-]+)?([.#][\w-]+)(?=$|[ .#:[>~+])/);
  const keys = rule.include.length ? rule.include.map((h) => `@${h}`) : [!rule.exception && token?.[1] || "*"];
  for (const key of keys) (index[key] ??= []).push(rule);
}
await writeFile(join(stage, "rules/cosmetics.json"), JSON.stringify(index));

const manifest = JSON.parse(await readFile(join(root, "src/manifest.json"), "utf8"));
manifest.declarative_net_request.rule_resources = ruleResources;
await writeFile(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
await writeFile(join(stage, "report.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  chromeMinimumVersion: manifest.minimum_chrome_version,
  totalStaticRules: total, regexCount, remainingStaticRules: 30_000 - total, fixtures,
  guaranteedStaticRuleBudget: 30_000,
  genericCosmeticSelectors: cosmeticRules.filter((rule) => !rule.include.length && !rule.exception).length,
  lists: reports,
}, null, 2) + "\n");
await copyFile(join(root, "CREDITS"), join(stage, "CREDITS"));
await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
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
console.log(`Cosmetics: ${Object.keys(index).length} host and selector keys.`);
for (const item of reports) {
  console.log(`${item.title}: ${item.networkCovered}/${item.networkParsed} filters in ${item.networkBuilt} rules, ${item.cosmeticsParsed} cosmetic; skipped ${JSON.stringify(item.skipped)}`);
}
console.log(`Manifest contains ${ruleResources.length} non-empty network rulesets; build report: dist/report.json`);
