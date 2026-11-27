// @effect-diagnostics nodeBuiltinImport:off - Exercises the structure checker and Git against disposable workspaces.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

type Policy = Record<string, unknown>;
type Finding = {
  rule: string;
  ruleId?: string;
  file: string;
  severity: string;
  message: string;
  details?: Record<string, unknown>;
};
type CheckOptions = {
  rootDir: string;
  policyPath: string;
  baseRef?: string;
  basePolicyPath?: string;
  checkMergeBase?: boolean;
  env: Record<string, string>;
};
type StructureChecker = {
  runStructureCheck: (options: CheckOptions) => { ok: boolean; findings: Finding[] };
};

const loadChecker = async () => {
  const cli = NodeURL.pathToFileURL(
    NodePath.join(import.meta.dirname, "check-repository-structure.mjs"),
  );
  return (await import(cli.href)) as StructureChecker;
};

const createFixture = (files: Record<string, string>) => {
  const rootDir = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-structure-guards-")),
  );
  const write = (rel: string, content: string) => {
    const target = NodePath.join(rootDir, rel);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, content, "utf8");
  };
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  return {
    rootDir,
    write,
    writePolicy(policy: Policy, rel = "policy.json") {
      write(rel, JSON.stringify({ ratchetOwners: {}, ...policy }));
      return NodePath.join(rootDir, rel);
    },
    git(...args: string[]) {
      const result = NodeChildProcess.spawnSync("git", args, { cwd: rootDir, encoding: "utf8" });
      expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
    },
    [Symbol.dispose]() {
      NodeFS.rmSync(rootDir, { recursive: true, force: true });
    },
  };
};

const workspaceConfig = "packages:\n  - apps/*\n  - packages/*\n";
const source = "export const value = 1;\n";

describe("Recursive directory ownership", () => {
  it("guards root files and segment-boundary prefixes throughout source and test trees", async () => {
    const { runStructureCheck } = await loadChecker();
    using fixture = createFixture({
      "packages/contracts/src/index.ts": source,
      "packages/contracts/src/accidental.ts": source,
      "packages/contracts/src/bot/deep/new.ts": source,
      "packages/contracts/src/bot-extra/new.ts": source,
      "packages/contracts/src/transport/ws/codec/new.ts": source,
      "packages/contracts/src/transport/random/readme.md": "Unowned nested directory\n",
      "apps/server/test/transport/ws/codec.test.ts": source,
      "apps/server/test/transport/random/codec.test.ts": source,
      "apps/server/test/random/loose.test.ts": source,
      "packages/shared/src/unrestricted/old.ts": source,
    });
    const policyPath = fixture.writePolicy({
      rootFileAllowlists: [
        {
          id: "contracts-src",
          directory: "packages/contracts/src",
          allowedFiles: ["index.ts"],
          allowedPrefixes: ["bot", "transport/ws/"],
        },
        {
          id: "server-test",
          directory: "apps/server/test",
          includeTests: true,
          allowedFiles: [],
          allowedPrefixes: ["transport/ws"],
        },
        { id: "shared-root", directory: "packages/shared/src", allowedFiles: [] },
      ],
    });
    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ file }) => file).sort()).toEqual([
      "apps/server/test/random/loose.test.ts",
      "apps/server/test/transport/random/codec.test.ts",
      "packages/contracts/src/accidental.ts",
      "packages/contracts/src/bot-extra/new.ts",
      "packages/contracts/src/transport/random/readme.md",
    ]);
  });
});

