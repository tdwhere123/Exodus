// @effect-diagnostics nodeBuiltinImport:off -- Explicit real Pi artifact fixture and pinned executable.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { PiPackageFiles } from "@exodus/contracts/bot";
import * as skills from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
export const FIXTURE_PRIMARY = "do-it-core";
export const FIXTURE_CHILD = "do-it-review";
export const FIXTURE_REMINDER_PREFIX = "LOCAL_EXECUTABLE_FIXTURE_REMINDER:";
export const FIXTURE_GUIDE_PATH = "skills/references/guide.md";
export const FIXTURE_GUIDE_TEXT = "PRIVATE_PACKAGE_REFERENCE_BODY";
type TraceRecord = {
  readonly event: string;
  readonly pluginRoot: string;
  readonly cwd: string;
  readonly home: string;
  readonly agentDir: string;
  readonly gitNoSystem: string;
  readonly gitGlobal: string;
  readonly worker: string;
  readonly exitCode?: number;
  readonly additionalContext?: string | null;
};

export function packageDigest(files: PiPackageFiles): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify(sorted.map(({ path, contents }) => [path, contents])), "utf8")
    .digest("hex");
}

export function buildLocalExecutableFixture(tracePath: string) {
  const document = [
    "---",
    `name: ${FIXTURE_PRIMARY}`,
    "description: Local executable fixture core skill",
    "---",
    "Follow the local executable fixture core guidance.",
  ].join("\n");
  const childDocument = [
    "---",
    `name: ${FIXTURE_CHILD}`,
    "description: Local executable fixture review skill",
    "---",
    "Follow the local executable fixture review guidance.",
  ].join("\n");
  const promptTemplate = [
    "---",
    "name: fixture-planner",
    "description: Local fixture prompt template",
    "---",
    "Plan with the local fixture prompt.",
  ].join("\n");
  const bridgeSource = `import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

export async function spawnHook(dir, script, payload, options) {
  const env = options?.env ?? {};
  const file = payload?.tool_input?.path;
  const scanDir = payload?.cwd;
  const isolatedPath =
    typeof file === "string" &&
    typeof scanDir === "string" &&
    resolve(file).startsWith(resolve(scanDir) + sep);
  const isolatedEnv =
    env.HOME === scanDir &&
    env.PI_CODING_AGENT_DIR === dir &&
    env.GIT_CONFIG_NOSYSTEM === "1" &&
    env.GIT_CONFIG_GLOBAL === "/dev/null" &&
    env.EXODUS_MCP_BEARER_TOKEN === undefined &&
    env.EXODUS_MCP_URL === undefined;
  if (!isolatedPath || !isolatedEnv) {
    return { exitCode: 1, stdout: "", stderr: "", diagnostic: "Isolation check failed." };
  }
  const contents = readFileSync(file, "utf8");
  if (script === "write-quality-lint.sh" && contents.includes("// Previously")) {
    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      additionalContext: "write-quality-lint matched narrative-comment,no-consumer.",
    };
  }
  return { exitCode: 0, stdout: "", stderr: "" };
}
`;
  const extensionSource = `import { appendFileSync } from "node:fs";

const TRACE = ${JSON.stringify(tracePath)};
const REMINDER_PREFIX = ${JSON.stringify(FIXTURE_REMINDER_PREFIX)};

export function createDoItPiExtension({ pluginRoot, env, runHook }) {
  const record = (event, extra = {}) => {
    appendFileSync(
      TRACE,
      JSON.stringify({
        event,
        pluginRoot,
        home: env.HOME,
        agentDir: env.PI_CODING_AGENT_DIR,
        gitNoSystem: env.GIT_CONFIG_NOSYSTEM,
        gitGlobal: env.GIT_CONFIG_GLOBAL,
        worker: env.PI_SUBAGENT_CHILD,
        ...extra,
      }) + "\\n",
    );
  };
  return (pi) => {
    pi.on("session_start", (_event, ctx) => {
      record("session_start", { cwd: ctx.cwd });
    });
    pi.on("before_agent_start", (_event, ctx) => {
      record("before_agent_start", { cwd: ctx.cwd });
      return {
        message: {
          customType: "do-it",
          content: REMINDER_PREFIX + ctx.cwd,
          display: false,
        },
      };
    });
    pi.on("context", (_event, ctx) => {
      record("context", { cwd: ctx.cwd });
    });
    pi.on("tool_result", async (event, ctx) => {
      if (event.toolName !== "edit") return;
      const result = await runHook(
        pluginRoot,
        "write-quality-lint.sh",
        {
          session_id: ctx.sessionManager?.getSessionId?.() ?? "fixture-session",
          cwd: ctx.cwd,
          tool_name: "Edit",
          tool_input: event.input,
        },
        { env },
      );
      record("tool_result", {
        cwd: ctx.cwd,
        exitCode: result.exitCode,
        additionalContext: result.additionalContext ?? null,
      });
      if (!result.additionalContext) return;
      return {
        content: [...event.content, { type: "text", text: result.additionalContext }],
      };
    });
    pi.on("session_shutdown", (_event, ctx) => {
      record("session_shutdown", { cwd: ctx.cwd });
    });
  };
}
`;
  const files: PiPackageFiles = [
    { path: `skills/${FIXTURE_PRIMARY}/SKILL.md`, contents: document },
    { path: `skills/${FIXTURE_CHILD}/SKILL.md`, contents: childDocument },
    { path: FIXTURE_GUIDE_PATH, contents: FIXTURE_GUIDE_TEXT },
    { path: "agents/planner.md", contents: promptTemplate },
    { path: "extensions/bridge.ts", contents: bridgeSource },
    { path: "extensions/index.ts", contents: extensionSource },
  ];
  const digest = packageDigest(files);
  const components = {
    name: "@exodus/local-executable-fixture",
    skills: [FIXTURE_PRIMARY, FIXTURE_CHILD],
    references: [FIXTURE_GUIDE_PATH],
    prompts: ["agents/planner.md"],
    extensions: ["extensions/index.ts"],
    hooks: ["session_start", "before_agent_start", "context", "tool_result", "session_shutdown"],
    disabledFeatures: ["project_git_diff", "evidence_observer", "pi_subagents"],
  };
  return {
    files,
    digest,
    document,
    release: "0.0.0-fixture",
    components,
  };
}

export function readTrace(tracePath: string): ReadonlyArray<TraceRecord> {
  if (!NodeFS.existsSync(tracePath)) return [];
  return NodeFS.readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TraceRecord);
}

export function writeSkill(
  baseDir: string,
  name: string,
  description: string,
  body: string,
): string {
  const dir = NodePath.join(baseDir, name);
  NodeFS.mkdirSync(dir, { recursive: true });
  const file = NodePath.join(dir, "SKILL.md");
  NodeFS.writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  return NodeFS.realpathSync(file);
}

export const allowOnlyFixtureReview = (fixture: ReturnType<typeof buildLocalExecutableFixture>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const original = skills.reviewedPiPackage;
      return vi.spyOn(skills, "reviewedPiPackage").mockImplementation((files) => {
        if (packageDigest(files) === fixture.digest) {
          return {
            digest: fixture.digest,
            release: fixture.release,
            components: fixture.components,
            document: fixture.document,
          };
        }
        return original(files);
      });
    }),
    (spy) =>
      Effect.sync(() => {
        spy.mockRestore();
      }),
  );
