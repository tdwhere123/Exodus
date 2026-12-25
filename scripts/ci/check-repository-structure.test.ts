// @effect-diagnostics nodeBuiltinImport:off - Runs AST structure checks and CLI subprocesses against disposable temp fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const ciDir = import.meta.dirname;
const repoRoot = NodePath.resolve(ciDir, "../..");
const cliPath = NodePath.join(ciDir, "check-repository-structure.mjs");
const livePolicyPath = NodePath.join(ciDir, "repository-structure-policy.json");

type GraphModule = {
  discoverWorkspaces: (rootDir: string) => ReadonlyArray<{ name: string; dir: string }>;
  extractModuleDependencies: (
    filePath: string,
    sourceText: string,
  ) => ReadonlyArray<{ rawSpecifier: string; kind: "runtime" | "type"; line: number }>;
  resolveExportConditionTarget: (target: unknown, kind?: "runtime" | "type") => string | null;
  collectRepositoryGraph: (
    rootDir: string,
    options?: { sourceRoots?: ReadonlyArray<string> },
  ) => {
    files: Map<
      string,
      {
        path: string;
        lines: number;
        isPureBarrel: boolean;
        edges: ReadonlyArray<{
          rawSpecifier: string;
          kind: "runtime" | "type";
          resolvedFile: string | null;
          tentativeTargetPath: string | null;
          targetPackage: string | null;
          isBuiltin: boolean;
        }>;
      }
    >;
  };
};

type Finding = {
  rule: string;
  ruleId?: string;
  severity: "error" | "warning" | "stale-ratchet";
  file: string;
  line?: number;
  message: string;
  details?: Record<string, unknown>;
};

type CliModule = {
  evaluateRatchetOwners: (policy: Record<string, unknown>) => ReadonlyArray<Finding>;
  evaluateRatchetExpansion: (input: {
    basePolicy: Record<string, unknown>;
    candidatePolicy: Record<string, unknown>;
    renamedFiles?: Map<string, string> | Record<string, string>;
  }) => ReadonlyArray<Finding>;
  runStructureCheck: (options: {
    rootDir: string;
    policyPath: string;
    checkStaleRatchets?: boolean;
    checkMergeBase?: boolean;
    baseRef?: string | null;
    basePolicyPath?: string | null;
    renamedFiles?: Map<string, string> | null;
    env?: Record<string, string | undefined>;
  }) => {
    ok: boolean;
    findings: ReadonlyArray<Finding>;
    infoNotes?: ReadonlyArray<string>;
    counts: {
      errors: number;
      staleRatchets: number;
      warnings: number;
      totalFilesAnalyzed: number;
      totalWorkspaces: number;
    };
    metrics: {
      sizeBudgets: { checkedFiles: number; softWarnings: number; overLimitRatchets: number };
      siblingBudgets: {
        checkedDirectories: number;
        softWarnings: number;
        overLimitRatchets: number;
      };
      functionBudgets: {
        checkedFunctions: number;
        softWarnings: number;
        overLimitRatchets: number;
      };
    };
  };
};

type GlobsModule = {
  compileGlob: (pattern: string) => (value: string) => boolean;
};

const loadModules = async (): Promise<{
  graph: GraphModule;
  globs: GlobsModule;
  cli: CliModule;
}> => {
  const graph = (await import(
    NodeURL.pathToFileURL(NodePath.join(ciDir, "structureGraph.mjs")).href
  )) as GraphModule;
  const globs = (await import(
    NodeURL.pathToFileURL(NodePath.join(ciDir, "structureGlobs.mjs")).href
  )) as GlobsModule;
  const cli = (await import(NodeURL.pathToFileURL(cliPath).href)) as CliModule;
  return { graph, globs, cli };
};

const createFixture = (files: Record<string, string>) => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-structure-")),
  );
  const write = (relPath: string, content: string) => {
    const abs = NodePath.join(root, relPath);
    NodeFS.mkdirSync(NodePath.dirname(abs), { recursive: true });
    NodeFS.writeFileSync(abs, content, "utf8");
  };
  for (const [relPath, content] of Object.entries(files)) write(relPath, content);
  return {
    root,
    write,
    remove(relPath: string) {
      NodeFS.rmSync(NodePath.join(root, relPath), { recursive: true, force: true });
    },
    writePolicy(policy: Record<string, unknown>) {
      const policyPath = NodePath.join(root, "policy.json");
      NodeFS.writeFileSync(policyPath, JSON.stringify(policy, null, 2), "utf8");
      return policyPath;
    },
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
};

const defaultOwners = (scopes: ReadonlyArray<string> = []) => ({
  testOwner: {
    scopes: scopes.length > 0 ? scopes : ["apps/**", "packages/**", "scripts/**"],
    ownerCard: "test-card",
    retirementGate: "Test retirement gate",
  },
});

const runCli = (
  args: ReadonlyArray<string>,
  cwd = repoRoot,
  envOverrides?: Record<string, string | undefined>,
) => {
  const cleanEnv: Record<string, string | undefined> = { ...NodeProcess.env };
  delete cleanEnv.CI;
  delete cleanEnv.GITHUB_BASE_REF;
  delete cleanEnv.GITHUB_EVENT_NAME;
  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) delete cleanEnv[k];
      else cleanEnv[k] = v;
    }
  }
  return NodeChildProcess.spawnSync(NodeProcess.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: cleanEnv,
  });
};

const runGitInFixture = (cwd: string, args: ReadonlyArray<string>) => {
  const res = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  expect(res.status, `${args.join(" ")}: ${res.stderr}`).toBe(0);
  return res.stdout.trim();
};

const makeLines = (count: number) =>
  Array.from({ length: count }, (_, idx) => `export const line${idx} = ${idx};`).join("\n") + "\n";

const makeLongFunction = (header: string, bodyLines: number, footer = "}") =>
  [
    header,
    ...Array.from({ length: bodyLines }, (_, idx) => `  const step${idx} = ${idx};`),
    "  return step0;",
    footer,
  ].join("\n") + "\n";

describe("AST extraction and workspace resolution", () => {
  it("honors pnpm workspace `!` exclusions when discovering workspaces", async () => {
    const { graph } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml":
        'packages:\n  - apps/*\n  - "!apps/excluded"\n  - packages/*\n  - "!packages/ignored"\n',
      "apps/excluded/package.json": JSON.stringify({ name: "@demo/excluded" }),
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "packages/ignored/package.json": JSON.stringify({ name: "@demo/ignored" }),
      "packages/shared/package.json": JSON.stringify({ name: "@demo/shared" }),
    });
    expect(
      graph
        .discoverWorkspaces(fixture.root)
        .map((ws) => ws.dir)
        .sort(),
    ).toEqual(["apps/web", "packages/shared"]);
  });

  it("distinguishes static runtime/type imports, exports, dynamic imports, and require while ignoring comments and strings", async () => {
    const { graph } = await loadModules();
    const source = `
      // import { fakeFromLineComment } from "./commented-out";
      /*
        import "./block-comment";
        require("./block-require");
      */
      const literalText = 'import { fake } from "./string-literal"; require("./str-req")';
      import "./side-effect.ts";
      import {} from "./empty-named.ts";
      import type { PureType } from "./type-only.ts";
      import type DefaultType from "./default-type.ts";
      import type * as NsType from "./ns-type.ts";
      import { type InlineTypeA, type InlineTypeB } from "./all-inline-types.ts";
      import { type MixedType, runtimeVal } from "./mixed-bindings.ts";
      import DefaultVal, { type OnlyNamedType } from "./default-plus-type.ts";
      export type { ReExportType } from "./reexport-type.ts";
      export type * from "./reexport-type-star.ts";
      export { type InlineReExportA, type InlineReExportB } from "./reexport-inline-types.ts";
      export { type InlineReExport, runtimeExport } from "./reexport-mixed.ts";
      export * from "./reexport-star.ts";
      type ImportedType = import("./import-type-node.ts").B;
      type ImportedTypeOf = typeof import("./import-typeof-node.ts");
      const lazy = () => import("./dynamic-import.ts");
      const cjs = require("./cjs-require.cjs");
      const dynamicExpr = (name: string) => import(\`./ignored-\${name}\`);
      export type { ImportedType, ImportedTypeOf };
      export const kept = [literalText, runtimeVal, DefaultVal, runtimeExport, lazy, cjs, dynamicExpr];
    `;
    const edges = graph.extractModuleDependencies("apps/server/src/sample.ts", source);
    expect(edges.map((e) => [e.rawSpecifier, e.kind])).toEqual([
      ["./side-effect.ts", "runtime"],
      ["./empty-named.ts", "runtime"],
      ["./type-only.ts", "type"],
      ["./default-type.ts", "type"],
      ["./ns-type.ts", "type"],
      ["./all-inline-types.ts", "runtime"],
      ["./mixed-bindings.ts", "runtime"],
      ["./default-plus-type.ts", "runtime"],
      ["./reexport-type.ts", "type"],
      ["./reexport-type-star.ts", "type"],
      ["./reexport-inline-types.ts", "runtime"],
      ["./reexport-mixed.ts", "runtime"],
      ["./reexport-star.ts", "runtime"],
      ["./import-type-node.ts", "type"],
      ["./import-typeof-node.ts", "type"],
      ["./dynamic-import.ts", "runtime"],
      ["./cjs-require.cjs", "runtime"],
    ]);
  });

  it("separates runtime vs type package.json exports and follows scoped tsconfig extends while preserving tentativeTargetPath", async () => {
    const { graph, cli } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "~/*": ["./root-src/*"] } },
      }),
      "root-src/rootOnly.ts": "export const r = 1;\n",
      "root-src/shadowed.ts": "export const s = 1;\n",
      "packages/dual/package.json": JSON.stringify({
        name: "@demo/dual",
        exports: {
          ".": { types: "./src/types.d.ts", default: "./src/runtime.ts" },
          "./typesOnly": { types: "./src/typesOnly.d.ts" },
        },
      }),
      "packages/dual/src/types.d.ts": "export interface DualType { ok: boolean; }\n",
      "packages/dual/src/runtime.ts": "export const dualVal = 1;\n",
      "packages/dual/src/typesOnly.d.ts": "export type OnlyType = string;\n",
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "apps/web/tsconfig.base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "~/*": ["./src/*"] } },
      }),
      "apps/web/tsconfig.json": JSON.stringify({
        extends: "./tsconfig.base.json",
      }),
      "apps/web/src/shadowed.ts": "export const s = 2;\n",
      "apps/web/src/entry.ts": `
        import { dualVal } from "@demo/dual";
        import type { DualType } from "@demo/dual";
        import { blocked } from "@demo/dual/typesOnly";
        import { s } from "~/shadowed";
        import { m } from "~/state/missing";
        export type T = DualType | import("@demo/dual").DualType;
        export const out = { dualVal, blocked, s, m };
      `,
      "apps/other/package.json": JSON.stringify({ name: "@demo/other" }),
      "apps/other/src/entry.ts": 'import { r } from "~/rootOnly"; export const out = r;\n',
    });

    const result = graph.collectRepositoryGraph(fixture.root);
    const webEntry = result.files.get("apps/web/src/entry.ts")!;
    const otherEntry = result.files.get("apps/other/src/entry.ts")!;

    const runtimeDual = webEntry.edges.find(
      (e) => e.rawSpecifier === "@demo/dual" && e.kind === "runtime",
    );
    const typeDual = webEntry.edges.filter(
      (e) => e.rawSpecifier === "@demo/dual" && e.kind === "type",
    );
    const typesOnlyRuntime = webEntry.edges.find((e) => e.rawSpecifier === "@demo/dual/typesOnly");
    const shadowedAlias = webEntry.edges.find((e) => e.rawSpecifier === "~/shadowed");
    const missingAlias = webEntry.edges.find((e) => e.rawSpecifier === "~/state/missing");
    const rootAlias = otherEntry.edges.find((e) => e.rawSpecifier === "~/rootOnly");

    expect(runtimeDual?.resolvedFile).toBe("packages/dual/src/runtime.ts");
    expect(typeDual.map((e) => e.resolvedFile)).toEqual([
      "packages/dual/src/types.d.ts",
      "packages/dual/src/types.d.ts",
    ]);
    expect(typesOnlyRuntime).toMatchObject({
      targetPackage: "@demo/dual",
      resolvedFile: null,
      tentativeTargetPath: null,
    });
    expect(shadowedAlias?.resolvedFile).toBe("apps/web/src/shadowed.ts");
    expect(missingAlias).toMatchObject({
      resolvedFile: null,
      tentativeTargetPath: "apps/web/src/state/missing",
    });
    expect(rootAlias?.resolvedFile).toBe("root-src/rootOnly.ts");

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      disallowedImports: [
        {
          id: "no-missing-state",
          from: ["apps/web/src/**"],
          forbidTargetPaths: ["apps/web/src/state/**"],
        },
      ],
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings[0]?.message).toContain("~/state/missing");
  });

  it("resolves relative fallbacks, index barrels, workspace exports, wildcards, tsconfig paths, and external packages", async () => {
    const { graph } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/shared/package.json": JSON.stringify({
        name: "@demo/shared",
        exports: {
          "./stringSubpath": "./src/str.ts",
          "./cond": { types: "./src/cond.ts", import: "./src/cond.ts" },
          "./features/*": { import: "./src/features/*.ts" },
          "./internal/*": null,
        },
      }),
      "packages/shared/src/str.ts": "export const s = 1;\n",
      "packages/shared/src/cond.ts": "export const c = 2;\n",
      "packages/shared/src/features/alpha.ts": "export const a = 3;\n",
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "~/*": ["./src/*"] } },
      }),
      "apps/web/src/lib/helper.tsx": "export const Helper = () => null;\n",
      "apps/web/src/barrel/index.ts": "export const b = 4;\n",
      "apps/web/src/entry.ts": `
        import { Helper } from "./lib/helper.js";
        import { b } from "./barrel";
        import { s } from "@demo/shared/stringSubpath";
        import { c } from "@demo/shared/cond";
        import { a } from "@demo/shared/features/alpha";
        import { blocked } from "@demo/shared/internal/secret";
        import { Helper as AliasHelper } from "~/lib/helper";
        import thirdParty from "zod";
        import * as NodeFS from "node:fs";
        export const out = { Helper, b, s, c, a, blocked, AliasHelper, thirdParty, NodeFS };
      `,
    });

    const result = graph.collectRepositoryGraph(fixture.root);
    const entry = result.files.get("apps/web/src/entry.ts");
    expect(entry).toBeDefined();
    const bySpec = new Map(entry!.edges.map((e) => [e.rawSpecifier, e]));

    expect(bySpec.get("./lib/helper.js")?.resolvedFile).toBe("apps/web/src/lib/helper.tsx");
    expect(bySpec.get("./barrel")?.resolvedFile).toBe("apps/web/src/barrel/index.ts");
    expect(bySpec.get("@demo/shared/stringSubpath")).toMatchObject({
      targetPackage: "@demo/shared",
      resolvedFile: "packages/shared/src/str.ts",
    });
    expect(bySpec.get("@demo/shared/cond")).toMatchObject({
      targetPackage: "@demo/shared",
      resolvedFile: "packages/shared/src/cond.ts",
    });
    expect(bySpec.get("@demo/shared/features/alpha")).toMatchObject({
      targetPackage: "@demo/shared",
      resolvedFile: "packages/shared/src/features/alpha.ts",
    });
    expect(bySpec.get("@demo/shared/internal/secret")).toMatchObject({
      targetPackage: "@demo/shared",
      resolvedFile: null,
    });
    expect(bySpec.get("~/lib/helper")?.resolvedFile).toBe("apps/web/src/lib/helper.tsx");
    expect(bySpec.get("zod")).toMatchObject({
      targetPackage: null,
      resolvedFile: null,
      isBuiltin: false,
    });
    expect(bySpec.get("node:fs")?.isBuiltin).toBe(true);
  });

  it("does not scan gitignored generated bundles under .generated or .astro", async () => {
    const { graph } = await loadModules();
    using fixture = createFixture({
      "apps/web/src/ok.ts": "export const ok = 1;\n",
      "apps/web/.generated/preview-stream/index.js": "var B0=1;export{B0};\n",
      "apps/web/.astro/generated.js": "export const generated = 1;\n",
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    expect([...result.files.keys()]).toEqual(["apps/web/src/ok.ts"]);
  });
});

describe("Rule 1: Cycles (Tarjan SCC) and ratchets", () => {
  it("catches new runtime and type cycles and enforces shrinking ratchets", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/domain/a.ts": 'import { b } from "./b.ts"; export const a = b;\n',
      "apps/server/src/domain/b.ts": 'import { a } from "./a.ts"; export const b = a;\n',
      "apps/server/src/types/x.ts": 'import { y } from "./y.ts"; export type X = typeof y;\n',
      "apps/server/src/types/y.ts":
        'import type { X } from "./x.ts"; export const y = 1 as unknown as X;\n',
    });

    const failPolicy = fixture.writePolicy({
      ratchetOwners: {},
      cycles: [
        {
          id: "domain",
          root: "apps/server/src/domain",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
        {
          id: "types",
          root: "apps/server/src/types",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
      ],
    });
    const failed = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: failPolicy,
      env: {},
    });
    expect(failed.ok).toBe(false);
    expect(failed.findings.map((f) => [f.ruleId, f.severity, f.message])).toEqual([
      [
        "domain",
        "error",
        "Disallowed runtime cycle in domain: apps/server/src/domain/a.ts <-> apps/server/src/domain/b.ts",
      ],
      [
        "types",
        "error",
        "Disallowed type cycle in types: apps/server/src/types/x.ts <-> apps/server/src/types/y.ts",
      ],
    ]);

    const ratchetedPolicy = fixture.writePolicy({
      ratchetOwners: defaultOwners(["apps/server/src/**"]),
      cycles: [
        {
          id: "domain",
          root: "apps/server/src/domain",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: ["apps/server/src/domain/a.ts <-> apps/server/src/domain/b.ts"],
          allowedTypeCycles: [],
        },
        {
          id: "types",
          root: "apps/server/src/types",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: ["apps/server/src/types/x.ts <-> apps/server/src/types/y.ts"],
        },
      ],
    });
    expect(
      cli.runStructureCheck({ rootDir: fixture.root, policyPath: ratchetedPolicy, env: {} }).ok,
    ).toBe(true);

    // Cut the domain cycle and verify stale ratchet fails by default unless disabled.
    fixture.write("apps/server/src/domain/b.ts", "export const b = 2;\n");
    const stale = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: ratchetedPolicy,
      env: {},
    });
    expect(stale.ok).toBe(false);
    expect(stale.counts.staleRatchets).toBe(1);
    expect(
      cli.runStructureCheck({
        rootDir: fixture.root,
        policyPath: ratchetedPolicy,
        checkStaleRatchets: false,
        env: {},
      }).ok,
    ).toBe(true);
  });
});

describe("Rule 2: Directory ranks and testkit isolation", () => {
  it("rejects duplicate and overlapping rank buckets before checking imports", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({});
    const policyPath = fixture.writePolicy({
      directoryRanks: [
        {
          id: "server-dag",
          root: "apps/server/src",
          ranks: [
            { rank: 0, buckets: ["work/"] },
            { rank: 1, buckets: ["work/dispatch/", "work/dispatch/queue.ts"] },
            { rank: 2, buckets: ["work/dispatch/"] },
          ],
        },
      ],
      ratchetOwners: defaultOwners(),
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings).toHaveLength(6);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          ruleId: "server-dag",
          message: expect.stringContaining('"work/" and "work/dispatch/queue.ts"'),
        }),
        expect.objectContaining({
          severity: "error",
          ruleId: "server-dag",
          message: expect.stringContaining('"work/dispatch/" and "work/dispatch/"'),
        }),
      ]),
    );
  });

  it("enforces ordered rank DAG, intra-rank prohibitions, and production testkit isolation", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/dag/policy/p.ts": "export const p = 1;\n",
      "apps/server/src/dag/execution/e.ts":
        'import { p } from "../policy/p.ts"; export const e = p;\n',
      "apps/server/src/dag/continuity/c.ts":
        'import { e } from "../execution/e.ts"; export const c = e;\n',
      "apps/server/src/dag/commands/cmd.ts":
        'import { p } from "../policy/p.ts"; export const cmd = p;\n',
      "apps/server/src/dag/commands/cmd.test.ts":
        'import { fixtureHelper } from "../testkit/harness.ts"; export const t = fixtureHelper;\n',
      "apps/server/src/dag/testkit/harness.ts": "export const fixtureHelper = 1;\n",
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      directoryRanks: [
        {
          id: "dag",
          root: "apps/server/src/dag",
          forbidSameRankCrossBucket: true,
          requireAllFilesAssigned: true,
          ranks: [
            { rank: 0, buckets: ["policy/"] },
            { rank: 5, buckets: ["execution/", "continuity/"] },
            { rank: 6, buckets: ["commands/"] },
            { rank: 9, buckets: ["testkit/"] },
          ],
          forbiddenEdges: [
            { from: "continuity/", to: "execution/", reason: "continuity sits below execution" },
          ],
        },
      ],
      testkitIsolation: {
        productionRoots: ["apps/*/src"],
      },
    });

    const explicitFail = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: policy,
      env: {},
    });
    expect(explicitFail.ok).toBe(false);
    expect(explicitFail.findings.map((f) => f.message)).toEqual([
      expect.stringContaining("Forbidden rank direction continuity/ -> execution/"),
    ]);

    // Fix continuity -> execution, then break upward rank and testkit isolation.
    fixture.write(
      "apps/server/src/dag/continuity/c.ts",
      'import { p } from "../policy/p.ts"; export const c = p;\n',
    );
    expect(cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} }).ok).toBe(
      true,
    );

    fixture.write(
      "apps/server/src/dag/policy/p.ts",
      'import { cmd } from "../commands/cmd.ts"; export const p = cmd;\n',
    );
    fixture.write(
      "apps/server/src/dag/commands/cmd.ts",
      'import { fixtureHelper } from "../testkit/harness.ts"; export const cmd = fixtureHelper;\n',
    );
    const multiFail = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(multiFail.ok).toBe(false);
    expect(multiFail.findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining(["directory-ranks", "testkit-isolation"]),
    );
  });
});

