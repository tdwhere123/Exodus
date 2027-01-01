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
  renamedFiles?: Map<string, string> | Record<string, string>;
  env: Record<string, string>;
};
type StructureChecker = {
  runStructureCheck: (options: CheckOptions) => { ok: boolean; findings: Finding[] };
  evaluateRatchetExpansion: (options: {
    basePolicy: Policy;
    candidatePolicy: Policy;
    renamedFiles?: Map<string, string> | Record<string, string>;
  }) => Finding[];
};

const livePolicyPath = NodePath.join(import.meta.dirname, "repository-structure-policy.json");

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

describe("Web architecture boundaries", () => {
  it("rejects legacy imports from web foundations and private imports from outside a domain", async () => {
    const { runStructureCheck } = await loadChecker();
    const live = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      disallowedImports: Array<{ id: string }>;
      retiredPaths: string[];
    };
    const web = "apps/web/src";
    const composer = `${web}/domains/interaction/composer`;
    using fixture = createFixture({
      "pnpm-workspace.yaml": workspaceConfig,
      "apps/web/package.json": '{"name":"@exodus/web"}',
      "apps/web/vite.config.ts": "export default {};",
      "apps/web/tsconfig.json": '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
      [`${web}/domains/conversation/Message.tsx`]: [
        'import "~/components/ui/button";',
        'import "~/components/ChatView";',
        'import "~/composerDraftStore";',
        'import "~/index.css";',
      ].join("\n"),
      [`${web}/ui/dialog.tsx`]: [
        'export type { SpaceStore } from "~/space/spaceStore";',
        'export const load = () => import("~/domains/interaction/composer");',
      ].join("\n"),
      [`${web}/ui/entry.ts`]: 'import "/src/index.css";',
      [`${web}/mobile/screen.tsx`]: 'import "~/components/ChatView";',
      [`${web}/ui/bad.css`]: '@import "../index.css";\n@import "../gallery/safe.css";',
      [`${web}/gallery/bad.css`]: "@import url(/src/index.css?inline);",
      [`${web}/gallery/safe.css`]: "/* @import '../index.css'; */\n@import '../ui/tokens.css';",
      [`${web}/ui/tokens.css`]: "",
      [`${web}/components/BadCaller.tsx`]: [
        'import "~/domains/interaction/composer/mention/botMentionMapper";',
        'import "~/domains/interaction/composer/ExodusComposer";',
      ].join("\n"),
      [`${web}/domains/files/BadCaller.tsx`]: [
        'import "/src/domains/interaction/composer/mention/botMentionMapper";',
        'import "~/domains/interaction/composer/ExodusComposer";',
      ].join("\n"),
      [`${composer}/ExodusComposer.tsx`]: 'import "./mention/botMentionMapper";',
      [`${composer}/mention/botMentionMapper.ts`]: source,
      [`${web}/components/ui/button.tsx`]: source,
      [`${web}/components/ChatView.tsx`]: source,
      [`${web}/composerDraftStore.ts`]: source,
      [`${web}/index.css`]: "",
      [`${web}/space/spaceStore.ts`]: source,
      [`${composer}/index.ts`]: source,
      [`${web}/exodus/reintroduced.ts`]: source,
    });
    const policyPath = fixture.writePolicy({
      disallowedImports: live.disallowedImports.filter(({ id }) =>
        [
          "web-new-architecture-no-legacy",
          "web-ui-pure-boundary",
          "web-domains-no-cross-domain-imports",
        ].includes(id),
      ),
      retiredPaths: live.retiredPaths,
    });
    const report = runStructureCheck({
      rootDir: fixture.rootDir,
      policyPath,
      checkMergeBase: false,
      env: {},
    });
    expect(report.ok).toBe(false);
    const errors = report.findings.filter(({ severity }) => severity === "error");
    const targets = (rule: string, caller: string) =>
      errors
        .filter(({ ruleId, file }) => ruleId === rule && file === `${web}/${caller}`)
        .map(({ details }) => details?.targetPath);

    const legacyBoundary = "web-new-architecture-no-legacy";
    expect(targets(legacyBoundary, "domains/conversation/Message.tsx")).toEqual([
      `${web}/components/ui/button.tsx`,
      `${web}/components/ChatView.tsx`,
      `${web}/composerDraftStore.ts`,
      `${web}/index.css`,
    ]);
    expect(targets(legacyBoundary, "ui/entry.ts")).toEqual([`${web}/index.css`]);
    expect(targets(legacyBoundary, "mobile/screen.tsx")).toEqual([
      `${web}/components/ChatView.tsx`,
    ]);
    expect(targets(legacyBoundary, "ui/bad.css")).toEqual([`${web}/index.css`]);
    expect(targets(legacyBoundary, "gallery/bad.css")).toEqual([`${web}/index.css`]);
    expect(targets("web-ui-pure-boundary", "ui/dialog.tsx")).toEqual([
      `${web}/space/spaceStore.ts`,
      `${composer}/index.ts`,
    ]);
    expect(targets("web-ui-pure-boundary", "ui/bad.css")).toEqual([`${web}/gallery/safe.css`]);
    const domainBoundary = "web-domains-no-cross-domain-imports";
    expect(targets(domainBoundary, "components/BadCaller.tsx")).toEqual([
      `${composer}/mention/botMentionMapper.ts`,
    ]);
    expect(targets(domainBoundary, "domains/files/BadCaller.tsx")).toEqual([
      `${composer}/mention/botMentionMapper.ts`,
    ]);
    expect(targets(domainBoundary, "ui/dialog.tsx")).toEqual([`${composer}/index.ts`]);
    expect(errors.filter(({ rule }) => rule !== "retired-paths")).toHaveLength(14);
    const retired = errors.filter(({ rule }) => rule === "retired-paths").map(({ file }) => file);
    expect(retired.toSorted()).toEqual([`${web}/components`, `${web}/exodus`]);
  });

  it("covers execution recovery, foundation imports and project grant joins outside access", async () => {
    const { runStructureCheck } = await loadChecker();
    const live = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as Record<
      string,
      Array<{ id: string }>
    >;
    const server = "apps/server/src";
    using fixture = createFixture({
      "pnpm-workspace.yaml": workspaceConfig,
      "apps/server/package.json": '{"name":"@exodus/server"}',
      [`${server}/execution/commands/start.ts`]: source,
      [`${server}/execution/recovery/resume.ts`]: 'import "../commands/start.ts";',
      [`${server}/execution/kernel/write.ts`]: 'import "../commands/start.ts";',
      [`${server}/work/attempt/read.ts`]:
        'const query = "SELECT g.* FROM jobs j LEFT JOIN exodus_bot_project_grants g ON g.bot_id = j.bot_id";',
      [`${server}/conversation/scope.ts`]:
        "const query = 'select * from main.\"exodus_bot_project_grants\"';",
      [`${server}/access/grants.ts`]: 'const query = "SELECT * FROM exodus_bot_project_grants";',
    });
    const policyPath = fixture.writePolicy({
      directoryRanks: live.directoryRanks!.filter(({ id }) => id === "execution-lifecycle-dag"),
      disallowedImports: live.disallowedImports!.filter(
        ({ id }) => id === "execution-foundations-no-command-lifecycle",
      ),
      contentGuards: live.contentGuards!.filter(
        ({ id }) => id === "no-direct-project-grant-sql-outside-access",
      ),
    });
    const result = runStructureCheck({
      rootDir: fixture.rootDir,
      policyPath,
      checkMergeBase: false,
      env: {},
    });
    expect(
      result.findings
        .filter(({ severity }) => severity === "error")
        .map(({ file }) => file)
        .toSorted(),
    ).toEqual([
      `${server}/conversation/scope.ts`,
      `${server}/execution/kernel/write.ts`,
      `${server}/execution/recovery/resume.ts`,
      `${server}/work/attempt/read.ts`,
    ]);
  });

  it("uses the base tree to admit only existing direct tests when freezing them", async () => {
    const { runStructureCheck } = await loadChecker();
    const directory = "apps/web/src";
    const rule = {
      id: "frozen-web-root",
      directory,
      freeze: true,
      includeTests: false,
      allowedFiles: ["entry.ts"],
    };
    using fixture = createFixture({
      [`${directory}/entry.ts`]: source,
      [`${directory}/retained.test.ts`]: source,
    });
    const policy = (files: string[]) => ({
      rootFileAllowlists: [{ ...rule, includeTests: true, allowedFiles: files }],
    });
    const policyPath = fixture.writePolicy({ rootFileAllowlists: [rule] });
    fixture.git("init", "-b", "main");
    fixture.git("add", ".");
    fixture.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-m",
      "Base",
    );

    const retained = ["entry.ts", "retained.test.ts"];
    fixture.writePolicy(policy(retained));
    const check = () => runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(check().findings).toEqual([]);

    fixture.write(`${directory}/added.test.ts`, source);
    fixture.writePolicy(policy([...retained, "added.test.ts"]));
    expect(check().findings).toEqual([
      expect.objectContaining({
        rule: "ratchet-expansion",
        details: { label: "rootFileAllowlists.frozen-web-root.allowedFiles" },
      }),
    ]);
  });

  it("allows newly created domain publicEntries while rejecting retroactive or renamed private exposure", async () => {
    const { runStructureCheck } = await loadChecker();
    const domainsRoot = "apps/web/src/domains";
    const existingPublic = `${domainsRoot}/conversation/PublicEntry.ts`;
    const existingPrivate = `${domainsRoot}/conversation/privateHelper.ts`;
    const makePolicy = (publicEntries: string[]) => ({
      disallowedImports: [
        {
          id: "web-domains-public-boundary",
          from: ["apps/web/src/**"],
          forbidCrossSiblingUnder: domainsRoot,
          publicEntries,
        },
      ],
    });
    using fixture = createFixture({
      [existingPublic]: source,
      [existingPrivate]: source,
    });
    const policyPath = fixture.writePolicy(makePolicy([existingPublic]));
    fixture.git("init", "-b", "main");
    fixture.git("add", ".");
    fixture.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-m",
      "Base",
    );

    const check = () => runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });

    const newPublic = `${domainsRoot}/conversation/NewWidget.ts`;
    fixture.write(newPublic, source);
    fixture.writePolicy(makePolicy([existingPublic, newPublic]));
    expect(check().findings).toEqual([]);

    fixture.writePolicy(makePolicy([existingPublic, existingPrivate]));
    expect(check().findings).toEqual([
      expect.objectContaining({
        rule: "ratchet-expansion",
        details: { label: "disallowedImports.web-domains-public-boundary.publicEntries" },
      }),
    ]);

    const renamedPrivate = `${domainsRoot}/conversation/ExposedHelper.ts`;
    fixture.git("mv", existingPrivate, renamedPrivate);
    fixture.writePolicy(makePolicy([existingPublic, renamedPrivate]));
    expect(check().findings).toEqual([
      expect.objectContaining({
        rule: "ratchet-expansion",
        details: { label: "disallowedImports.web-domains-public-boundary.publicEntries" },
      }),
    ]);
  });

  it("rejects raw colors in stylesheets while allowing token definitions and non-color syntax", async () => {
    const { runStructureCheck } = await loadChecker();
    const live = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as Policy;
    const web = "apps/web/src";
    using fixture = createFixture({
      [`${web}/ui/tokens.css`]: ":root { --ex-text: #112233; }",
      [`${web}/gallery/bad.css`]: [
        "/* color: #abcd; */",
        '@import "safe.css" supports(color: hsl(0 0% 0%));',
        "#abc { color: #112233; }",
        ".preview { background: rgb(1, 2, 3); }",
        ".good { color: var(--ex-text); filter: url(#abc); content: 'rgb(1, 2, 3)'; }",
      ].join("\n"),
      [`${web}/gallery/safe.css`]: ".safe { color: var(--ex-text); }",
      [`${web}/domains/conversation/conversation.test.css`]: ".fixture { color: oklch(.3 .1 50); }",
      [`${web}/index.css`]: ":root { color: #112233; }",
    });
    const policyPath = fixture.writePolicy({ cssColorTokenGuard: live.cssColorTokenGuard });
    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      expect.objectContaining({
        rule: "css-color-tokens",
        file: `${web}/domains/conversation/conversation.test.css`,
        line: 1,
      }),
      expect.objectContaining({
        rule: "css-color-tokens",
        file: `${web}/gallery/bad.css`,
        line: 2,
      }),
      expect.objectContaining({
        rule: "css-color-tokens",
        file: `${web}/gallery/bad.css`,
        line: 3,
      }),
      expect.objectContaining({
        rule: "css-color-tokens",
        file: `${web}/gallery/bad.css`,
        line: 4,
      }),
      expect.objectContaining({
        rule: "css-color-tokens",
        file: `${web}/index.css`,
        line: 1,
      }),
    ]);
  });

  it("freezes four direct file inventories and rejects expanding them against the base policy", async () => {
    const { evaluateRatchetExpansion, runStructureCheck } = await loadChecker();
    const live = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      rootFileAllowlists: Array<{
        id: string;
        directory: string;
        freeze?: boolean;
        allowedFiles: string[];
      }>;
    };
    const rules = live.rootFileAllowlists
      .filter(({ freeze }) => freeze)
      .map((rule) => ({
        ...rule,
        allowedFiles: ["retained.ts", "retained.test.ts", "removed.ts"],
      }));
    expect(rules.map(({ directory }) => directory)).toEqual([
      "apps/web/src",
      "apps/web/src/components",
      "apps/web/src/components/chat",
      "apps/web/src/components/ui",
    ]);
    using fixture = createFixture(
      Object.fromEntries(
        rules.flatMap(({ directory }) => [
          [`${directory}/retained.ts`, source],
          [`${directory}/retained.test.ts`, source],
          [`${directory}/new.css`, ""],
          [`${directory}/new.test.ts`, source],
          [`${directory}/new.browser.test.tsx`, source],
          [`${directory}/new.fixture.json`, "{}"],
          [`${directory}/nested/new.ts`, source],
        ]),
      ),
    );
    const basePolicy = { ratchetOwners: {}, rootFileAllowlists: rules };
    const policyPath = fixture.writePolicy(basePolicy);
    const report = runStructureCheck({
      rootDir: fixture.rootDir,
      policyPath,
      checkMergeBase: false,
      env: {},
    });
    expect(report.ok).toBe(false);
    const expectedFindings = rules.flatMap(({ directory }) => [
      ["root-file-allowlist", "error", `${directory}/new.css`],
      ["root-file-allowlist", "error", `${directory}/new.test.ts`],
      ["root-file-allowlist", "error", `${directory}/new.browser.test.tsx`],
      ["root-file-allowlist", "error", `${directory}/new.fixture.json`],
      ["root-file-allowlist", "stale-ratchet", `${directory}/removed.ts`],
    ]);
    expect(
      report.findings.map(({ rule, severity, file }) => [rule, severity, file]).sort(),
    ).toEqual(expectedFindings.sort());

    const compare = (rootFileAllowlists: typeof rules) =>
      evaluateRatchetExpansion({
        basePolicy,
        candidatePolicy: { ...basePolicy, rootFileAllowlists },
      });
    expect(compare(rules.map((rule) => ({ ...rule, allowedFiles: ["retained.ts"] })))).toEqual([]);
    expect(
      compare(rules.map((rule) => ({ ...rule, allowedFiles: ["retained.ts", "new.css"] }))),
    ).toHaveLength(4);
    expect(compare(rules.map((rule) => ({ ...rule, freeze: false })))).toHaveLength(4);
    expect(compare(rules.map((rule) => ({ ...rule, includeTests: false })))).toHaveLength(4);
    expect(compare([])).toHaveLength(4);

    const ui = "apps/web/src/components/ui";
    NodeFS.rmSync(NodePath.join(fixture.rootDir, ui), { recursive: true });
    expect(
      runStructureCheck({ rootDir: fixture.rootDir, policyPath, checkMergeBase: false, env: {} })
        .findings,
    ).toContainEqual(
      expect.objectContaining({ severity: "stale-ratchet", file: `${ui}/retained.ts` }),
    );
  });
});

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

  it("rejects merge-base weakening in forbiddenIds, retiredPaths, bannedDirectories, and siblingBudgets", async () => {
    const { runStructureCheck } = await loadChecker();
    const baseForbiddenRule = {
      id: "legacy-tokens",
      codeOnly: false,
      pattern: "\\b(?:TOKEN_ALPHA|TOKEN_BETA)_[0-4]\\b",
      flags: "gi",
      paths: ["apps/**", "packages/**"],
      excludePaths: ["apps/server/src/allowed.ts"],
      ignoreLinePatterns: ["allowed-pattern"],
    };
    const baseGlobalRule = {
      id: "global-token",
      pattern: "\\bGLOBAL_KEY\\b",
    };
    const baseFull = {
      ...base,
      forbiddenIds: {
        codeIdExtensions: [".md", ".json"],
        binaryExtensions: [".png"],
        excludePaths: ["LICENSE"],
        maskFileLinePatterns: { "docs/a.md": ["mask-a"] },
        ignoreMarkdownSections: { "docs/b.md": ["## History"] },
        ignoreMarkdownSectionLinePatterns: {
          "docs/c.md": { headings: ["## Log"], patterns: ["^entry-a$"] },
        },
        ignoreFileLinePatterns: { "docs/d.md": ["^line-a$"] },
        rules: [baseForbiddenRule, baseGlobalRule],
      },
      retiredPaths: ["apps/marketing", "packages/retired-pkg"],
      bannedDirectories: {
        roots: ["apps", "packages"],
        bannedExactNames: ["utils", "helpers"],
        bannedNamePatterns: ["^wave\\d+$", "^rollout-.*$"],
        excludeDirectories: ["apps/legacy/utils"],
        allowedDirectories: [],
      },
      siblingBudgets: {
        roots: ["apps/*/src", "packages/*/src"],
        excludePaths: ["**/*.gen.ts"],
        excludeDirectories: ["apps/web/src/legacy"],
        softWarningSiblings: 10,
        hardMaxSiblings: 12,
        staleDropThreshold: 3,
        maxSiblings: {},
      },
    };
    const replaceForbidden = (patch: Record<string, unknown>) => ({
      forbiddenIds: { ...baseFull.forbiddenIds, ...patch },
    });
    const replaceRule = (id: string, patch: Record<string, unknown>) =>
      replaceForbidden({
        rules: baseFull.forbiddenIds.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      });

    const cases: ReadonlyArray<{ label: string; changes: Policy }> = [
      { label: "forbiddenIds", changes: { forbiddenIds: undefined } },
      {
        label: "forbiddenIds.codeIdExtensions",
        changes: replaceForbidden({ codeIdExtensions: [".md"] }),
      },
      {
        label: "forbiddenIds.binaryExtensions",
        changes: replaceForbidden({ binaryExtensions: [".png", ".txt"] }),
      },
      {
        label: "forbiddenIds.excludePaths",
        changes: replaceForbidden({ excludePaths: ["LICENSE", "apps/**"] }),
      },
      {
        label: "forbiddenIds.maskFileLinePatterns",
        changes: replaceForbidden({
          maskFileLinePatterns: { "docs/a.md": ["mask-a", "mask-b"] },
        }),
      },
      {
        label: "forbiddenIds.ignoreMarkdownSections",
        changes: replaceForbidden({
          ignoreMarkdownSections: { "docs/b.md": ["## History", "## Current"] },
        }),
      },
      {
        label: "forbiddenIds.ignoreMarkdownSectionLinePatterns",
        changes: replaceForbidden({
          ignoreMarkdownSectionLinePatterns: {
            "docs/c.md": { headings: ["## Log"], patterns: undefined },
          },
        }),
      },
      {
        label: "forbiddenIds.ignoreFileLinePatterns",
        changes: replaceForbidden({
          ignoreFileLinePatterns: { "docs/d.md": ["^line-a$", "^line-b$"] },
        }),
      },
      {
        label: "forbiddenIds.rules.global-token",
        changes: replaceForbidden({ rules: [baseForbiddenRule] }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.pattern",
        changes: replaceRule("legacy-tokens", { pattern: "\\b(?:TOKEN_ALPHA)_[0-4]\\b" }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.pattern",
        changes: replaceRule("legacy-tokens", {
          pattern: "\\b(?:TOKEN_ALPHA|TOKEN_BETA)_[0-3]\\b",
        }),
      },
      {
        label: "forbiddenIds.rules.global-token.pattern",
        changes: replaceRule("global-token", { pattern: "^\\bGLOBAL_KEY\\b$" }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.flags",
        changes: replaceRule("legacy-tokens", { flags: "g" }),
      },
      {
        label: "forbiddenIds.rules.global-token.flags",
        changes: replaceRule("global-token", { flags: "" }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.codeOnly",
        changes: replaceRule("legacy-tokens", { codeOnly: true }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.includeTests",
        changes: replaceRule("legacy-tokens", { includeTests: false }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.paths",
        changes: replaceRule("legacy-tokens", { paths: ["apps/**"] }),
      },
      {
        label: "forbiddenIds.rules.global-token.paths",
        changes: replaceRule("global-token", { paths: ["apps/**"] }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.excludePaths",
        changes: replaceRule("legacy-tokens", {
          excludePaths: ["apps/server/src/allowed.ts", "apps/server/src/other.ts"],
        }),
      },
      {
        label: "forbiddenIds.rules.legacy-tokens.ignoreLinePatterns",
        changes: replaceRule("legacy-tokens", {
          ignoreLinePatterns: ["allowed-pattern", "extra-ignore"],
        }),
      },
      { label: "retiredPaths", changes: { retiredPaths: undefined } },
      { label: "retiredPaths", changes: { retiredPaths: ["apps/marketing"] } },
      {
        label: "retiredPaths",
        changes: {
          retiredPaths: {
            paths: ["apps/marketing", "packages/retired-pkg"],
            excludePaths: ["apps/marketing"],
          },
        },
      },
      { label: "bannedDirectories", changes: { bannedDirectories: undefined } },
      {
        label: "bannedDirectories.roots",
        changes: { bannedDirectories: { ...baseFull.bannedDirectories, roots: ["apps"] } },
      },
      {
        label: "bannedDirectories.bannedExactNames",
        changes: {
          bannedDirectories: { ...baseFull.bannedDirectories, bannedExactNames: ["utils"] },
        },
      },
      {
        label: "bannedDirectories.bannedNamePatterns",
        changes: {
          bannedDirectories: {
            ...baseFull.bannedDirectories,
            bannedNamePatterns: ["^wave99$", "^rollout-.*$"],
          },
        },
      },
      {
        label: "bannedDirectories.excludeDirectories",
        changes: {
          bannedDirectories: {
            ...baseFull.bannedDirectories,
            excludeDirectories: ["apps/legacy/utils", "apps/new/utils"],
          },
        },
      },
      { label: "siblingBudgets", changes: { siblingBudgets: undefined } },
      {
        label: "siblingBudgets.roots",
        changes: { siblingBudgets: { ...baseFull.siblingBudgets, roots: ["apps/*/src"] } },
      },
      {
        label: "siblingBudgets.excludePaths",
        changes: {
          siblingBudgets: {
            ...baseFull.siblingBudgets,
            excludePaths: ["**/*.gen.ts", "**/*.custom.ts"],
          },
        },
      },
      {
        label: "siblingBudgets.excludeDirectories",
        changes: {
          siblingBudgets: {
            ...baseFull.siblingBudgets,
            excludeDirectories: ["apps/web/src/legacy", "apps/web/src/extra"],
          },
        },
      },
      {
        label: "siblingBudgets.hardMaxSiblings",
        changes: { siblingBudgets: { ...baseFull.siblingBudgets, hardMaxSiblings: 13 } },
      },
      {
        label: "siblingBudgets.softWarningSiblings",
        changes: { siblingBudgets: { ...baseFull.siblingBudgets, softWarningSiblings: 11 } },
      },
      {
        label: "siblingBudgets.staleDropThreshold",
        changes: { siblingBudgets: { ...baseFull.siblingBudgets, staleDropThreshold: 4 } },
      },
    ];

    for (const { label, changes } of cases) {
      using fixture = createFixture({});
      const basePolicyPath = fixture.writePolicy(baseFull, "baseline.json");
      const policyPath = fixture.writePolicy({ ...baseFull, ...changes });
      const report = runStructureCheck({
        rootDir: fixture.rootDir,
        policyPath,
        basePolicyPath,
        env: {},
      });
      expect(report.ok, label).toBe(false);
      if (
        "retiredPaths" in changes &&
        changes.retiredPaths !== undefined &&
        !Array.isArray(changes.retiredPaths)
      ) {
        expect(report.findings, label).toEqual([
          expect.objectContaining({ rule: "retired-paths", severity: "error", file: "." }),
          expect.objectContaining({ rule: "ratchet-expansion", details: { label } }),
        ]);
      } else {
        expect(report.findings, label).toEqual([
          expect.objectContaining({ rule: "ratchet-expansion", details: { label } }),
        ]);
      }
    }

    using extendedFixture = createFixture({});
    const basePolicyPath = extendedFixture.writePolicy(baseFull, "baseline.json");
    const strongerPolicyPath = extendedFixture.writePolicy({
      ...baseFull,
      forbiddenIds: {
        ...baseFull.forbiddenIds,
        rules: [
          {
            ...baseForbiddenRule,
            pattern: "\\b(?:TOKEN_ALPHA|TOKEN_BETA|TOKEN_GAMMA)_[0-9]\\b",
          },
          baseGlobalRule,
        ],
      },
      retiredPaths: [...baseFull.retiredPaths, "apps/extra-retired"],
      bannedDirectories: {
        ...baseFull.bannedDirectories,
        roots: [...baseFull.bannedDirectories.roots, "scripts"],
        bannedExactNames: ["UTILS", "HELPERS", "temp"],
        bannedNamePatterns: ["^wave\\d+$", "^rollout-.*$", "^phase-.*$"],
      },
      siblingBudgets: {
        ...baseFull.siblingBudgets,
        roots: [...baseFull.siblingBudgets.roots, "packages/connectors/*/src"],
        softWarningSiblings: 9,
        hardMaxSiblings: 11,
        staleDropThreshold: 2,
      },
    });
    expect(
      runStructureCheck({
        rootDir: extendedFixture.rootDir,
        policyPath: strongerPolicyPath,
        basePolicyPath,
        env: {},
      }).findings,
    ).toEqual([]);
  });

  it("enforces provable inclusion and fail-closed checks on finite and unbounded regex ratchets", async () => {
    const { runStructureCheck } = await loadChecker();
    const policyWith = (rules: Array<Record<string, unknown>>, bannedNamePatterns: string[]) => ({
      ...base,
      forbiddenIds: { rules },
      bannedDirectories: {
        roots: ["apps", "packages"],
        bannedExactNames: [],
        bannedNamePatterns,
        allowedDirectories: [],
      },
    });

    const baseRules = [
      { id: "decision-id", codeOnly: true, pattern: "\\bD(?:0[1-9]|1\\d|2[0-8])\\b" },
      { id: "backend-card-id", codeOnly: true, pattern: "\\bB(?:0|1[0-4]|[1-9])\\b" },
    ];
    const baseBanned = ["^wave\\d+$", "^rollout-.*$"];
    const basePolicy = policyWith(baseRules, baseBanned);

    const rejectedCases: ReadonlyArray<{ label: string; policy: Policy }> = [
      {
        label: "forbiddenIds.rules.decision-id.pattern",
        policy: policyWith(
          [
            { id: "decision-id", codeOnly: true, pattern: "\\bD(?:0[1-9]|1[013-9]|2\\d)\\b" },
            baseRules[1]!,
          ],
          baseBanned,
        ),
      },
      {
        label: "forbiddenIds.rules.backend-card-id.pattern",
        policy: policyWith(
          [
            baseRules[0]!,
            { id: "backend-card-id", codeOnly: true, pattern: "\\bB(?:0|1[0-3]|[1-9])\\b" },
          ],
          baseBanned,
        ),
      },
      {
        label: "bannedDirectories.bannedNamePatterns",
        policy: policyWith(baseRules, ["^wave[059]+$", "^rollout-.*$"]),
      },
      {
        label: "bannedDirectories.bannedNamePatterns",
        policy: policyWith(baseRules, ["^wave\\d{1,5}$", "^rollout-.*$"]),
      },
    ];

    for (const { label, policy } of rejectedCases) {
      using fixture = createFixture({});
      const basePolicyPath = fixture.writePolicy(basePolicy, "baseline.json");
      const policyPath = fixture.writePolicy(policy);
      const report = runStructureCheck({
        rootDir: fixture.rootDir,
        policyPath,
        basePolicyPath,
        env: {},
      });
      expect(report.ok, label).toBe(false);
      expect(report.findings, label).toEqual([
        expect.objectContaining({ rule: "ratchet-expansion", details: { label } }),
      ]);
    }

    using extendedFixture = createFixture({});
    const basePolicyPath = extendedFixture.writePolicy(basePolicy, "baseline.json");
    const acceptedPolicyPath = extendedFixture.writePolicy(
      policyWith(
        [
          { id: "decision-id", codeOnly: true, pattern: "\\bD(?:0[1-9]|[12]\\d)\\b" },
          { id: "backend-card-id", codeOnly: true, pattern: "\\bB(?:0|1[0-9]|[1-9])\\b" },
        ],
        ["^(?:wave\\d+|phase-.*)$", "^rollout-.*$|^temp-.*$"],
      ),
    );
    expect(
      runStructureCheck({
        rootDir: extendedFixture.rootDir,
        policyPath: acceptedPolicyPath,
        basePolicyPath,
        env: {},
      }).findings,
    ).toEqual([]);
  });
});

describe("Connector, shared legacy, and live naming coverage", () => {
  it("enforces sizeBudgets, siblingBudgets, privateBarrels, testkitIsolation, and no-do-it on packages/connectors/*/src and legacy isolation on packages/shared/src", async () => {
    const { runStructureCheck } = await loadChecker();
    const livePolicy = JSON.parse(NodeFS.readFileSync(livePolicyPath, "utf8")) as {
      testkitIsolation: Record<string, unknown>;
      disallowedImports: Array<{ id: string } & Record<string, unknown>>;
      sizeBudgets: Record<string, unknown>;
      siblingBudgets: Record<string, unknown>;
      privateBarrels: Record<string, unknown>;
      forbiddenIds: Record<string, unknown>;
    };
    const noDoIt = livePolicy.disallowedImports.find(
      (rule) => rule.id === "no-do-it-or-generated-imports",
    )!;
    const noLegacy = livePolicy.disallowedImports.find(
      (rule) => rule.id === "no-target-imports-legacy",
    )!;
    expect(noDoIt).toBeDefined();
    expect(noLegacy).toBeDefined();

    const tooManyLines =
      Array.from({ length: 801 }, (_, idx) => `export const n${idx} = ${idx};`).join("\n") + "\n";
    const cardIds = ["15", "16", "17", "18", "19"].map((n) => ["B", n].join(""));
    const decisionId = ["D", "2", "9"].join("");
    const invCardId = ["B", "1", "7"].join("");
    const legacyPkg = ["@", "t3tools", "/shared"].join("");
    const siblingFiles = Object.fromEntries(
      Array.from({ length: 13 }, (_, idx) => [
        `packages/connectors/webhook/src/m${idx}.ts`,
        `export const m${idx} = ${idx};\n`,
      ]),
    );

    using fixture = createFixture({
      ...siblingFiles,
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - packages/connectors/*\n",
      "packages/contracts/package.json": JSON.stringify({
        name: "@exodus/contracts",
        exports: { "./legacy-ade": "./src/legacy-ade/model.ts" },
      }),
      "packages/contracts/src/legacy-ade/model.ts": "export const model = 1;\n",
      "packages/connectors/webhook/package.json": JSON.stringify({
        name: "@exodus/connector-webhook",
        exports: { "./m0": "./src/m0.ts" },
      }),
      "packages/connectors/webhook/src/m0.ts": 'import { x } from "./m1.ts"; export { x };\n',
      "packages/connectors/webhook/src/huge.ts": tooManyLines,
      "packages/connectors/webhook/src/index.ts": 'export * from "./m0.ts";\n',
      "packages/connectors/webhook/src/testkit.ts": "export const helper = 1;\n",
      "packages/connectors/webhook/src/usesTestkit.ts":
        'import { helper } from "./testkit.ts"; export const u = helper;\n',
      "packages/connectors/webhook/src/usesDoIt.ts":
        'import { spec } from "../../../../.do-it/specs/product.md"; export const d = spec;\n',
      "packages/connectors/webhook/src/badTokens.ts": [
        ...cardIds.map((tok, i) => `export const c${i} = "${tok}";`),
        `export const d = "${decisionId}";`,
      ].join("\n"),
      "packages/shared/src/leakLegacy.ts": 'import "@exodus/contracts/legacy-ade";\n',
      "packages/shared/src/leakRelative.ts": 'import "../../contracts/src/legacy-ade/model.ts";\n',
      "apps/server/src/legacy-ade/INVENTORY.md": `# Inventory\n\nTarget removal: ${invCardId}.\n`,
      "packages/client-runtime/src/legacy-ade/INVENTORY.md": `# Inventory\n\nGate: ${invCardId}.\nimport "${legacyPkg}";\n`,
    });

    const policyPath = fixture.writePolicy({
      testkitIsolation: { ...livePolicy.testkitIsolation, allowedImports: [] },
      disallowedImports: [
        { ...noDoIt, allowedEdges: [] },
        { ...noLegacy, allowedEdges: [] },
      ],
      sizeBudgets: { ...livePolicy.sizeBudgets, maxLines: {} },
      siblingBudgets: { ...livePolicy.siblingBudgets, maxSiblings: {} },
      privateBarrels: { ...livePolicy.privateBarrels, allowedBarrels: [] },
      forbiddenIds: livePolicy.forbiddenIds,
    });

    const report = runStructureCheck({ rootDir: fixture.rootDir, policyPath, env: {} });
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "size-budgets",
          severity: "error",
          file: "packages/connectors/webhook/src/huge.ts",
        }),
        expect.objectContaining({
          rule: "sibling-budgets",
          severity: "error",
          file: "packages/connectors/webhook/src",
        }),
        expect.objectContaining({
          rule: "private-barrels",
          severity: "error",
          file: "packages/connectors/webhook/src/index.ts",
        }),
        expect.objectContaining({
          rule: "testkit-isolation",
          severity: "error",
          file: "packages/connectors/webhook/src/usesTestkit.ts",
        }),
        expect.objectContaining({
          rule: "disallowed-imports",
          ruleId: "no-do-it-or-generated-imports",
          severity: "error",
          file: "packages/connectors/webhook/src/usesDoIt.ts",
        }),
        expect.objectContaining({
          rule: "disallowed-imports",
          ruleId: "no-target-imports-legacy",
          severity: "error",
          file: "packages/shared/src/leakLegacy.ts",
        }),
        expect.objectContaining({
          rule: "disallowed-imports",
          ruleId: "no-target-imports-legacy",
          severity: "error",
          file: "packages/shared/src/leakRelative.ts",
        }),
        expect.objectContaining({
          rule: "forbidden-ids",
          ruleId: "backend-card-id",
          severity: "error",
          file: "packages/connectors/webhook/src/badTokens.ts",
        }),
        expect.objectContaining({
          rule: "forbidden-ids",
          ruleId: "decision-id",
          severity: "error",
          file: "packages/connectors/webhook/src/badTokens.ts",
        }),
        expect.objectContaining({
          rule: "forbidden-ids",
          ruleId: "legacy-t3tools-scope",
          severity: "error",
          file: "packages/client-runtime/src/legacy-ade/INVENTORY.md",
        }),
      ]),
    );
    expect(
      report.findings.filter(
        (f) =>
          f.file === "packages/connectors/webhook/src/badTokens.ts" &&
          f.ruleId === "backend-card-id",
      ),
    ).toHaveLength(cardIds.length);
    expect(report.findings.some((f) => f.file === "apps/server/src/legacy-ade/INVENTORY.md")).toBe(
      false,
    );
    expect(
      report.findings.some(
        (f) =>
          f.file === "packages/client-runtime/src/legacy-ade/INVENTORY.md" &&
          f.ruleId === "backend-card-id",
      ),
    ).toBe(false);
  });
});

describe("Grouped package family ratchets", () => {
  it("preserves guard coverage across relocated flat packages and rejects narrowed replacements", async () => {
    const { evaluateRatchetExpansion } = await loadChecker();
    const basePolicy: Policy = {
      cycles: [
        {
          id: "provider-pi",
          roots: ["packages/provider-pi/src", "packages/provider-pi/src/**"],
        },
        {
          id: "backend-combined",
          roots: [
            "apps/server/src",
            "packages/provider-core/src",
            "packages/provider-pi/src",
            "packages/source-control-core/src",
            "packages/source-control-github/src",
          ],
        },
      ],
      testkitIsolation: {
        productionRoots: ["apps/*/src", "packages/*/src", "packages/provider-*/src"],
        testkitMatchers: ["packages/provider-testing/**", "packages/source-control-testing/**"],
      },
      packageManifestRules: [
        {
          id: "pi-isolation",
          packages: ["packages/provider-pi", "packages/source-control-*"],
          forbiddenDependencies: ["@exodus/legacy"],
        },
      ],
      disallowedImports: [
        {
          id: "pluggable-no-provider-imports",
          from: ["packages/{source-control-*,secret-provider-*,issue-tracker-*}/src/**"],
          forbidTargetPaths: ["packages/provider-*/**"],
          excludeFrom: ["packages/source-control-testing/**"],
        },
        {
          id: "no-direct-concrete-driver-imports",
          from: ["apps/server/src/**"],
          forbidTargetPaths: [
            "packages/{source-control-github,source-control-gitlab,source-control-bitbucket,source-control-forgejo,source-control-azure-devops,issue-tracker-linear,secret-provider-onepassword,provider-pi}/**",
          ],
          excludeFrom: ["apps/server/src/composition/**", "packages/provider-pi/src/**"],
        },
      ],
      functionBudgets: {
        roots: ["apps/server/src", "packages/provider-core/src/server"],
        excludePaths: ["packages/source-control-github/src/generated/**"],
        hardMaxLines: 120,
      },
      retiredPaths: ["packages/source-control-cursor-origin"],
      forbiddenIds: {
        rules: [
          {
            id: "legacy-t3-code-mcp-server-name",
            pattern: "t3-code",
            paths: ["apps/*/src/**", "packages/provider-pi/**"],
          },
        ],
      },
    };

    const groupedCandidate = (): Policy => ({
      cycles: [
        {
          id: "provider-pi",
          roots: ["packages/providers/pi/src", "packages/providers/pi/src/**"],
        },
        {
          id: "backend-combined",
          roots: [
            "apps/server/src",
            "packages/providers/core/src",
            "packages/providers/pi/src",
            "packages/source-control/core/src",
            "packages/source-control/github/src",
          ],
        },
      ],
      testkitIsolation: {
        productionRoots: ["apps/*/src", "packages/*/src", "packages/providers/*/src"],
        testkitMatchers: ["packages/providers/testing/**", "packages/source-control/testing/**"],
      },
      packageManifestRules: [
        {
          id: "pi-isolation",
          packages: ["packages/providers/pi", "packages/source-control/*"],
          forbiddenDependencies: ["@exodus/legacy"],
        },
      ],
      disallowedImports: [
        {
          id: "pluggable-no-provider-imports",
          from: ["packages/{source-control,secret-providers,issue-trackers}/*/src/**"],
          forbidTargetPaths: ["packages/providers/*/**"],
          excludeFrom: ["packages/source-control/testing/**"],
        },
        {
          id: "no-direct-concrete-driver-imports",
          from: ["apps/server/src/**"],
          forbidTargetPaths: [
            "packages/source-control/{github,gitlab,bitbucket,forgejo,azure-devops}/**",
            "packages/issue-trackers/linear/**",
            "packages/secret-providers/onepassword/**",
            "packages/providers/pi/**",
          ],
          excludeFrom: ["apps/server/src/composition/**", "packages/providers/pi/src/**"],
        },
      ],
      functionBudgets: {
        roots: ["apps/server/src", "packages/providers/core/src/server"],
        excludePaths: ["packages/source-control/github/src/generated/**"],
        hardMaxLines: 120,
      },
      retiredPaths: ["packages/source-control-cursor-origin"],
      forbiddenIds: {
        rules: [
          {
            id: "legacy-t3-code-mcp-server-name",
            pattern: "t3-code",
            paths: ["apps/*/src/**", "packages/providers/pi/**"],
          },
        ],
      },
    });

    expect(evaluateRatchetExpansion({ basePolicy, candidatePolicy: groupedCandidate() })).toEqual(
      [],
    );

    const weakeningCases: Array<{
      label: string;
      expectedDetailsLabel: string;
      mutate: (candidate: Policy) => void;
    }> = [
      {
        label: "dropping bitbucket from forbidTargetPaths",
        expectedDetailsLabel:
          "disallowedImports.no-direct-concrete-driver-imports.forbidTargetPaths",
        mutate: (candidate) => {
          const [, rule] = candidate.disallowedImports as [
            Record<string, unknown>,
            Record<string, unknown>,
          ];
          rule.forbidTargetPaths = [
            "packages/source-control/{github,gitlab,forgejo,azure-devops}/**",
            "packages/issue-trackers/linear/**",
            "packages/secret-providers/onepassword/**",
            "packages/providers/pi/**",
          ];
        },
      },
      {
        label: "dropping providers/pi from forbidTargetPaths",
        expectedDetailsLabel:
          "disallowedImports.no-direct-concrete-driver-imports.forbidTargetPaths",
        mutate: (candidate) => {
          const [, rule] = candidate.disallowedImports as [
            Record<string, unknown>,
            Record<string, unknown>,
          ];
          rule.forbidTargetPaths = [
            "packages/source-control/{github,gitlab,bitbucket,forgejo,azure-devops}/**",
            "packages/issue-trackers/linear/**",
            "packages/secret-providers/onepassword/**",
          ];
        },
      },
      {
        label: "dropping source-control/*/src/** from pluggable-no-provider-imports.from",
        expectedDetailsLabel: "disallowedImports.pluggable-no-provider-imports.from",
        mutate: (candidate) => {
          const [rule] = candidate.disallowedImports as [Record<string, unknown>];
          rule.from = ["packages/{secret-providers,issue-trackers}/*/src/**"];
        },
      },
      {
        label: "adding extra excludeFrom in no-direct-concrete-driver-imports",
        expectedDetailsLabel: "disallowedImports.no-direct-concrete-driver-imports.excludeFrom",
        mutate: (candidate) => {
          const [, rule] = candidate.disallowedImports as [
            Record<string, unknown>,
            Record<string, unknown>,
          ];
          rule.excludeFrom = [...(rule.excludeFrom as string[]), "apps/server/src/extra/**"];
        },
      },
      {
        label: "dropping providers/core/src from cycles.backend-combined.roots",
        expectedDetailsLabel: "cycles.backend-combined.roots",
        mutate: (candidate) => {
          const [, backendCycle] = candidate.cycles as [
            Record<string, unknown>,
            Record<string, unknown>,
          ];
          backendCycle.roots = [
            "apps/server/src",
            "packages/providers/pi/src",
            "packages/source-control/core/src",
            "packages/source-control/github/src",
          ];
        },
      },
      {
        label: "dropping providers/testing/** from testkitMatchers",
        expectedDetailsLabel: "testkitIsolation.testkitMatchers",
        mutate: (candidate) => {
          const testkit = candidate.testkitIsolation as Record<string, unknown>;
          testkit.testkitMatchers = ["packages/source-control/testing/**"];
        },
      },
      {
        label: "keeping stale flat source-control-* in packageManifestRules",
        expectedDetailsLabel: "packageManifestRules.pi-isolation.packages",
        mutate: (candidate) => {
          const [rule] = candidate.packageManifestRules as [Record<string, unknown>];
          rule.packages = ["packages/providers/pi", "packages/source-control-*"];
        },
      },
      {
        label: "dropping providers/core/src/server from functionBudgets.roots",
        expectedDetailsLabel: "functionBudgets.roots",
        mutate: (candidate) => {
          const budgets = candidate.functionBudgets as Record<string, unknown>;
          budgets.roots = ["apps/server/src"];
        },
      },
      {
        label: "dropping providers/pi/** from legacy-t3-code-mcp-server-name.paths",
        expectedDetailsLabel: "forbiddenIds.rules.legacy-t3-code-mcp-server-name.paths",
        mutate: (candidate) => {
          const forbidden = candidate.forbiddenIds as { rules: [Record<string, unknown>] };
          forbidden.rules[0].paths = ["apps/*/src/**"];
        },
      },
      {
        label: "dropping or rewriting retiredPaths",
        expectedDetailsLabel: "retiredPaths",
        mutate: (candidate) => {
          candidate.retiredPaths = ["packages/source-control/cursor-origin"];
        },
      },
    ];

    for (const testCase of weakeningCases) {
      const mutated = groupedCandidate();
      testCase.mutate(mutated);
      const findings = evaluateRatchetExpansion({ basePolicy, candidatePolicy: mutated });
      expect(
        findings.some((finding) => finding.details?.label === testCase.expectedDetailsLabel),
        testCase.label,
      ).toBe(true);
    }
  });

  it("carries siblingBudgets.maxSiblings across full directory moves and rejects partial or inflated moves", async () => {
    const { runStructureCheck, evaluateRatchetExpansion } = await loadChecker();
    const basePolicy: Policy = {
      scan: {
        extensions: [".ts"],
        ignoreDirectories: ["node_modules", ".git"],
        ignoreRelativePaths: [],
      },
      siblingBudgets: {
        roots: ["packages/*/src", "packages/widgets/*/src"],
        hardMaxSiblings: 1,
        softWarningSiblings: 1,
        staleDropThreshold: 3,
        maxSiblings: {
          "packages/sample-widget/src/server": 2,
        },
      },
      ratchetOwners: {
        widgets: {
          scopes: ["packages/sample-widget/**"],
          ownerCard: "widget-owner",
          retirementGate: "widget-retirement",
        },
      },
    };

    const movedCandidate: Policy = {
      ...basePolicy,
      siblingBudgets: {
        ...(basePolicy.siblingBudgets as Record<string, unknown>),
        maxSiblings: {
          "packages/widgets/sample/src/server": 2,
        },
      },
      ratchetOwners: {
        widgets: {
          scopes: ["packages/widgets/sample/**"],
          ownerCard: "widget-owner",
          retirementGate: "widget-retirement",
        },
      },
    };

    const fullMoveRenames = {
      "packages/sample-widget/src/server/alpha.ts": "packages/widgets/sample/src/server/alpha.ts",
      "packages/sample-widget/src/server/beta.ts": "packages/widgets/sample/src/server/beta.ts",
    };

    {
      using fixture = createFixture({
        "packages/widgets/sample/src/server/alpha.ts": "export const alpha = 1;\n",
        "packages/widgets/sample/src/server/beta.ts": "export const beta = 2;\n",
      });
      const basePolicyPath = fixture.writePolicy(basePolicy, "baseline.json");
      const policyPath = fixture.writePolicy(movedCandidate);
      const report = runStructureCheck({
        rootDir: fixture.rootDir,
        policyPath,
        basePolicyPath,
        renamedFiles: fullMoveRenames,
        env: {},
      });
      expect(report.findings).toEqual([]);
      expect(report.ok).toBe(true);

      const inflatedPolicy: Policy = {
        ...movedCandidate,
        siblingBudgets: {
          ...(movedCandidate.siblingBudgets as Record<string, unknown>),
          maxSiblings: {
            "packages/widgets/sample/src/server": 3,
          },
        },
      };
      const inflatedPath = fixture.writePolicy(inflatedPolicy, "inflated.json");
      const inflatedReport = runStructureCheck({
        rootDir: fixture.rootDir,
        policyPath: inflatedPath,
        basePolicyPath,
        renamedFiles: fullMoveRenames,
        env: {},
      });
      expect(
        inflatedReport.findings.some(
          (finding) =>
            finding.rule === "ratchet-expansion" &&
            finding.details?.label === "siblingBudgets.maxSiblings" &&
            finding.details?.baseCeiling === 2 &&
            finding.details?.ceiling === 3,
        ),
      ).toBe(true);
    }

    {
      using preExistingFixture = createFixture({
        "packages/widgets/sample/src/server/alpha.ts": "export const alpha = 1;\n",
        "packages/widgets/sample/src/server/beta.ts": "export const beta = 2;\n",
        "packages/widgets/sample/src/server/existing.ts": "export const existing = 3;\n",
      });
      const basePolicyPath = preExistingFixture.writePolicy(basePolicy, "baseline.json");
      const preExistingPolicy: Policy = {
        ...movedCandidate,
        siblingBudgets: {
          ...(movedCandidate.siblingBudgets as Record<string, unknown>),
          maxSiblings: {
            "packages/widgets/sample/src/server": 3,
          },
        },
      };
      const policyPath = preExistingFixture.writePolicy(preExistingPolicy);
      const preExistingReport = runStructureCheck({
        rootDir: preExistingFixture.rootDir,
        policyPath,
        basePolicyPath,
        renamedFiles: fullMoveRenames,
        env: {},
      });
      expect(
        preExistingReport.findings.some(
          (finding) =>
            finding.rule === "ratchet-expansion" &&
            finding.details?.label === "siblingBudgets.maxSiblings" &&
            finding.details?.key === "packages/widgets/sample/src/server",
        ),
      ).toBe(true);
    }

    {
      using splitFixture = createFixture({
        "packages/widgets/sample/src/server/alpha.ts": "export const alpha = 1;\n",
        "packages/widgets/other/src/server/beta.ts": "export const beta = 2;\n",
      });
      const basePolicyPath = splitFixture.writePolicy(basePolicy, "baseline.json");
      const splitPolicy: Policy = {
        ...movedCandidate,
        siblingBudgets: {
          ...(movedCandidate.siblingBudgets as Record<string, unknown>),
          maxSiblings: {
            "packages/widgets/sample/src/server": 1,
          },
        },
      };
      const policyPath = splitFixture.writePolicy(splitPolicy);
      const splitReport = runStructureCheck({
        rootDir: splitFixture.rootDir,
        policyPath,
        basePolicyPath,
        renamedFiles: {
          "packages/sample-widget/src/server/alpha.ts":
            "packages/widgets/sample/src/server/alpha.ts",
          "packages/sample-widget/src/server/beta.ts": "packages/widgets/other/src/server/beta.ts",
        },
        env: {},
      });
      expect(
        splitReport.findings.some(
          (finding) =>
            finding.rule === "ratchet-expansion" &&
            finding.details?.label === "siblingBudgets.maxSiblings",
        ),
      ).toBe(true);
    }

    const singleFileFindings = evaluateRatchetExpansion({
      basePolicy,
      candidatePolicy: movedCandidate,
      renamedFiles: {
        "packages/sample-widget/src/server/alpha.ts": "packages/widgets/sample/src/server/alpha.ts",
      },
    });
    expect(
      singleFileFindings.some(
        (finding) =>
          finding.rule === "ratchet-expansion" &&
          finding.details?.label === "siblingBudgets.maxSiblings",
      ),
    ).toBe(true);
  });
});

const loadCaseChecker = async () =>
  (await import(
    NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "structureNaming.mjs")).href
  )) as {
    evaluateCaseCollisions: (files: string[]) => Finding[];
  };

describe("case-insensitive repository paths", () => {
  it.each([
    { files: ["src/Foo.ts", "src/foo.ts"], paths: ["src/Foo.ts", "src/foo.ts"] },
    { files: ["src/Foo/a.ts", "src/foo/b.ts"], paths: ["src/Foo", "src/foo"] },
    { files: ["src/Thing", "src/thing/a.ts"], paths: ["src/Thing", "src/thing"] },
  ])("rejects the conflicting file or directory aliases in $files", async ({ files, paths }) => {
    const { evaluateCaseCollisions } = await loadCaseChecker();
    expect(evaluateCaseCollisions(files)).toEqual([
      {
        rule: "case-collisions",
        severity: "error",
        file: paths[0],
        message: `Case-insensitive path collision: ${paths.join(" <> ")}`,
        details: { paths },
      },
    ]);
  });

  it("deduplicates exact paths without confusing distinct modules or Unicode filenames", async () => {
    const { evaluateCaseCollisions } = await loadCaseChecker();
    expect(
      evaluateCaseCollisions(["src/A.ts", "src/A.ts", "src/a.test.ts", "src/中文.ts"]),
    ).toEqual([]);
  });

  it("reports aliases in stable order independent of Git listing order", async () => {
    const { evaluateCaseCollisions } = await loadCaseChecker();
    const files = ["b/a.ts", "B/b.ts", "a/Z.ts", "a/z.ts"];
    expect(evaluateCaseCollisions(files)).toEqual(evaluateCaseCollisions([...files].reverse()));
  });

  it("rejects both indexed aliases even when the worktree cannot materialize either one", async () => {
    const { runStructureCheck } = await loadChecker();
    using fixture = createFixture({ "tracked.txt": "record\n" });
    fixture.git("init", "--quiet");
    fixture.git("config", "core.ignorecase", "false");
    fixture.git("add", "tracked.txt");
    const oid = NodeChildProcess.execFileSync("git", ["rev-parse", ":tracked.txt"], {
      cwd: fixture.rootDir,
      encoding: "utf8",
    }).trim();
    for (const file of ["assets/Marble.png", "assets/marble.png"])
      fixture.git("update-index", "--add", "--cacheinfo", "100644", oid, file);
    fixture.git("config", "core.ignorecase", "true");
    const report = runStructureCheck({
      rootDir: fixture.rootDir,
      policyPath: fixture.writePolicy({}),
      checkMergeBase: false,
      env: {},
    });
    expect(report.ok).toBe(false);
    expect(report.findings.filter(({ rule }) => rule === "case-collisions")).toMatchObject([
      {
        file: "assets/Marble.png",
        severity: "error",
        details: { paths: ["assets/Marble.png", "assets/marble.png"] },
      },
    ]);
  });
});
