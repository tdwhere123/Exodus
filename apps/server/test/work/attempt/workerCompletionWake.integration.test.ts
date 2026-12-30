import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { DelegationRecovery } from "../../../src/execution/recovery/DelegationRecovery.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the pinned Pi fixture before registering tests.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import {
  ExecutionSnapshotId,
  ToolId,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import {
  BindingId,
  CommandId,
  MessageId,
  ObservationDeliveryId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  ThreadId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import { StartWorkerResult, WorkCancelCommand } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { reconcileFinishedRoomReplies } from "../../../src/conversation/room/runtime/roomEventObserver.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkItemInTx,
} from "../../../src/work/item/workStore.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { grantProject, insertBinding } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../../testkit/pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const now = "2026-11-25T00:00:00.000Z";
const threadId = ThreadId.make("completion-parent");
const bindingId = BindingId.make("completion-binding");
const projectId = ProjectId.make("completion-project");
const decodeWorker = Schema.decodeUnknownEffect(StartWorkerResult);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
type PiHarness = Effect.Success<ReturnType<typeof makePiTestHarness>>;

const waitForParent = Effect.fn("WorkerCompletionTest.waitForParent")(function* (
  until: (state: ExecutionThreadProjection) => boolean,
) {
  const projectionReads = yield* ProjectionStoreV2;
  const read = projectionReads.getThreadProjection(threadId);
  const current = yield* read;
  if (until(current)) return current;
  return yield* (yield* EventSinkV2).stream({ bounded: true, threadId, afterSequence: 0 }).pipe(
    Stream.mapEffect(() => read),
    Stream.filter(until),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}, Effect.timeout("15 seconds"));

const waitForWork = Effect.fn("WorkerCompletionTest.waitForWork")(
  function* (childThreadId: ThreadId) {
    const events = yield* OrchestrationEventStore;
    const { commits } = yield* events.subscribeExodusCommits;
    while (true) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(childThreadId);
      if (attempt?.phase === "result_committed") return;
      yield* PubSub.take(commits);
    }
  },
  Effect.scoped,
  Effect.timeout("15 seconds"),
);