describe("Rule 3: Package manifests and disallowed import boundaries", () => {
  it.each(["./*", "./host/*"])(
    "rejects the wildcard subpath export %s in contracts",
    async (key) => {
      const { cli } = await loadModules();
      using fixture = createFixture({
        "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
        "packages/contracts/package.json": JSON.stringify({
          name: "@exodus/contracts",
          exports: { [key]: "./src/*.ts" },
        }),
      });
      const policyPath = fixture.writePolicy({
        packageManifestRules: [
          {
            id: "shared-no-root-barrel",
            packages: ["packages/contracts"],
            forbidRootExport: true,
            forbidWildcardExports: true,
          },
        ],
        ratchetOwners: defaultOwners(),
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings).toEqual([
        expect.objectContaining({
          severity: "error",
          ruleId: "shared-no-root-barrel",
          file: "packages/contracts/package.json",
          message: expect.stringContaining("wildcard subpath exports"),
        }),
      ]);
    },
  );

  it("catches root barrel exports, forbidden manifest dependencies, and cross-package/layer imports", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/shared/package.json": JSON.stringify({
        name: "@demo/shared",
        exports: { ".": "./src/index.ts", "./ok": "./src/ok.ts" },
      }),
      "packages/shared/src/index.ts": "export const bad = 1;\n",
      "packages/shared/src/ok.ts": "export const ok = 1;\n",
      "packages/provider-core/package.json": JSON.stringify({
        name: "@demo/provider-core",
        exports: { "./server": "./src/server.ts" },
      }),
      "packages/provider-core/src/server.ts": "export const probe = 1;\n",
      "packages/source-control-sample/package.json": JSON.stringify({
        name: "@demo/source-control-sample",
        dependencies: { "@demo/provider-core": "workspace:*" },
      }),
      "packages/source-control-sample/src/driver.ts":
        'import { probe } from "@demo/provider-core/server"; export const d = probe;\n',
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "~/*": ["./src/*"] } },
      }),
      "apps/web/src/state/session.ts": "export const session = {};\n",
      "apps/web/src/components/ui/button.tsx":
        'import { session } from "~/state/session"; import * as NodeFS from "node:fs"; export const B = { session, NodeFS };\n',
      "apps/web/src/docLeak.ts": 'import { x } from "../../.do-it/spec"; export const l = x;\n',
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      packageManifestRules: [
        { id: "shared-no-root", packages: ["packages/shared"], forbidRootExport: true },
        {
          id: "pluggable-deps",
          packages: ["packages/source-control-*"],
          forbiddenDependencies: ["@demo/provider-core"],
        },
      ],
      disallowedImports: [
        {
          id: "pluggable-imports",
          from: ["packages/source-control-*/src/**"],
          forbidTargetPackages: ["@demo/provider-core"],
        },
        {
          id: "web-no-node",
          from: ["apps/web/src/**"],
          forbidBuiltins: true,
        },
        {
          id: "ui-no-state",
          from: ["apps/web/src/components/ui/**"],
          forbidTargetPaths: ["apps/web/src/state/**"],
        },
        {
          id: "no-do-it",
          from: ["apps/*/src/**", "packages/*/src/**"],
          forbidSpecifiers: ["(?:^|/)\\.do-it(?:/|$)"],
        },
      ],
    });

    const result = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(result.ok).toBe(false);
    expect(result.counts.errors).toBe(6);
    expect(result.findings.map((f) => f.ruleId ?? f.rule)).toEqual(
      expect.arrayContaining([
        "shared-no-root",
        "pluggable-deps",
        "pluggable-imports",
        "web-no-node",
        "ui-no-state",
        "no-do-it",
      ]),
    );
  });
});

