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
  extractModuleDependencies: (
    filePath: string,
    sourceText: string,
  ) => ReadonlyArray<{ rawSpecifier: string; kind: "runtime" | "type"; line: number }>;
  collectRepositoryGraph: (
    rootDir: string,
    options?: { sourceRoots?: ReadonlyArray<string> },
  ) => {
    files: Map<
      string,
      {
        path: string;
        lines: number;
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

const loadModules = async (): Promise<{ graph: GraphModule; cli: CliModule }> => {
  const graph = (await import(
    NodeURL.pathToFileURL(NodePath.join(ciDir, "structureGraph.mjs")).href
  )) as GraphModule;
  const cli = (await import(NodeURL.pathToFileURL(cliPath).href)) as CliModule;
  return { graph, cli };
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

const runCli = (args: ReadonlyArray<string>, cwd = repoRoot) =>
  NodeChildProcess.spawnSync(NodeProcess.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
  });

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
      disallowedImports: [
        {
          id: "no-missing-state",
          from: ["apps/web/src/**"],
          forbidTargetPaths: ["apps/web/src/state/**"],
        },
      ],
    });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
      "apps/mobile/src/ok.ts": "export const ok = 1;\n",
      "apps/mobile/.generated/preview-stream/index.js": "var B0=1;export{B0};\n",
      "apps/web/.astro/generated.js": "export const generated = 1;\n",
    });
    const result = graph.collectRepositoryGraph(fixture.root);
    expect([...result.files.keys()]).toEqual(["apps/mobile/src/ok.ts"]);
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
    const failed = cli.runStructureCheck({ rootDir: fixture.root, policyPath: failPolicy });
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
    expect(cli.runStructureCheck({ rootDir: fixture.root, policyPath: ratchetedPolicy }).ok).toBe(
      true,
    );

    // Cut the domain cycle and verify stale ratchet fails by default unless disabled.
    fixture.write("apps/server/src/domain/b.ts", "export const b = 2;\n");
    const stale = cli.runStructureCheck({ rootDir: fixture.root, policyPath: ratchetedPolicy });
    expect(stale.ok).toBe(false);
    expect(stale.counts.staleRatchets).toBe(1);
    expect(
      cli.runStructureCheck({
        rootDir: fixture.root,
        policyPath: ratchetedPolicy,
        checkStaleRatchets: false,
      }).ok,
    ).toBe(true);
  });
});

describe("Rule 2: Directory ranks and testkit isolation", () => {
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

    const explicitFail = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
    expect(explicitFail.ok).toBe(false);
    expect(explicitFail.findings.map((f) => f.message)).toEqual([
      expect.stringContaining("Forbidden rank direction continuity/ -> execution/"),
    ]);

    // Fix continuity -> execution, then break upward rank and testkit isolation.
    fixture.write(
      "apps/server/src/dag/continuity/c.ts",
      'import { p } from "../policy/p.ts"; export const c = p;\n',
    );
    expect(cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy }).ok).toBe(true);

    fixture.write(
      "apps/server/src/dag/policy/p.ts",
      'import { cmd } from "../commands/cmd.ts"; export const p = cmd;\n',
    );
    fixture.write(
      "apps/server/src/dag/commands/cmd.ts",
      'import { fixtureHelper } from "../testkit/harness.ts"; export const cmd = fixtureHelper;\n',
    );
    const multiFail = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
    expect(multiFail.ok).toBe(false);
    expect(multiFail.findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining(["directory-ranks", "testkit-isolation"]),
    );
  });
});

describe("Rule 3: Package manifests and disallowed import boundaries", () => {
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

    const result = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
        roots: ["apps"],
        includeExtensions: [".ts"],
        rules: [{ id: "test-token", pattern: "\\bCARD_ID_TEST\\b" }],
      },
    });

    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
    const policy = fixture.writePolicy({ forbiddenIds: livePolicy.forbiddenIds });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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

    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
    const typeFail = cli.runStructureCheck({ rootDir: fixture.root, policyPath: typeCheckPolicy });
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

    const failed = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
    expect(cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy }).ok).toBe(true);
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

    const failed = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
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
    const staleFn = cli.runStructureCheck({ rootDir: fixture.root, policyPath: ratcheted });
    expect(staleFn.ok).toBe(false);
    expect(staleFn.counts.errors).toBe(0);
    expect(staleFn.counts.staleRatchets).toBe(1);
    expect(staleFn.findings[0]?.file).toBe(
      "apps/server/src/orchestration-v2/commands/longFns.ts#tooLongDecl",
    );
  });
});

describe("Monotonic merge-base ratchet enforcement", () => {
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

  it("enforces git merge-base ratchet check via CLI (--base-ref, --base-policy, --no-check-merge-base, renames, and missing base policy)", () => {
    using fixture = createFixture({
      "apps/server/src/Legacy.ts": makeLines(850),
      "policy.json": JSON.stringify({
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
        sizeBudgets: {
          roots: ["apps/*/src"],
          maxLines: { "apps/server/src/RenamedLegacy.ts": 855 },
        },
      }),
    );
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
    const explicitBase = fixture.write(
      "base-only.json",
      JSON.stringify({ sizeBudgets: { maxLines: {} } }),
    );
    void explicitBase;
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
    initialRepo.write("policy.json", JSON.stringify({ sizeBudgets: { roots: ["apps/*/src"] } }));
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
    });
    expect(report.counts.errors).toBe(0);
    expect(report.counts.staleRatchets).toBe(0);
    expect(report.ok).toBe(true);
  });
});