describe("Hard import isolation", () => {
  it("rejects relative, package, type, re-export and literal dynamic legacy edges", async () => {
    const { runStructureCheck } = await loadChecker();
    const files = {
      "apps/server/src/transport/ws/relative.ts": 'import "../../legacy-ade/tool.ts";',
      "apps/web/src/exodus/dynamic.ts": 'void import("@exodus/client-runtime/legacy-ade/tool");',
      "apps/web/src/exodus/package.ts": 'import "@exodus/contracts/legacy-ade";',
      "apps/web/src/exodus/reexport.ts": 'export { value } from "@exodus/contracts/legacy-ade";',
      "apps/web/src/exodus/type-only.ts":
        'import type { Old } from "@exodus/contracts/legacy-ade";',
      "apps/web/src/exodus/type-reexport.ts":
        'export type { Old } from "@exodus/contracts/legacy-ade";',
    };
    using fixture = createFixture({
      ...files,
      "pnpm-workspace.yaml": workspaceConfig,
      "packages/contracts/package.json": JSON.stringify({
        name: "@exodus/contracts",
        exports: { "./legacy-ade": "./src/legacy-ade/model.ts" },
      }),
      "packages/contracts/src/legacy-ade/model.ts": `${source}export type Old = string;`,
      "apps/server/src/legacy-ade/tool.ts": source,
      "apps/server/src/composition/legacy/assembly.ts": 'import "../../legacy-ade/tool.ts";',
      "apps/web/src/legacy-ade/legacy-ui.ts": 'export * from "@exodus/contracts/legacy-ade";',
    });
    const policyPath = fixture.writePolicy({
      disallowedImports: [
        {
          id: "no-target-imports-legacy",
          from: ["apps/{server,web}/src/**", "packages/client-runtime/src/**"],
          excludeFrom: ["apps/server/src/composition/legacy/**", "apps/web/src/legacy-ade/**"],
          includeTests: true,
          checkTypeEdges: true,
          forbidTargetPaths: ["**/legacy-ade", "**/legacy-ade/**"],
          forbidPackageSubpathPatterns: ["@exodus/*/legacy-ade", "@exodus/*/legacy-ade/**"],
          allowedEdges: [],
        },
      ],
    });
    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ file }) => file).sort()).toEqual(Object.keys(files).sort());
    expect(report.findings.every(({ ruleId }) => ruleId === "no-target-imports-legacy")).toBe(true);
    expect(report.findings.filter(({ details }) => details?.kind === "type")).toHaveLength(2);
    expect(report.findings.find(({ file }) => file.endsWith("/dynamic.ts"))?.details).toMatchObject(
      {
        targetPath: null,
        kind: "runtime",
      },
    );
  });

  it("rejects concrete driver imports, driver re-exports and browser server subpaths", async () => {
    const { runStructureCheck } = await loadChecker();
    const driver = "@exodus/secret-provider-onepassword";
    const driverRoot = "packages/secret-provider-onepassword";
    const direct = `import "${driver}";`;
    const directFile = "apps/server/src/source/import.ts";
    const barrelFile = "apps/server/src/source/index.ts";
    const webFile = "apps/web/src/exodus/server.ts";
    const clientFile = "packages/client-runtime/src/source/server.ts";
    using fixture = createFixture({
      "pnpm-workspace.yaml": workspaceConfig,
      [`${driverRoot}/package.json`]: JSON.stringify({ name: driver, exports: "./src/driver.ts" }),
      [`${driverRoot}/src/driver.ts`]: source,
      [`${driverRoot}/src/self.ts`]: direct,
      [directFile]: direct,
      [barrelFile]: `export { value } from "${driver}";`,
      [webFile]: 'import "@exodus/source-control-github/server/client";',
      [clientFile]: 'import type { Config } from "@exodus/source-control-github/server";',
      "apps/server/src/source/definition.ts": 'import "@exodus/secret-provider-definitions";',
      "apps/web/src/exodus/browser.ts": 'import "@exodus/source-control-github/browser";',
      "apps/server/src/composition/drivers/secrets.ts": direct,
      "apps/server/test/source/assembly.test.ts": direct,
    });
    const policyPath = fixture.writePolicy({
      disallowedImports: [
        {
          id: "no-direct-concrete-driver-imports",
          from: ["apps/server/{src,test}/**", "packages/**"],
          excludeFrom: [
            `${driverRoot}/**`,
            "apps/server/src/composition/drivers/**",
            "apps/server/test/source/assembly.test.ts",
          ],
          includeTests: true,
          forbidTargetPaths: [`${driverRoot}/src/**`],
          forbidPackageSubpathPatterns: [driver, `${driver}/**`],
        },
        {
          id: "no-browser-server-subpaths",
          from: ["apps/web/src/**", "packages/client-runtime/src/**"],
          checkTypeEdges: true,
          forbidPackageSubpathPatterns: ["@exodus/*/server", "@exodus/*/server/**"],
        },
      ],
    });
    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ file, ruleId }) => [file, ruleId]).sort()).toEqual(
      [
        [directFile, "no-direct-concrete-driver-imports"],
        [barrelFile, "no-direct-concrete-driver-imports"],
        [webFile, "no-browser-server-subpaths"],
        [clientFile, "no-browser-server-subpaths"],
      ].sort(),
    );
  });
});