describe("Rules 4, 5, and 6: Directories, retired paths, budgets, root allowlists, and forbidden IDs", () => {
  it("enforces banned directories, retired paths, file/sibling ratchets, root allowlists, and ID bans", async () => {
    const { cli } = await loadModules();
    const cardToken = ["B", "4", "R", "9"].join("");
    const idToken = ["CARD", "ID", "TEST"].join("_");
    using fixture = createFixture({
      "apps/server/src/keep.ts": "export const keep = 1;\n",
      "apps/server/src/stray.ts": "export const stray = 1;\n",
      "apps/server/src/utils/x.ts": "export const x = 1;\n",
      [`apps/server/src/${cardToken}/y.ts`]: "export const y = 1;\n",
      "apps/server/src/big.ts": makeLines(805),
      "apps/server/src/warn.ts": makeLines(500),
      "apps/server/src/ratcheted.ts": makeLines(810),
      "apps/server/src/overRatchet.ts": makeLines(905),
      "apps/marketing/index.ts": "export const retired = true;\n",
      "apps/web/src/icon.svg": `<svg data-token="${cardToken}"></svg>\n`,
      "apps/web/src/idViolation.ts": `export const label = "${idToken}";\n`,
    });

    const policy = fixture.writePolicy({
      ratchetOwners: defaultOwners(["apps/server/src/**"]),
      bannedDirectories: {
        roots: ["apps", "packages"],
        bannedExactNames: ["utils", "helpers", "misc", "common"],
        bannedNamePatterns: ["^B\\d+R\\d+$"],
        allowedDirectories: [],
      },
      retiredPaths: ["apps/marketing"],
      sizeBudgets: {
        roots: ["apps/*/src"],
        softWarningLines: 500,
        hardMaxLines: 800,
        staleDropThreshold: 50,
        maxLines: {
          "apps/server/src/ratcheted.ts": 900,
          "apps/server/src/overRatchet.ts": 900,
          "apps/server/src/missing.ts": 850,
        },
      },
      siblingBudgets: {
        roots: ["apps/*/src"],
        softWarningSiblings: 2,
        hardMaxSiblings: 3,
      },
      rootFileAllowlists: [
        {
          id: "server-root",
          directory: "apps/server/src",
          allowedFiles: ["keep.ts", "big.ts", "warn.ts", "ratcheted.ts", "overRatchet.ts"],
          legacyAllowedFiles: ["gone.ts"],
        },
      ],
      forbiddenIds: {
        rules: [{ id: "test-token", pattern: "\\bCARD_ID_TEST\\b" }],
      },
    });

    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.counts.warnings).toBe(1);
    expect(report.findings.map((f) => [f.rule, f.severity, f.file])).toEqual(
      expect.arrayContaining([
        ["banned-directories", "error", "apps/server/src/utils"],
        ["banned-directories", "error", `apps/server/src/${cardToken}`],
        ["retired-paths", "error", "apps/marketing"],
        ["size-budgets", "error", "apps/server/src/big.ts"],
        ["size-budgets", "error", "apps/server/src/overRatchet.ts"],
        ["size-budgets", "warning", "apps/server/src/warn.ts"],
        ["size-budgets", "stale-ratchet", "apps/server/src/ratcheted.ts"],
        ["size-budgets", "stale-ratchet", "apps/server/src/missing.ts"],
        ["sibling-budgets", "error", "apps/server/src"],
        ["root-file-allowlist", "error", "apps/server/src/stray.ts"],
        ["root-file-allowlist", "stale-ratchet", "apps/server/src/gone.ts"],
        ["forbidden-ids", "error", "apps/web/src/idViolation.ts"],
      ]),
    );
    expect(report.findings.some((f) => f.file.endsWith("icon.svg"))).toBe(false);
  });

  it("matches dynamic card/decision/scenario/wave strings in content and paths with the live forbidden-id policy", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      forbiddenIds: unknown;
    };
    const tokens = [
      ["B", "4", "R", "1"].join(""),
      ["B", "4", "R", "2", "a", "8"].join(""),
      ["B", "1"].join(""),
      ["B", "2"].join(""),
      ["F", "0", "R"].join(""),
      ["D", "24"].join(""),
      ["S", "36"].join(""),
      ["Wave", " ", "1"].join(""),
    ];
    const pathTokenA = ["B", "4", "R", "2", "a", "8"].join("");
    const pathTokenB = ["B", "1"].join("");
    const pathTokenC = ["Wave", "1"].join("");
    using fixture = createFixture({
      "apps/server/src/clean.ts": [
        'export const device = "Samsung Galaxy S20";',
        'export const sheetXml = \'<c r="B1" t="b"></c>\';',
      ].join("\n"),
      "apps/server/src/dirty.ts": tokens
        .map((t, idx) => `export const t${idx} = "${t}";`)
        .join("\n"),
      [`apps/server/src/${pathTokenA}.ts`]: "export const p1 = 1;\n",
      [`apps/server/src/${pathTokenB}.ts`]: "export const p2 = 2;\n",
      [`apps/server/src/${pathTokenC}/mod.ts`]: "export const p3 = 3;\n",
    });
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => f.file).sort()).toEqual(
      [
        ...tokens.map(() => "apps/server/src/dirty.ts"),
        `apps/server/src/${pathTokenA}.ts`,
        `apps/server/src/${pathTokenB}.ts`,
        `apps/server/src/${pathTokenC}/mod.ts`,
      ].sort(),
    );
  });

  it("rejects reintroduction of retired T3 MCP prefixes, prompt tags, env vars, and metric names", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      forbiddenIds: { rules: Array<{ id: string }> };
    };
    const namingRuleIds = [
      "legacy-t3tools-scope",
      "legacy-mcp-t3-code-prefix",
      "legacy-t3-code-prompt-tag",
      "legacy-t3-env-prefix",
      "legacy-t3-mcp-tool-name",
      "legacy-t3-metric-name",
    ];
    expect(livePolicy.forbiddenIds.rules.map((rule) => rule.id)).toEqual(
      expect.arrayContaining(namingRuleIds),
    );

    const mcpHyphen = ["mcp__", "t3-code", "__"].join("");
    const mcpUnderscore = ["mcp__", "t3_code", "__"].join("");
    const promptTag = ["<", "t3_code_", "instructions>"].join("");
    const t3codeEnv = ["T3", "CODE", "_HOME"].join("");
    const t3mcpEnv = ["T3", "_MCP", "_TOKEN"].join("");
    const t3piEnv = ["T3", "_PI", "_HOME"].join("");
    const viteT3codeEnv = ["VITE", "T3CODE", "RELAY_URL"].join("_");
    const expoT3codeEnv = ["EXPO_PUBLIC", "T3CODE", "RELEASES_PAGE_URL"].join("_");
    const expoT3Env = ["EXPO_PUBLIC", "T3", "RENDER_COUNTER"].join("_");
    const t3TestEnv = ["T3", "TEST", "ORIGIN"].join("_");
    const mcpToolName = ["t3", "thread", "read"].join("_");
    const metricCall = ["Metric.", "counter(", '"', "t3_", 'rpc_requests_total"'].join("");

    using fixture = createFixture({
      "apps/server/src/clean.ts": [
        "export const home = process.env.EXODUS_HOME;",
        'export const tool = "mcp__exodus__delegate_task";',
        'export const tag = "<exodus_instructions>";',
        'export const metric = Metric.counter("exodus_rpc_requests_total");',
      ].join("\n"),
      "apps/server/src/dirty.ts": [
        `export const hyphen = "${mcpHyphen}";`,
        `export const underscore = "${mcpUnderscore}";`,
        `export const tag = "${promptTag}";`,
        `export const t3code = "${t3codeEnv}";`,
        `export const t3mcp = "${t3mcpEnv}";`,
        `export const t3pi = "${t3piEnv}";`,
        `export const viteT3code = "${viteT3codeEnv}";`,
        `export const expoT3code = "${expoT3codeEnv}";`,
        `export const expoT3 = "${expoT3Env}";`,
        `export const t3Test = "${t3TestEnv}";`,
        `export const mcpTool = "${mcpToolName}";`,
        `export const metric = ${metricCall};`,
      ].join("\n"),
    });
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    const namingFindings = report.findings.filter((f) => f.rule === "forbidden-ids");
    expect(namingFindings.every((f) => f.file === "apps/server/src/dirty.ts")).toBe(true);
    expect(namingFindings.some((f) => f.file === "apps/server/src/clean.ts")).toBe(false);
    expect(namingFindings.map((f) => f.ruleId).sort()).toEqual(
      [
        "legacy-mcp-t3-code-prefix",
        "legacy-mcp-t3-code-prefix",
        "legacy-t3-code-prompt-tag",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-env-prefix",
        "legacy-t3-mcp-tool-name",
        "legacy-t3-metric-name",
      ].sort(),
    );
    expect(
      namingFindings
        .filter((f) => f.ruleId === "legacy-t3-env-prefix")
        .map((f) => f.details?.token),
    ).toEqual(expect.arrayContaining([expoT3codeEnv, expoT3Env, t3TestEnv]));
  });

  it("checks tracked root configuration and live docs around the historical ledger", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      scan: unknown;
      forbiddenIds: unknown;
    };
    const packageName = ["@t3tools", "/shared"].join("");
    const serviceContext = ["T3", "SERVICE_LAUNCHER_CONTEXT"].join("_");
    const serviceUnit = ["T3", "BOOT_SERVICE_UNIT"].join("_");
    const scenario = ["T3", "SCENARIO_APP_DIR"].join("_");
    const context = ["<", "t3", "_context>"].join("");
    const mcpToolName = ["t3", "thread", "read"].join("_");
    const preservedBaselineRow = `| \`apps/server/src/cli/browser.ts\`, \`cli/config.ts\` | \`EXODUS_HOME\` then \`${["T3CODE", "HOME"].join("_")}\` then \`~/.exodus\` | CLI serve / browser open | \`cli/config.test.ts\` |`;
    const newTableRow = `| new-file.ts | calls ${mcpToolName} | runtime | test |`;
    using fixture = createFixture({
      ".env.example": `${serviceContext}=example\n`,
      ".pnpmfile.cjs": `module.exports = { retired: "${packageName}" };\n`,
      "tsconfig.base.json": JSON.stringify({ compilerOptions: { paths: { [packageName]: [] } } }),
      "pnpm-lock.yaml": `packages:\n  ${packageName}: {}\n`,
      "root-guide.txt": `Set ${serviceUnit} here.\n`,
      ".vite-hooks/pre-commit": `vp staged\n${mcpToolName}\n`,
      "docs/user/install.md": `Set ${scenario} here.\n`,
      "docs/handbook/fork-baseline.md": [
        "# Fork baseline",
        `See ${packageName}.`,
        "## Change ledger",
        "### B0 — local isolation",
        preservedBaselineRow,
        `Closed on (\`0123456789abcdef0123456789abcdef01234567\`) mentioning ${packageName}.`,
        `Ordinary non-SHA prose under B0 calling ${mcpToolName}.`,
        "```md",
        "## Example heading inside the historical section",
        `| \`b.ts\` | ${serviceUnit} | x | y |`,
        "```",
        newTableRow,
        "### B14 — naming unification",
        `| \`c.ts\` | ${packageName} | x | y |`,
        "## Current behavior",
        `Use ${context}.`,
      ].join("\n"),
    });
    runGitInFixture(fixture.root, ["init", "--initial-branch=main"]);
    NodeFS.chmodSync(NodePath.join(fixture.root, ".vite-hooks/pre-commit"), 0o755);
    runGitInFixture(fixture.root, ["add", "root-guide.txt", ".vite-hooks/pre-commit"]);
    const policy = fixture.writePolicy({
      scan: livePolicy.scan,
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: policy,
      checkMergeBase: false,
    });
    expect(report.findings.map(({ file, line }) => [file, line]).sort()).toEqual(
      [
        [".env.example", 1],
        [".pnpmfile.cjs", 1],
        [".vite-hooks/pre-commit", 2],
        ["docs/handbook/fork-baseline.md", 10],
        ["docs/handbook/fork-baseline.md", 12],
        ["docs/handbook/fork-baseline.md", 14],
        ["docs/handbook/fork-baseline.md", 16],
        ["docs/handbook/fork-baseline.md", 2],
        ["docs/handbook/fork-baseline.md", 6],
        ["docs/handbook/fork-baseline.md", 7],
        ["docs/user/install.md", 1],
        ["pnpm-lock.yaml", 2],
        ["root-guide.txt", 1],
        ["tsconfig.base.json", 1],
      ].sort(),
    );
  });

  it("scans ndjson fixtures, VITE_T3CODE env, retired MCP tool names, specs, active plans, and excludes completion/gitignore files", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      scan: unknown;
      forbiddenIds: unknown;
    };
    const viteT3codeEnv = ["VITE", "T3CODE", "RELAY_URL"].join("_");
    const mcpToolName = ["t3", "thread", "read"].join("_");
    const cardId = "B14";
    const t3SshSecret = ["T3", "SSH", "AUTH", "SECRET"].join("_");
    const t3EvalEnv = ["T3", "EVAL", "PORT"].join("_");
    const t3E2eEnv = ["T3", "E2E", "MODE"].join("_");
    const t3UninstallEnv = ["T3", "UNINSTALL", "RUNTIME"].join("_");
    const t3SetEnv = ["T3", "SET"].join("_");
    const t3PathEnv = ["T3", "PATH"].join("_");
    const bareMcpName = ["'", "t3", "-code", "'"].join("");
    const t3codeHomeEnv = ["T3CODE", "HOME"].join("_");
    const preservedBaselineLine = `\`${t3codeHomeEnv}\`); env \`EXODUS_HOME\` preferred over \`${t3codeHomeEnv}\`; production`;
    const acceptanceFile = ".do-it/plans/acceptance.md";
    const acceptanceRow = NodeFS.readFileSync(
      new URL(`../../${acceptanceFile}`, import.meta.url),
      "utf8",
    )
      .split(/\r?\n/)
      .find((line) => line.startsWith("| S35 "));
    expect(acceptanceRow).toBeDefined();
    using fixture = createFixture({
      ".gitignore": "*.ignored.md\n.do-it/worklog/\n",
      "apps/server/src/replay.ndjson": `{"tool":"${mcpToolName}"}\n`,
      "apps/server/src/transport/mcp/server.ts": `export const name = ${bareMcpName};\n`,
      "packages/shared/src/appearance/themePalettes.ts": `export const id = ${bareMcpName};\n`,
      "packages/shared/src/host/process/subprocessEnvironment.ts": `export const stripped = ["${t3SshSecret}", "${t3EvalEnv}", "${t3E2eEnv}", "${t3UninstallEnv}", "${t3SetEnv}", "${t3PathEnv}"];\n`,
      "apps/server/src/env-leak.ts": `export const leaked = ["${t3SshSecret}", "${t3EvalEnv}", "${t3E2eEnv}", "${t3UninstallEnv}", "${t3SetEnv}", "${t3PathEnv}"];\n`,
      ".do-it/specs/architecture.md": `Set ${viteT3codeEnv} here.\nCall ${mcpToolName}.\nCard ${cardId} stays in specs.\n`,
      ".do-it/plans/polish/P1-active.md": `Active plan must not use ${viteT3codeEnv} or ${mcpToolName}.\n`,
      "docs/handbook/fork-baseline.md": [
        "# Fork Baseline",
        "Active spec line.",
        "### B0",
        preservedBaselineLine,
        `Use ${mcpToolName} here.`,
      ].join("\n"),
      [acceptanceFile]: `${acceptanceRow}\n${acceptanceRow} ${mcpToolName}\n`,
      ".do-it/worklog/notes.md": `Worklog mentions ${mcpToolName}.\n`,
      "docs/scratch.ignored.md": `Ignored doc mentions ${mcpToolName}.\n`,
    });
    runGitInFixture(fixture.root, ["init", "--initial-branch=main"]);
    runGitInFixture(fixture.root, ["add", ".gitignore", "apps/server/src/replay.ndjson"]);
    const policy = fixture.writePolicy({
      scan: livePolicy.scan,
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: policy,
      checkMergeBase: false,
      env: {},
    });
    expect(report.ok).toBe(false);
    const namingFindings = report.findings.filter((f) => f.rule === "forbidden-ids");
    expect(
      namingFindings.some(
        (f) => f.file === "apps/server/src/replay.ndjson" && f.ruleId === "legacy-t3-mcp-tool-name",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === "apps/server/src/transport/mcp/server.ts" &&
          f.ruleId === "legacy-t3-code-mcp-server-name",
      ),
    ).toBe(true);
    expect(
      namingFindings.some((f) => f.file === "packages/shared/src/appearance/themePalettes.ts"),
    ).toBe(false);
    expect(
      namingFindings.some(
        (f) => f.file === "packages/shared/src/host/process/subprocessEnvironment.ts",
      ),
    ).toBe(false);
    expect(
      namingFindings
        .filter(
          (f) => f.file === "apps/server/src/env-leak.ts" && f.ruleId === "legacy-t3-env-prefix",
        )
        .map((f) => f.details?.token),
    ).toEqual([t3SshSecret, t3EvalEnv, t3E2eEnv, t3UninstallEnv, t3SetEnv, t3PathEnv]);
    expect(
      namingFindings.some(
        (f) =>
          f.file === ".do-it/specs/architecture.md" &&
          f.ruleId === "legacy-t3-env-prefix" &&
          f.details?.token === viteT3codeEnv,
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) => f.file === ".do-it/specs/architecture.md" && f.ruleId === "legacy-t3-mcp-tool-name",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) => f.file === ".do-it/specs/architecture.md" && f.ruleId === "backend-card-id",
      ),
    ).toBe(false);
    expect(
      namingFindings.some(
        (f) => f.file === ".do-it/plans/polish/P1-active.md" && f.ruleId === "legacy-t3-env-prefix",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === ".do-it/plans/polish/P1-active.md" && f.ruleId === "legacy-t3-mcp-tool-name",
      ),
    ).toBe(true);
    expect(
      namingFindings
        .filter((f) => f.file === "docs/handbook/fork-baseline.md")
        .map((f) => [f.line, f.ruleId]),
    ).toEqual([[5, "legacy-t3-mcp-tool-name"]]);
    expect(
      namingFindings.filter((f) => f.file === acceptanceFile).map((f) => [f.line, f.ruleId]),
    ).toEqual([[2, "legacy-t3-mcp-tool-name"]]);
    expect(
      namingFindings.some(
        (f) => f.file === ".do-it/worklog/notes.md" || f.file === "docs/scratch.ignored.md",
      ),
    ).toBe(false);
  });

  it.each([
    { result: "Verified at candidate", rules: [] },
    { result: "Verified with t3_thread_read", rules: ["legacy-t3-mcp-tool-name"] },
  ])("scans the acceptance result cell in '$result'", async ({ result, rules }) => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      scan: unknown;
      forbiddenIds: unknown;
    };
    const acceptanceFile = ".do-it/plans/acceptance.md";
    const row = NodeFS.readFileSync(NodePath.join(repoRoot, acceptanceFile), "utf8")
      .split(/\r?\n/)
      .find((line) => line.startsWith("| S35 "));
    expect(row).toBeDefined();
    const updatedRow = row!.replace(/\|[^|]*\|$/, `| ${result} |\n`);
    expect(updatedRow).toContain(result);
    using fixture = createFixture({
      [acceptanceFile]: updatedRow,
    });
    const policy = fixture.writePolicy({
      scan: livePolicy.scan,
      forbiddenIds: livePolicy.forbiddenIds,
      ratchetOwners: {},
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(rules.length === 0);
    expect(report.findings.map((finding) => finding.ruleId)).toEqual(rules);
  });

  it("scans tracked Python and non-ignored env examples while skipping binary and ignored files", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      forbiddenIds: unknown;
    };
    const token = "T3CODE_HOME";
    const python = "scripts/dev/sample.py";
    const envExample = "apps/web/.env.example";
    using fixture = createFixture({
      ".gitignore": "*.ignored\n",
      [python]: `import os\nprint(os.environ["${token}"])\n`,
      [envExample]: `${token}=/tmp/retired-home\n`,
      "scripts/dev/fixture.data": `\0${token}\0`,
      "scripts/dev/local.ignored": token,
    });
    runGitInFixture(fixture.root, ["init", "--initial-branch=main"]);
    runGitInFixture(fixture.root, ["add", python]);
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map(({ file, ruleId }) => [file, ruleId]).sort()).toEqual([
      [envExample, "legacy-t3-env-prefix"],
      [python, "legacy-t3-env-prefix"],
    ]);
  });

  it("rejects @t3tools imports, closing prompt tags, T3_ACP env, multiline metrics, and regressions outside apps/packages/scripts", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      forbiddenIds: { rules: Array<{ id: string }> };
    };
    const t3toolsShared = ["@", "t3tools", "/", "shared"].join("");
    const closingTag = ["</", "t3_code_", "instructions>"].join("");
    const t3acpEnv = ["T3", "_ACP", "_MCP_NODE"].join("");
    const multilineMetric = ["Metric.", "counter(", "\n  ", '"', "t3_", 'example_total"'].join("");

    using fixture = createFixture({
      "apps/server/src/legacy-import.ts": `import { x } from "${t3toolsShared}";\n`,
      "apps/server/src/legacy-import.test.ts": `import { x } from "${t3toolsShared}";\n`,
      "apps/server/src/multiline-metric.ts": `export const metric = ${multilineMetric};\n`,
      "apps/server/src/prompt-and-env.ts": [
        `export const tag = "${closingTag}";`,
        `export const envName = "${t3acpEnv}";`,
      ].join("\n"),
      ".github/workflows/legacy.yml": `env:\n  TOOL: ${t3toolsShared}\n`,
      ".agents/skills/demo/scripts/legacy.sh": `echo "${t3acpEnv}"\n`,
      "evals/legacy.ts": `export const tag = "${closingTag}";\n`,
      "apps/demo/contract.d.ts": `export type ${["B", "3"].join("")} = string;\n`,
      "package.json": JSON.stringify({ dependencies: { [t3toolsShared]: "1.0.0" } }, null, 2),
    });
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      forbiddenIds: livePolicy.forbiddenIds,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    const namingFindings = report.findings.filter((f) => f.rule === "forbidden-ids");
    expect(
      namingFindings.some(
        (f) => f.file === "apps/server/src/legacy-import.ts" && f.ruleId === "legacy-t3tools-scope",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === "apps/server/src/legacy-import.test.ts" && f.ruleId === "legacy-t3tools-scope",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === "apps/server/src/multiline-metric.ts" && f.ruleId === "legacy-t3-metric-name",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === "apps/server/src/prompt-and-env.ts" &&
          f.ruleId === "legacy-t3-code-prompt-tag",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === "apps/server/src/prompt-and-env.ts" && f.ruleId === "legacy-t3-env-prefix",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) => f.file === ".github/workflows/legacy.yml" && f.ruleId === "legacy-t3tools-scope",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) =>
          f.file === ".agents/skills/demo/scripts/legacy.sh" && f.ruleId === "legacy-t3-env-prefix",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) => f.file === "evals/legacy.ts" && f.ruleId === "legacy-t3-code-prompt-tag",
      ),
    ).toBe(true);
    expect(
      namingFindings.some(
        (f) => f.file === "apps/demo/contract.d.ts" && f.ruleId === "backend-card-id",
      ),
    ).toBe(true);
    expect(
      namingFindings.some((f) => f.file === "package.json" && f.ruleId === "legacy-t3tools-scope"),
    ).toBe(true);
  });
});

describe("New structural gates: cross-package cycles, ImportTypeNode, verbatimModuleSyntax, testkit basename, externalImports, privateBarrels, functionBudgets", () => {
  it("treats ImportTypeNode as type edge and import { type X } as runtime edge in cycles and DAG checks", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/typecycle/a.ts": 'import { b } from "./b.ts"; export type A = typeof b;\n',
      "apps/server/src/typecycle/b.ts": 'export type B = import("./a.ts").A; export const b = 1;\n',
      "apps/server/src/vmscycle/a.ts": 'import { type B } from "./b.ts"; export type A = B;\n',
      "apps/server/src/vmscycle/b.ts": 'import { type A } from "./a.ts"; export type B = A;\n',
      "apps/server/src/dag/low/l.ts": 'export type T = import("../high/h.ts").H;\n',
      "apps/server/src/dag/high/h.ts": "export type H = string;\n",
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      cycles: [
        {
          id: "type-cycle-runtime-only",
          root: "apps/server/src/typecycle",
          checkRuntime: true,
          checkType: false,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
        {
          id: "vms-runtime-cycle",
          root: "apps/server/src/vmscycle",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
      ],
      directoryRanks: [
        {
          id: "dag-with-import-type",
          root: "apps/server/src/dag",
          checkTypeEdges: true,
          ranks: [
            { rank: 0, buckets: ["low/"] },
            { rank: 1, buckets: ["high/"] },
          ],
        },
      ],
    });

    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.ruleId === "type-cycle-runtime-only")).toBe(false);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "vms-runtime-cycle",
          severity: "error",
          message: expect.stringContaining("Disallowed runtime cycle"),
        }),
        expect.objectContaining({
          ruleId: "dag-with-import-type",
          severity: "error",
          message: expect.stringContaining("Lower rank 0 (low/) imports higher rank 1 (high/)"),
        }),
      ]),
    );

    const typeCheckPolicy = fixture.writePolicy({
      ratchetOwners: {},
      cycles: [
        {
          id: "type-cycle-with-types",
          root: "apps/server/src/typecycle",
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
      ],
    });
    const typeFail = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: typeCheckPolicy,
      env: {},
    });
    expect(typeFail.ok).toBe(false);
    expect(typeFail.findings[0]?.message).toContain("Disallowed type cycle");
  });

  it("catches cross-package backend-combined cycles and production testkit.ts basename imports", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/provider-core/package.json": JSON.stringify({
        name: "@demo/provider-core",
        exports: { "./driver": "./src/driver.ts" },
      }),
      "packages/provider-core/src/driver.ts":
        'import { srv } from "../../../apps/server/src/srv.ts"; export const d = srv;\n',
      "apps/server/package.json": JSON.stringify({ name: "@demo/server" }),
      "apps/server/src/srv.ts":
        'import { d } from "@demo/provider-core/driver"; export const srv = d;\n',
      "packages/provider-pi/package.json": JSON.stringify({ name: "@demo/provider-pi" }),
      "packages/provider-pi/src/server/testkit.ts": "export const piHelper = 1;\n",
      "packages/provider-pi/src/server/adapter.test.ts":
        'import { piHelper } from "./testkit.ts"; export const ok = piHelper;\n',
      "packages/provider-pi/src/server/adapter.ts":
        'import { piHelper } from "./testkit.ts"; export const bad = piHelper;\n',
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      cycles: [
        {
          id: "backend-combined",
          roots: ["apps/server/src", "packages/provider-core/src", "packages/provider-pi/src"],
          includeTests: false,
          checkRuntime: true,
          checkType: true,
          allowedRuntimeCycles: [],
          allowedTypeCycles: [],
        },
      ],
      testkitIsolation: {
        productionRoots: ["apps/*/src", "packages/*/src"],
        testkitMatchers: ["**/testkit.*", "**/testkit/**"],
      },
    });

    const failed = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(failed.ok).toBe(false);
    expect(failed.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "cycles",
          ruleId: "backend-combined",
          severity: "error",
        }),
        expect.objectContaining({
          rule: "testkit-isolation",
          severity: "error",
          file: "packages/provider-pi/src/server/adapter.ts",
        }),
      ]),
    );
    expect(failed.findings.some((f) => f.file.endsWith("adapter.test.ts"))).toBe(false);

    fixture.write("packages/provider-core/src/driver.ts", "export const d = 1;\n");
    fixture.write("packages/provider-pi/src/server/adapter.ts", "export const ok = 1;\n");
    expect(cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} }).ok).toBe(
      true,
    );
  });

  it("enforces orchestration-v2 externalImports, privateBarrels, and functionBudgets", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/pkg/package.json": JSON.stringify({
        name: "@demo/pkg",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/pkg/src/leaf.ts": "export const leaf = 1;\n",
      "packages/pkg/src/index.ts": 'export { leaf } from "./leaf.ts";\n',
      "apps/server/package.json": JSON.stringify({ name: "@demo/server" }),
      "apps/server/src/exodus/store.ts": "export const store = 1;\n",
      "apps/server/src/exodus/index.ts": 'export { store } from "./store.ts";\n',
      "apps/server/src/exodus/localIndex/index.ts":
        'import { store } from "../store.ts"; export const localValue = store + 1;\n',
      "apps/server/src/ws/ws.ts": "export const ws = 1;\n",
      "apps/server/src/mcp/server.ts": "export const mcp = 1;\n",
      "apps/server/src/unlisted/extra.ts": "export const extra = 1;\n",
      "apps/server/src/orchestration-v2/execution/e.ts": `
        import { store } from "../../exodus/store.ts";
        import { ws } from "../../ws/ws.ts";
        import { mcp } from "../../mcp/server.ts";
        import { extra } from "../../unlisted/extra.ts";
        export const out = { store, ws, mcp, extra };
      `,
      "apps/server/src/orchestration-v2/commands/longFns.ts": [
        makeLongFunction("export function tooLongDecl() {", 120),
        makeLongFunction("export const tooLongArrow = () => {", 120),
        makeLongFunction(
          'export const tooLongEffect = Effect.fn("Cmd.long")(function* () {',
          120,
          "});",
        ),
        "export class CmdRunner {",
        makeLongFunction("  tooLongMethod() {", 120, "  }"),
        "}",
        makeLongFunction("export const warningFn = () => {", 80),
        "export function okFn() { return 1; }",
      ].join("\n"),
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      directoryRanks: [
        {
          id: "orchestration-v2-dag",
          root: "apps/server/src/orchestration-v2",
          requireAllFilesAssigned: true,
          ranks: [{ rank: 6, buckets: ["execution/", "commands/"] }],
          externalImports: {
            scopeRoot: "apps/server/src",
            forbidExternalPrefixes: ["apps/server/src/ws/", "apps/server/src/mcp/"],
            allowedExternalPrefixes: ["exodus/"],
          },
          allowedExternalImports: [],
        },
      ],
      privateBarrels: {
        roots: ["apps/*/src", "packages/*/src"],
        allowedBarrels: [],
      },
      functionBudgets: {
        roots: ["apps/server/src/orchestration-v2/commands"],
        softWarningLines: 80,
        hardMaxLines: 120,
        staleDropThreshold: 15,
        maxFunctionLines: {},
      },
    });

    const failed = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(failed.ok).toBe(false);
    expect(failed.findings.filter((f) => f.rule === "directory-ranks")).toHaveLength(3);
    expect(failed.findings.filter((f) => f.rule === "private-barrels")).toEqual([
      expect.objectContaining({
        file: "apps/server/src/exodus/index.ts",
        severity: "error",
      }),
    ]);
    expect(
      failed.findings
        .filter((f) => f.rule === "function-budgets" && f.severity === "error")
        .map((f) => f.file),
    ).toEqual([
      "apps/server/src/orchestration-v2/commands/longFns.ts#Cmd.long",
      "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongArrow",
      "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongDecl",
      "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongMethod",
    ]);
    expect(failed.counts.warnings).toBe(1);

    // Ratchet the long functions + shrink one below staleDropThreshold to verify stale detection.
    fixture.write(
      "apps/server/src/orchestration-v2/execution/e.ts",
      'import { store } from "../../exodus/store.ts"; export const out = store;\n',
    );
    fixture.write("apps/server/src/exodus/index.ts", "export const direct = 1;\n");
    const ratcheted = fixture.writePolicy({
      ratchetOwners: defaultOwners(["apps/server/src/orchestration-v2/**"]),
      directoryRanks: [
        {
          id: "orchestration-v2-dag",
          root: "apps/server/src/orchestration-v2",
          requireAllFilesAssigned: true,
          ranks: [{ rank: 6, buckets: ["execution/", "commands/"] }],
          externalImports: {
            scopeRoot: "apps/server/src",
            forbidExternalPrefixes: ["apps/server/src/ws/", "apps/server/src/mcp/"],
            allowedExternalPrefixes: ["exodus/"],
          },
        },
      ],
      privateBarrels: { roots: ["apps/*/src", "packages/*/src"], allowedBarrels: [] },
      functionBudgets: {
        roots: ["apps/server/src/orchestration-v2/commands"],
        softWarningLines: 80,
        hardMaxLines: 120,
        staleDropThreshold: 15,
        maxFunctionLines: {
          "apps/server/src/orchestration-v2/commands/longFns.ts#Cmd.long": 123,
          "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongArrow": 123,
          "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongDecl": 145,
          "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongMethod": 123,
        },
      },
    });
    const staleFn = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: ratcheted,
      env: {},
    });
    expect(staleFn.ok).toBe(false);
    expect(staleFn.counts.errors).toBe(0);
    expect(staleFn.counts.staleRatchets).toBe(1);
    expect(staleFn.findings[0]?.file).toBe(
      "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongDecl",
    );
  });
});

