// @effect-diagnostics nodeBuiltinImport:off - these unit tests inspect repository files.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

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

it("keeps passive portrait posters small and the complete static wardrobe bounded", () => {
  const avatarRoot = new URL("assets/avatars/", sourceRoot);
  const files = NodeFS.readdirSync(avatarRoot, { recursive: true, encoding: "utf8" });
  const images = files.filter((f) => f.endsWith(".webp"));
  const posters = images.filter(
    (f) =>
      f.endsWith("-poster.webp") || f.endsWith("-headshot.webp") || f.endsWith("-half-body.webp"),
  );
  const bytes = (names: string[]) =>
    names.reduce(
      (n, f) => n + NodeFS.statSync(NodePath.join(NodeURL.fileURLToPath(avatarRoot), f)).size,
      0,
    );
  expect(posters.filter((f) => f.endsWith("-poster.webp"))).toHaveLength(10);
  expect(posters.filter((f) => f.endsWith("-headshot.webp"))).toHaveLength(2);
  expect(bytes(posters)).toBeLessThan(500 * 1024);
  expect(
    images.filter((f) => f.includes("painted" + NodePath.sep + "atlas" + NodePath.sep)),
  ).toHaveLength(31);
  const motion = images.filter((f) =>
    f.includes("painted" + NodePath.sep + "motion" + NodePath.sep),
  );
  const expressions = images.filter((f) =>
    f.includes("painted" + NodePath.sep + "expressions" + NodePath.sep),
  );
  expect(bytes(images.filter((f) => !motion.includes(f) && !expressions.includes(f)))).toBeLessThan(
    9 * 1024 * 1024,
  );
  expect(motion).toHaveLength(70);
  expect(expressions).toHaveLength(20);
  expect(bytes(motion)).toBeLessThan(14 * 1024 * 1024);
  expect(bytes(expressions)).toBeLessThan(512 * 1024);
  expect(files.some((f) => f.endsWith(".webm"))).toBe(false);
  expect(files).not.toContain("activities.bin");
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