describe("Independent directory rank rules", () => {
  it("requires assignment and checks type, peer, nested and external edges", async () => {
    const { runStructureCheck } = await loadChecker();
    const root = "apps/server/src";
    const engine = `${root}/execution/engine`;
    const upward = `${root}/platform/clock.ts`;
    const peer = `${root}/access/read.ts`;
    const nested = `${engine}/queue/start.ts`;
    const external = `${engine}/runtime/config.ts`;
    const unassigned = `${root}/stray/readme.md`;
    using fixture = createFixture({
      [upward]: 'import type { Host } from "../host/host.ts";',
      [`${root}/host/host.ts`]:
        'export type Host = string; export { clock } from "../platform/real.ts";',
      [`${root}/platform/real.ts`]: "export const clock = 0;",
      [peer]: 'export type { Host } from "../host/host.ts";',
      [nested]: 'import "../runtime/config.ts";',
      [external]: 'export * from "../../../host/host.ts";',
      [unassigned]: "Unowned file\n",
      [`${root}/deliberately-excluded/tool.ts`]: source,
    });
    const outerRule = {
      id: "server-layers",
      root,
      requireAllFilesAssigned: true,
      checkTypeEdges: true,
      forbidSameRankCrossBucket: true,
      excludePaths: [`${root}/deliberately-excluded/**`],
      ranks: [
        { rank: 0, buckets: ["platform/"] },
        { rank: 2, buckets: ["access/", "host/"] },
        { rank: 4, buckets: ["execution/"] },
      ],
    };
    const innerRule = {
      id: "engine-layers",
      root: engine,
      requireAllFilesAssigned: true,
      checkTypeEdges: true,
      ranks: [
        { rank: 0, buckets: ["queue/"] },
        { rank: 1, buckets: ["runtime/"] },
      ],
      externalImports: { scopeRoot: root, forbidExternalPrefixes: ["host/"] },
    };
    const policyPath = fixture.writePolicy({ directoryRanks: [outerRule, innerRule] });
    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings).toHaveLength(5);
    for (const [file, ruleId, message] of [
      [unassigned, outerRule.id, "Unassigned file"],
      [upward, outerRule.id, "imports higher rank"],
      [peer, outerRule.id, "Same-rank cross-bucket"],
      [nested, innerRule.id, "imports higher rank"],
      [external, innerRule.id, "Forbidden external import"],
    ] as const) {
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          file,
          ruleId,
          message: expect.stringContaining(message),
        }),
      );
    }

    NodeFS.rmSync(NodePath.join(fixture.rootDir, unassigned));
    const host = `${root}/host/host.ts`;
    fixture.writePolicy({
      ratchetOwners: {
        server: { scopes: [`${root}/**`], ownerCard: "fixture", retirementGate: "fixture" },
      },
      directoryRanks: [
        {
          ...outerRule,
          allowedUpwardEdges: [`${upward} -> ${host}`],
          allowedSameRankEdges: [`${peer} -> ${host}`],
        },
        {
          ...innerRule,
          allowedUpwardEdges: [`${nested} -> ${external}`],
          allowedExternalImports: [`${external} -> ${host}`],
        },
      ],
    });
    expect(runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} }).findings).toEqual(
      [],
    );
  });
});