describe("Monotonic merge-base ratchet enforcement", () => {
  it("preserves cycle roots, cycle modes, manifest guards, and import exclusions", async () => {
    const { cli } = await loadModules();
    const cycle = {
      id: "contracts",
      root: "packages/contracts/src",
      includeTests: true,
      checkType: true,
    };
    const manifest = {
      id: "shared-no-root-barrel",
      packages: ["packages/contracts", "packages/shared"],
      forbiddenDependencies: ["@exodus/server"],
      forbidRootExport: true,
      forbidWildcardExports: true,
      includeDevDependencies: true,
    };
    const imports = { id: "driver-boundary", from: ["packages/*/src/**"] };
    const basePolicy = {
      cycles: [cycle],
      packageManifestRules: [manifest],
      disallowedImports: [imports],
    };
    const cases = [
      ["cycles.contracts", { cycles: [] }],
      ["cycles.contracts.roots", { cycles: [{ ...cycle, roots: [] }] }],
      ["cycles.contracts.includeTests", { cycles: [{ ...cycle, includeTests: false }] }],
      ["cycles.contracts.checkRuntime", { cycles: [{ ...cycle, checkRuntime: false }] }],
      ["cycles.contracts.checkType", { cycles: [{ ...cycle, checkType: false }] }],
      ["packageManifestRules.shared-no-root-barrel", { packageManifestRules: [] }],
      [
        "packageManifestRules.shared-no-root-barrel.packages",
        { packageManifestRules: [{ ...manifest, packages: ["packages/shared"] }] },
      ],
      [
        "packageManifestRules.shared-no-root-barrel.forbiddenDependencies",
        { packageManifestRules: [{ ...manifest, forbiddenDependencies: [] }] },
      ],
      [
        "packageManifestRules.shared-no-root-barrel.forbidRootExport",
        { packageManifestRules: [{ ...manifest, forbidRootExport: false }] },
      ],
      [
        "packageManifestRules.shared-no-root-barrel.forbidWildcardExports",
        { packageManifestRules: [{ ...manifest, forbidWildcardExports: false }] },
      ],
      [
        "packageManifestRules.shared-no-root-barrel.includeDevDependencies",
        { packageManifestRules: [{ ...manifest, includeDevDependencies: false }] },
      ],
      [
        "disallowedImports.driver-boundary.allowSamePackageSelfImport",
        { disallowedImports: [{ ...imports, allowSamePackageSelfImport: true }] },
      ],
    ] as const;
    for (const [label, change] of cases) {
      const candidatePolicy = { ...basePolicy, ...change };
      expect(cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy }), label).toEqual([
        expect.objectContaining({
          rule: "ratchet-expansion",
          severity: "error",
          details: { label },
        }),
      ]);
    }
    const candidatePolicy = {
      ...basePolicy,
      cycles: [{ ...cycle, root: undefined, roots: [cycle.root, "packages/shared/src"] }],
    };
    expect(cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy })).toEqual([]);
  });

  it("retires only the removed workspace guards and keeps the web boundary enforced", async () => {
    const { cli } = await loadModules();
    const browserRule = {
      id: "no-browser-server-subpaths",
      from: ["apps/web/src/**"],
      forbidPackageSubpathPatterns: ["@exodus/*/server"],
    };
    const base = {
      scan: { sourceRoots: ["apps", "infra"] },
      cycles: [{ id: "mobile", root: "apps/mobile/src" }],
      disallowedImports: [
        { ...browserRule, from: [...browserRule.from, "apps/mobile/src/**"] },
        { id: "mobile-client-boundary", from: ["apps/mobile/src/**"], forbidBuiltins: true },
      ],
    };
    using fixture = createFixture({
      "base.json": JSON.stringify(base),
      "apps/web/src/keep.ts": "export const keep = 1;",
    });
    const compare = (from = browserRule.from) =>
      cli.runStructureCheck({
        rootDir: fixture.root,
        basePolicyPath: NodePath.join(fixture.root, "base.json"),
        policyPath: fixture.writePolicy({
          scan: { sourceRoots: ["apps"] },
          ratchetOwners: {},
          disallowedImports: [{ ...browserRule, from }],
        }),
        env: {},
      });
    // Without an independent inventory, a narrowed scan cannot prove absence.
    expect(compare().ok).toBe(false);
    runGitInFixture(fixture.root, ["init", "-b", "main"]);
    expect(compare().ok).toBe(true);
    expect(compare([]).findings).toContainEqual(
      expect.objectContaining({ ruleId: browserRule.id, severity: "error" }),
    );
    for (const path of ["apps/mobile/src/app.ts", "infra/relay/src/worker.ts"]) {
      fixture.write(path, "export const keep = 1;");
      expect(compare().ok).toBe(false);
      fixture.remove(path);
    }
  });

  it("requires every topology transition guard and rejects baseline replacement or removal", async () => {
    const { cli } = await loadModules();
    const candidatePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as Record<
      string,
      unknown
    >;
    const basePolicy = { directoryRanks: [{ id: "orchestration-v2-dag" }] };
    expect(cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy })).toEqual([]);

    const rulesToWeaken = [
      ["directoryRanks", "server-domain-dag", "root", "apps/server"],
      ["directoryRanks", "execution-engine-dag", "requireAllFilesAssigned", false],
      ["directoryRanks", "server-domain-dag", "checkTypeEdges", false],
      ["directoryRanks", "server-domain-dag", "forbidSameRankCrossBucket", false],
      ["directoryRanks", "server-domain-dag", "allowedUpwardEdges", ["from -> to"]],
      ["directoryRanks", "server-domain-dag", "excludePaths", ["**"]],
      ["directoryRanks", "execution-engine-dag", "allowedSameRankEdges", ["from -> to"]],
      ["directoryRanks", "execution-engine-dag", "allowedExternalImports", ["from -> to"]],
      ["disallowedImports", "no-target-imports-legacy", "from", []],
      ["disallowedImports", "no-direct-concrete-driver-imports", "allowedEdges", ["from -> to"]],
      [
        "disallowedImports",
        "no-direct-concrete-driver-imports",
        "allowSamePackageSelfImport",
        false,
      ],
      ["disallowedImports", "no-direct-concrete-driver-imports", "excludeFrom", ["packages/*/**"]],
      ["disallowedImports", "no-direct-concrete-driver-imports", "forbidTargetPackages", []],
      ["disallowedImports", "no-browser-server-subpaths", "allowedEdges", ["from -> to"]],
      ["cycles", "server", "checkRuntime", false],
      ["cycles", "contracts", "checkType", false],
      ["cycles", "client-runtime", "allowedRuntimeCycles", ["left <-> right"]],
      ["cycles", "execution-engine", "allowedTypeCycles", ["left <-> right"]],
      ["cycles", "backend-combined", "roots", []],
      ["packageManifestRules", "shared-no-root-barrel", "packages", ["packages/shared"]],
      ["packageManifestRules", "shared-no-root-barrel", "forbidRootExport", false],
      ["packageManifestRules", "shared-no-root-barrel", "forbidWildcardExports", undefined],
    ] as const;
    for (const [section, id, field, value] of rulesToWeaken) {
      const rules = candidatePolicy[section] as Array<{ id: string }>;
      const weakened = {
        ...candidatePolicy,
        [section]: rules.map((rule) => (rule.id === id ? { ...rule, [field]: value } : rule)),
      };
      const label = `${section}.${id}.${field}`;
      expect(
        cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: weakened }),
        label,
      ).toContainEqual(expect.objectContaining({ details: { label }, severity: "error" }));
    }

    const rootFileAllowlists = candidatePolicy.rootFileAllowlists as Array<{ directory: string }>;
    const label = "rootFileAllowlists.packages/contracts/test.allowedPrefixes";
    const noRecursiveTestGuard = {
      ...candidatePolicy,
      rootFileAllowlists: rootFileAllowlists.filter(
        ({ directory }) => directory !== "packages/contracts/test",
      ),
    };
    expect(
      cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: noRecursiveTestGuard }),
    ).toContainEqual(expect.objectContaining({ details: { label }, severity: "error" }));

    for (const [section, limit] of [
      ["sizeBudgets", 801],
      ["functionBudgets", 121],
    ] as const) {
      const weakened = { ...candidatePolicy, [section]: { hardMaxLines: limit } };
      expect(
        cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: weakened }),
      ).toContainEqual(
        expect.objectContaining({
          details: { label: `${section}.hardMaxLines` },
          severity: "error",
        }),
      );
    }
    for (const policyBaseline of ["domain-topology-v3", undefined]) {
      expect(
        cli.evaluateRatchetExpansion({
          basePolicy: candidatePolicy,
          candidatePolicy: { ...candidatePolicy, policyBaseline },
        }),
      ).toContainEqual(
        expect.objectContaining({ details: { label: "policyBaseline" }, severity: "error" }),
      );
    }
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy: { directoryRanks: [...basePolicy.directoryRanks, { id: "server-domain-dag" }] },
        candidatePolicy,
      }),
    ).toContainEqual(
      expect.objectContaining({ details: { label: "policyBaseline" }, severity: "error" }),
    );
  });

  it("rejects topology transition when target rootFileAllowlists allow unapproved prefixes or root files", async () => {
    const { cli } = await loadModules();
    const candidatePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as Record<
      string,
      unknown
    >;
    const basePolicy = { directoryRanks: [{ id: "orchestration-v2-dag" }] };
    const allowlists = candidatePolicy.rootFileAllowlists as Array<Record<string, unknown>>;
    const targetDirs = [
      "packages/contracts/src",
      "packages/contracts/test",
      "packages/client-runtime/src",
      "packages/client-runtime/test",
      "apps/server/src",
      "apps/server/test",
    ];
    for (const directory of targetDirs) {
      const withUnownedPrefix = {
        ...candidatePolicy,
        rootFileAllowlists: allowlists.map((rule) =>
          rule.directory === directory
            ? { ...rule, allowedPrefixes: [...(rule.allowedPrefixes as string[]), "unowned/"] }
            : rule,
        ),
      };
      expect(
        cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: withUnownedPrefix }),
        `${directory} unowned/`,
      ).toContainEqual(
        expect.objectContaining({
          details: { label: `rootFileAllowlists.${directory}.allowedPrefixes` },
          severity: "error",
        }),
      );
      for (const field of ["allowedFiles", "legacyAllowedFiles"] as const) {
        const withRootFile = {
          ...candidatePolicy,
          rootFileAllowlists: allowlists.map((rule) =>
            rule.directory === directory ? { ...rule, [field]: ["stray.ts"] } : rule,
          ),
        };
        expect(
          cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: withRootFile }),
          `${directory}.${field}`,
        ).toContainEqual(
          expect.objectContaining({
            details: { label: `rootFileAllowlists.${directory}.${field}` },
            severity: "error",
          }),
        );
      }
    }
  });

  it("rejects topology transition when canonical rank buckets are altered or testkitIsolation is weakened", async () => {
    const { cli } = await loadModules();
    const candidatePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as Record<
      string,
      unknown
    >;
    const basePolicy = { directoryRanks: [{ id: "orchestration-v2-dag" }] };
    const ranksRules = candidatePolicy.directoryRanks as Array<{
      id: string;
      ranks: Array<{ rank: number; buckets: string[] }>;
    }>;
    const mutateRanks = (
      id: string,
      transform: (ranks: Array<{ rank: number; buckets: string[] }>) => unknown[],
    ) => ({
      ...candidatePolicy,
      directoryRanks: ranksRules.map((rule) =>
        rule.id === id ? { ...rule, ranks: transform(rule.ranks) } : rule,
      ),
    });

    const rankMutations = [
      [
        "server-domain-dag",
        "removed bucket",
        mutateRanks("server-domain-dag", (ranks) =>
          ranks.map((entry) =>
            entry.rank === 5
              ? { ...entry, buckets: entry.buckets.filter((b) => b !== "bot/") }
              : entry,
          ),
        ),
      ],
      [
        "server-domain-dag",
        "moved bucket",
        mutateRanks("server-domain-dag", (ranks) =>
          ranks.map((entry) =>
            entry.rank === 5
              ? { ...entry, buckets: entry.buckets.filter((b) => b !== "bot/") }
              : entry.rank === 6
                ? { ...entry, buckets: [...entry.buckets, "bot/"] }
                : entry,
          ),
        ),
      ],
      [
        "execution-engine-dag",
        "removed bucket",
        mutateRanks("execution-engine-dag", (ranks) =>
          ranks.map((entry) =>
            entry.rank === 7
              ? { ...entry, buckets: entry.buckets.filter((b) => b !== "commands/") }
              : entry,
          ),
        ),
      ],
      [
        "execution-engine-dag",
        "moved bucket",
        mutateRanks("execution-engine-dag", (ranks) =>
          ranks.map((entry) =>
            entry.rank === 7
              ? { ...entry, buckets: entry.buckets.filter((b) => b !== "commands/") }
              : entry.rank === 8
                ? { ...entry, buckets: [...entry.buckets, "commands/"] }
                : entry,
          ),
        ),
      ],
    ] as const;

    for (const [id, scenario, mutated] of rankMutations) {
      expect(
        cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: mutated }),
        `${id}: ${scenario}`,
      ).toContainEqual(
        expect.objectContaining({
          details: { label: `directoryRanks.${id}.ranks` },
          severity: "error",
        }),
      );
    }

    const kit = candidatePolicy.testkitIsolation as Record<string, unknown>;
    for (const [label, nextKit] of [
      ["testkitIsolation", undefined],
      ["testkitIsolation.productionRoots", { ...kit, productionRoots: ["apps/*/src"] }],
      ["testkitIsolation.testkitMatchers", { ...kit, testkitMatchers: [] }],
      ["testkitIsolation.allowedImports", { ...kit, allowedImports: ["prod -> testkit"] }],
    ] as const) {
      expect(
        cli.evaluateRatchetExpansion({
          basePolicy,
          candidatePolicy: { ...candidatePolicy, testkitIsolation: nextKit },
        }),
        label,
      ).toContainEqual(expect.objectContaining({ details: { label }, severity: "error" }));
    }
  });

  it("skips the renamed file ceiling only during the verified topology transition", async () => {
    const { cli } = await loadModules();
    const live = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      policyBaseline: string;
      directoryRanks: unknown[];
      testkitIsolation: Record<string, unknown>;
      disallowedImports: Array<{ id: string; allowedEdges?: string[] }>;
      cycles: Array<{ allowedRuntimeCycles?: string[]; allowedTypeCycles?: string[] }>;
      packageManifestRules: Array<{ allowedPackages?: string[] }>;
      rootFileAllowlists: Array<{
        directory: string;
        legacyAllowedFiles?: string[];
        freeze?: boolean;
      }>;
    };
    const oldFile = "scripts/ci/old.ts";
    const newFile = "scripts/ci/new.ts";
    using fixture = createFixture({ [newFile]: makeLines(810) });
    const candidatePolicy = {
      policyBaseline: live.policyBaseline,
      directoryRanks: live.directoryRanks,
      testkitIsolation: { ...live.testkitIsolation, allowedImports: [] },
      disallowedImports: live.disallowedImports.map((rule) => ({ ...rule, allowedEdges: [] })),
      cycles: live.cycles.map((rule) => ({
        ...rule,
        allowedRuntimeCycles: [],
        allowedTypeCycles: [],
      })),
      packageManifestRules: live.packageManifestRules.map((rule) => ({
        ...rule,
        allowedPackages: [],
      })),
      rootFileAllowlists: live.rootFileAllowlists
        .filter((rule) => !rule.freeze)
        .map((rule) => ({ ...rule, legacyAllowedFiles: [] })),
      sizeBudgets: { maxLines: { [newFile]: 810 } },
      functionBudgets: { hardMaxLines: 120 },
      ratchetOwners: defaultOwners(),
    };
    const policyPath = fixture.writePolicy(candidatePolicy);
    const basePolicyPath = NodePath.join(fixture.root, "base-policy.json");
    const sizeBudgets = { maxLines: { [oldFile]: 805 } };
    const options = {
      rootDir: fixture.root,
      policyPath,
      basePolicyPath,
      renamedFiles: new Map([[oldFile, newFile]]),
      env: {},
    };
    fixture.write(
      "base-policy.json",
      JSON.stringify({ directoryRanks: [{ id: "orchestration-v2-dag" }], sizeBudgets }),
    );
    const transition = cli.runStructureCheck(options);
    expect(transition.ok).toBe(true);
    expect(transition.infoNotes).toEqual([
      "[structure-check] verified one-time domain-topology-v2 baseline transition",
    ]);

    fixture.write("apps/server/src/stray.ts", "export {};\n");
    expect(cli.runStructureCheck(options).findings).toContainEqual(
      expect.objectContaining({ ruleId: "server-domain-dag", severity: "error" }),
    );
    fixture.remove("apps/server/src/stray.ts");

    fixture.write(newFile, makeLines(800));
    const stale = cli.runStructureCheck(options);
    expect(stale.ok).toBe(false);
    expect(stale.counts.staleRatchets).toBe(1);
    fixture.write(newFile, makeLines(810));

    fixture.write("base-policy.json", JSON.stringify({ ...candidatePolicy, sizeBudgets }));
    const standard = cli.runStructureCheck(options);
    expect(standard.ok).toBe(false);
    expect(standard.infoNotes).toEqual([]);
    expect(standard.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "ratchet-expansion",
          message: expect.stringContaining("raised ceiling"),
        }),
        expect.objectContaining({
          rule: "ratchet-expansion",
          message: expect.stringContaining(
            "Renamed oversized file must stay within its size budget",
          ),
        }),
      ]),
    );
  });

  it("rejects ratchet expansions, allows verified renames, and allows tightening or removal", async () => {
    const { cli } = await loadModules();
    const basePolicy = {
      cycles: [
        {
          id: "web",
          root: "apps/web/src",
          allowedRuntimeCycles: ["apps/web/src/a.ts <-> apps/web/src/b.ts"],
          allowedTypeCycles: [],
        },
      ],
      directoryRanks: [
        {
          id: "dag",
          root: "apps/server/src/dag",
          allowedUpwardEdges: [],
          allowedSameRankEdges: [],
          allowedExternalImports: [],
        },
      ],
      testkitIsolation: { allowedImports: [] },
      packageManifestRules: [{ id: "p", allowedPackages: ["packages/a"] }],
      disallowedImports: [{ id: "d", allowedEdges: [] }],
      bannedDirectories: { allowedDirectories: [] },
      rootFileAllowlists: [{ id: "r", directory: "apps/server/src", legacyAllowedFiles: [] }],
      privateBarrels: { allowedBarrels: ["apps/web/src/index.ts"] },
      sizeBudgets: { maxLines: { "apps/server/src/OldBig.ts": 900 } },
      siblingBudgets: { maxSiblings: { "apps/server/src/legacy": 15 } },
      functionBudgets: {
        maxFunctionLines: { "apps/server/src/OldBig.ts#hugeFn": 160 },
      },
    };

    // Shrinking / removing / valid rename passes cleanly.
    const tightened = {
      ...basePolicy,
      cycles: [
        { id: "web", root: "apps/web/src", allowedRuntimeCycles: [], allowedTypeCycles: [] },
      ],
      privateBarrels: { allowedBarrels: [] },
      sizeBudgets: { maxLines: { "apps/server/src/RenamedBig.ts": 880 } },
      siblingBudgets: { maxSiblings: { "apps/server/src/legacy": 14 } },
      functionBudgets: {
        maxFunctionLines: { "apps/server/src/RenamedBig.ts#hugeFn": 155 },
      },
    };
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy,
        candidatePolicy: tightened,
        renamedFiles: new Map([["apps/server/src/OldBig.ts", "apps/server/src/RenamedBig.ts"]]),
      }),
    ).toEqual([]);

    // Rejects new maxLines, raising ceiling, new cycle, new barrel, new external/upward/testkit/manifest/dir/fn entries.
    const expanded = {
      cycles: [
        {
          id: "web",
          root: "apps/web/src",
          allowedRuntimeCycles: [
            "apps/web/src/a.ts <-> apps/web/src/b.ts",
            "apps/web/src/c.ts <-> apps/web/src/d.ts",
          ],
          allowedTypeCycles: [],
        },
      ],
      directoryRanks: [
        {
          id: "dag",
          root: "apps/server/src/dag",
          allowedUpwardEdges: ["a -> b"],
          allowedSameRankEdges: [],
          allowedExternalImports: ["c -> d"],
        },
      ],
      testkitIsolation: { allowedImports: ["prod -> testkit"] },
      packageManifestRules: [{ id: "p", allowedPackages: ["packages/a", "packages/b"] }],
      disallowedImports: [{ id: "d", allowedEdges: ["x -> y"] }],
      bannedDirectories: { allowedDirectories: ["apps/server/src/utils"] },
      rootFileAllowlists: [
        { id: "r", directory: "apps/server/src", legacyAllowedFiles: ["extra.ts"] },
      ],
      privateBarrels: {
        allowedBarrels: ["apps/web/src/index.ts", "apps/server/src/newBarrel/index.ts"],
      },
      sizeBudgets: {
        maxLines: {
          "apps/server/src/OldBig.ts": 910,
          "apps/server/src/NewBig.ts": 901,
        },
      },
      siblingBudgets: { maxSiblings: { "apps/server/src/legacy": 16 } },
      functionBudgets: {
        maxFunctionLines: {
          "apps/server/src/OldBig.ts#hugeFn": 165,
          "apps/server/src/NewBig.ts#otherFn": 140,
        },
      },
    };
    const failures = cli.evaluateRatchetExpansion({ basePolicy, candidatePolicy: expanded });
    expect(failures.map((f) => f.details?.label ?? f.message)).toEqual(
      expect.arrayContaining([
        "cycles.web.allowedRuntimeCycles",
        "directoryRanks.dag.allowedUpwardEdges",
        "directoryRanks.dag.allowedExternalImports",
        "packageManifestRules.p.allowedPackages",
        "disallowedImports.d.allowedEdges",
        "rootFileAllowlists.r.legacyAllowedFiles",
        "testkitIsolation.allowedImports",
        "bannedDirectories.allowedDirectories",
        "privateBarrels.allowedBarrels",
        "sizeBudgets.maxLines",
        "siblingBudgets.maxSiblings",
        "functionBudgets.maxFunctionLines",
      ]),
    );
    expect(failures).toHaveLength(14);
  });

  it("rejects domain-topology-v2 ratchet weakening when testkitIsolation coverage is removed or narrowed", async () => {
    const { cli } = await loadModules();
    const basePolicy = {
      policyBaseline: "domain-topology-v2",
      testkitIsolation: {
        productionRoots: ["apps/*/src", "packages/*/src"],
        testkitMatchers: ["**/testkit/**", "**/testkit.*"],
        allowedImports: [],
      },
    };
    const baseKit = basePolicy.testkitIsolation;
    for (const [label, nextKit] of [
      ["testkitIsolation", undefined],
      ["testkitIsolation.productionRoots", { ...baseKit, productionRoots: [] }],
      ["testkitIsolation.productionRoots", { ...baseKit, productionRoots: ["apps/*/src"] }],
      ["testkitIsolation.productionRoots", { ...baseKit, productionRoots: undefined }],
      ["testkitIsolation.testkitMatchers", { ...baseKit, testkitMatchers: ["**/testkit/**"] }],
      ["testkitIsolation.testkitMatchers", { ...baseKit, testkitMatchers: [] }],
    ] as const) {
      expect(
        cli.evaluateRatchetExpansion({
          basePolicy,
          candidatePolicy: { ...basePolicy, testkitIsolation: nextKit },
        }),
        label,
      ).toContainEqual(
        expect.objectContaining({
          rule: "ratchet-expansion",
          severity: "error",
          details: { label },
        }),
      );
    }

    expect(
      cli.evaluateRatchetExpansion({
        basePolicy: {
          policyBaseline: "domain-topology-v2",
          testkitIsolation: { allowedImports: [] },
        },
        candidatePolicy: {
          policyBaseline: "domain-topology-v2",
          testkitIsolation: { productionRoots: [], allowedImports: [] },
        },
      }),
    ).toContainEqual(
      expect.objectContaining({
        rule: "ratchet-expansion",
        severity: "error",
        details: { label: "testkitIsolation.productionRoots" },
      }),
    );

    expect(
      cli.evaluateRatchetExpansion({
        basePolicy,
        candidatePolicy: {
          policyBaseline: "domain-topology-v2",
          testkitIsolation: {
            productionRoots: [...baseKit.productionRoots, "packages/connectors/*/src"],
            testkitMatchers: [...baseKit.testkitMatchers, "**/*.testkit.*"],
            allowedImports: [],
          },
        },
      }),
    ).toEqual([]);
  });

  it("enforces git merge-base ratchet check via CLI (--base-ref, --base-policy, --no-check-merge-base, renames, and missing base policy)", () => {
    using fixture = createFixture({
      "apps/server/src/Legacy.ts": makeLines(850),
      "policy.json": JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: { "apps/server/src/Legacy.ts": 860 },
        },
      }),
    });

    runGitInFixture(fixture.root, ["init", "-b", "main"]);
    runGitInFixture(fixture.root, ["add", "."]);
    runGitInFixture(fixture.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "base",
    ]);
    runGitInFixture(fixture.root, ["checkout", "-b", "feat/test"]);

    // Rename ratcheted file and tighten ceiling -> passes merge-base check.
    runGitInFixture(fixture.root, [
      "mv",
      "apps/server/src/Legacy.ts",
      "apps/server/src/RenamedLegacy.ts",
    ]);
    fixture.write(
      "policy.json",
      JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: { "apps/server/src/RenamedLegacy.ts": 855 },
        },
      }),
    );
    runGitInFixture(fixture.root, ["add", "."]);
    runGitInFixture(fixture.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "rename",
    ]);
    const renamePass = runCli(
      [
        "--root",
        fixture.root,
        "--policy",
        NodePath.join(fixture.root, "policy.json"),
        "--base-ref",
        "main",
      ],
      fixture.root,
    );
    expect(renamePass.status, renamePass.stdout + renamePass.stderr).toBe(0);

    // Add a new 901-line file with new maxLines ratchet -> fails merge-base, passes with --no-check-merge-base.
    fixture.write("apps/server/src/BrandNew.ts", makeLines(901));
    fixture.write(
      "policy.json",
      JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: {
            "apps/server/src/RenamedLegacy.ts": 855,
            "apps/server/src/BrandNew.ts": 910,
          },
        },
      }),
    );
    const expandedFail = runCli(
      ["--root", fixture.root, "--policy", NodePath.join(fixture.root, "policy.json")],
      fixture.root,
    );
    expect(expandedFail.status).toBe(1);
    expect(expandedFail.stdout).toContain("Ratchet expansion in sizeBudgets.maxLines");

    const bypassFlag = runCli(
      [
        "--root",
        fixture.root,
        "--policy",
        NodePath.join(fixture.root, "policy.json"),
        "--no-check-merge-base",
      ],
      fixture.root,
    );
    expect(bypassFlag.status, bypassFlag.stdout + bypassFlag.stderr).toBe(0);

    // Explicit --base-policy detects expansion even with --no-check-merge-base disabled/omitted.
    fixture.write(
      "base-only.json",
      JSON.stringify({ ratchetOwners: {}, sizeBudgets: { maxLines: {} } }),
    );
    const basePolicyFail = runCli(
      [
        "--root",
        fixture.root,
        "--policy",
        NodePath.join(fixture.root, "policy.json"),
        "--base-policy",
        NodePath.join(fixture.root, "base-only.json"),
      ],
      fixture.root,
    );
    expect(basePolicyFail.status).toBe(1);

    // Initial baseline commit with no prior policy file skips cleanly with informational message.
    using initialRepo = createFixture({ "README.md": "init\n" });
    runGitInFixture(initialRepo.root, ["init", "-b", "main"]);
    runGitInFixture(initialRepo.root, ["add", "."]);
    runGitInFixture(initialRepo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "init",
    ]);
    runGitInFixture(initialRepo.root, ["checkout", "-b", "feat/initial-policy"]);
    initialRepo.write("apps/server/src/a.ts", "export const a = 1;\n");
    initialRepo.write(
      "policy.json",
      JSON.stringify({ ratchetOwners: {}, sizeBudgets: { roots: ["apps/*/src"] } }),
    );
    const initialPass = runCli(
      ["--root", initialRepo.root, "--policy", NodePath.join(initialRepo.root, "policy.json")],
      initialRepo.root,
    );
    expect(initialPass.status, initialPass.stdout + initialPass.stderr).toBe(0);
    expect(initialPass.stdout).toContain("skipping ratchet-expansion diff (initial baseline)");
  });
});

