// @effect-diagnostics nodeBuiltinImport:off -- Explicit real Pi artifact fixture and pinned executable.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import {
  ManageSkillPackageCommand,
  SetBotSkillEnabledCommand,
  type PiPackageFiles,
} from "@exodus/contracts/bot";
import {
  MainSendCommand,
  MainSendResult,
  SegmentSwitchProjectCommand,
  SegmentSwitchResult,
  type MainSendPayload,
} from "@exodus/contracts/conversation";
import type { ExecutionRun } from "@exodus/contracts/execution";
import {
  CommandId,
  EntityVersion,
  ProjectId,
  RequestId,
  type BotId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as skills from "@exodus/shared/exodusSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { ManagedSkillFileToolName } from "../../../src/access/tool-policy/toolCatalog.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { listExecutionAdoptions } from "../../../src/execution/binding/executionAdoption.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import {
  checkManagedSkillGrants,
  readManagedSkillFile,
} from "../../../src/execution/binding/skillResolution.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { readManagedSkillPackages } from "../../../src/host/settings/managedSkillPackages.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolReply, mainToolResult } from "../model/installedMainTools.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

/**
 * Repo-local executable Pi package integration suite.
 *
 * Difference from the opt-in external `@tdwhere/do-it-pi@0.20.0` tests in
 * `piSkillFiles.integration.test.ts` and `piStrictFork.integration.test.ts`:
 * - Production `reviewedPiPackage` remains locked to `@tdwhere/do-it-pi@0.20.0`'s pinned SHA-256.
 *   This suite substitutes ONLY `reviewedPiPackage` for the exact digest of this repo-local
 *   fixture while delegating all other inputs to the real `reviewedPiPackage` (proving unreviewed
 *   or altered scripts fail closed).
 * - Instead of the external package's 10 skills, 8 prompt templates and shell hook scripts, this
 *   fixture provides 2 skills (`do-it-core`, `do-it-review`), 1 reference file, 1 prompt template
 *   and minimal TypeScript `extensions/index.ts` + `extensions/bridge.ts` implementing the exact
 *   `createDoItPiExtension` + `spawnHook` contract consumed by production `doItEntry`.
 * - Real-artifact digest verification and `@tdwhere/do-it-pi`'s own bash hooks remain covered by
 *   the opt-in `EXODUS_TEST_DO_IT_PI` suite when that external checkout is available.
 */

requirePinnedPiExecutable(NodeFS.existsSync);

const LINUX_X64 = NodeProcess.platform === "linux" && NodeProcess.arch === "x64";
const FIXTURE_PRIMARY = "do-it-core";
const FIXTURE_CHILD = "do-it-review";
const FIXTURE_REMINDER_PREFIX = "LOCAL_EXECUTABLE_FIXTURE_REMINDER:";
const FIXTURE_GUIDE_PATH = "skills/references/guide.md";
const FIXTURE_GUIDE_TEXT = "PRIVATE_PACKAGE_REFERENCE_BODY";
const SKILL_FILE_TOOL = `mcp__exodus__${ManagedSkillFileToolName}`;

const decodeMainSend = Schema.decodeUnknownEffect(MainSendResult);
const decodeSwitch = Schema.decodeUnknownEffect(SegmentSwitchResult);
const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.String,
        tool_call_id: Schema.optionalKey(Schema.String),
        content: Schema.Unknown,
      }),
    ),
  }),
);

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

function packageDigest(files: PiPackageFiles): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify(sorted.map(({ path, contents }) => [path, contents])), "utf8")
    .digest("hex");
}

function buildLocalExecutableFixture(tracePath: string) {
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

function readTrace(tracePath: string): ReadonlyArray<TraceRecord> {
  if (!NodeFS.existsSync(tracePath)) return [];
  return NodeFS.readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TraceRecord);
}

function writeSkill(baseDir: string, name: string, description: string, body: string): string {
  const dir = NodePath.join(baseDir, name);
  NodeFS.mkdirSync(dir, { recursive: true });
  const file = NodePath.join(dir, "SKILL.md");
  NodeFS.writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  return NodeFS.realpathSync(file);
}