it("rejects private barrels and allows a manifest-declared public package subpath", async () => {
  const { runStructureCheck } = await loadChecker();
  const root = "packages/contracts/src";
  using fixture = createFixture({
    "pnpm-workspace.yaml": workspaceConfig,
    "packages/contracts/package.json": JSON.stringify({
      name: "@exodus/contracts",
      exports: { "./bot": "./src/bot/index.ts" },
    }),
    [`${root}/bot/index.ts`]: 'export * from "./model.ts";',
    [`${root}/bot/model.ts`]: source,
    [`${root}/bot/private/index.ts`]: 'export * from "../model.ts";',
  });
  const policyPath = fixture.writePolicy({ privateBarrels: { roots: [root], allowedBarrels: [] } });
  const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
  expect(report.ok).toBe(false);
  expect(report.findings).toEqual([
    expect.objectContaining({
      rule: "private-barrels",
      file: `${root}/bot/private/index.ts`,
      severity: "error",
    }),
  ]);
});

describe("Merge-base guard ratchets", () => {
  const importRule = {
    id: "legacy-boundary",
    from: ["apps/server/src/**", "apps/web/src/**"],
    forbidPackageSubpathPatterns: ["@exodus/*/legacy-ade/**"],
  };
  const rankRule = {
    id: "server-layers",
    root: "apps/server/src",
    requireAllFilesAssigned: true,
    checkTypeEdges: true,
    forbidSameRankCrossBucket: true,
    ranks: [{ rank: 0, buckets: ["platform/", "protocol/"] }],
  };
  const prefixRule = {
    id: "server-tree",
    directory: "apps/server/src",
    allowedFiles: [],
    allowedPrefixes: ["platform/", "protocol/"],
  };
  const base = {
    disallowedImports: [importRule],
    directoryRanks: [rankRule],
    rootFileAllowlists: [prefixRule],
    scan: { sourceRoots: ["apps", "packages"] },
    sizeBudgets: { roots: ["apps/server/src", "packages/contracts/src"] },
    privateBarrels: { roots: ["apps/server/src", "packages/contracts/src"] },
  };

  const weakerPolicies: ReadonlyArray<{ label: string; changes: Policy }> = [
    { label: "disallowedImports.legacy-boundary", changes: { disallowedImports: [] } },
    { label: "directoryRanks.server-layers", changes: { directoryRanks: [] } },
    { label: "rootFileAllowlists.server-tree", changes: { rootFileAllowlists: [] } },
    {
      label: "disallowedImports.legacy-boundary.from",
      changes: { disallowedImports: [{ ...importRule, from: ["apps/server/src/**"] }] },
    },
    {
      label: "disallowedImports.legacy-boundary.forbidPackageSubpathPatterns",
      changes: { disallowedImports: [{ ...importRule, forbidPackageSubpathPatterns: [] }] },
    },
    {
      label: "disallowedImports.legacy-boundary.excludeFrom",
      changes: { disallowedImports: [{ ...importRule, excludeFrom: ["apps/web/src/**"] }] },
    },
    ...(["requireAllFilesAssigned", "checkTypeEdges", "forbidSameRankCrossBucket"] as const).map(
      (field) => ({
        label: `directoryRanks.server-layers.${field}`,
        changes: { directoryRanks: [{ ...rankRule, [field]: false }] },
      }),
    ),
    {
      label: "directoryRanks.server-layers.root",
      changes: { directoryRanks: [{ ...rankRule, root: "apps/server/src/platform" }] },
    },
    {
      label: "directoryRanks.server-layers.ranks",
      changes: { directoryRanks: [{ ...rankRule, ranks: [{ rank: 0, buckets: ["platform/"] }] }] },
    },
    {
      label: "rootFileAllowlists.server-tree.allowedPrefixes",
      changes: { rootFileAllowlists: [{ ...prefixRule, allowedPrefixes: undefined }] },
    },
    {
      label: "rootFileAllowlists.server-tree.allowedPrefixes",
      changes: { rootFileAllowlists: [{ ...prefixRule, allowedPrefixes: ["platform/", "misc/"] }] },
    },
    { label: "scan.sourceRoots", changes: { scan: { sourceRoots: ["apps"] } } },
    { label: "sizeBudgets.roots", changes: { sizeBudgets: { roots: ["apps/server/src"] } } },
    { label: "privateBarrels.roots", changes: { privateBarrels: { roots: ["apps/server/src"] } } },
  ];

  it.each(weakerPolicies)("rejects weakening $label", async ({ label, changes }) => {
    const { runStructureCheck } = await loadChecker();
    using fixture = createFixture({});
    const basePolicyPath = fixture.writePolicy(base, "baseline.json");
    const policyPath = fixture.writePolicy({ ...base, ...changes });
    const report = runStructureCheck({
      rootDir: fixture.rootDir,
      policyPath,
      basePolicyPath,
      env: {},
    });
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      expect.objectContaining({ rule: "ratchet-expansion", details: { label } }),
    ]);
  });

  it("allows broader scanning and narrower directory permissions", async () => {
    const { runStructureCheck } = await loadChecker();
    using fixture = createFixture({});
    const basePolicyPath = fixture.writePolicy(base, "baseline.json");
    const policyPath = fixture.writePolicy({
      ...base,
      disallowedImports: [{ ...importRule, from: [...importRule.from, "apps/desktop/src/**"] }],
      rootFileAllowlists: [{ ...prefixRule, allowedPrefixes: ["platform/sqlite"] }],
      scan: { sourceRoots: ["apps", "packages", "scripts"] },
      sizeBudgets: { roots: [...base.sizeBudgets.roots, "scripts"] },
    });
    expect(
      runStructureCheck({ rootDir: fixture.rootDir, policyPath, basePolicyPath, env: {} }).findings,
    ).toEqual([]);
  });

  it("carries the old ceiling over Git renames and detects moves beyond the size scan", async () => {
    const { runStructureCheck } = await loadChecker();
    const oldPath = "apps/server/src/old.ts";
    const renamed = "apps/server/src/renamed.ts";
    const outsideScan = "docs/outside.ts";
    const original = Array.from({ length: 8 }, (_, i) => `export const value${i} = ${i};\n`).join(
      "",
    );
    using fixture = createFixture({ [oldPath]: original, "docs/README.md": "Docs\n" });
    const writeSizePolicy = (maxLines: Record<string, number>) =>
      fixture.writePolicy({
        ratchetOwners: {
          source: {
            scopes: ["apps/server/src/**"],
            ownerCard: "fixture",
            retirementGate: "fixture",
          },
        },
        sizeBudgets: { roots: ["apps/server/src"], hardMaxLines: 5, maxLines },
      });
    const policyPath = writeSizePolicy({ [oldPath]: 9 });
    fixture.git("init", "-b", "main");
    fixture.git("add", ".");
    fixture.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "base",
    );
    fixture.git("checkout", "-b", "move-file");
    fixture.git("mv", oldPath, renamed);
    writeSizePolicy({ [renamed]: 9 });
    fixture.git("add", ".");
    fixture.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "rename",
    );

    const check = () =>
      runStructureCheck({ rootDir: fixture.rootDir, policyPath, baseRef: "main", env: {} });
    expect(check().findings).toEqual([]);

    writeSizePolicy({ [renamed]: 10 });
    expect(check().findings).toContainEqual(
      expect.objectContaining({
        rule: "ratchet-expansion",
        file: renamed,
        details: expect.objectContaining({ baseCeiling: 9, ceiling: 10 }),
      }),
    );

    writeSizePolicy({ [renamed]: 9 });
    fixture.write(renamed, `${original}export const added = 8;\nexport const another = 9;\n`);
    expect(check().findings).toContainEqual(
      expect.objectContaining({
        rule: "ratchet-expansion",
        file: renamed,
        details: expect.objectContaining({ oldPath, baseCeiling: 9, actual: 10, checked: true }),
      }),
    );

    fixture.write(renamed, original);
    fixture.git("mv", renamed, outsideScan);
    writeSizePolicy({});
    const report = check();
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      expect.objectContaining({
        rule: "ratchet-expansion",
        file: outsideScan,
        details: expect.objectContaining({ oldPath, baseCeiling: 9, actual: 8, checked: false }),
      }),
    ]);
  });
});