describe("CLI execution and live repository verification", () => {
  it.each([
    {
      args: ["--help"],
      status: 0,
      contains: "Usage: node scripts/ci/check-repository-structure.mjs",
    },
    { args: ["--unknown-flag"], status: 1, contains: "Unknown option: --unknown-flag" },
  ])("handles CLI flag case $args", ({ args, status, contains }) => {
    const res = runCli(args);
    expect(res.status).toBe(status);
    expect(`${res.stdout}${res.stderr}`).toContain(contains);
  });

  it("passes on a clean temp repo via --root, --policy, and --json and fails cleanly on violations", () => {
    using fixture = createFixture({
      "packages/shared/package.json": JSON.stringify({
        name: "@demo/shared",
        exports: { "./a": "./src/a.ts" },
      }),
      "packages/shared/src/a.ts": "export const a = 1;\n",
    });
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      packageManifestRules: [
        { id: "shared-no-root", packages: ["packages/shared"], forbidRootExport: true },
      ],
      sizeBudgets: { roots: ["packages/*/src"], softWarningLines: 500, hardMaxLines: 800 },
    });
    const pass = runCli(["--root", fixture.root, "--policy", policy, "--json"]);
    expect(pass.status, pass.stderr).toBe(0);
    expect(JSON.parse(pass.stdout).ok).toBe(true);

    fixture.write("packages/shared/src/tooBig.ts", makeLines(801));
    const fail = runCli(["--root", fixture.root, "--policy", policy]);
    expect(fail.status).toBe(1);
    expect(fail.stdout).toContain("Structure Violations (1):");
    expect(fail.stdout).toContain("packages/shared/src/tooBig.ts");
  });

  it("passes cleanly against the live repository with calibrated baseline policy", async () => {
    const { cli } = await loadModules();
    const report = cli.runStructureCheck({
      rootDir: repoRoot,
      policyPath: livePolicyPath,
      checkStaleRatchets: true,
      checkMergeBase: false,
    });
    expect(report.counts.errors).toBe(0);
    expect(report.counts.staleRatchets).toBe(0);
    expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("enforces the live server DAGs and legacy, driver, and browser import boundaries", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      directoryRanks: Array<{ id: string }>;
      disallowedImports: Array<{ id: string }>;
      ratchetOwners: Record<string, unknown>;
    };
    const rankIds = ["server-domain-dag", "execution-engine-dag"];
    const importIds = [
      "no-target-imports-legacy",
      "no-direct-concrete-driver-imports",
      "no-browser-server-subpaths",
    ];
    const directoryRanks = livePolicy.directoryRanks.filter((rule) => rankIds.includes(rule.id));
    const disallowedImports = livePolicy.disallowedImports.filter((rule) =>
      importIds.includes(rule.id),
    );
    expect(directoryRanks.map(({ id }) => id).sort()).toEqual(rankIds.sort());
    expect(disallowedImports.map(({ id }) => id).sort()).toEqual(importIds.sort());

    using fixture = createFixture({
      "pnpm-workspace.yaml":
        "packages:\n  - packages/*\n  - packages/connectors/*\n  - packages/providers/*\n  - packages/source-control/*\n",
      "packages/providers/pi/package.json": JSON.stringify({
        name: "@exodus/provider-pi",
        exports: { ".": "./src/driver.ts" },
      }),
      "packages/providers/pi/src/driver.ts": "export type Driver = string;\n",
      "packages/source-control/github/package.json": JSON.stringify({
        name: "@exodus/source-control-github",
        exports: { "./server/driver": "./src/b.ts" },
      }),
      "packages/source-control/github/src/a.ts": [
        'import type { GitLab } from "@exodus/source-control-gitlab";',
        'import type { GitHub } from "./b.ts";',
        'import type { GitHub as Self } from "@exodus/source-control-github/server/driver";',
        'import type { GitLab as Relative } from "../../gitlab/src/driver.ts";',
      ].join("\n"),
      "packages/source-control/github/src/b.ts": "export type GitHub = string;\n",
      "packages/source-control/gitlab/package.json": JSON.stringify({
        name: "@exodus/source-control-gitlab",
        exports: { ".": "./src/driver.ts" },
      }),
      "packages/source-control/gitlab/src/driver.ts": "export type GitLab = string;\n",
      "packages/connectors/issue/src/adapter.ts":
        'import type { Driver } from "@exodus/provider-pi";\n',
      "apps/server/src/stray.ts": "export {};\n",
      "apps/server/src/execution/engine/stray.ts": "export {};\n",
      "apps/server/src/bot/dispatch.ts": 'export type { Work } from "../work/types.ts";\n',
      "apps/server/src/work/types.ts": "export type Work = string;\n",
      "apps/server/src/execution/engine/continuity/handoff.ts":
        'export type { Run } from "../execution/run.ts";\n',
      "apps/server/src/execution/engine/execution/run.ts": "export type Run = string;\n",
      "apps/server/src/execution/engine/policy/policy.ts":
        'export type { Work } from "../../../work/types.ts";\n',
      "apps/server/src/transport/ws/session.ts":
        'export type { Schedule } from "../../legacy-ade/schedule.ts";\n',
      "apps/server/src/legacy-ade/schedule.ts": "export type Schedule = string;\n",
      "apps/server/src/composition/legacy/schedule.ts":
        'export type { Schedule } from "../../legacy-ade/schedule.ts";\n',
      "apps/server/src/execution/provider/adapter.ts":
        'export type { Driver } from "@exodus/provider-pi";\n',
      "apps/server/src/execution/provider/relativeAdapter.ts":
        'export type { Driver } from "../../../../../packages/providers/pi/src/driver.ts";\n',
      "apps/server/src/composition/drivers/adapter.ts":
        'export type { Driver } from "@exodus/provider-pi";\n',
      "apps/web/src/settings/wiring.ts":
        'export type { Provider } from "@exodus/provider-core/server/registry";\n',
    });
    const policyPath = fixture.writePolicy({
      directoryRanks,
      disallowedImports,
      ratchetOwners: livePolicy.ratchetOwners,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath, env: {} });
    expect(
      report.findings
        .filter(({ severity }) => severity === "error")
        .map(({ ruleId, file }) => [ruleId, file])
        .sort(),
    ).toEqual(
      [
        ["server-domain-dag", "apps/server/src/stray.ts"],
        ["execution-engine-dag", "apps/server/src/execution/engine/stray.ts"],
        ["server-domain-dag", "apps/server/src/bot/dispatch.ts"],
        ["execution-engine-dag", "apps/server/src/execution/engine/continuity/handoff.ts"],
        ["server-domain-dag", "apps/server/src/execution/engine/policy/policy.ts"],
        ["execution-engine-dag", "apps/server/src/execution/engine/policy/policy.ts"],
        ["no-target-imports-legacy", "apps/server/src/transport/ws/session.ts"],
        ["no-direct-concrete-driver-imports", "apps/server/src/execution/provider/adapter.ts"],
        [
          "no-direct-concrete-driver-imports",
          "apps/server/src/execution/provider/relativeAdapter.ts",
        ],
        ["no-direct-concrete-driver-imports", "packages/source-control/github/src/a.ts"],
        ["no-direct-concrete-driver-imports", "packages/source-control/github/src/a.ts"],
        ["no-direct-concrete-driver-imports", "packages/connectors/issue/src/adapter.ts"],
        ["no-browser-server-subpaths", "apps/web/src/settings/wiring.ts"],
      ].sort(),
    );
    expect(
      report.findings
        .filter(({ file }) => file === "packages/source-control/github/src/a.ts")
        .map(({ line }) => line),
    ).toEqual([1, 4]);
  });
});

