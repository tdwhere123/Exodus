// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";

import {
  listReleaseSmokeManifestFiles,
  listReleaseSmokeWorkspaceManifests,
} from "./release-smoke.ts";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../..",
);

function readPackageName(root: string, relativePath: string): string | undefined {
  const json = JSON.parse(NodeFS.readFileSync(NodePath.join(root, relativePath), "utf8")) as {
    readonly name?: unknown;
  };
  return typeof json.name === "string" ? json.name : undefined;
}

function workspacePackageNames(root: string): {
  readonly manifests: string[];
  readonly names: Set<string>;
} {
  const manifests = listReleaseSmokeWorkspaceManifests(root);
  return {
    manifests,
    names: new Set(
      manifests.flatMap((relativePath) => {
        const name = readPackageName(root, relativePath);
        return name === undefined ? [] : [name];
      }),
    ),
  };
}

function writeWorkspaceFixture(
  yaml: string,
  packages: ReadonlyArray<{ readonly dir: string; readonly name: string }>,
): { readonly root: string; [Symbol.dispose](): void } {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "release-smoke-workspace-"));
  NodeFS.writeFileSync(
    NodePath.join(root, "package.json"),
    JSON.stringify({ name: "root", private: true }),
  );
  NodeFS.writeFileSync(NodePath.join(root, "pnpm-workspace.yaml"), yaml);
  for (const workspacePackage of packages) {
    NodeFS.mkdirSync(NodePath.join(root, workspacePackage.dir), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(root, workspacePackage.dir, "package.json"),
      JSON.stringify({ name: workspacePackage.name }),
    );
  }
  return {
    root,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

it("discovers workspace packages with pnpm list, including @exodus/connector-issue", () => {
  using fixture = writeWorkspaceFixture("packages:\n  - packages/connectors/*\n", [
    { dir: "packages/connectors/issue", name: "@exodus/connector-issue" },
  ]);

  expect(listReleaseSmokeWorkspaceManifests(fixture.root)).toEqual([
    "packages/connectors/issue/package.json",
  ]);
});

it("honors pnpm workspace exclusions instead of silently staging them", () => {
  using fixture = writeWorkspaceFixture(
    'packages:\n  - packages/*\n  - "!packages/experimental"\n',
    [
      { dir: "packages/keep", name: "keep" },
      { dir: "packages/experimental", name: "experimental" },
    ],
  );

  expect(listReleaseSmokeWorkspaceManifests(fixture.root)).toEqual(["packages/keep/package.json"]);
});

it("honors recursive pnpm workspace globs", () => {
  using fixture = writeWorkspaceFixture("packages:\n  - packages/**\n", [
    { dir: "packages/connectors/issue", name: "@exodus/connector-issue" },
  ]);

  expect(listReleaseSmokeWorkspaceManifests(fixture.root)).toEqual([
    "packages/connectors/issue/package.json",
  ]);
});

it("stages every pnpm workspace package.json, including @exodus/connector-issue", () => {
  const { manifests, names } = workspacePackageNames(repoRoot);

  expect(names.has("@exodus/connector-issue")).toBe(true);
  expect(names.has("@exodus/connector-pull-request")).toBe(true);
  expect(names.has("@exodus/connector-webhook")).toBe(true);
  expect(names.has("@exodus/observation-core")).toBe(true);
  expect(manifests).toContain("packages/connectors/issue/package.json");
  expect(manifests).toContain("evals/package.json");
});

it("resolves every workspace:* dependency from a staged workspace package", () => {
  const { manifests, names } = workspacePackageNames(repoRoot);
  const missing: string[] = [];

  for (const relativePath of manifests) {
    const json = JSON.parse(NodeFS.readFileSync(NodePath.join(repoRoot, relativePath), "utf8")) as {
      readonly dependencies?: Record<string, string>;
      readonly devDependencies?: Record<string, string>;
      readonly peerDependencies?: Record<string, string>;
    };
    const deps = {
      ...json.dependencies,
      ...json.devDependencies,
      ...json.peerDependencies,
    };
    for (const [dep, spec] of Object.entries(deps)) {
      if (spec.startsWith("workspace:") && !names.has(dep)) {
        missing.push(`${relativePath} -> ${dep}`);
      }
    }
  }

  expect(missing).toEqual([]);
});

it("still stages nested mobile file: package manifests", () => {
  const files = listReleaseSmokeManifestFiles(repoRoot);
  expect(files).toContain("apps/mobile/modules/t3-highlights/package.json");
  expect(files).toContain("apps/mobile/modules/t3-terminal/package.json");
});
