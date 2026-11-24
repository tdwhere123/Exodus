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
          targetPackage: string | null;
          isBuiltin: boolean;
        }>;
      }
    >;
  };
};

type CliModule = {
  runStructureCheck: (options: {
    rootDir: string;
    policyPath: string;
    checkStaleRatchets?: boolean;
  }) => {
    ok: boolean;
    findings: ReadonlyArray<{
      rule: string;
      ruleId?: string;
      severity: "error" | "warning" | "stale-ratchet";
      file: string;
      line?: number;
      message: string;
    }>;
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

const runCli = (args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync(NodeProcess.execPath, [cliPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });

const makeLines = (count: number) =>
  Array.from({ length: count }, (_, idx) => `export const line${idx} = ${idx};`).join("\n") + "\n";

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
      const lazy = () => import("./dynamic-import.ts");
      const cjs = require("./cjs-require.cjs");
      const dynamicExpr = (name: string) => import(\`./ignored-\${name}\`);
      export const kept = [literalText, runtimeVal, DefaultVal, runtimeExport, lazy, cjs, dynamicExpr];
    `;
    const edges = graph.extractModuleDependencies("apps/server/src/sample.ts", source);
    expect(edges.map((e) => [e.rawSpecifier, e.kind])).toEqual([
      ["./side-effect.ts", "runtime"],
      ["./empty-named.ts", "runtime"],
      ["./type-only.ts", "type"],
      ["./default-type.ts", "type"],
      ["./ns-type.ts", "type"],
      ["./all-inline-types.ts", "type"],
      ["./mixed-bindings.ts", "runtime"],
      ["./default-plus-type.ts", "runtime"],
      ["./reexport-type.ts", "type"],
      ["./reexport-type-star.ts", "type"],
      ["./reexport-inline-types.ts", "type"],
      ["./reexport-mixed.ts", "runtime"],
      ["./reexport-star.ts", "runtime"],
      ["./dynamic-import.ts", "runtime"],
      ["./cjs-require.cjs", "runtime"],
    ]);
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

  it("matches dynamic card/decision/scenario strings with the live forbidden-id policy patterns", async () => {
    const { cli } = await loadModules();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      forbiddenIds: unknown;
    };
    const tokens = [
      ["B", "4", "R", "1"].join(""),
      ["F", "0", "R"].join(""),
      ["D", "24"].join(""),
      ["S", "36"].join(""),
    ];
    using fixture = createFixture({
      "apps/server/src/clean.ts": 'export const device = "Samsung Galaxy S20";\n',
      "apps/server/src/dirty.ts": tokens
        .map((t, idx) => `export const t${idx} = "${t}";`)
        .join("\n"),
    });
    const policy = fixture.writePolicy({ forbiddenIds: livePolicy.forbiddenIds });
    const report = cli.runStructureCheck({ rootDir: fixture.root, policyPath: policy });
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => f.file)).toEqual(
      tokens.map(() => "apps/server/src/dirty.ts"),
    );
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