describe("Round 2 hardening: export-map order, package tsconfig extends, CJS/renamed barrels, ratchetOwners, and CI fail-closed merge-base", () => {
  it("preserves declared key order for runtime export conditions and prioritizes types for type edges", async () => {
    const { graph } = await loadModules();
    expect(
      graph.resolveExportConditionTarget({ node: "./node.ts", default: "./default.ts" }, "runtime"),
    ).toBe("./node.ts");
    expect(
      graph.resolveExportConditionTarget({ default: "./default.ts", node: "./node.ts" }, "runtime"),
    ).toBe("./default.ts");
    expect(
      graph.resolveExportConditionTarget(
        { default: "./runtime.ts", types: "./types.d.ts" },
        "type",
      ),
    ).toBe("./types.d.ts");
    expect(graph.resolveExportConditionTarget({ types: "./only.d.ts" }, "runtime")).toBeNull();
    expect(graph.resolveExportConditionTarget({ default: "./only.d.cts" }, "runtime")).toBeNull();

    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/ordered/package.json": JSON.stringify({
        name: "@demo/ordered",
        exports: {
          ".": { node: "./src/node.ts", default: "./src/default.ts" },
          "./dual": { default: "./src/runtime.ts", types: "./src/types.d.ts" },
        },
      }),
      "packages/ordered/src/node.ts": "export const target = 'node';\n",
      "packages/ordered/src/default.ts": "export const target = 'default';\n",
      "packages/ordered/src/runtime.ts": "export const v = 1;\n",
      "packages/ordered/src/types.d.ts": "export type Dual = string;\n",
      "apps/server/package.json": JSON.stringify({ name: "@demo/server" }),
      "apps/server/src/entry.ts": `
        import { target } from "@demo/ordered";
        import type { Dual } from "@demo/ordered/dual";
        export type Out = Dual;
        export const out = target;
      `,
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    const entry = result.files.get("apps/server/src/entry.ts")!;
    expect(entry.edges.find((e) => e.rawSpecifier === "@demo/ordered")?.resolvedFile).toBe(
      "packages/ordered/src/node.ts",
    );
    expect(entry.edges.find((e) => e.rawSpecifier === "@demo/ordered/dual")?.resolvedFile).toBe(
      "packages/ordered/src/types.d.ts",
    );
  });

  it("resolves package-based tsconfig extends via node_modules and skips missing external extends gracefully", async () => {
    const { graph } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "node_modules/@demo/tsconfig/package.json": JSON.stringify({
        name: "@demo/tsconfig",
        version: "1.0.0",
      }),
      "node_modules/@demo/tsconfig/tsconfig.base.json": JSON.stringify({
        compilerOptions: {
          paths: { "@pkg-alias/*": ["../../../apps/web/src/aliased/*"] },
        },
      }),
      "node_modules/@demo/tsconfig-root/package.json": JSON.stringify({
        name: "@demo/tsconfig-root",
        version: "1.0.0",
      }),
      "node_modules/@demo/tsconfig-root/tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: { "@root-alias/*": ["../../../apps/other/src/rootAliased/*"] },
        },
      }),
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "apps/web/tsconfig.json": JSON.stringify({
        extends: ["@demo/tsconfig/tsconfig.base", "@demo/missing-package/tsconfig.base"],
      }),
      "apps/web/src/aliased/one.ts": "export const one = 1;\n",
      "apps/web/src/entry.ts": `
        import { one } from "@pkg-alias/one";
        export const out = { one };
      `,
      "apps/other/package.json": JSON.stringify({ name: "@demo/other" }),
      "apps/other/tsconfig.json": JSON.stringify({
        extends: "@demo/tsconfig-root",
      }),
      "apps/other/src/rootAliased/two.ts": "export const two = 2;\n",
      "apps/other/src/entry.ts": `
        import { two } from "@root-alias/two";
        export const out = { two };
      `,
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    const webEntry = result.files.get("apps/web/src/entry.ts")!;
    const otherEntry = result.files.get("apps/other/src/entry.ts")!;
    expect(webEntry.edges.find((e) => e.rawSpecifier === "@pkg-alias/one")?.resolvedFile).toBe(
      "apps/web/src/aliased/one.ts",
    );
    expect(otherEntry.edges.find((e) => e.rawSpecifier === "@root-alias/two")?.resolvedFile).toBe(
      "apps/other/src/rootAliased/two.ts",
    );
  });

  it("detects privateBarrels across .cjs/.jsx extensions, distinguishes pure CJS re-exports, and tracks one-to-one barrel renames", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/cjsBarrel/impl.cjs": "module.exports = { a: 1 };\n",
      "apps/server/src/cjsBarrel/index.cjs": 'module.exports = require("./impl.cjs");\n',
      "apps/server/src/cjsSpread/index.cjs":
        '"use strict"; module.exports = { ...require("./a.cjs"), ...require("./b.cjs") };\n',
      "apps/server/src/cjsSpread/a.cjs": "module.exports = { a: 1 };\n",
      "apps/server/src/cjsSpread/b.cjs": "module.exports = { b: 2 };\n",
      "apps/server/src/cjsReal/index.cjs": "module.exports = { ownValue: 42 };\n",
      "apps/web/src/jsxBarrel/Comp.jsx": "export const Comp = () => null;\n",
      "apps/web/src/jsxBarrel/index.jsx": 'export * from "./Comp.jsx";\n',
    });
    const policy = fixture.writePolicy({
      ratchetOwners: {},
      privateBarrels: { roots: ["apps/*/src"], allowedBarrels: [] },
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(
      report.findings
        .filter((f) => f.rule === "private-barrels")
        .map((f) => f.file)
        .sort(),
    ).toEqual([
      "apps/server/src/cjsBarrel/index.cjs",
      "apps/server/src/cjsSpread/index.cjs",
      "apps/web/src/jsxBarrel/index.jsx",
    ]);

    const basePolicy = {
      ratchetOwners: defaultOwners(["apps/web/**"]),
      privateBarrels: { allowedBarrels: ["apps/web/src/old/index.ts"] },
    };
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy,
        candidatePolicy: {
          ratchetOwners: defaultOwners(["apps/web/**"]),
          privateBarrels: { allowedBarrels: ["apps/web/src/new/index.ts"] },
        },
        renamedFiles: new Map([["apps/web/src/old/index.ts", "apps/web/src/new/index.ts"]]),
      }),
    ).toEqual([]);

    const duplicatedRename = cli.evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: {
        ratchetOwners: defaultOwners(["apps/web/**"]),
        privateBarrels: {
          allowedBarrels: ["apps/web/src/old/index.ts", "apps/web/src/new/index.ts"],
        },
      },
      renamedFiles: new Map([["apps/web/src/old/index.ts", "apps/web/src/new/index.ts"]]),
    });
    expect(duplicatedRename.map((f) => f.details?.label)).toContain(
      "privateBarrels.allowedBarrels",
    );

    const unratchetedRename = cli.evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: {
        ratchetOwners: defaultOwners(["apps/web/**"]),
        privateBarrels: {
          allowedBarrels: ["apps/web/src/old/index.ts", "apps/web/src/unlistedNew/index.ts"],
        },
      },
      renamedFiles: new Map([
        ["apps/web/src/unlistedOld/index.ts", "apps/web/src/unlistedNew/index.ts"],
      ]),
    });
    expect(unratchetedRename.map((f) => f.details?.label)).toContain(
      "privateBarrels.allowedBarrels",
    );
  });

  it("enforces ratchetOwners presence, valid glob scopes, full coverage, and monotonic owner retention", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/big.ts": makeLines(805),
    });

    const noOwnersPolicy = fixture.writePolicy({
      sizeBudgets: { roots: ["apps/*/src"], maxLines: { "apps/server/src/big.ts": 810 } },
    });
    const noOwnersReport = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: noOwnersPolicy,
      env: {},
    });
    expect(noOwnersReport.ok).toBe(false);
    expect(noOwnersReport.findings.some((f) => f.rule === "ratchet-owners")).toBe(true);

    const uncoveredPolicy = fixture.writePolicy({
      ratchetOwners: {
        webOnly: { scopes: ["apps/web/**"], ownerCard: "F0R", retirementGate: "Web cleanup" },
      },
      sizeBudgets: { roots: ["apps/*/src"], maxLines: { "apps/server/src/big.ts": 810 } },
    });
    const uncoveredReport = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: uncoveredPolicy,
      env: {},
    });
    expect(uncoveredReport.ok).toBe(false);
    expect(
      uncoveredReport.findings.some(
        (f) => f.rule === "ratchet-owners" && f.file === "apps/server/src/big.ts",
      ),
    ).toBe(true);

    const proseScopeFindings = cli.evaluateRatchetOwners({
      ratchetOwners: {
        bad: {
          scopes: ["apps/server/src (remaining monoliths)"],
          ownerCard: "post-B4R2",
          retirementGate: "Split monolith",
        },
      },
      sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
    });
    expect(proseScopeFindings.length).toBeGreaterThanOrEqual(2);

    const baseOwnersPolicy = {
      ratchetOwners: {
        serverGroup: {
          scopes: ["apps/server/src/**"],
          ownerCard: "B4R3",
          retirementGate: "Decompose server monolith",
        },
      },
      sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
    };
    expect(
      cli
        .evaluateRatchetExpansion({
          basePolicy: baseOwnersPolicy,
          candidatePolicy: {
            ratchetOwners: {
              serverGroup: {
                scopes: ["apps/server/src/**"],
                ownerCard: "later",
                retirementGate: "Decompose server monolith",
              },
            },
            sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
          },
        })
        .some((f) => f.details?.label === "ratchetOwners.serverGroup.ownerCard"),
    ).toBe(true);
    expect(
      cli
        .evaluateRatchetExpansion({
          basePolicy: baseOwnersPolicy,
          candidatePolicy: {
            ratchetOwners: {},
            sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
          },
        })
        .some((f) => f.details?.label === "ratchetOwners"),
    ).toBe(true);
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy: baseOwnersPolicy,
        candidatePolicy: { ratchetOwners: {}, sizeBudgets: { maxLines: {} } },
      }),
    ).toEqual([]);
  });

  it("checks shallow PR merge commits against HEAD^1 and fails closed in CI when base commit is missing or equals HEAD", () => {
    // (a) Shallow PR merge commit (GITHUB_EVENT_NAME=pull_request, GITHUB_BASE_REF=main, no main/origin/main refs)
    using prRepo = createFixture({
      "apps/server/src/BaseBig.ts": makeLines(820),
      "policy.json": JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: { "apps/server/src/BaseBig.ts": 830 },
        },
      }),
    });
    runGitInFixture(prRepo.root, ["init", "-b", "main"]);
    runGitInFixture(prRepo.root, ["add", "."]);
    runGitInFixture(prRepo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "base",
    ]);
    const baseSha = runGitInFixture(prRepo.root, ["rev-parse", "HEAD"]);
    runGitInFixture(prRepo.root, ["checkout", "-b", "feat/pr"]);
    prRepo.write("apps/server/src/AddedBig.ts", makeLines(820));
    prRepo.write(
      "policy.json",
      JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: {
            "apps/server/src/BaseBig.ts": 830,
            "apps/server/src/AddedBig.ts": 830,
          },
        },
      }),
    );
    runGitInFixture(prRepo.root, ["add", "."]);
    runGitInFixture(prRepo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "pr change",
    ]);
    const prSha = runGitInFixture(prRepo.root, ["rev-parse", "HEAD"]);
    runGitInFixture(prRepo.root, ["checkout", baseSha]);
    runGitInFixture(prRepo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "merge",
      "--no-ff",
      "-m",
      "merge pr",
      prSha,
    ]);
    // Remove main and feat/pr branches so only HEAD, HEAD^1, and HEAD^2 exist (simulating fetch-depth: 2 PR checkout).
    runGitInFixture(prRepo.root, ["branch", "-D", "main", "feat/pr"]);

    const prEnv = { CI: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main" };
    const prExpandedFail = runCli(
      ["--root", prRepo.root, "--policy", NodePath.join(prRepo.root, "policy.json")],
      prRepo.root,
      prEnv,
    );
    expect(prExpandedFail.status).toBe(1);
    expect(prExpandedFail.stdout).toContain("Ratchet expansion in sizeBudgets.maxLines");

    // Self-comparison on pull_request fails closed even if --base-ref HEAD is passed.
    const selfCompareFail = runCli(
      [
        "--root",
        prRepo.root,
        "--policy",
        NodePath.join(prRepo.root, "policy.json"),
        "--base-ref",
        "HEAD",
      ],
      prRepo.root,
      prEnv,
    );
    expect(selfCompareFail.status).toBe(1);
    expect(selfCompareFail.stdout).toContain("equals HEAD on pull_request");

    // (b) Shallow fetch-depth: 1 repo (no HEAD^1, no HEAD^2, no main/origin/main) fails closed in CI.
    using shallowRepo = createFixture({
      "apps/server/src/clean.ts": "export const c = 1;\n",
      "policy.json": JSON.stringify({
        ratchetOwners: {},
        sizeBudgets: { roots: ["apps/*/src"] },
      }),
    });
    runGitInFixture(shallowRepo.root, ["init", "-b", "detached-pr"]);
    runGitInFixture(shallowRepo.root, ["add", "."]);
    runGitInFixture(shallowRepo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "shallow tip",
    ]);
    const shallowFail = runCli(
      ["--root", shallowRepo.root, "--policy", NodePath.join(shallowRepo.root, "policy.json")],
      shallowRepo.root,
      prEnv,
    );
    expect(shallowFail.status).toBe(1);
    expect(shallowFail.stdout).toContain(
      "Unable to resolve a base commit for ratchet-expansion check",
    );

    // Non-git dir under CI=true also fails closed.
    using nonGit = createFixture({
      "apps/server/src/clean.ts": "export const c = 1;\n",
      "policy.json": JSON.stringify({
        ratchetOwners: {},
        sizeBudgets: { roots: ["apps/*/src"] },
      }),
    });
    const nonGitCiFail = runCli(
      ["--root", nonGit.root, "--policy", NodePath.join(nonGit.root, "policy.json")],
      nonGit.root,
      { CI: "true" },
    );
    expect(nonGitCiFail.status).toBe(1);
    expect(nonGitCiFail.stdout).toContain("Cannot resolve merge-base in CI outside a git worktree");
  });
});