const startParent = Effect.fn("WorkerCompletionTest.startParent")(function* (
  pi: PiHarness,
  projectless: boolean,
  inRoom: boolean,
) {
  const orchestration = yield* InternalCommandWrites;
  const bots = yield* BotService;
  const projects = yield* ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;
  const managed = yield* ManagedProjectFolders;
  const model = {
    instanceId: pi.instanceId,
    model: "local-contract/baseline",
    effort: "off",
  } as const;
  yield* projects.create({
    projectId,
    workspaceRoot: pi.cwd,
    title: "Completion project",
    commandId: CommandId.make("create-completion-project"),
  });
  const { bot, mainConversation } = yield* bots.createBot({
    name: "Completion Bot",
    identityColor: "sage",
    defaultModel: model,
  });
  yield* grantProject("completion-grant", { botId: bot.botId, projectId });
  const room = inRoom
    ? (yield* (yield* RoomCrudService).createRoom({
        name: "Completion Room",
        coordinatorBotId: bot.botId,
        memberBotIds: [],
        projectId,
      })).room
    : null;
  const conversationId = room?.conversationId ?? mainConversation.conversationId;
  const bindingKind = room === null ? "bot_main" : "room_member";
  const snapshotId = ExecutionSnapshotId.make("completion-parent-snapshot");
  const originProjectId = projectless ? null : projectId;
  const scratchRoot = projectless ? yield* managed.ensureScratchRoot : null;
  const nativeProjectId = projectless ? null : projectId;
  yield* orchestration({
    type: "thread.create",
    commandId: CommandId.make("create-completion-thread"),
    threadId,
    projectId: nativeProjectId,
    title: "Completion Main",
    modelSelection: model,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: scratchRoot,
    createdBy: "user",
    creationSource: "web",
  });
  const rawCwd = scratchRoot ?? pi.cwd;
  const workspaceIdentity = {
    cwd: yield* fs.realPath(rawCwd),
    cwdSource: projectless ? ("worktreePath" as const) : ("projectRoot" as const),
    trackedRoots: [],
    extraRoots: [],
  };
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (${bindingId}, ${conversationId}, ${bot.botId}, ${bindingKind}, 1, ${originProjectId},
      ${workspaceIdentity.cwd}, ${threadId}, 'valid', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
    VALUES (${bindingId}, ${conversationId}, ${bot.botId}, ${bindingKind}, ${room === null ? null : projectId}, 1, ${now})
  `;
  const admission = yield* CommandAdmission;
  const receipt = yield* admission.admit(
    {
      command: SetBotSkillsConfigCommand,
      requestId: RequestId.make("completion-parent"),
      expectedVersion: null,
      payload: { botId: bot.botId, skills: [] },
    },
    Effect.succeed({
      value: [],
      changes: [],
      effects: [
        {
          threadId,
          snapshot: {
            snapshotId,
            bindingId,
            bindingGeneration: PositiveInt.make(1),
            conversationId,
            projectId: originProjectId,
            t3ThreadId: threadId,
            modelSelection: model,
            workspaceIdentity,
            allowedToolIds: [],
            allowedSkillIds: [],
            toolPolicyRevision: Revision.make(1),
            createdAt: now,
          },
          request: {
            type: "exodus.native.dispatch",
            create: null,
            message: {
              type: "message.dispatch",
              messageId: MessageId.make("completion-parent"),
              text: "Parent turn",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
          },
        },
      ],
    }),
  );
  expect(receipt.outcome.kind).toBe("success");
  return { bot, room };
});

const admitAutomationWorker = Effect.fn("WorkerCompletionTest.admitAutomation")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const deliveryId = ObservationDeliveryId.make("completion-automation-delivery");
  const action = yield* encodeJson({
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Automated work",
    params: {},
    toolIds: [],
    audience: { kind: "bot_private", botId },
  });
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES ('completion-sub', 'webhook', 'completion-hook', 'user:test', 'all',
      'user_private', 'user', 'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
      creator_kind, action_json, status, version, created_at, updated_at
    ) VALUES ('completion-rule', 'completion-sub', 'bot_worker', ${botId}, ${projectId},
      'user', ${action}, 'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
      event_ids_json, source_refs_json, status, created_at, updated_at
    ) VALUES (${deliveryId}, 'completion-sub', 'completion-rule', 1, 'worker_execution', ${deliveryId},
      '[]', '[]', 'admitted', ${now}, ${now})
  `;
  const work = yield* WorkService;
  const initiator = { kind: "automation", deliveryId } as const;
  const receipt = yield* work.startWorker(
    {
      requestId: RequestId.make("automation-worker"),
      payload: {
        origin: {
          bindingId: null,
          conversationId: null,
          messageId: null,
          initiator,
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId,
        goal: "Automated work",
        completionCondition: "Provide a result",
        prompt: "Report the automated result",
      },
    },
    { ...initiator, authorize: () => Effect.succeed({}) },
  );
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return yield* decodeWorker(receipt.outcome.value);
});

const wakeScenarios = [
  "single",
  "coalesced",
  "coalesced with a revoked sibling",
  "clear",
  "resume",
  "room resume",
  "room unmounted before delegation",
  "room unmounted before resume",
  "room clear",
  "finished parent",
  "archived bot",
  "archived conversation",
  "automation",
  "switched Main segment",
  "projectless origin",
  "revoked cross-project grant",
  "cancelled worker",
] as const;

const runWakeScenario = Effect.fn("WorkerCompletionTest.runScenario")(function* (
  scenario: (typeof wakeScenarios)[number],
  pi: PiHarness,
  parentEntered: Promise<void>,
  workersEntered: Promise<void>,
  releaseParent: () => void,
  releaseWorkers: () => void,
) {
  const mixed = scenario === "coalesced with a revoked sibling";
  const projectless =
    mixed || scenario === "projectless origin" || scenario === "revoked cross-project grant";
  const paused =
    scenario === "clear" ||
    scenario === "resume" ||
    scenario === "room resume" ||
    scenario === "room unmounted before resume" ||
    scenario === "room clear";
  const clears = scenario === "clear" || scenario === "room clear";
  const revoked = scenario === "revoked cross-project grant";
  const { bot, room } = yield* startParent(pi, projectless, scenario.startsWith("room "));
  yield* runDaemonWithOptions({ concurrency: 8 }).pipe(Effect.forkScoped);
  yield* Effect.promise(() => parentEntered).pipe(Effect.timeout("15 seconds"));
  const orchestration = yield* InternalCommandWrites;
  const projectionReads = yield* ProjectionStoreV2;
  const auth = yield* SourceAuthorization;
  const work = yield* WorkService;
  const sql = yield* SqlClient.SqlClient;
  const readParent = projectionReads.getThreadProjection(threadId);
  const parent = (yield* readParent).runs[0]!;
  const caller = yield* auth.readLiveCallerByThread(threadId);
  if (caller?.conversationId == null) return yield* Effect.die("Expected an active Main binding");
  const children: ThreadId[] = [];
  if (scenario === "room unmounted before delegation" && room !== null) {
    yield* (yield* RoomCrudService).setProject({
      roomId: room.roomId,
      projectId: null,
      expectedRevision: room.revision,
    });
  }
  if (scenario === "automation") {
    children.push((yield* admitAutomationWorker(bot.botId)).childThreadId);
  } else {
    for (const index of scenario.startsWith("coalesced") ? [1, 2] : [1]) {
      const receipt = yield* work.startWorker(
        {
          requestId: RequestId.make(`wake-worker-${index}`),
          payload: {
            origin: {
              bindingId,
              conversationId: caller.conversationId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience:
                room === null
                  ? { kind: "bot_private", botId: bot.botId }
                  : { kind: "room", roomId: room.roomId },
            },
            responsibleBotId: bot.botId,
            projectId: mixed && index === 2 ? null : projectId,
            goal: `Worker ${index}`,
            completionCondition: "Provide a result",
            prompt: `Report Worker result ${index}`,
          },
        },
        { kind: "bot", caller, runId: parent.id },
      );
      if (scenario === "room unmounted before delegation") {
        expect(receipt.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
        expect(yield* sql`SELECT 1 FROM exodus_work_attempts`).toHaveLength(0);
        expect(pi.endpoint.requests).toHaveLength(1);
        releaseParent();
        return;
      }
      if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
      children.push((yield* decodeWorker(receipt.outcome.value)).childThreadId);
    }
  }
  yield* Effect.promise(() => workersEntered).pipe(Effect.timeout("15 seconds"));
  const assertNoTaskProjection = Effect.gen(function* () {
    const state = yield* readParent;
    expect(state.subagents).toEqual([]);
    expect(state.nodes.filter((node) => node.kind === "subagent")).toEqual([]);
    expect(state.turnItems.filter((item) => item.type === "subagent")).toEqual([]);
  });
  yield* assertNoTaskProjection;
  for (const child of children) {
    expect(yield* (yield* DelegationRecovery).delegatedTaskResultPending(child)).toBe(true);
  }
  if (scenario === "cancelled worker") {
    const attempt = yield* readWorkAttemptByChildThreadInTx(children[0]!);
    const item = attempt === undefined ? undefined : yield* readWorkItemInTx(attempt.workItemId);
    if (item === undefined) return yield* Effect.die("Expected admitted Worker");
    const cancelled = yield* work.dispatch({
      command: WorkCancelCommand,
      requestId: RequestId.make("cancel-completion-worker"),
      payload: { workItemId: item.workItemId, expectedVersion: item.version },
    });
    expect(cancelled.outcome.kind).toBe("success");
  }
  if (paused) {
    yield* orchestration({
      type: "thread.stop",
      commandId: CommandId.make("pause-completion-parent"),
      threadId,
    });
  }
  const archived = scenario === "archived bot" || scenario === "archived conversation";
  if (scenario === "archived bot") {
    yield* sql`UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${bot.botId}`;
  }
  if (scenario === "archived conversation") {
    yield* sql`
      UPDATE exodus_threads
      SET payload_json = json_set(payload_json, '$.archivedAt', ${now})
      WHERE thread_id = ${threadId}
    `;
  }
  if (scenario === "switched Main segment") {
    const nextBindingId = BindingId.make("next-completion-binding");
    yield* insertBinding({
      bindingId: nextBindingId,
      conversationId: caller.conversationId,
      botId: bot.botId,
      kind: "bot_main",
      generation: 2,
      projectId,
      threadId: ThreadId.make("next-main-segment"),
    });
    yield* sql`
      UPDATE exodus_current_bindings SET binding_id = ${nextBindingId}, version = version + 1
      WHERE binding_id = ${bindingId}
    `;
  }
  if (revoked || mixed) {
    yield* sql`
      UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1
      WHERE bot_id = ${bot.botId} AND project_id = ${projectId}
    `;
  }
  if (scenario === "finished parent") {
    releaseParent();
    yield* waitForParent((state) => state.runs[0]?.status === "completed");
  }
  // Cancellation must stop a Worker whose model reply is still pending; releasing
  // the reply here would race the stop and let a late completed result win.
  if (scenario !== "cancelled worker") releaseWorkers();
  for (const child of children) {
    yield* waitForWork(child);
    if (!revoked && !(mixed && child === children[0]) && scenario !== "cancelled worker") {
      const attempt = yield* readWorkAttemptByChildThreadInTx(child);
      if (attempt?.result === null || attempt === undefined)
        return yield* Effect.die("Expected result");
      const result = yield* lookupFormalSource(attempt.result.sourceId);
      expect(result).toMatchObject({
        owner: { kind: "restricted_work", workItemId: attempt.workItemId },
        author: {
          kind: "worker",
          attemptId: attempt.attemptId,
          responsibleBotId: bot.botId,
          dispatchedByBotId: scenario === "automation" ? null : bot.botId,
        },
      });
    }
  }
  yield* assertNoTaskProjection;
  for (const child of children) {
    expect(yield* (yield* DelegationRecovery).delegatedTaskResultPending(child)).toBe(false);
    const childState = yield* projectionReads.getThreadProjection(child);
    expect(childState.subagents).toEqual([]);
  }
  const wakes = (state: Effect.Success<typeof readParent>) =>
    state.messages.filter((message) => message.delegatedCompletion !== undefined);
  if (revoked || mixed) {
    const denied = yield* readWorkAttemptByChildThreadInTx(children[0]!);
    const taskId = denied?.delegatedTaskId;
    if (taskId == null) return yield* Effect.die("Expected denied Worker identity");
    const dismissed = yield* waitForParent(
      (state) =>
        state.runs
          .find((run) => run.id === parent.id)
          ?.delegatedCompletion?.dismissedTaskIds?.includes(taskId) === true,
    );
    const cohort = dismissed.runs.find((run) => run.id === parent.id)?.delegatedCompletion;
    expect(cohort?.disposition).toBe("open");
    expect(cohort?.dismissedTaskIds).toEqual([taskId]);
    yield* (yield* DelegationRecovery).recoverDelegatedTasks;
  }
  const disposed = archived;
  if (disposed || revoked || scenario === "automation") {
    const terminal = disposed
      ? yield* waitForParent(
          (state) =>
            state.runs.find((run) => run.id === parent.id)?.delegatedCompletion?.disposition ===
            "disposed",
        )
      : yield* readParent;
    expect(wakes(terminal)).toHaveLength(0);
    expect(terminal.runs.map((run) => run.id)).toEqual([parent.id]);
    if (scenario === "automation") expect(terminal.subagents).toHaveLength(0);
    expect(pi.endpoint.requests).toHaveLength(children.length + 1);
    releaseParent();
    return;
  }

  const queued = yield* waitForParent(
    (state) =>
      wakes(state)[0]?.delegatedCompletion?.taskIds.length === (mixed ? 1 : children.length),
  );
  expect(wakes(queued)).toHaveLength(1);
  if (mixed) {
    const allowed = yield* readWorkAttemptByChildThreadInTx(children[1]!);
    expect(wakes(queued)[0]?.delegatedCompletion?.taskIds).toEqual([allowed?.delegatedTaskId]);
  }
  yield* assertNoTaskProjection;
  yield* (yield* DelegationRecovery).recoverDelegatedTasks;
  expect(wakes(yield* readParent)).toHaveLength(1);
  const wakeId = wakes(queued)[0]!.id;
  if (scenario !== "finished parent") {
    expect(queued.runs.find((run) => run.userMessageId === wakeId)?.status).toBe("queued");
    expect(pi.endpoint.requests).toHaveLength(children.length + 1);
  }
  if (room !== null) {
    yield* reconcileFinishedRoomReplies({ roomId: room.roomId });
    expect(
      yield* sql`SELECT body_text FROM exodus_room_messages WHERE room_id = ${room.roomId}`,
    ).toEqual([]);
  }
  releaseParent();
  if (paused) {
    const released = yield* waitForParent(({ thread }) => {
      const status = thread.queuePause?.hold?.steerClear.status;
      return status !== undefined && status !== "pending" && status !== "returning";
    });
    const pause = released.thread.queuePause!;
    expect(pause.hold).not.toBeNull();
    if (scenario === "room unmounted before resume" && room !== null) {
      yield* (yield* RoomCrudService).setProject({
        roomId: room.roomId,
        projectId: null,
        expectedRevision: room.revision,
      });
    }
    yield* orchestration({
      type: clears ? "queue.clear" : "queue.resume",
      commandId: CommandId.make("release-completion-parent"),
      threadId,
      expectedPauseVersion: pause.version,
    });
    if (clears || scenario === "room unmounted before resume") {
      const cleared = yield* waitForParent((state) =>
        state.runs.some((run) => run.userMessageId === wakeId && run.status === "cancelled"),
      );
      expect(cleared.runs.find((run) => run.userMessageId === wakeId)?.status).toBe("cancelled");
      expect(
        cleared.runs.find((run) => run.id === parent.id)?.delegatedCompletion?.delivery,
      ).toBeNull();
      yield* (yield* DelegationRecovery).recoverDelegatedTasks;
      expect(wakes(yield* readParent)).toHaveLength(1);
      expect(pi.endpoint.requests).toHaveLength(children.length + 1);
      return;
    }
  }
  const finished = yield* waitForParent((state) =>
    state.runs.some((run) => run.userMessageId === wakeId && run.status === "completed"),
  );
  expect(wakes(finished)).toHaveLength(1);
  // Startup and duplicate post-commit repair must consume the same durable ownership.
  yield* (yield* DelegationRecovery).recoverDelegatedTasks;
  for (const child of children) yield* (yield* DelegationRecovery).recoverDelegatedTask(child);
  yield* assertNoTaskProjection;
  expect(wakes(yield* readParent)).toHaveLength(1);
  const wake = finished.runs.find((run) => run.userMessageId === wakeId)!;
  if (room !== null) {
    yield* reconcileFinishedRoomReplies({ roomId: room.roomId });
    expect(
      yield* sql`
      SELECT body_text AS body, author_bot_id AS author, native_run_id AS runId
      FROM exodus_room_messages WHERE room_id = ${room.roomId}
    `,
    ).toEqual([{ body: "Completion report.", author: bot.botId, runId: wake.id }]);
  }
  const snapshot = yield* readExecutionSnapshot({ runId: wake.id });
  expect(snapshot?.bindingId).toBe(bindingId);
  if (projectless) {
    expect(snapshot?.projectId).toBeNull();
    expect(snapshot?.allowedToolIds).toContain(ToolId.make("mcp__exodus__task_status"));
  }
  expect(pi.endpoint.requests).toHaveLength(children.length + 2);
});

it.live.each(wakeScenarios)(
  "delivers Worker completion without task projections through native Pi for %s",
  (scenario) =>
    Effect.gen(function* () {
      const parentEntered = Promise.withResolvers<void>();
      const workersEntered = Promise.withResolvers<void>();
      const parent = Promise.withResolvers<void>();
      const workers = Promise.withResolvers<void>();
      const workerCount = scenario.startsWith("coalesced") ? 2 : 1;
      let requestsEntered = 0;
      const workerReply = {
        chunks: [{ text: "Worker finished." }],
        beforeReply: () => {
          if (++requestsEntered === workerCount) workersEntered.resolve();
          return workers.promise;
        },
      };
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [{ text: "Parent finished." }],
            beforeReply: () => {
              parentEntered.resolve();
              return parent.promise;
            },
          },
          ...Array.from({ length: workerCount }, () => workerReply),
          { chunks: [{ text: "Completion report." }] },
        ],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          parent.resolve();
          workers.resolve();
        }),
      );
      yield* runWakeScenario(
        scenario,
        pi,
        parentEntered.promise,
        workersEntered.promise,
        parent.resolve,
        workers.resolve,
      ).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
    }).pipe(Effect.provide(piTestServices)),
);
