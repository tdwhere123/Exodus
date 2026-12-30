import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics nodeBuiltinImport:off - require the pinned artifact at suite registration.
import * as NodeFS from "node:fs";
import { vi } from "vite-plus/test";
import * as native from "../../../src/execution/provider/host/doItEntry.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { ManageSkillPackageCommand, SetBotSkillEnabledCommand } from "@exodus/contracts/bot";
import {
  CommandId,
  EntityVersion,
  EventId,
  MessageId,
  ThreadId,
  BindingId,
  ConversationId,
  RequestId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import {
  PI_DRIVER_KIND,
  ExecutionSnapshotId,
  type ExecutionRun,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { insertConversation } from "../../access/session/Authorization.testkit.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { packageRoot, readDoItPackage } from "./doItPackage.testkit.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { ForkService } from "../../../src/conversation/fork/forkService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import {
  DispatchExecutionSnapshot,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolReply, mainToolResult } from "../model/installedMainTools.ts";
import { type ModelReply } from "../model/localModelEndpoint.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

type PiFixture = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const provider = (pi: PiFixture): ServerProvider => ({
  instanceId: pi.instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: pi.version,
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [{ slug: pi.model, name: "Local fixture model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const parentFirst = "parent-first-history-marker";
const parentSecond = "parent-second-history-marker";
const parentQueued = "parent-queued-marker";
const childPrompt = "child-first-prompt";
const firstReply = { chunks: [{ text: "first-parent-answer-marker" }] };
const secondReply = { chunks: [{ text: "second-parent-answer-marker" }] };
const childReply = { chunks: [{ text: "child answer" }] };
const mcp = (name: string) => `mcp__exodus__${name}`;
const mattersTool = mcp("exodus_matters");
const uiTool = mcp("exodus_ui");
const organizeDocumentsTool = mcp("exodus_organize_documents");
const historyTool = mcp("exodus_history_search");
const requestProjectAccessTool = mcp("exodus_request_project_access");
const extensionAssistantTool = mcp("extension_assistant");
const matterListArgs = { snapshotId: null, progress: null, next: null };
const forkUiNodes = [["text", { id: "fork-restored-note", text: "Restored UI tool succeeded" }]];

const awaitRun = Effect.fn("StrictForkFixture.awaitRun")(function* (
  threadId: ThreadId,
  messageId: MessageId,
  statuses: ReadonlyArray<ExecutionRun["status"]>,
) {
  const found = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0 })
    .pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.userMessageId === messageId &&
          statuses.includes(event.payload.status),
      ),
      Stream.runHead,
      Effect.timeout("30 seconds"),
    );
  const { event } = Option.getOrThrow(found);
  if (event.type !== "run.created" && event.type !== "run.updated") throw new Error("Missing Run");
  return event.payload;
});

const terminal = ["completed", "failed", "interrupted", "cancelled"] as const;

const fixture = Effect.fn("StrictForkFixture.start")(function* (pi: PiFixture) {
  yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
  const orchestrator = yield* InternalCommandWrites;
  const main = yield* MainService;
  const bots = yield* BotService;
  const { bot } = yield* bots.createBot({
    name: "Fork fixture",
    identityColor: "sage",
    defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
  });
  const sendParent = Effect.fn("StrictForkFixture.sendParent")(function* (text: string) {
    const sent = yield* main.send({ requestId: RequestId.make(text), botId: bot.botId, text });
    return sent.result;
  });
  const fork = (sourceThreadId: ThreadId, runId: RunId, target: string, sideChat = false) =>
    orchestrator({
      type: "thread.fork",
      commandId: CommandId.make(`fork:${target}`),
      sourceThreadId,
      sourcePoint: { type: "run", runId },
      targetThreadId: ThreadId.make(target),
      sideChat,
      createdBy: "user",
      creationSource: "web",
    });
  const sendChild = Effect.fn("StrictForkFixture.sendChild")(function* (
    threadId: ThreadId,
    sourceRunId?: RunId,
  ) {
    const messageId = MessageId.make(childPrompt);
    const dispatch = orchestrator({
      type: "message.dispatch",
      threadId,
      commandId: CommandId.make(`send:${threadId}:${sourceRunId ?? "unbound"}`),
      messageId,
      text: childPrompt,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    if (sourceRunId === undefined) {
      yield* dispatch;
      return yield* awaitRun(threadId, messageId, terminal);
    }
    const snapshot = yield* readExecutionSnapshot({ runId: sourceRunId });
    if (snapshot === undefined) throw new Error("Missing source execution snapshot");
    const sql = yield* SqlClient.SqlClient;
    const bindingId = BindingId.make(`binding:${threadId}`);
    const conversationId = ConversationId.make(`conversation:${threadId}`);
    yield* insertConversation(conversationId, "fork", bot.botId, null);
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
        thread_id, status, version, created_at, updated_at
      ) SELECT ${bindingId}, ${conversationId}, bot_id, 'bot_fork', 1, project_id, cwd,
        ${threadId}, 'valid', 1, created_at, updated_at
      FROM exodus_execution_bindings WHERE binding_id = ${snapshot.bindingId}
    `;
    const snapshotId = ExecutionSnapshotId.make(`snapshot:${threadId}`);
    expect(
      yield* freezeExecutionSnapshot({
        ...snapshot,
        snapshotId,
        bindingId,
        conversationId,
        bindingGeneration: 1,
        t3ThreadId: threadId,
      }),
    ).toBe(true);
    yield* dispatch.pipe(Effect.provideService(DispatchExecutionSnapshot, snapshotId));
    return yield* awaitRun(threadId, messageId, terminal);
  });
  const completeParent = Effect.fn("StrictForkFixture.completeParent")(function* (text: string) {
    const { threadId, messageId } = yield* sendParent(text);
    const run = yield* awaitRun(threadId, messageId, terminal);
    expect(run.status).toBe("completed");
    return run;
  });
  return { orchestrator, sendParent, completeParent, fork, sendChild, botId: bot.botId };
});

function gatedReply(reply: ModelReply) {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return {
    reply: {
      ...reply,
      beforeReply: () => {
        reached.resolve();
        return release.promise;
      },
    },
    reached: Effect.promise(() => reached.promise).pipe(Effect.timeout("10 seconds")),
    release: Effect.sync(() => release.resolve()),
  };
}

it.live.skipIf(!packageRoot)(
  "retains the granted package through native fork replacement and releases the child tree",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let trace = "";
      const trees = () =>
        NodeFS.existsSync(trace) ? NodeFS.readFileSync(trace, "utf8").trim().split("\n") : [];
      let live: string[] = [];
      const pi = yield* makePiTestHarness({
        replies: [
          firstReply,
          secondReply,
          {
            ...childReply,
            beforeReply: () => {
              live = trees().filter((dir) => NodeFS.existsSync(dir + "/entry.ts"));
              return Promise.resolve();
            },
          },
        ],
      });
      trace = pi.home + "/tree.log";
      // Observe actual entry imports in the two Pi processes, not just Host materialization.
      const original = native.doItEntry;
      const spy = yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(native, "doItEntry")),
        (mock) =>
          Effect.sync(() => {
            mock.mockRestore();
          }),
      );
      spy.mockImplementation(
        (worker) =>
          original(worker) +
          `\nimport { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(trace)}, root + "\\n");`,
      );
      const tree = yield* Effect.gen(function* () {
        const { botId, completeParent, fork, sendChild } = yield* fixture(pi);
        const dispatch = yield* makeCommandDispatch(
          verifyHumanOperatePrincipal({
            sessionId: "owner",
            subject: "owner",
            scopes: [
              AuthOrchestrationOperateScope,
              AuthOrchestrationReadScope,
              AuthSettingsWriteScope,
            ],
          }),
        );
        const { digest, document, files } = readDoItPackage();
        const result = yield* dispatch({
          command: ManageSkillPackageCommand,
          requestId: RequestId.make("fork-package"),
          expectedVersion: null,
          payload: {
            operation: "install",
            document,
            piPackage: { digest, files, acceptNativeHooks: true },
          },
        });
        if (
          result.command !== ManageSkillPackageCommand ||
          result.outcome.kind !== "success" ||
          !result.outcome.value
        )
          return yield* Effect.die(JSON.stringify(result.outcome));
        const { skillId } = result.outcome.value;
        expect(
          (yield* dispatch({
            command: ManageSkillPackageCommand,
            requestId: RequestId.make("enable-package"),
            expectedVersion: EntityVersion.make(1),
            payload: { operation: "enable", skillId },
          })).outcome.kind,
        ).toBe("success");
        expect(
          (yield* dispatch({
            command: SetBotSkillEnabledCommand,
            requestId: RequestId.make("grant-package"),
            expectedVersion: null,
            payload: { botId, skillId, enabled: true },
          })).outcome.kind,
        ).toBe("success");
        const first = yield* completeParent(parentFirst);
        yield* completeParent(parentSecond);
        const childId = ThreadId.make("package-child");
        yield* fork(first.threadId, first.id, childId);
        const before = trees().length;
        expect(before).toBeGreaterThan(0);
        expect((yield* readExecutionSnapshot({ runId: first.id }))?.allowedSkillIds).toContain(
          skillId,
        );
        const run = yield* sendChild(childId, first.id);
        expect(run.status).toBe("completed");
        const child = yield* (yield* ProjectionStoreV2).getThreadProjection(childId);
        expect(child.contextTransfers).toMatchObject([
          { status: "consumed", resolution: { strategy: "native_fork" } },
        ]);
        expect(pi.endpoint.requests[2]?.rawBody).toContain(childPrompt);
        expect((yield* readExecutionSnapshot({ runId: run.id }))?.allowedSkillIds).toContain(
          skillId,
        );
        const opened = trees().slice(before);
        expect(opened.length).toBeGreaterThanOrEqual(2);
        expect(new Set(opened).size).toBe(1);
        const dir = opened[0]!;
        expect(live).toContain(dir);
        return dir;
      }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi, { provider: provider(pi) })));
      expect(yield* fs.exists(tree)).toBe(false);
    }).pipe(Effect.provide(piTestServices)),
);

it.live("forks only the closed native prefix and leaves the parent's held queue in place", () =>
  Effect.gen(function* () {
    const second = gatedReply(secondReply);
    yield* Effect.addFinalizer(() => second.release);
    const pi = yield* makePiTestHarness({ replies: [firstReply, second.reply, childReply] });
    yield* Effect.gen(function* () {
      const { sendParent, completeParent, fork, sendChild } = yield* fixture(pi);
      const projectionReads = yield* ProjectionStoreV2;
      const first = yield* completeParent(parentFirst);
      const secondMessage = yield* sendParent(parentSecond);
      yield* second.reached;
      const secondRun = yield* awaitRun(first.threadId, secondMessage.messageId, ["running"]);
      const queued = yield* sendParent(parentQueued);
      yield* awaitRun(first.threadId, queued.messageId, ["queued"]);
      // Keep this real queued Run parked when the model response completes.
      const events = yield* EventSinkV2;
      yield* events.write({
        events: [
          {
            type: "thread.queue-pause-updated",
            id: EventId.make("park-parent-queue"),
            threadId: first.threadId,
            occurredAt: yield* DateTime.now,
            payload: {
              version: 1,
              hold: {
                reason: "user_stop",
                runId: secondRun.id,
                interruptCommandId: CommandId.make("hold-parent"),
                steerClear: { status: "reconciled", messageIds: [] },
              },
            },
          },
        ],
      });
      yield* second.release;
      expect((yield* awaitRun(first.threadId, secondMessage.messageId, terminal)).status).toBe(
        "completed",
      );
      const before = yield* projectionReads.getThreadProjection(first.threadId);
      expect(before.runs.map(({ status }) => status)).toEqual(["completed", "completed", "queued"]);
      const childId = ThreadId.make("native-fork-child");
      const planned = yield* fork(first.threadId, first.id, childId);
      expect(planned.storedEvents.map(({ event }) => event.type)).toEqual([
        "thread.created",
        "context-transfer.created",
      ]);
      const pending = yield* projectionReads.getThreadProjection(childId);
      expect(pending.contextTransfers).toMatchObject([
        { status: "pending", resolution: null, targetRunId: null },
      ]);
      expect(pending.thread.queuePause).toBeUndefined();
      expect(pending.runs).toEqual([]);
      expect(pi.endpoint.requestCount).toBe(2);

      expect(yield* Effect.flip(sendChild(childId))).toMatchObject({
        cause: { _tag: "StrictNativeForkUnavailableError", reason: "missing_target_binding" },
      });
      expect(pi.endpoint.requestCount).toBe(2);

      expect((yield* sendChild(childId, first.id)).status).toBe("completed");
      const child = yield* projectionReads.getThreadProjection(childId);
      expect(child.runs.map(({ ordinal, status }) => ({ ordinal, status }))).toEqual([
        { ordinal: 1, status: "completed" },
      ]);
      const parentFile = before.providerThreads.find(({ id }) => id === first.providerThreadId)
        ?.nativeThreadRef?.nativeId;
      const childFile = child.providerThreads[0]?.nativeThreadRef?.nativeId;
      expect(child.contextTransfers).toMatchObject([
        {
          status: "consumed",
          resolution: { strategy: "native_fork", providerThreadRef: { nativeId: childFile } },
        },
      ]);
      expect(childFile).toEqual(expect.any(String));
      expect(childFile).not.toBe(parentFile);
      const fs = yield* FileSystem.FileSystem;
      expect((yield* fs.readFileString(childFile!)).split("\n")[0]).toContain(
        JSON.stringify(parentFile),
      );
      expect(child.contextHandoffs).toEqual([]);
      expect(pi.endpoint.requestCount).toBe(3);
      const requested = JSON.stringify(pi.endpoint.requests[2]?.body);
      expect(requested).toContain(parentFirst);
      expect(requested).toContain("first-parent-answer-marker");
      expect(requested).toContain(childPrompt);
      expect(requested).not.toContain(parentSecond);
      expect(requested).not.toContain("second-parent-answer-marker");
      expect(requested).not.toContain(parentQueued);
      expect((yield* projectionReads.getThreadProjection(first.threadId)).runs.at(-1)?.status).toBe(
        "queued",
      );
    }).pipe(Effect.provide(productionPiLayer(pi, { provider: provider(pi) })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("restores only child-ceiling tools from the closed native fork prefix", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      bundledDefaults: true,
      replies: [
        mainToolReply("parent-find-matters", "tool_search", { query: "exodus_matters" }),
        mainToolReply("parent-call-matters", mattersTool, matterListArgs),
        mainToolReply("parent-find-ui", "tool_search", { query: "exodus_ui" }),
        firstReply,
        mainToolReply("parent-post-cut-find-organize", "tool_search", {
          query: "exodus_organize_documents",
        }),
        secondReply,
        mainToolReply("child-find-matters", "tool_search", { query: "exodus_matters" }),
        mainToolReply("child-call-matters", mattersTool, matterListArgs),
        mainToolReply("child-call-ui", uiTool, {
          title: "Fork restored UI",
          nodes: forkUiNodes,
        }),
        childReply,
      ],
    });
    yield* pi.instance.snapshot.refresh;
    yield* Effect.gen(function* () {
      const { sendParent, completeParent } = yield* fixture(pi);
      const forks = yield* ForkService;
      const projectionReads = yield* ProjectionStoreV2;
      const fs = yield* FileSystem.FileSystem;

      const firstSent = yield* sendParent(parentFirst);
      const firstRun = yield* awaitRun(firstSent.threadId, firstSent.messageId, terminal);
      expect(firstRun.status).toBe("completed");
      expect(firstSent.projectId).toBeNull();
      expect(pi.endpoint.requestCount).toBe(4);
      const parentInitialTools = declaredMainTools(pi.endpoint.requests[0]!.body);
      expect(parentInitialTools).toEqual(
        expect.arrayContaining(["tool_search", historyTool, requestProjectAccessTool]),
      );
      for (const deferred of [mattersTool, uiTool, organizeDocumentsTool]) {
        expect(parentInitialTools).not.toContain(deferred);
      }
      expect(declaredMainTools(pi.endpoint.requests[1]!.body)).toContain(mattersTool);
      expect(
        JSON.parse(mainToolResult(pi.endpoint.requests[2]!.body, "parent-call-matters")),
      ).toEqual([]);
      expect(declaredMainTools(pi.endpoint.requests[3]!.body)).toEqual(
        expect.arrayContaining([mattersTool, uiTool]),
      );

      yield* completeParent(parentSecond);
      expect(pi.endpoint.requestCount).toBe(6);
      expect(declaredMainTools(pi.endpoint.requests[5]!.body)).toContain(organizeDocumentsTool);

      const created = yield* forks.createNative({
        requestId: RequestId.make("native-fork-tool-visibility"),
        originConversationId: firstSent.conversationId,
        originBindingId: firstSent.bindingId,
        originCutRunId: firstRun.id,
        title: "Tool visibility fork",
      });
      assert(created.result.kind === "created");
      const forkConversationId = created.result.fork.forkConversationId;
      const childId = created.result.fork.threadId;
      expect(pi.endpoint.requestCount).toBe(6);

      const childSent = yield* forks.sendMessage({
        requestId: RequestId.make("native-fork-tool-visibility-send"),
        forkConversationId,
        text: childPrompt,
      });
      assert(childSent.result.kind === "accepted");
      const childRun = yield* awaitRun(childId, childSent.result.messageId, terminal);
      expect(childRun.status).toBe("completed");
      expect(pi.endpoint.requestCount).toBe(10);

      const parentSnapshot = yield* readExecutionSnapshot({ runId: firstRun.id });
      const childSnapshot = yield* readExecutionSnapshot({ runId: childRun.id });
      expect(parentSnapshot?.allowedToolIds).toEqual(
        expect.arrayContaining([
          mattersTool,
          uiTool,
          organizeDocumentsTool,
          requestProjectAccessTool,
        ]),
      );
      expect(childSnapshot?.allowedToolIds).toEqual(
        expect.arrayContaining([uiTool, organizeDocumentsTool, historyTool]),
      );
      const forbiddenChildTools = [
        mattersTool,
        extensionAssistantTool,
        requestProjectAccessTool,
        "read",
        "write",
        "edit",
        "grep",
        "find",
        "ls",
        "bash",
      ];
      for (const name of forbiddenChildTools) {
        expect(childSnapshot?.allowedToolIds).not.toContain(name);
      }

      const parentProjection = yield* projectionReads.getThreadProjection(firstRun.threadId);
      const childProjection = yield* projectionReads.getThreadProjection(childId);
      const parentFile = parentProjection.providerThreads.find(
        ({ id }) => id === firstRun.providerThreadId,
      )?.nativeThreadRef?.nativeId;
      const childFile = childProjection.providerThreads[0]?.nativeThreadRef?.nativeId;
      expect(childProjection.contextTransfers).toMatchObject([
        {
          status: "consumed",
          resolution: { strategy: "native_fork", providerThreadRef: { nativeId: childFile } },
        },
      ]);
      expect(childProjection.contextHandoffs).toEqual([]);
      expect(childFile).toEqual(expect.any(String));
      expect(childFile).not.toBe(parentFile);
      const childSessionText = yield* fs.readFileString(childFile!);
      expect(childSessionText.split("\n")[0]).toContain(JSON.stringify(parentFile));
      expect(childSessionText).toContain("parent-find-matters");
      expect(childSessionText).toContain("parent-call-matters");
      expect(childSessionText).toContain(mattersTool);
      expect(childSessionText).not.toContain("parent-post-cut-find-organize");
      expect(childSessionText).not.toContain(organizeDocumentsTool);

      const childFirstBody = JSON.stringify(pi.endpoint.requests[6]!.body);
      expect(childFirstBody).toContain(parentFirst);
      expect(childFirstBody).toContain("first-parent-answer-marker");
      expect(childFirstBody).toContain(childPrompt);
      expect(childFirstBody).not.toContain(parentSecond);
      expect(childFirstBody).not.toContain("second-parent-answer-marker");

      const childInitialTools = declaredMainTools(pi.endpoint.requests[6]!.body);
      expect(childInitialTools).toEqual(
        expect.arrayContaining(["tool_search", historyTool, uiTool]),
      );
      expect(childInitialTools).not.toContain(organizeDocumentsTool);
      for (const name of forbiddenChildTools) {
        expect(childInitialTools).not.toContain(name);
      }
      for (const request of pi.endpoint.requests.slice(6)) {
        expect(declaredMainTools(request.body)).not.toContain(mattersTool);
      }

      const childSearchResult = mainToolResult(pi.endpoint.requests[7]!.body, "child-find-matters");
      expect(childSearchResult).toContain("No matching tools");
      expect(childSearchResult).not.toContain(mattersTool);

      const childDeniedResult = mainToolResult(pi.endpoint.requests[8]!.body, "child-call-matters");
      expect(childDeniedResult).toMatch(/not found|outside the Pi tool ceiling/i);

      const uiReceipt = JSON.parse(
        mainToolResult(pi.endpoint.requests[9]!.body, "child-call-ui"),
      ) as { readonly viewId: string; readonly summary: string };
      expect(uiReceipt).toMatchObject({
        viewId: expect.any(String),
        summary: "1 component ready",
      });

      const principal = verifyHumanOperatePrincipal({
        sessionId: "owner",
        subject: "owner",
        scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
      });
      assert.isDefined(principal);
      const views = yield* (yield* RichContentService).listConversationViews(
        forkConversationId,
        undefined,
        { principal },
      );
      expect(views).toEqual([
        expect.objectContaining({
          viewId: uiReceipt.viewId,
          title: "Fork restored UI",
          nodes: forkUiNodes,
        }),
      ]);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "rejects an active Run and a closed Run without a following cut entry before dispatch",
  () =>
    Effect.gen(function* () {
      const first = gatedReply(firstReply);
      yield* Effect.addFinalizer(() => first.release);
      const pi = yield* makePiTestHarness({ replies: [first.reply] });
      yield* Effect.gen(function* () {
        const { sendParent, fork } = yield* fixture(pi);
        const projections = yield* ProjectionStoreV2;
        const sent = yield* sendParent(parentFirst);
        yield* first.reached;
        const run = yield* awaitRun(sent.threadId, sent.messageId, ["running"]);
        for (const [target, reason] of [
          ["active-cut", "unclosed_cut_point"],
          ["no-cut-entry", "unprovable_session_boundary"],
        ] as const) {
          expect(yield* Effect.flip(fork(sent.threadId, run.id, target))).toMatchObject({
            cause: { _tag: "StrictNativeForkUnavailableError", reason },
          });
          expect(yield* projections.getThreadShell(ThreadId.make(target))).toBeNull();
          expect(pi.endpoint.requestCount).toBe(1);
          yield* first.release;
          expect((yield* awaitRun(sent.threadId, sent.messageId, terminal)).status).toBe(
            "completed",
          );
        }
      }).pipe(Effect.provide(productionPiLayer(pi, { provider: provider(pi) })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("fails the first native start after session corruption with zero model requests", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ replies: [firstReply, secondReply] });
    yield* Effect.gen(function* () {
      const { completeParent, fork, sendChild } = yield* fixture(pi);
      const projectionReads = yield* ProjectionStoreV2;
      const first = yield* completeParent(parentFirst);
      yield* completeParent(parentSecond);
      const childId = ThreadId.make("broken-native-fork");
      yield* fork(first.threadId, first.id, childId);
      const pending = yield* projectionReads.getThreadProjection(childId);
      const sessionFile = pending.contextTransfers[0]?.basePoint?.providerThreadRef?.nativeId;
      expect(pending.contextTransfers).toMatchObject([{ status: "pending", resolution: null }]);
      expect(sessionFile).toEqual(expect.any(String));
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(sessionFile!, "corrupt session fixture\n");
      const before = pi.endpoint.requestCount;
      expect(before).toBe(2);
      expect((yield* sendChild(childId, first.id)).status).toBe("failed");
      const child = yield* projectionReads.getThreadProjection(childId);
      expect(child.contextTransfers).toMatchObject([
        {
          status: "failed",
          resolution: null,
          error: expect.stringContaining("native_fork_failed"),
        },
      ]);
      expect(child.contextHandoffs).toEqual([]);
      expect(pi.endpoint.requestCount - before).toBe(0);
    }).pipe(Effect.provide(productionPiLayer(pi, { provider: provider(pi) })));
  }).pipe(Effect.provide(piTestServices)),
);

it.live("keeps a legacy Side Chat from the latest Run working without a following cut entry", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ replies: [firstReply, secondReply, childReply] });
    yield* Effect.gen(function* () {
      const { orchestrator, completeParent, fork, sendChild } = yield* fixture(pi);
      const projectionReads = yield* ProjectionStoreV2;
      const mainRun = yield* completeParent("seed-legacy-project");
      const { thread } = yield* projectionReads.getThreadProjection(mainRun.threadId);
      const legacyId = ThreadId.make("legacy-fork-parent");
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create-legacy-parent"),
        threadId: legacyId,
        projectId: thread.projectId,
        title: "Legacy Side Chat source",
        modelSelection: thread.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: thread.worktreePath,
        createdBy: "user",
        creationSource: "web",
      });
      const messageId = MessageId.make("legacy-parent-message");
      yield* orchestrator({
        type: "message.dispatch",
        commandId: CommandId.make("send-legacy-parent"),
        threadId: legacyId,
        messageId,
        text: parentSecond,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const source = yield* awaitRun(legacyId, messageId, terminal);
      expect(source.status).toBe("completed");
      const childId = ThreadId.make("legacy-side-chat");
      yield* fork(legacyId, source.id, childId, true);
      expect((yield* sendChild(childId)).status).toBe("completed");
      const child = yield* projectionReads.getThreadProjection(childId);
      expect(child.thread.lineage.sideChat).toBe(true);
      expect(child.contextTransfers).toMatchObject([{ status: "consumed", basePoint: null }]);
      expect(pi.endpoint.requestCount).toBe(3);
      expect(JSON.stringify(pi.endpoint.requests[2]?.body)).toContain(parentSecond);
    }).pipe(Effect.provide(productionPiLayer(pi, { provider: provider(pi) })));
  }).pipe(Effect.provide(piTestServices)),
);
