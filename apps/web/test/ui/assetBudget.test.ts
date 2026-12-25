// @effect-diagnostics nodeBuiltinImport:off - these unit tests inspect repository files.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

const webRoot = new URL("../../", import.meta.url);
const sourceRoot = new URL("src/", webRoot);

it("keeps the first-screen font preloads within 240 KiB", () => {
  const preloads = new URL("ui/ExodusFontPreloads.tsx", sourceRoot);
  const source = NodeFS.readFileSync(preloads, "utf8");
  const fontSpecifiers = Array.from(
    source.matchAll(/\bfrom\s+["']([^"']+\.woff2)\?url["']/gu),
    ([, specifier]) => specifier!,
  );
  expect(fontSpecifiers.map((specifier) => NodePath.basename(specifier)).sort()).toEqual([
    "inter-latin-wght-normal.woff2",
    "noto-sans-sc-0.woff2",
  ]);

  const resolve = NodeModule.createRequire(preloads).resolve;
  const totalBytes = fontSpecifiers.reduce(
    (total, file) => total + NodeFS.statSync(resolve(file)).size,
    0,
  );
  expect(totalBytes).toBeLessThanOrEqual(240 * 1024);
});

it("keeps all 12 pairs of neighbor avatars and Mira’s 12 pose and blink assets below 500 KiB", () => {
  const avatarRoot = new URL("assets/avatars/", sourceRoot);
  const images = NodeFS.readdirSync(avatarRoot, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".webp"),
  );
  const headshots = images.filter((file) => file.endsWith("-headshot.webp"));
  const halfBodies = images.filter((file) => file.endsWith("-half-body.webp"));
  const derivatives = images.filter(
    (file) => !file.endsWith("-headshot.webp") && !file.endsWith("-half-body.webp"),
  );
  const expectedDerivatives = [
    "read",
    "work",
    "rest",
    ...["nav24", "nav32", "island36"].flatMap((size) =>
      [1, 2, 4].map((scale) => `${size}-${scale}x`),
    ),
  ].map((name) => NodePath.join("mira", `${name}.webp`));
  expect(derivatives.toSorted()).toEqual(expectedDerivatives.toSorted());
  expect(headshots.length + halfBodies.length).toBe(24);
  expect(headshots).toHaveLength(12);
  expect(halfBodies.toSorted()).toEqual(
    headshots.map((file) => file.replace(/-headshot\.webp$/u, "-half-body.webp")).sort(),
  );

  const totalBytes = images.reduce(
    (total, file) => total + NodeFS.statSync(new URL(file, avatarRoot)).size,
    0,
  );
  expect(totalBytes).toBeLessThan(500 * 1024);
});

it("keeps lucide-react out of web dependencies and imports", () => {
  const manifest = NodeFS.readFileSync(new URL("package.json", webRoot), "utf8");
  expect(manifest).not.toMatch(/"lucide-react"\s*:/u);

  const sourceDirectory = NodePath.join(import.meta.dirname, "../../src");
  const lucideImport =
    /(?:\bfrom\s*|\b(?:import|require)\s*(?:\(\s*)?)["'`]lucide-react(?:["'`]|\/)/u;
  const offenders = NodeFS.readdirSync(sourceDirectory, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(?:[cm]?[jt]sx?|css)$/u.test(file))
    .filter((file) =>
      lucideImport.test(NodeFS.readFileSync(NodePath.join(sourceDirectory, file), "utf8")),
    );
  expect(offenders).toEqual([]);
});

it.each([
  ["pr", "PullRequestResourceView"],
  ["issue", "IssueResourceView"],
  ["workflow", "WorkflowResourceView"],
  ["device", "DeviceResourceView"],
])(
  "keeps the %s view lazily imported regardless of its default availability",
  (kind, moduleName) => {
    const source = NodeFS.readFileSync(new URL("space/exodusViewManifests.ts", sourceRoot), "utf8");
    const declarations = source.split(/\bdefineExodusManifest\s*(?:<[^>]+>\s*)?\(\s*\{/u);
    const declaration = declarations.find((entry) =>
      new RegExp(`^\\s*kind:\\s*["']${kind}["']`, "u").test(entry),
    );
    expect(declaration).toMatch(
      new RegExp(
        `^\\s*load:\\s*\\(\\s*\\)\\s*=>\\s*import\\(\\s*["'][^"']*/${moduleName}["']`,
        "mu",
      ),
    );
    const eagerModules = Array.from(
      source.matchAll(/\b(?:from|import)\s*["']([^"']+)["']/gu),
      ([, specifier]) => NodePath.basename(specifier!).replace(/\.[cm]?[jt]sx?$/u, ""),
    );
    expect(eagerModules).not.toContain(moduleName);
  },
);