describe("Round 3 hardening: multi-commit push, CI/explicit self-comparison, budget workflow, scope syntax, renamed cycles, package tsconfig, and Object.assign barrels", () => {
  it("fails closed on self-comparison for --base-ref HEAD, CI=true on main, and GITHUB_BASE_REF=main while allowing local main", () => {
    using repo = createFixture({
      "apps/server/src/clean.ts": "export const c = 1;\n",
      "policy.json": JSON.stringify({
        ratchetOwners: {},
        sizeBudgets: { roots: ["apps/*/src"] },
      }),
    });
    runGitInFixture(repo.root, ["init", "-b", "main"]);
    runGitInFixture(repo.root, ["add", "."]);
    runGitInFixture(repo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "init",
    ]);
    repo.write("apps/server/src/clean2.ts", "export const c2 = 2;\n");
    runGitInFixture(repo.root, ["add", "."]);
    runGitInFixture(repo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "second",
    ]);

    const policyPath = NodePath.join(repo.root, "policy.json");
    const explicitHead = runCli(
      ["--root", repo.root, "--policy", policyPath, "--base-ref", "HEAD"],
      repo.root,
    );
    expect(explicitHead.status).toBe(1);
    expect(explicitHead.stdout).toContain("equals HEAD");

    const ciOnMain = runCli(["--root", repo.root, "--policy", policyPath], repo.root, {
      CI: "true",
    });
    expect(ciOnMain.status).toBe(1);
    expect(ciOnMain.stdout).toContain("equals HEAD");

    const ghBaseOnMain = runCli(["--root", repo.root, "--policy", policyPath], repo.root, {
      GITHUB_BASE_REF: "main",
    });
    expect(ghBaseOnMain.status).toBe(1);
    expect(ghBaseOnMain.stdout).toContain("equals HEAD");

    const localOnMain = runCli(["--root", repo.root, "--policy", policyPath], repo.root);
    expect(localOnMain.status, localOnMain.stdout + localOnMain.stderr).toBe(0);
  });

  it("validates multi-commit push unshallowing and fail-closed BEFORE_SHA handling in ci.yml", () => {
    const ciWorkflow = NodeFS.readFileSync(
      NodePath.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    const match = /Check repository structure[\s\S]*?run:\s*\|\n((?: {10}.*\n)+)/.exec(ciWorkflow);
    expect(match).not.toBeNull();
    const stepScript = match![1]!
      .split("\n")
      .map((line) => line.replace(/^ {10}/, ""))
      .join("\n");
    expect(stepScript).toContain("--unshallow");

    if (NodeProcess.platform === "win32") return;

    using fixture = createFixture({
      "apps/server/src/Base.ts": "export const b = 1;\n",
      "policy.json": JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: { roots: ["apps/*/src"], maxLines: {} },
      }),
    });
    const remoteDir = NodePath.join(fixture.root, "remote.git");
    const workDir = NodePath.join(fixture.root, "work");
    const cloneDir = NodePath.join(fixture.root, "clone");
    const binDir = NodePath.join(fixture.root, "bin");
    NodeFS.mkdirSync(remoteDir, { recursive: true });
    NodeFS.mkdirSync(workDir, { recursive: true });
    NodeFS.mkdirSync(cloneDir, { recursive: true });
    NodeFS.mkdirSync(binDir, { recursive: true });

    const vpStub = NodePath.join(binDir, "vp");
    NodeFS.writeFileSync(
      vpStub,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = "run" ] && [ "$2" = "check:structure" ]; then
  shift 2
  exec "${NodeProcess.execPath}" "${cliPath}" --root "$PWD" --policy "$PWD/policy.json" "$@"
fi
exit 1
`,
      { mode: 0o755 },
    );

    runGitInFixture(remoteDir, ["init", "--bare", "-b", "main"]);
    runGitInFixture(workDir, ["init", "-b", "main"]);
    const copyBaseline = () => {
      NodeFS.mkdirSync(NodePath.join(workDir, "apps/server/src"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(workDir, "apps/server/src/Base.ts"),
        "export const b = 1;\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(workDir, "policy.json"),
        JSON.stringify({
          ratchetOwners: defaultOwners(["apps/server/src/**"]),
          sizeBudgets: { roots: ["apps/*/src"], maxLines: {} },
        }),
      );
    };
    copyBaseline();
    runGitInFixture(workDir, ["add", "."]);
    runGitInFixture(workDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "c1-before",
    ]);
    const beforeSha = runGitInFixture(workDir, ["rev-parse", "HEAD"]);

    // Commit 2 expands ratchet; Commit 3 makes a harmless edit (so HEAD^1 alone misses c2's expansion).
    NodeFS.writeFileSync(NodePath.join(workDir, "apps/server/src/Expanded.ts"), makeLines(810));
    NodeFS.writeFileSync(
      NodePath.join(workDir, "policy.json"),
      JSON.stringify({
        ratchetOwners: defaultOwners(["apps/server/src/**"]),
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: { "apps/server/src/Expanded.ts": 820 },
        },
      }),
    );
    runGitInFixture(workDir, ["add", "."]);
    runGitInFixture(workDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "c2-ratchet-expand",
    ]);

    NodeFS.writeFileSync(
      NodePath.join(workDir, "apps/server/src/Clean.ts"),
      "export const clean = 1;\n",
    );
    runGitInFixture(workDir, ["add", "."]);
    runGitInFixture(workDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "c3-clean-tip",
    ]);
    const headSha = runGitInFixture(workDir, ["rev-parse", "HEAD"]);
    runGitInFixture(workDir, ["remote", "add", "origin", remoteDir]);
    runGitInFixture(workDir, ["push", "origin", "main"]);

    // Simulate actions/checkout with fetch-depth: 2 (only c3 and c2 present initially).
    runGitInFixture(cloneDir, ["init"]);
    runGitInFixture(cloneDir, ["remote", "add", "origin", `file://${remoteDir}`]);
    runGitInFixture(cloneDir, [
      "fetch",
      "--no-tags",
      "--depth=2",
      "origin",
      `+${headSha}:refs/remotes/origin/main`,
    ]);
    runGitInFixture(cloneDir, ["checkout", "--detach", headSha]);

    const runStep = (envExtra: Record<string, string>) =>
      NodeChildProcess.spawnSync("bash", ["-eo", "pipefail", "-c", stepScript], {
        cwd: cloneDir,
        encoding: "utf8",
        env: {
          ...NodeProcess.env,
          PATH: `${binDir}:${NodeProcess.env.PATH ?? ""}`,
          CI: "true",
          ...envExtra,
        },
      });

    // Multi-commit push unshallows and catches c2's ratchet expansion against BEFORE_SHA=c1.
    const multiCommitPush = runStep({ EVENT_NAME: "push", BEFORE_SHA: beforeSha });
    expect(multiCommitPush.status).toBe(1);
    expect(multiCommitPush.stdout).toContain("Ratchet expansion in sizeBudgets.maxLines");

    // Non-empty non-zero missing BEFORE_SHA fails closed instead of falling back to HEAD^1.
    const missingBefore = runStep({
      EVENT_NAME: "push",
      BEFORE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    });
    expect(missingBefore.status).toBe(1);
    expect(missingBefore.stderr).toContain("Unable to resolve a merge-base distinct from HEAD");

    // BEFORE_SHA equal to HEAD fails closed instead of falling back to HEAD^1.
    const selfBefore = runStep({ EVENT_NAME: "push", BEFORE_SHA: headSha });
    expect(selfBefore.status).toBe(1);
    expect(selfBefore.stderr).toContain("Unable to resolve a merge-base distinct from HEAD");

    // Initial branch push (all-zeros BEFORE_SHA) falls back to HEAD^1 cleanly when HEAD^1 has no expansion.
    const zeroBefore = runStep({
      EVENT_NAME: "push",
      BEFORE_SHA: "0000000000000000000000000000000000000000",
    });
    expect(zeroBefore.status, zeroBefore.stdout + zeroBefore.stderr).toBe(0);
  });

  it("validates agent-context-budget.yml fetch-depth truthiness and fail-closed base commit check", () => {
    const budgetPath = "apps/server/src/execution/provider/host/agentContextBudget.json";
    const budgetWorkflow = NodeFS.readFileSync(
      NodePath.join(repoRoot, ".github/workflows/agent-context-budget.yml"),
      "utf8",
    );
    expect(NodeFS.existsSync(NodePath.join(repoRoot, budgetPath))).toBe(true);
    expect(budgetWorkflow).toContain(`      BUDGET: ${budgetPath}\n`);
    expect(budgetWorkflow).toContain(`          sparse-checkout: |\n            ${budgetPath}\n`);
    expect(budgetWorkflow).not.toContain("&& 0 || 2");
    expect(budgetWorkflow).toContain("&& '0' || '2'");
    expect(budgetWorkflow).not.toContain("HEAD^2^{commit}");
    expect(budgetWorkflow).toContain("types: [opened, reopened, synchronize, labeled, unlabeled]");
    expect(budgetWorkflow).toContain("BASE_SHA: ${{ github.event.pull_request.base.sha }}");

    const match = /Compare with main[\s\S]*?run:\s*\|\n((?: {10}.*\n)+)/.exec(budgetWorkflow);
    expect(match).not.toBeNull();
    const stepScript = match![1]!
      .split("\n")
      .map((line) => line.replace(/^ {10}/, ""))
      .join("\n");
    expect(stepScript).toContain('git rev-parse --verify --quiet "${BASE_SHA}^{commit}"');

    if (NodeProcess.platform === "win32") return;

    using repo = createFixture({
      [budgetPath]: JSON.stringify({ main: 10 }),
    });
    runGitInFixture(repo.root, ["init", "-b", "main"]);
    runGitInFixture(repo.root, ["add", "."]);
    runGitInFixture(repo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "single shallow commit",
    ]);

    const res = NodeChildProcess.spawnSync("bash", ["-eo", "pipefail", "-c", stepScript], {
      cwd: repo.root,
      encoding: "utf8",
      env: {
        ...NodeProcess.env,
        GITHUB_EVENT_NAME: "pull_request",
        BUDGET: budgetPath,
        PREVIOUS_BUDGET: "apps/server/src/provider/host/agentContextBudget.json",
        LEGACY_BUDGET: "apps/server/src/provider/agentContextBudget.json",
        ALLOW_INCREASE: "false",
        RUNNER_TEMP: repo.root,
      },
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("::error::");
    expect(res.stdout).not.toContain("main has no agent context budget yet.");
  });

  it("rejects malformed ratchetOwners glob scopes even alongside valid covering scopes", async () => {
    const { cli } = await loadModules();
    const invalidScopes = [
      "apps/{server,web/**",
      "apps/server,web}/**",
      "apps/{,web}/**",
      "apps/{web,}/**",
      "apps/{a,,b}/**",
      "apps/{}/**",
      "apps/[]/**",
      "apps/[!]/a",
      "apps/[a-z/**",
      "apps/a-z]/**",
      "apps/foo bar/**",
      "apps/../packages/**",
      "apps/{..,web}/**",
      "/apps/server/**",
      "apps//server/**",
    ];
    for (const badScope of invalidScopes) {
      const findings = cli.evaluateRatchetOwners({
        ratchetOwners: {
          mixed: {
            scopes: ["apps/**", "packages/**", badScope],
            ownerCard: "F0R",
            retirementGate: "Cleanup",
          },
        },
        sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
      });
      expect(
        findings.some((f) => f.rule === "ratchet-owners" && f.message.includes(badScope)),
        `Expected invalid scope "${badScope}" to be rejected`,
      ).toBe(true);
    }

    const validFindings = cli.evaluateRatchetOwners({
      ratchetOwners: {
        grouped: {
          scopes: ["apps/{server,web}/**", "packages/{a,{b,c}}/**", "scripts/[a-z]*.mjs"],
          ownerCard: "F0R",
          retirementGate: "Cleanup",
        },
      },
      sizeBudgets: { maxLines: { "apps/server/src/big.ts": 810 } },
    });
    expect(validFindings).toEqual([]);
  });

  it("preserves two-owner cycle ownership when a git rename reverses alphabetical member order", async () => {
    const { cli } = await loadModules();
    const owners = {
      alphaOwner: {
        scopes: ["apps/web/src/alpha.ts", "apps/web/src/zeta.ts"],
        ownerCard: "F0R",
        retirementGate: "Break alpha/zeta cycle",
      },
      middleOwner: {
        scopes: ["apps/web/src/middle.ts"],
        ownerCard: "F0R",
        retirementGate: "Break middle cycle",
      },
    };
    const basePolicy = {
      ratchetOwners: owners,
      cycles: [
        {
          id: "web",
          root: "apps/web/src",
          allowedRuntimeCycles: ["apps/web/src/alpha.ts <-> apps/web/src/middle.ts"],
          allowedTypeCycles: [],
        },
      ],
    };
    const candidatePolicy = {
      ratchetOwners: owners,
      cycles: [
        {
          id: "web",
          root: "apps/web/src",
          allowedRuntimeCycles: ["apps/web/src/middle.ts <-> apps/web/src/zeta.ts"],
          allowedTypeCycles: [],
        },
      ],
    };
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy,
        candidatePolicy,
        renamedFiles: new Map([["apps/web/src/alpha.ts", "apps/web/src/zeta.ts"]]),
      }),
    ).toEqual([]);

    const removedScope = cli.evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: {
        ...candidatePolicy,
        ratchetOwners: {
          ...owners,
          alphaOwner: { ...owners.alphaOwner, scopes: ["apps/web/src/alpha.ts"] },
        },
      },
      renamedFiles: new Map([["apps/web/src/alpha.ts", "apps/web/src/zeta.ts"]]),
    });
    expect(removedScope.some((f) => f.details?.label === "ratchetOwners.alphaOwner.scopes")).toBe(
      true,
    );

    using repo = createFixture({
      "apps/web/src/alpha.ts": 'import { m } from "./middle"; export const a = () => m;\n',
      "apps/web/src/middle.ts": 'import { a } from "./alpha"; export const m = () => a;\n',
      "policy.json": JSON.stringify(basePolicy),
    });
    runGitInFixture(repo.root, ["init", "-b", "main"]);
    runGitInFixture(repo.root, ["add", "."]);
    runGitInFixture(repo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "base",
    ]);
    runGitInFixture(repo.root, ["checkout", "-b", "feat/rename-cycle"]);
    runGitInFixture(repo.root, ["mv", "apps/web/src/alpha.ts", "apps/web/src/zeta.ts"]);
    repo.write("apps/web/src/middle.ts", 'import { a } from "./zeta"; export const m = () => a;\n');
    repo.write("policy.json", JSON.stringify(candidatePolicy));
    runGitInFixture(repo.root, ["add", "."]);
    runGitInFixture(repo.root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "rename cycle member",
    ]);
    const report = cli.runStructureCheck({
      rootDir: repo.root,
      policyPath: NodePath.join(repo.root, "policy.json"),
      baseRef: "main",
      env: {},
    });
    expect(report.ok, JSON.stringify(report.findings)).toBe(true);
  });

  it("resolves package-based tsconfig extends via package.json tsconfig field even when main points to index.js", async () => {
    const { graph } = await loadModules();
    using fixture = createFixture({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
      "node_modules/cfg/package.json": JSON.stringify({
        name: "cfg",
        main: "./index.js",
        tsconfig: "./base.json",
      }),
      "node_modules/cfg/index.js": "module.exports = {};\n",
      "node_modules/cfg/base.json": JSON.stringify({
        compilerOptions: {
          paths: { "@cfg-alias/*": ["../../apps/web/src/aliased/*"] },
        },
      }),
      "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
      "apps/web/tsconfig.json": JSON.stringify({ extends: "cfg" }),
      "apps/web/src/aliased/item.ts": "export const item = 1;\n",
      "apps/web/src/entry.ts": 'import { item } from "@cfg-alias/item"; export const out = item;\n',
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    const entry = result.files.get("apps/web/src/entry.ts")!;
    expect(entry.edges.find((e) => e.rawSpecifier === "@cfg-alias/item")?.resolvedFile).toBe(
      "apps/web/src/aliased/item.ts",
    );
  });

  it("classifies pure CommonJS Object.assign re-export barrels as isPureBarrel while rejecting own values", async () => {
    const { graph, cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/a.ts": "export const a = 1;\n",
      "apps/server/src/b.ts": "export const b = 2;\n",
      "apps/server/src/assignExports/index.cjs": 'Object.assign(exports, require("../a.ts"));\n',
      "apps/server/src/assignModuleExports/index.cjs":
        'Object.assign(module.exports, require("../a.ts"), require("../b.ts"));\n',
      "apps/server/src/assignOwnValue/index.cjs": "Object.assign(exports, { own: 1 });\n",
      "apps/server/src/assignMixed/index.cjs":
        'Object.assign(exports, require("../a.ts"), { own: 1 });\n',
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    expect(result.files.get("apps/server/src/assignExports/index.cjs")?.isPureBarrel).toBe(true);
    expect(result.files.get("apps/server/src/assignModuleExports/index.cjs")?.isPureBarrel).toBe(
      true,
    );
    expect(result.files.get("apps/server/src/assignOwnValue/index.cjs")?.isPureBarrel).toBe(false);
    expect(result.files.get("apps/server/src/assignMixed/index.cjs")?.isPureBarrel).toBe(false);

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      privateBarrels: { roots: ["apps/*/src"], allowedBarrels: [] },
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(
      report.findings
        .filter((f) => f.rule === "private-barrels")
        .map((f) => f.file)
        .sort(),
    ).toEqual([
      "apps/server/src/assignExports/index.cjs",
      "apps/server/src/assignModuleExports/index.cjs",
    ]);
  });

  it("matches and validates bracket character classes identically in glob scopes and owner retention", async () => {
    const { globs, cli } = await loadModules();
    const lowerMatcher = globs.compileGlob("scripts/[a-z]*.mjs");
    expect(lowerMatcher("scripts/check.mjs")).toBe(true);
    expect(lowerMatcher("scripts/1check.mjs")).toBe(false);
    expect(globs.compileGlob("scripts/[!0-9]*.mjs")("scripts/check.mjs")).toBe(true);
    expect(globs.compileGlob("scripts/[!0-9]*.mjs")("scripts/9check.mjs")).toBe(false);
    // Ranges spanning ASCII '/' (47), such as '.' (46) through '0' (48), never cross path segments.
    expect(globs.compileGlob("scripts/[.-0].mjs")("scripts//.mjs")).toBe(false);
    expect(globs.compileGlob("scripts/[.-0].mjs")("scripts/0.mjs")).toBe(true);

    const invalidRange = cli.evaluateRatchetOwners({
      ratchetOwners: {
        broad: { scopes: ["scripts/**"], ownerCard: "C1", retirementGate: "G1" },
        badRange: { scopes: ["scripts/[z-a]*.mjs"], ownerCard: "C2", retirementGate: "G2" },
        badSlash: { scopes: ["scripts/[a/b]*.mjs"], ownerCard: "C3", retirementGate: "G3" },
      },
      sizeBudgets: { warnLines: 500, errorLines: 800, maxLines: { "scripts/check.mjs": 900 } },
    });
    expect(invalidRange.map((f) => f.ruleId).sort()).toEqual(["badRange", "badSlash"]);

    const basePolicy = {
      ratchetOwners: {
        broad: { scopes: ["scripts/**"], ownerCard: "C1", retirementGate: "G1" },
        bracketOwner: { scopes: ["scripts/[a-z]*.mjs"], ownerCard: "C2", retirementGate: "G2" },
      },
      sizeBudgets: { warnLines: 500, errorLines: 800, maxLines: { "scripts/check.mjs": 900 } },
    };
    expect(cli.evaluateRatchetOwners(basePolicy)).toEqual([]);

    const removedBracketOwner = cli.evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: {
        ...basePolicy,
        ratchetOwners: {
          broad: basePolicy.ratchetOwners.broad,
        },
      },
    });
    expect(
      removedBracketOwner.some(
        (f) => f.rule === "ratchet-expansion" && f.message.includes('removed "bracketOwner"'),
      ),
    ).toBe(true);
  });
});

