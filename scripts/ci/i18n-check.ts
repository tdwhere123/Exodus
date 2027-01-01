#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate` would write a different
// en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { addedHanSourceDebtKeys, compareHanSourceDebt } from "./i18n/hanSourceDebt.ts";
import { createOptionalHanDebtBaseReader } from "./i18n/hanSourceDebtBase.ts";
import approvedHanDebt from "./i18n/hanSourceDebt.json" with { type: "json" };

// Desktop only depends on gt-i18n, so the gt CLI hides `generate` there; its script adds it back.
const GENERATE: Record<string, readonly [string, ...string[]]> = {
  "apps/web": ["node_modules/.bin/gt", "generate"],
  "apps/desktop": [process.execPath, "scripts/i18n-generate.mjs"],
};
const APPS = Object.keys(GENERATE);
// Keep the previous total ceiling as an outer bound. The exact per-key debt
// list is stricter: a retired entry cannot subsidize a new untranslated key.
const MAX_HAN_SOURCE_ENTRIES: Readonly<Record<string, number>> = {
  "apps/web": 21,
  "apps/desktop": 0,
};

// JSX entries (`<T>`) are arrays and objects, so values compare by their JSON text.
type Catalog = Record<string, unknown>;
const readJson = (file: string) => JSON.parse(NodeFS.readFileSync(file, "utf8"));
const missingFrom = (from: Catalog, catalog: Catalog) =>
  Object.keys(from).filter((key) => !Object.hasOwn(catalog, key));
// Catalog values are user-facing copy, not protocol IDs or attribution in documentation.
function retiredBrandKeys(catalog: Catalog): string[] {
  return Object.entries(catalog)
    .filter(([, value]) => /\bT3 (?:Code|Connect)\b/i.test(JSON.stringify(value)))
    .map(([key]) => key);
}
// Compare named ICU arguments (including plural/select heads) and GT JSX value
// keys recursively. This checks argument identity, not the full ICU grammar.
function placeholderNames(value: unknown, names = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)(?=\s*[,}])/g)) {
      const name = match[1];
      if (name) names.add(name);
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) placeholderNames(entry, names);
  } else if (value !== null && typeof value === "object") {
    if ("k" in value && typeof value.k === "string") names.add(value.k);
    for (const entry of Object.values(value)) placeholderNames(entry, names);
  }
  return names;
}
function placeholderSignature(value: unknown): string {
  return JSON.stringify([...placeholderNames(value)].sort());
}

const root = NodePath.resolve(import.meta.dirname, "../..");
const problems: string[] = [];
let readBaseDebt: ReturnType<typeof createOptionalHanDebtBaseReader> = undefined;
try {
  readBaseDebt = createOptionalHanDebtBaseReader(
    root,
    process.env.EXODUS_I18N_BASE_SHA,
    process.env.GITHUB_ACTIONS === "true",
  );
} catch (error) {
  problems.push(`Cannot verify the Han source-debt base: ${String(error)}`);
}

for (const [app, [command, ...args]] of Object.entries(GENERATE)) {
  const appDir = NodePath.join(root, app);
  const config = readJson(NodePath.join(appDir, "gt.config.json"));
  const catalogDir = NodePath.join(appDir, NodePath.dirname(config.files.gt.output));
  const sourceFile = NodePath.join(catalogDir, `${config.defaultLocale}.json`);
  const source: Catalog = readJson(sourceFile);
  for (const key of retiredBrandKeys(source)) {
    problems.push(`${app}: ${config.defaultLocale}.json has retired brand copy in ${key}`);
  }
  const approved = approvedHanDebt[app as keyof typeof approvedHanDebt];
  if (approved === undefined) {
    problems.push(`${app}: missing English Han source-debt manifest`);
  } else {
    const debt = compareHanSourceDebt(source, approved);
    const hanLimit = MAX_HAN_SOURCE_ENTRIES[app];
    if (hanLimit !== undefined && debt.count > hanLimit) {
      problems.push(
        `${app}: English source catalog has ${debt.count} Han-containing entries (maximum ${hanLimit})`,
      );
    }
    if (debt.duplicatedApproval) problems.push(`${app}: duplicate Han source-debt keys`);
    for (const key of debt.unexpected) {
      problems.push(
        `${app}: new Han-containing English source key ${key} ${JSON.stringify(source[key])}`,
      );
    }
    for (const key of debt.retired) {
      problems.push(`${app}: retire cleaned Han source-debt key ${key}`);
    }
    if (readBaseDebt !== undefined) {
      try {
        const relative = NodePath.relative(root, sourceFile).split(NodePath.sep).join("/");
        if (!relative || relative.startsWith("../") || NodePath.isAbsolute(relative))
          throw new Error("English source catalog must be inside the repository");
        const previous = readBaseDebt(app, relative);
        for (const key of addedHanSourceDebtKeys(previous, approved)) {
          problems.push(
            `${app}: Han source-debt allowance cannot add key ${key} relative to the base`,
          );
        }
      } catch (error) {
        problems.push(`${app}: could not read base Han source debt: ${String(error)}`);
      }
    }
  }

  // Same scan as `vp run i18n:generate`, but it writes only the source catalog, to a temp dir.
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "i18n-check-"));
  try {
    const tmpConfig = NodePath.join(tmp, "gt.config.json");
    NodeFS.writeFileSync(
      tmpConfig,
      JSON.stringify({ ...config, locales: [], files: { gt: { output: `${tmp}/[locale].json` } } }),
    );
    const gt = NodeChildProcess.spawnSync(command, [...args, "--config", tmpConfig], {
      cwd: appDir,
      encoding: "utf8",
    });
    if (gt.status !== 0) {
      problems.push(`${app}: gt generate failed\n${gt.stdout}${gt.stderr}`);
      continue;
    }
    const generated: Catalog = readJson(NodePath.join(tmp, `${config.defaultLocale}.json`));
    for (const [key, text] of Object.entries(generated)) {
      if (!Object.hasOwn(source, key)) {
        problems.push(`${app}: ${key} ${JSON.stringify(text)} is missing from en.json`);
      } else if (JSON.stringify(source[key]) !== JSON.stringify(text)) {
        problems.push(
          `${app}: en.json has ${key} ${JSON.stringify(source[key])}, source says ${JSON.stringify(text)}`,
        );
      }
    }
    for (const key of missingFrom(source, generated)) {
      problems.push(`${app}: ${key} ${JSON.stringify(source[key])} in en.json is stale`);
    }
  } finally {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }

  for (const locale of config.locales) {
    const catalog: Catalog = readJson(NodePath.join(catalogDir, `${locale}.json`));
    for (const key of retiredBrandKeys(catalog)) {
      problems.push(`${app}: ${locale}.json has retired brand copy in ${key}`);
    }
    for (const [key, value] of Object.entries(source)) {
      if (
        Object.hasOwn(catalog, key) &&
        placeholderSignature(value) !== placeholderSignature(catalog[key])
      ) {
        problems.push(`${app}: ${locale}.json placeholder mismatch for ${key}`);
      }
    }

    for (const key of missingFrom(source, catalog)) {
      problems.push(`${app}: ${locale}.json is missing ${key} ${JSON.stringify(source[key])}`);
    }
    for (const key of missingFrom(catalog, source)) {
      problems.push(`${app}: ${locale}.json has ${key}, which en.json lacks`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(
    "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog.",
  );
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${APPS.join(", ")}.`);
}