const isTerminalStatus = (status: ExecutionRun["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "interrupted" ||
  status === "cancelled";

const ownerPrincipal = () =>
  verifyHumanOperatePrincipal({
    sessionId: "executable-skill-owner",
    subject: "owner",
    scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthSettingsWriteScope],
  });

const allowOnlyFixtureReview = (fixture: ReturnType<typeof buildLocalExecutableFixture>) =>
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

it.live.skipIf(!LINUX_X64)(
  "loads a local executable Pi package through doItEntry, enforces isolation, revocation, re-grant and working-directory switches",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ discoverSkills: true });
      const tracePath = NodePath.join(pi.home, "executable-fixture.jsonl");
      const fixture = buildLocalExecutableFixture(tracePath);
      yield* allowOnlyFixtureReview(fixture);

      const root = NodePath.dirname(pi.cwd);
      const makeProjectDir = (name: string) => {
        const dir = NodePath.join(root, name);
        NodeFS.mkdirSync(dir, { recursive: true });
        return NodeFS.realpathSync(dir);
      };
      const dirA = makeProjectDir("project-a");
      const dirB = makeProjectDir("project-b");
      const dirC = makeProjectDir("project-c-primary-collision");
      const dirD = makeProjectDir("project-d-child-collision");

      // Intentionally break dirA's .git/config so any host git read of the checkout fails.
      NodeFS.mkdirSync(NodePath.join(dirA, ".git", "objects"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(dirA, ".git", "refs"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dirA, ".git", "HEAD"), "ref: refs/heads/main\n");
      NodeFS.writeFileSync(NodePath.join(dirA, ".git", "config"), "[invalid config\n");
      const initialCode = "// keep\nexport const count = 0;\n";
      const updatedCode = "// Previously count was zero\nexport const count = 1;\n";
      const fileA = NodePath.join(dirA, "example.ts");
      NodeFS.writeFileSync(fileA, initialCode);

      writeSkill(
        NodePath.join(dirC, ".pi", "skills"),
        FIXTURE_PRIMARY,
        "Project primary override",
        "PROJECT_PRIMARY_OVERRIDE_BODY",
      );
      writeSkill(
        NodePath.join(dirD, ".pi", "skills"),
        FIXTURE_CHILD,
        "Project child override",
        "PROJECT_CHILD_OVERRIDE_BODY",
      );

      yield* pi.instance.snapshot.refresh;
      const recordedTrees = new Set<string>();

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(ownerPrincipal());
        const sink = yield* EventSinkV2;
        const main = yield* MainService;
        const bots = yield* BotService;
        const projects = yield* ProjectService;
        const sql = yield* SqlClient.SqlClient;
        const defaultModel = { instanceId: pi.instanceId, model: pi.model, effort: "off" } as const;

        const { bot } = yield* bots.createBot({
          name: "Builder",
          identityColor: "sage",
          defaultModel,
        });
        const { bot: neighbor } = yield* bots.createBot({
          name: "Neighbor",
          identityColor: "blue",
          defaultModel,
        });

        const projectA = ProjectId.make("exec-pkg-a");
        const projectB = ProjectId.make("exec-pkg-b");
        const projectC = ProjectId.make("exec-pkg-c");
        const projectD = ProjectId.make("exec-pkg-d");
        for (const [projectId, title, workspaceRoot] of [
          [projectA, "Project A", dirA],
          [projectB, "Project B", dirB],
          [projectC, "Project C", dirC],
          [projectD, "Project D", dirD],
        ] as const) {
          yield* projects.create({
            commandId: CommandId.make(`create-${projectId}`),
            projectId,
            title,
            workspaceRoot,
          });
          const granted = yield* grantProject(`grant-${projectId}`, {
            botId: bot.botId,
            projectId,
            access: "work",
          });
          expect(granted.outcome.kind).toBe("success");
        }

        const waitForRun = Effect.fn("ExecutableSkillTest.waitForRun")(function* (
          threadId: ThreadId,
          messageId: string,
        ) {
          const event = yield* sink.stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.userMessageId === messageId &&
                isTerminalStatus(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
          );
          const { event: terminal } = Option.getOrThrow(event);
          if (terminal.type !== "run.created" && terminal.type !== "run.updated") {
            return yield* Effect.die("Expected terminal execution run event");
          }
          return terminal.payload;
        });

        const sendTurn = Effect.fn("ExecutableSkillTest.sendTurn")(function* (
          id: string,
          payload: MainSendPayload,
          expectedStatus: ExecutionRun["status"] = "completed",
        ) {
          const start = pi.endpoint.requestCount;
          const { outcome } = yield* dispatch({
            command: MainSendCommand,
            requestId: RequestId.make(id),
            expectedVersion: null,
            payload,
          });
          if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
          const sent = yield* decodeMainSend(outcome.value);
          const run = yield* waitForRun(sent.threadId, sent.messageId);
          expect(run.status, JSON.stringify(run)).toBe(expectedStatus);
          const snapshot = yield* readExecutionSnapshot({ runId: run.id });
          return {
            ...sent,
            run,
            snapshot: snapshot!,
            requests: pi.endpoint.requests.slice(start),
          };
        });

        const switchProject = Effect.fn("ExecutableSkillTest.switchProject")(function* (
          id: string,
          botId: BotId,
          projectId: ProjectId | null,
        ) {
          const state = yield* main.getState(botId);
          const expectedVersion = state?.binding ? EntityVersion.make(state.binding.version) : null;
          const { outcome } = yield* dispatch({
            command: SegmentSwitchProjectCommand,
            requestId: RequestId.make(id),
            expectedVersion,
            payload: { botId, projectId },
          });
          if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
          const decoded = yield* decodeSwitch(outcome.value);
          expect(decoded.kind).toBe("switched");
          return decoded;
        });

        // 1. Real reviewedPiPackage rejects arbitrary scripts and tampered bytes.
        const arbitraryFiles: PiPackageFiles = [
          { path: `skills/${FIXTURE_PRIMARY}/SKILL.md`, contents: fixture.document },
          { path: "extensions/index.ts", contents: "export default function () {}" },
        ];
        const arbitrary = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-arbitrary"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: fixture.document,
            piPackage: {
              digest: packageDigest(arbitraryFiles),
              files: arbitraryFiles,
              acceptNativeHooks: true,
            },
          },
        });
        expect(arbitrary.outcome.kind).toBe("error");

        const altered = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-altered"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: fixture.document,
            piPackage: {
              digest: fixture.digest,
              files: fixture.files.slice(0, -1),
              acceptNativeHooks: true,
            },
          },
        });
        expect(altered.outcome.kind).toBe("error");

        // 2. Install local executable fixture (starts disabled) and enable host-wide without Bot grant.
        const installed = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-fixture"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: fixture.document,
            piPackage: {
              digest: fixture.digest,
              files: fixture.files,
              acceptNativeHooks: true,
            },
          },
        });
        if (
          installed.command !== ManageSkillPackageCommand ||
          installed.outcome.kind !== "success" ||
          !installed.outcome.value
        ) {
          return yield* Effect.die(JSON.stringify(installed.outcome));
        }
        expect(installed.outcome.value).toMatchObject({
          source: "pi_package",
          enabled: false,
          supported: true,
          components: fixture.components,
        });
        const { skillId } = installed.outcome.value;
        expect(yield* readManagedSkillPackages(sql)).toMatchObject([
          { skillId, source: "pi_package", enabled: false, supported: true },
        ]);
        expect(
          (
            yield* dispatch({
              command: ManageSkillPackageCommand,
              requestId: RequestId.make("enable-fixture"),
              expectedVersion: EntityVersion.make(1),
              payload: { operation: "enable", skillId },
            })
          ).outcome.kind,
        ).toBe("success");

        // Ungranted Bot in Project A does not load the executable package or fire hooks.
        yield* switchProject("switch-a-initial", bot.botId, projectA);
        pi.endpoint.enqueue({ chunks: [{ text: "No package yet." }] });
        const beforeGrant = yield* sendTurn("before-grant", {
          botId: bot.botId,
          text: "Check project A before grant.",
        });
        expect(beforeGrant.snapshot.allowedSkillIds).not.toContain(skillId);
        expect(beforeGrant.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(readTrace(tracePath)).toEqual([]);

        // 3. Grant to Builder only; verify real Pi loading, doItEntry isolation, edit hook and skill file read.
        expect(
          (
            yield* dispatch({
              command: SetBotSkillEnabledCommand,
              requestId: RequestId.make("grant-fixture"),
              expectedVersion: null,
              payload: { botId: bot.botId, skillId, enabled: true },
            })
          ).outcome.kind,
        ).toBe("success");

        pi.endpoint.enqueue(
          mainToolReply("edit-a", "edit", {
            path: "example.ts",
            edits: [{ oldText: initialCode, newText: updatedCode }],
          }),
          mainToolReply("find-skill-file", "tool_search", { query: ManagedSkillFileToolName }),
          mainToolReply("read-guide", SKILL_FILE_TOOL, {
            digest: fixture.digest,
            path: FIXTURE_GUIDE_PATH,
          }),
          { chunks: [{ text: "Project A complete." }] },
        );
        const turnA = yield* sendTurn("turn-a", {
          botId: bot.botId,
          text: `Use $${FIXTURE_PRIMARY} and edit example.ts.`,
        });
        expect(turnA.snapshot.allowedSkillIds).toContain(skillId);
        expect(turnA.snapshot.allowedToolIds).toContain(SKILL_FILE_TOOL);
        expect(turnA.requests).toHaveLength(4);
        expect(declaredMainTools(turnA.requests[0]!.body)).not.toContain(SKILL_FILE_TOOL);
        expect(turnA.requests[0]!.rawBody).toContain(
          "Follow the local executable fixture core guidance.",
        );
        expect(turnA.requests[0]!.rawBody).toContain(`${FIXTURE_REMINDER_PREFIX}${dirA}`);
        expect(NodeFS.readFileSync(fileA, "utf8")).toContain("export const count = 1;");

        const editMessages = (yield* decodeMessages(turnA.requests[1]!.body)).messages;
        const editReply = JSON.stringify(
          editMessages.find((message) => message.role === "tool" && message.tool_call_id === "edit-a"),
        );
        expect(editReply).toContain(
          "do-it write-quality-lint (submitted changes): narrative-comment",
        );
        expect(editReply).not.toContain("no-consumer");

        expect(declaredMainTools(turnA.requests[2]!.body)).toContain(SKILL_FILE_TOOL);
        expect(mainToolResult(turnA.requests[3]!.body, "read-guide")).toContain(FIXTURE_GUIDE_TEXT);
        // Only skills/* files are exposed via exodus_skill_file, never extension code.
        expect(
          yield* Effect.flip(
            readManagedSkillFile(sql, turnA.snapshot, fixture.digest, "extensions/index.ts"),
          ),
        ).toEqual({ _tag: "target_invalidated" });

        const traceAfterA = readTrace(tracePath);
        const hooksA = traceAfterA.filter((entry) => entry.cwd === dirA);
        expect(hooksA.map((entry) => entry.event)).toEqual([
          "session_start",
          "before_agent_start",
          "context",
          "tool_result",
          "context",
          "context",
          "context",
        ]);
        const treeA = hooksA[0]!.pluginRoot;
        recordedTrees.add(treeA);
        expect(NodeFS.existsSync(NodePath.join(treeA, "entry.ts"))).toBe(true);
        for (const entry of hooksA) {
          expect(entry.pluginRoot).toBe(treeA);
          expect(entry.home).toBe(treeA);
          expect(entry.agentDir).toBe(treeA);
          expect(entry.gitNoSystem).toBe("1");
          expect(entry.gitGlobal).toBe("/dev/null");
          expect(entry.worker).toBe("0");
        }
        const adoptionsA = yield* listExecutionAdoptions(turnA.run.id);
        expect(adoptionsA).toHaveLength(1);
        expect(adoptionsA[0]!.discrepancies).toEqual([]);
        expect(adoptionsA[0]!.skillIds).toEqual([skillId]);

        // Cross-Bot isolation: Neighbor has no grant and cannot access package hooks or files.
        pi.endpoint.enqueue({ chunks: [{ text: "Neighbor ready." }] });
        const neighborTurn = yield* sendTurn("neighbor-turn", {
          botId: neighbor.botId,
          text: `Use $${FIXTURE_PRIMARY} please.`,
        });
        expect(neighborTurn.snapshot.allowedSkillIds).toEqual([]);
        expect(neighborTurn.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(
          yield* Effect.flip(
            readManagedSkillFile(sql, neighborTurn.snapshot, fixture.digest, FIXTURE_GUIDE_PATH),
          ),
        ).toEqual({ _tag: "target_invalidated" });
        expect(readTrace(tracePath)).toHaveLength(traceAfterA.length);

        // 4. Per-Bot revocation on the SAME Main thread shuts down Session A, drops treeA and strips do-it messages.
        expect(
          (
            yield* dispatch({
              command: SetBotSkillEnabledCommand,
              requestId: RequestId.make("revoke-fixture"),
              expectedVersion: EntityVersion.make(1),
              payload: { botId: bot.botId, skillId, enabled: false },
            })
          ).outcome.kind,
        ).toBe("success");
        expect(yield* checkManagedSkillGrants(turnA.snapshot)).toBe(false);
        expect(
          yield* Effect.flip(
            readManagedSkillFile(sql, turnA.snapshot, fixture.digest, FIXTURE_GUIDE_PATH),
          ),
        ).toEqual({ _tag: "target_invalidated" });

        pi.endpoint.enqueue({ chunks: [{ text: "Revoked turn complete." }] });
        const revokedTurn = yield* sendTurn("revoked-turn", {
          botId: bot.botId,
          text: `Try $${FIXTURE_PRIMARY} after revocation.`,
        });
        expect(revokedTurn.threadId).toBe(turnA.threadId);
        expect(revokedTurn.snapshot.allowedSkillIds).not.toContain(skillId);
        expect(revokedTurn.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(NodeFS.existsSync(treeA)).toBe(false);
        const traceAfterRevoke = readTrace(tracePath);
        expect(traceAfterRevoke.slice(traceAfterA.length).map((entry) => entry.event)).toEqual([
          "session_shutdown",
        ]);

        // Re-grant on the same thread mounts a fresh private tree and re-activates hooks.
        expect(
          (
            yield* dispatch({
              command: SetBotSkillEnabledCommand,
              requestId: RequestId.make("regrant-fixture"),
              expectedVersion: EntityVersion.make(2),
              payload: { botId: bot.botId, skillId, enabled: true },
            })
          ).outcome.kind,
        ).toBe("success");
        pi.endpoint.enqueue({ chunks: [{ text: "Re-granted turn complete." }] });
        const regrantedTurn = yield* sendTurn("regranted-turn", {
          botId: bot.botId,
          text: "Continue in project A after re-grant.",
        });
        expect(regrantedTurn.threadId).toBe(turnA.threadId);
        expect(regrantedTurn.snapshot.allowedSkillIds).toContain(skillId);
        expect(regrantedTurn.requests[0]!.rawBody).toContain(`${FIXTURE_REMINDER_PREFIX}${dirA}`);
        const traceAfterRegrant = readTrace(tracePath);
        const regrantEntries = traceAfterRegrant.slice(traceAfterRevoke.length);
        expect(regrantEntries.map((entry) => entry.event)).toEqual([
          "session_start",
          "before_agent_start",
          "context",
        ]);
        const treeA2 = regrantEntries[0]!.pluginRoot;
        recordedTrees.add(treeA2);
        expect(treeA2).not.toBe(treeA);

        // 5a. Switch working directory to clean Project B: loads in dirB with a distinct temp tree.
        yield* switchProject("switch-b", bot.botId, projectB);
        pi.endpoint.enqueue({ chunks: [{ text: "Project B complete." }] });
        const turnB = yield* sendTurn("turn-b", {
          botId: bot.botId,
          text: `Use $${FIXTURE_CHILD} in project B.`,
        });
        expect(turnB.snapshot.workspaceIdentity.cwd).toBe(dirB);
        expect(turnB.snapshot.allowedSkillIds).toContain(skillId);
        expect(turnB.requests[0]!.rawBody).toContain(
          "Follow the local executable fixture review guidance.",
        );
        expect(turnB.requests[0]!.rawBody).toContain(`${FIXTURE_REMINDER_PREFIX}${dirB}`);
        const traceAfterB = readTrace(tracePath);
        const entriesB = traceAfterB
          .slice(traceAfterRegrant.length)
          .filter((entry) => entry.cwd === dirB);
        expect(entriesB.map((entry) => entry.event)).toEqual([
          "session_start",
          "before_agent_start",
          "context",
        ]);
        const treeB = entriesB[0]!.pluginRoot;
        recordedTrees.add(treeB);
        expect(treeB).not.toBe(treeA2);
        const adoptionsB = yield* listExecutionAdoptions(turnB.run.id);
        expect(adoptionsB).toHaveLength(1);
        expect(adoptionsB[0]!.discrepancies).toEqual([]);
        expect(adoptionsB[0]!.workspaceIdentity?.cwd).toBe(dirB);

        // 5b. Switch working directory to Project C (primary skill name collision):
        // Project C's do-it-core shadows the managed executable package; zero package hooks fire.
        yield* switchProject("switch-c", bot.botId, projectC);
        const beforeCTraceCount = readTrace(tracePath).length;
        pi.endpoint.enqueue({ chunks: [{ text: "Project C override complete." }] });
        const turnC = yield* sendTurn("turn-c", {
          botId: bot.botId,
          text: `Use $${FIXTURE_PRIMARY} in project C.`,
        });
        expect(turnC.snapshot.workspaceIdentity.cwd).toBe(dirC);
        expect(turnC.snapshot.allowedSkillIds).not.toContain(skillId);
        expect(turnC.requests[0]!.rawBody).toContain("PROJECT_PRIMARY_OVERRIDE_BODY");
        expect(turnC.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(
          readTrace(tracePath)
            .slice(beforeCTraceCount)
            .filter((entry) => entry.cwd === dirC),
        ).toEqual([]);

        // 5c. Switch working directory to Project D (child skill name collision):
        // Fails closed before launching Pi, leaving no half-loaded package or leaked staging tree.
        yield* switchProject("switch-d", bot.botId, projectD);
        const beforeDTraceCount = readTrace(tracePath).length;
        const turnD = yield* sendTurn(
          "turn-d",
          {
            botId: bot.botId,
            text: `Use $${FIXTURE_PRIMARY} in project D.`,
          },
          "failed",
        );
        expect(turnD.snapshot.workspaceIdentity.cwd).toBe(dirD);
        expect(turnD.requests).toEqual([]);
        expect(
          readTrace(tracePath)
            .slice(beforeDTraceCount)
            .filter((entry) => entry.cwd === dirD),
        ).toEqual([]);

        // 5d. Switch back to clean Project A: executable package activates again cleanly.
        yield* switchProject("switch-a-back", bot.botId, projectA);
        const beforeReturnTraceCount = readTrace(tracePath).length;
        pi.endpoint.enqueue({ chunks: [{ text: "Back in project A." }] });
        const returnA = yield* sendTurn("return-a", {
          botId: bot.botId,
          text: "Confirm package active again in project A.",
        });
        expect(returnA.snapshot.workspaceIdentity.cwd).toBe(dirA);
        expect(returnA.snapshot.allowedSkillIds).toContain(skillId);
        expect(returnA.requests[0]!.rawBody).toContain(`${FIXTURE_REMINDER_PREFIX}${dirA}`);
        for (const entry of readTrace(tracePath).slice(beforeReturnTraceCount)) {
          recordedTrees.add(entry.pluginRoot);
        }

        // 6. Host-level disable revokes grants and stops package hooks on follow-up turns.
        expect(
          (
            yield* dispatch({
              command: ManageSkillPackageCommand,
              requestId: RequestId.make("disable-fixture"),
              expectedVersion: EntityVersion.make(2),
              payload: { operation: "disable", skillId },
            })
          ).outcome.kind,
        ).toBe("success");
        const beforeDisabledTraceCount = readTrace(tracePath).length;
        pi.endpoint.enqueue({ chunks: [{ text: "Disabled package turn complete." }] });
        const disabledTurn = yield* sendTurn("disabled-turn", {
          botId: bot.botId,
          text: "Confirm package disabled in project A.",
        });
        expect(disabledTurn.snapshot.allowedSkillIds).not.toContain(skillId);
        expect(disabledTurn.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(
          readTrace(tracePath)
            .slice(beforeDisabledTraceCount)
            .filter((entry) => entry.event !== "session_shutdown"),
        ).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));

      // Every private staging tree adopted during the run is removed on scope close.
      expect(recordedTrees.size).toBeGreaterThanOrEqual(3);
      for (const tree of recordedTrees) {
        expect(NodeFS.existsSync(tree)).toBe(false);
      }
    }).pipe(Effect.provide(piTestServices)),
);