describe("Boundary tightening: shared browser-safe guard, root allowlists, bottom-layer identity, and domain->transport isolation", () => {
  it("blocks Node builtins, self-specifier imports of Node-only modules, effect/process, and @effect/platform-node across all browser-safe shared files while respecting excludeFrom", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      disallowedImports: Array<{ id: string } & Record<string, unknown>>;
    };
    const sharedRule = livePolicy.disallowedImports.find(
      (r) => r.id === "shared-browser-safe-no-node",
    );
    const sharedCrossWorkspaceRule = livePolicy.disallowedImports.find(
      (r) => r.id === "shared-no-cross-workspace-imports",
    );
    const contractsPureRule = livePolicy.disallowedImports.find(
      (r) => r.id === "contracts-browser-safe-no-node",
    );
    expect(sharedRule).toBeDefined();
    expect(sharedCrossWorkspaceRule).toBeDefined();
    expect(contractsPureRule).toBeDefined();
    const browserBoundaryRules = [sharedRule!, sharedCrossWorkspaceRule!, contractsPureRule!];

    const makeBaseFixture = () => ({
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/contracts/package.json": JSON.stringify({
        name: "@exodus/contracts",
        exports: { ".": { types: "./src/index.ts", import: "./src/index.ts" } },
      }),
      "packages/contracts/src/index.ts": "export const version = 1;\n",
      "packages/tailscale/package.json": JSON.stringify({
        name: "@exodus/tailscale",
        exports: { ".": { types: "./src/index.ts", import: "./src/index.ts" } },
      }),
      "packages/tailscale/src/index.ts":
        'import * as NodeOS from "node:os"; export const ts = NodeOS.hostname();\n',
      "packages/shared/package.json": JSON.stringify({
        name: "@exodus/shared",
        exports: {
          "./HostProcess": {
            types: "./src/host/process/HostProcess.ts",
            import: "./src/host/process/HostProcess.ts",
          },
          "./collectStreamText": {
            types: "./src/streams/collectStreamText.ts",
            import: "./src/streams/collectStreamText.ts",
          },
          "./preview": {
            types: "./src/content/preview.ts",
            import: "./src/content/preview.ts",
          },
          "./helper": {
            types: "./src/network/helper.ts",
            import: "./src/network/helper.ts",
          },
        },
      }),
      "packages/shared/src/host/process/HostProcess.ts":
        'import * as NodeOS from "node:os"; export const host = NodeOS.hostname();\n',
      "packages/shared/src/host/node/shell.ts":
        'import * as NodeFS from "node:fs"; export const fs = NodeFS;\n',
      "packages/shared/src/host/process/spawnAndCollect.ts":
        'import * as ChildProcess from "effect/process/ChildProcess"; import * as HostProcess from "./HostProcess.ts"; export const s = { ChildProcess, HostProcess };\n',
      "packages/shared/src/streams/collectStreamText.ts": "export const collect = () => 'ok';\n",
      "packages/shared/src/content/preview.ts":
        'import { version } from "@exodus/contracts"; export const preview = () => version;\n',
      "packages/shared/src/network/helper.ts": "export const helper = () => 'ok';\n",
      "packages/shared/src/projects/fileLinks.ts":
        'import { helper } from "../network/helper.ts"; export const link = helper;\n',
    });

    // Clean baseline passes because Node-only files are excluded via excludeFrom and @exodus/contracts is pure.
    {
      using fixture = createFixture(makeBaseFixture());
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        disallowedImports: browserBoundaryRules,
      });
      const clean = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(clean.ok, JSON.stringify(clean.findings)).toBe(true);
    }

    // 1. Direct Node builtin in streams/collectStreamText.ts must fail.
    {
      using fixture = createFixture({
        ...makeBaseFixture(),
        "packages/shared/src/streams/collectStreamText.ts":
          'import { Buffer } from "node:buffer"; export const b = Buffer.from("a");\n',
      });
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        disallowedImports: [sharedRule!],
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings).toEqual([
        expect.objectContaining({
          ruleId: "shared-browser-safe-no-node",
          severity: "error",
          file: "packages/shared/src/streams/collectStreamText.ts",
          details: expect.objectContaining({
            edgeKey: "packages/shared/src/streams/collectStreamText.ts -> node:buffer",
          }),
        }),
      ]);
    }

    // 2. Package self-specifier @exodus/shared/HostProcess in content/preview.ts must resolve and fail.
    {
      using fixture = createFixture({
        ...makeBaseFixture(),
        "packages/shared/src/content/preview.ts":
          'import * as HostProcess from "@exodus/shared/HostProcess"; export const h = HostProcess;\n',
      });
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        disallowedImports: [sharedRule!],
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings).toEqual([
        expect.objectContaining({
          ruleId: "shared-browser-safe-no-node",
          severity: "error",
          file: "packages/shared/src/content/preview.ts",
          details: expect.objectContaining({
            edgeKey: "packages/shared/src/content/preview.ts -> @exodus/shared/HostProcess",
            targetPath: "packages/shared/src/host/process/HostProcess.ts",
          }),
        }),
      ]);
    }

    // 3. Transitive reachability: any non-excluded file importing a Node-only file (or effect/process / @effect/platform-node) fails,
    // cutting off transitive reachability from any browser-safe caller like projects/fileLinks.ts.
    {
      using fixture = createFixture({
        ...makeBaseFixture(),
        "packages/shared/src/network/helper.ts":
          'import { fs } from "../host/node/shell.ts"; import * as NodeCrypto from "@effect/platform-node/NodeCrypto"; export const helper = { fs, NodeCrypto };\n',
      });
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        disallowedImports: [sharedRule!],
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings.map((f) => [f.ruleId, f.file, f.details?.edgeKey])).toEqual([
        [
          "shared-browser-safe-no-node",
          "packages/shared/src/network/helper.ts",
          "packages/shared/src/network/helper.ts -> ../host/node/shell.ts",
        ],
        [
          "shared-browser-safe-no-node",
          "packages/shared/src/network/helper.ts",
          "packages/shared/src/network/helper.ts -> @effect/platform-node/NodeCrypto",
        ],
      ]);
    }

    // 4. Cross-workspace escape via relative path or workspace package specifier (e.g. tailscale/t3)
    // and Node / Node-loading subpath imports (including query/fragment suffixes like effect/testing?worker)
    // in shared or contracts must fail while preserving rawSpecifier in diagnostics.
    {
      using fixture = createFixture({
        ...makeBaseFixture(),
        "packages/shared/src/content/preview.ts":
          'import { ts } from "../../../tailscale/src/index.ts"; import * as Tailscale from "@exodus/tailscale"; import { TestSchema } from "effect/testing/TestSchema"; import * as WorkerTesting from "effect/testing?worker"; import * as Server from "@exodus/server"; export const p = { ts, Tailscale, TestSchema, WorkerTesting, Server };\n',
        "packages/contracts/src/index.ts":
          'import * as NodeFS from "node:fs"; export { TestSchema } from "effect/testing"; import * as WorkerTesting from "effect/testing?worker"; export const fs = { NodeFS, WorkerTesting };\n',
      });
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        disallowedImports: browserBoundaryRules,
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings.map((f) => [f.ruleId, f.file, f.details?.edgeKey])).toEqual([
        [
          "shared-browser-safe-no-node",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> effect/testing/TestSchema",
        ],
        [
          "shared-browser-safe-no-node",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> effect/testing?worker",
        ],
        [
          "shared-no-cross-workspace-imports",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> ../../../tailscale/src/index.ts",
        ],
        [
          "shared-no-cross-workspace-imports",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> @exodus/tailscale",
        ],
        [
          "shared-no-cross-workspace-imports",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> @exodus/server",
        ],
        [
          "contracts-browser-safe-no-node",
          "packages/contracts/src/index.ts",
          "packages/contracts/src/index.ts -> node:fs",
        ],
        [
          "contracts-browser-safe-no-node",
          "packages/contracts/src/index.ts",
          "packages/contracts/src/index.ts -> effect/testing",
        ],
        [
          "contracts-browser-safe-no-node",
          "packages/contracts/src/index.ts",
          "packages/contracts/src/index.ts -> effect/testing?worker",
        ],
      ]);
    }

    // 5. Leading `#` package-internal subpath imports (`#internal/testkit`, `#internal/testkit?raw`, `#testkit`)
    // stay caught by testkit isolation while query parameters on production files (e.g. `?label=/testkit`)
    // do not trigger false positives.
    {
      using fixture = createFixture({
        ...makeBaseFixture(),
        "packages/shared/src/content/textDirection.ts": "export const dir = 'ltr';\n",
        "packages/shared/src/content/preview.ts":
          'import { dir as d1 } from "./textDirection.ts"; import { dir as d2 } from "./textDirection.ts?label=/testkit"; import { a } from "#internal/testkit"; import { b } from "#internal/testkit?raw"; import { c } from "#testkit"; export const x = { d1, d2, a, b, c };\n',
      });
      const policy = fixture.writePolicy({
        ratchetOwners: {},
        testkitIsolation: {
          productionRoots: ["packages/shared/src"],
          testkitMatchers: ["**/*.testkit.ts"],
          allowedImports: [],
        },
      });
      const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
      expect(report.ok).toBe(false);
      expect(report.findings.map((f) => [f.rule, f.file, f.details?.edgeKey])).toEqual([
        [
          "testkit-isolation",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> #internal/testkit",
        ],
        [
          "testkit-isolation",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> #internal/testkit?raw",
        ],
        [
          "testkit-isolation",
          "packages/shared/src/content/preview.ts",
          "packages/shared/src/content/preview.ts -> #testkit",
        ],
      ]);
    }
  });

  it("enforces contracts identity, domain-to-transport isolation, and root file allowlists", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      disallowedImports: Array<{ id: string } & Record<string, unknown>>;
      rootFileAllowlists: Array<{ id: string } & Record<string, unknown>>;
    };
    const identityRule = livePolicy.disallowedImports.find(
      (r) => r.id === "contracts-identity-bottom-layer",
    );
    const domainRule = livePolicy.disallowedImports.find(
      (r) => r.id === "contracts-domains-no-rpc-or-root-index",
    );
    const rootRules = livePolicy.rootFileAllowlists.filter((r) =>
      ["contracts-src-root", "shared-src-root", "scripts-root"].includes(r.id),
    );
    expect(identityRule).toBeDefined();
    expect(domainRule).toBeDefined();
    expect(rootRules).toHaveLength(3);

    using fixture = createFixture({
      "packages/contracts/src/protocol/identity/baseSchemas.ts": "export const id = 1;\n",
      "packages/contracts/src/protocol/identity/auth.ts":
        'import { id } from "./baseSchemas.ts"; import { future } from "../future.ts"; export const auth = { id, future };\n',
      "packages/contracts/src/host/connection/server.ts":
        'import { ipc } from "../../protocol/rpc/rpc.ts"; export const srv = ipc;\n',
      "packages/contracts/src/protocol/rpc/rpc.ts": "export const ipc = 1;\n",
      "packages/contracts/src/stray.ts": "export const stray = 1;\n",
      "packages/shared/src/stray.ts": "export const stray = 1;\n",
      "scripts/package.json": JSON.stringify({ name: "@exodus/scripts" }),
      "scripts/tsconfig.json": "{}",
      "scripts/stray.ts": "export const stray = 1;\n",
    });

    const policy = fixture.writePolicy({
      ratchetOwners: {},
      disallowedImports: [identityRule!, domainRule!],
      rootFileAllowlists: rootRules,
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => [f.ruleId, f.file])).toEqual(
      expect.arrayContaining([
        ["contracts-identity-bottom-layer", "packages/contracts/src/protocol/identity/auth.ts"],
        [
          "contracts-domains-no-rpc-or-root-index",
          "packages/contracts/src/host/connection/server.ts",
        ],
        ["contracts-src-root", "packages/contracts/src/stray.ts"],
        ["shared-src-root", "packages/shared/src/stray.ts"],
        ["scripts-root", "scripts/stray.ts"],
      ]),
    );
    // Intra-identity import and JSON configs in scripts/ must not trigger errors.
    expect(report.findings.some((f) => f.file === "scripts/package.json")).toBe(false);
    expect(report.findings.some((f) => f.file === "scripts/tsconfig.json")).toBe(false);
    expect(
      report.findings.filter((f) => f.ruleId === "contracts-identity-bottom-layer"),
    ).toHaveLength(1);
    expect(
      report.findings.filter((f) => f.ruleId === "contracts-src-root").map((f) => f.file),
    ).toEqual(["packages/contracts/src/stray.ts"]);
  });
});

describe("K0 content guards and new-rule grandfathering", () => {
  it("flags orchestration SQL and engine imports outside allowed ratchets, and reports stale files", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/server/src/execution/engine/ok.ts": "export const engine = 1;\n",
      "apps/server/src/work/item/leak.ts":
        'import { engine } from "../../execution/engine/ok.ts"; export const sql = "FROM orchestration_events";\n',
      "apps/server/src/work/item/allowed.ts":
        'export const sql = "FROM orchestration_command_receipts";\n',
      "apps/server/src/transport/ws/ok.ts":
        'export const sql = "FROM orchestration_v2_projection_threads";\n',
    });
    const policyPath = fixture.writePolicy({
      ratchetOwners: defaultOwners(["apps/server/src/**"]),
      disallowedImports: [
        {
          id: "no-engine-imports-outside-engine",
          from: ["apps/server/src/**"],
          excludeFrom: ["apps/server/src/execution/engine/**"],
          includeTests: false,
          forbidTargetPaths: ["apps/server/src/execution/engine/**"],
          allowedEdges: [],
        },
      ],
      contentGuards: [
        {
          id: "no-orchestration-sql-outside-engine",
          pattern: "\\borchestration_(?:events|command_receipts|v2_[a-z0-9_]+)\\b",
          paths: ["apps/server/src/**"],
          excludePaths: ["apps/server/src/execution/engine/**", "apps/server/src/transport/**"],
          includeTests: false,
          allowedFiles: [
            "apps/server/src/work/item/allowed.ts",
            "apps/server/src/work/item/missing.ts",
          ],
        },
      ],
    });
    const report = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath,
      checkMergeBase: false,
      env: {},
    });
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "no-engine-imports-outside-engine",
          file: "apps/server/src/work/item/leak.ts",
          severity: "error",
        }),
        expect.objectContaining({
          ruleId: "no-orchestration-sql-outside-engine",
          file: "apps/server/src/work/item/leak.ts",
          severity: "error",
        }),
        expect.objectContaining({
          ruleId: "no-orchestration-sql-outside-engine",
          file: "apps/server/src/work/item/missing.ts",
          severity: "stale-ratchet",
        }),
      ]),
    );
    expect(
      report.findings.some(
        (f) => f.file === "apps/server/src/work/item/allowed.ts" && f.severity === "error",
      ),
    ).toBe(false);
    expect(
      report.findings.some(
        (f) => f.file === "apps/server/src/transport/ws/ok.ts" && f.severity === "error",
      ),
    ).toBe(false);
  });

  it("grandfathers allowedEdges and banned directories for newly added rules and names", async () => {
    const { cli } = await loadModules();
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy: { disallowedImports: [{ id: "existing", allowedEdges: [] }] },
        candidatePolicy: {
          disallowedImports: [
            { id: "existing", allowedEdges: [] },
            { id: "no-engine-imports-outside-engine", allowedEdges: ["a.ts -> b.ts"] },
          ],
        },
      }),
    ).toEqual([]);
    expect(
      cli.evaluateRatchetExpansion({
        basePolicy: {
          disallowedImports: [{ id: "existing", allowedEdges: [] }],
          contentGuards: [],
          bannedDirectories: { bannedExactNames: ["utils"], allowedDirectories: [] },
        },
        candidatePolicy: {
          disallowedImports: [{ id: "existing", allowedEdges: [] }],
          contentGuards: [
            { id: "no-orchestration-sql-outside-engine", allowedFiles: ["apps/server/src/a.ts"] },
          ],
          bannedDirectories: {
            bannedExactNames: ["utils", "exodus"],
            allowedDirectories: ["packages/shared/src/exodus"],
          },
        },
      }),
    ).toEqual([]);
    expect(
      cli
        .evaluateRatchetExpansion({
          basePolicy: {
            disallowedImports: [{ id: "existing", allowedEdges: [] }],
            bannedDirectories: { bannedExactNames: ["utils"], allowedDirectories: [] },
          },
          candidatePolicy: {
            disallowedImports: [{ id: "existing", allowedEdges: ["x -> y"] }],
            bannedDirectories: {
              bannedExactNames: ["utils", "exodus"],
              allowedDirectories: ["apps/server/src/utils"],
            },
          },
        })
        .map((f) => f.details?.label),
    ).toEqual(
      expect.arrayContaining([
        "disallowedImports.existing.allowedEdges",
        "bannedDirectories.allowedDirectories",
      ]),
    );
    expect(
      cli
        .evaluateRatchetExpansion({
          basePolicy: {
            contentGuards: [{ id: "no-orchestration-sql-outside-engine", allowedFiles: [] }],
          },
          candidatePolicy: {
            contentGuards: [
              {
                id: "no-orchestration-sql-outside-engine",
                allowedFiles: ["apps/server/src/a.ts"],
              },
            ],
          },
        })
        .map((f) => f.details?.label),
    ).toContain("contentGuards.no-orchestration-sql-outside-engine.allowedFiles");
  });
});

describe("Android native Java package directories", () => {
  const androidJava = "apps/web/android/app/src/main/java";
  const bannedFindings = (findings: ReadonlyArray<Finding>) =>
    findings
      .filter((f) => f.rule === "banned-directories")
      .map((f) => [f.severity, f.file])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const livePolicyText = () => NodeFS.readFileSync(livePolicyPath, "utf8");

  it("allows com.exodus.exodus package directories while keeping the exodus ban elsewhere", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      [`${androidJava}/com/exodus/exodus/MainActivity.java`]: "package com.exodus.exodus;\n",
      "apps/web/src/exodus/index.ts": "export const a = 1;\n",
      "apps/web/android/exodus/Placeholder.java": "class Placeholder {}\n",
      "apps/web/android/app/src/main/javaexodus/exodus/X.java": "class X {}\n",
      "apps/web/android/app/src/test/java/com/exodus/T.java": "class T {}\n",
      "packages/shared/src/exodus/index.ts": "export const b = 1;\n",
    });
    const policyPath = NodePath.join(fixture.root, "policy.json");
    NodeFS.writeFileSync(policyPath, livePolicyText(), "utf8");
    const report = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath,
      checkMergeBase: false,
      env: {},
    });
    expect(bannedFindings(report.findings)).toEqual([
      ["error", "apps/web/android/app/src/main/javaexodus/exodus"],
      ["error", "apps/web/android/app/src/test/java/com/exodus"],
      ["error", "apps/web/android/exodus"],
      ["error", "apps/web/src/exodus"],
      ["error", "packages/shared/src/exodus"],
    ]);
  });

  it("reports no stale ratchet and no merge-base ratchet expansion when the Android directory is absent", async () => {
    const { cli } = await loadModules();
    using fixture = createFixture({
      "apps/web/src/keep.ts": "export const keep = 1;\n",
      "scripts/ci/repository-structure-policy.json": JSON.stringify({
        bannedDirectories: (JSON.parse(livePolicyText()) as { bannedDirectories: unknown })
          .bannedDirectories,
        ratchetOwners: (JSON.parse(livePolicyText()) as { ratchetOwners: unknown }).ratchetOwners,
      }),
    });
    runGitInFixture(fixture.root, ["init", "-b", "main"]);
    runGitInFixture(fixture.root, ["add", "-A"]);
    runGitInFixture(fixture.root, [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-m",
      "base",
    ]);
    runGitInFixture(fixture.root, ["checkout", "-b", "feat/android"]);
    fixture.write("apps/web/src/extra.ts", "export const extra = 1;\n");
    runGitInFixture(fixture.root, ["add", "-A"]);
    runGitInFixture(fixture.root, [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-m",
      "head",
    ]);
    const report = cli.runStructureCheck({
      rootDir: fixture.root,
      policyPath: NodePath.join(fixture.root, "scripts/ci/repository-structure-policy.json"),
      baseRef: "main",
      env: {},
    });
    expect(bannedFindings(report.findings)).toEqual([]);
    expect(report.findings.filter((f) => f.severity === "stale-ratchet")).toEqual([]);
    expect(report.findings.filter((f) => f.rule === "ratchet-expansion")).toEqual([]);
    expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
  });
});
