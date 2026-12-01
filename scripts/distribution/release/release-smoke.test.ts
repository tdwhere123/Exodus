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

it("discovers workspace packages from pnpm-workspace.yaml globs", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "release-smoke-workspace-"));
  try {
    NodeFS.mkdirSync(NodePath.join(root, "packages/connectors/issue"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/connectors/*\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "packages/connectors/issue/package.json"),
      JSON.stringify({ name: "@exodus/connector-issue" }),
    );

    expect(listReleaseSmokeWorkspaceManifests(root)).toEqual([
      "packages/connectors/issue/package.json",
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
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