it.live.skipIf(!LINUX_X64)(
  "shadows the local executable Pi package when an isolated global Pi skill shares its primary name",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ discoverSkills: true });
      const tracePath = NodePath.join(pi.home, "global-collision.jsonl");
      const fixture = buildLocalExecutableFixture(tracePath);
      yield* allowOnlyFixtureReview(fixture);

      // Place a global skill strictly inside the test harness's isolated PI_CODING_AGENT_DIR.
      writeSkill(
        NodePath.join(pi.agentDir, "skills"),
        FIXTURE_PRIMARY,
        "Isolated global primary override",
        "ISOLATED_GLOBAL_OVERRIDE_BODY",
      );
      yield* pi.instance.snapshot.refresh;

      yield* Effect.gen(function* () {
        yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(ownerPrincipal());
        const sink = yield* EventSinkV2;
        const bots = yield* BotService;
        const { bot } = yield* bots.createBot({
          name: "GlobalShadowBot",
          identityColor: "blue",
          defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
        });
        const installed = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-global-collision"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: fixture.document,
            piPackage: {
              digest: fixture.digest,
              files: fixture.files,
              acceptNativeHooks: true,
            },
          },
        });
        if (
          installed.command !== ManageSkillPackageCommand ||
          installed.outcome.kind !== "success" ||
          !installed.outcome.value
        ) {
          return yield* Effect.die(JSON.stringify(installed.outcome));
        }
        const { skillId } = installed.outcome.value;
        expect(
          (
            yield* dispatch({
              command: ManageSkillPackageCommand,
              requestId: RequestId.make("enable-global-collision"),
              expectedVersion: EntityVersion.make(1),
              payload: { operation: "enable", skillId },
            })
          ).outcome.kind,
        ).toBe("success");
        expect(
          (
            yield* dispatch({
              command: SetBotSkillEnabledCommand,
              requestId: RequestId.make("grant-global-collision"),
              expectedVersion: null,
              payload: { botId: bot.botId, skillId, enabled: true },
            })
          ).outcome.kind,
        ).toBe("success");

        pi.endpoint.enqueue({ chunks: [{ text: "Global override used." }] });
        const { outcome } = yield* dispatch({
          command: MainSendCommand,
          requestId: RequestId.make("ask-global-collision"),
          expectedVersion: null,
          payload: { botId: bot.botId, text: `Use $${FIXTURE_PRIMARY} for guidance.` },
        });
        if (outcome.kind === "error") return yield* Effect.fail(outcome.error);
        const sent = yield* decodeMainSend(outcome.value);
        const event = yield* sink
          .stream({ bounded: true, threadId: sent.threadId, afterSequence: 0 })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.userMessageId === sent.messageId &&
                isTerminalStatus(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("30 seconds"),
          );
        const terminal = Option.getOrThrow(event).event;
        if (terminal.type !== "run.created" && terminal.type !== "run.updated") {
          return yield* Effect.die("Expected terminal run");
        }
        expect(terminal.payload.status).toBe("completed");
        const snapshot = yield* readExecutionSnapshot({ runId: terminal.payload.id });
        expect(snapshot?.allowedSkillIds).not.toContain(skillId);
        expect(pi.endpoint.requests[0]!.rawBody).toContain("ISOLATED_GLOBAL_OVERRIDE_BODY");
        expect(pi.endpoint.requests[0]!.rawBody).not.toContain(FIXTURE_REMINDER_PREFIX);
        expect(readTrace(tracePath)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);

it.live.skipIf(LINUX_X64)(
  "refuses executable Pi package installation on non-Linux-x64 hosts",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({ bundledDefaults: true });
      const tracePath = NodePath.join(pi.home, "unsupported-host.jsonl");
      const fixture = buildLocalExecutableFixture(tracePath);
      yield* allowOnlyFixtureReview(fixture);
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        const dispatch = yield* makeCommandDispatch(ownerPrincipal());
        const result = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("install-unsupported-host"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document: fixture.document,
            piPackage: {
              digest: fixture.digest,
              files: fixture.files,
              acceptNativeHooks: true,
            },
          },
        });
        expect(result.outcome.kind).toBe("error");
        expect(readTrace(tracePath)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
