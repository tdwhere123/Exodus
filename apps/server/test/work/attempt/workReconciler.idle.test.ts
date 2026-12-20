import { mockWorkThreadCommands } from "../../testkit/work/workThreadCommands.ts";
import { assert, it } from "@effect/vitest";
import {
  ExecutionSnapshotId,
  ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import {
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementService,
} from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as StartupBarriers from "../../../src/execution/recovery/startupBarriers.ts";
import { PersistenceSqlError } from "../../../src/platform/sqlite/Errors.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import {
  cancelWorkItemInTx,
  markAttemptDispatchUnknownInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import { reconcileWorkOnStartup } from "../../../src/work/attempt/workRecovery.ts";
import {
  readAttemptAdmissionInTx,
  settleAttemptInTx,
} from "../../../src/work/attempt/attemptSettlement.ts";
import { recordConfirmedOriginObligationInTx } from "../../../src/work/attempt/originConfirmation.ts";
import { localWorkerResultPending } from "../../../src/execution/engine/commands/delegation/workerCompletionEvidence.ts";
import { workerPromptMessageId } from "../../../src/work/result/workCompletion.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const botId = BotId.make("bot-idle-reconciler");
const origin = {
  conversationId: ConversationId.make("conv-idle-reconciler"),
  bindingId: BindingId.make("bind-idle-origin"),
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};
const originThreadId = ThreadId.make("thread-idle-origin");

const originDispatchUnavailable = new ThreadManagementProviderInstanceDisabledError({
  projectId: ProjectId.make("project-idle-reconciler"),
  instanceId: ProviderInstanceId.make("pi"),
});

const asDispatch = (
  dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<void, ThreadManagementProviderInstanceDisabledError>,
): ThreadManagementService["Service"]["dispatch"] =>
  dispatch as ThreadManagementService["Service"]["dispatch"];

const seedPlatform = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${botId}, 'Orchid', 'sage', 'active', 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (${origin.conversationId}, 'main', ${botId}, NULL, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${origin.bindingId}, ${origin.conversationId}, ${botId}, 'bot_main', 1, NULL,
      '/scratch', ${originThreadId}, 'valid', 1, ${t1}, ${t1}
    )
  `;
});

const makeCountingDatabaseLayer = (counts: { workPollQueries: number }) => {
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const countingSql = Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function* () {
      const real = yield* SqlClient.SqlClient;
      return new Proxy(real, {
        apply(target, thisArg, argArray) {
          const first = argArray[0];
          const text = Array.isArray(first)
            ? first.join(" ")
            : typeof first === "string"
              ? first
              : "";
          if (
            text.includes("exodus_work_origin_confirmations") ||
            text.includes("exodus_work_attempts")
          ) {
            counts.workPollQueries += 1;
          }
          return Reflect.apply(target, thisArg, argArray);
        },
      });
    }),
  ).pipe(Layer.provide(sqlite));
  return OrchestrationEventStore.layer.pipe(Layer.provideMerge(countingSql));
};

const advanceSeconds = (seconds: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < seconds; i += 1) {
      yield* TestClock.adjust("1 second");
    }
  });

const waitForEffects = Effect.gen(function* () {
  for (let i = 0; i < 6; i += 1) {
    yield* Effect.yieldNow;
  }
});

const runIdleWindowCheck = (withScheduler: boolean) =>
  Effect.gen(function* () {
    const counts = { workPollQueries: 0 };
    const dbLayer = makeCountingDatabaseLayer(counts);
    const threads = mockWorkThreadCommands({
      dispatch: asDispatch(() => Effect.void),
    });
    const barriersLayer = StartupBarriers.layer;
    const baseReconciler = workReconcilerLayer.pipe(
      Layer.provide(threads),
      Layer.provide(barriersLayer),
    );
    const fullLayer = Layer.mergeAll(
      withScheduler ? baseReconciler.pipe(Layer.provide(Scheduler.layer)) : baseReconciler,
      barriersLayer,
    );

    yield* Effect.gen(function* () {
      yield* seedPlatform;
      yield* Effect.gen(function* () {
        const barriers = yield* StartupBarriers.StartupBarrierRegistry;
        yield* barriers.loadBarriers();
        yield* barriers.markReady;
        yield* TestClock.adjust("50 millis");
        yield* waitForEffects;
        counts.workPollQueries = 0;

        yield* advanceSeconds(65);
        yield* waitForEffects;
        assert.equal(
          counts.workPollQueries,
          0,
          `expected 0 idle work poll queries (withScheduler=${withScheduler})`,
        );
      }).pipe(Effect.provide(fullLayer));
    }).pipe(Effect.provide(dbLayer));
  });

it.effect("executes zero polling wakeups when idle over 65 seconds without Scheduler", () =>
  runIdleWindowCheck(false),
);

it.effect("executes zero polling wakeups when idle over 65 seconds with Scheduler", () =>
  runIdleWindowCheck(true),
);

const seedRunningWorker = Effect.fn("seedRunningWorker")(function* (key: string, taskId?: NodeId) {
  const sql = yield* SqlClient.SqlClient;
  const childBindingId = BindingId.make(`bind-child-${key}`);
  const childThreadId = ThreadId.make(`thread-child-${key}`);
  const snapshotId = ExecutionSnapshotId.make(`snap-child-${key}`);
  const runId = RunId.make(`run-child-${key}`);

  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${childBindingId}, ${origin.conversationId}, ${botId}, 'ephemeral_worker', 1, NULL,
      '/isolated', ${childThreadId}, 'valid', 1, ${t1}, ${t1}
    )
  `;
  yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
    VALUES (${snapshotId}, ${JSON.stringify({ snapshotId, bindingId: childBindingId, bindingGeneration: 1, t3ThreadId: childThreadId })}, ${runId})
  `;
  const created = yield* createWorkItemWithInitialAttemptInTx({
    workItemId: WorkItemId.make(`work-${key}`),
    goal: "Check idle wakeup",
    completionCondition: "Settle and confirm",
    origin,
    responsibleBotId: botId,
    projectId: null,
    attemptId: WorkAttemptId.make(`attempt-${key}`),
    bindingId: childBindingId,
    childThreadId,
    launchMode: taskId ? "parent_run_delegation" : "idle_standalone",
    parentRunId: taskId ? RunId.make("parent-run") : null,
    delegatedTaskId: taskId ?? null,
    executionSnapshotId: snapshotId,
    now: t1,
  });
  yield* recordConfirmedOriginObligationInTx(created.attempt.attemptId);
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
    ) VALUES (${runId}, ${childThreadId}, 1, 'pi', 'running', ${t1}, ${JSON.stringify({ userMessageId: workerPromptMessageId(created.attempt.attemptId, created.attempt.launchMode, snapshotId) })}, 'pi')
  `;
  return {
    childThreadId,
    runId,
    attemptId: created.attempt.attemptId,
    workItemId: created.workItem.workItemId,
  };
});

it.effect(
  "wakes immediately on attempt submission/settlement, retries actionable owed confirmations, and returns to zero idle ticks",
  () =>
    Effect.gen(function* () {
      const counts = { workPollQueries: 0 };
      const dbLayer = makeCountingDatabaseLayer(counts);
      let failOriginDispatch = true;
      const delivered: string[] = [];
      const threads = mockWorkThreadCommands({
        dispatch: asDispatch((command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          if (failOriginDispatch) {
            failOriginDispatch = false;
            return Effect.fail(originDispatchUnavailable);
          }
          delivered.push(String(command.messageId));
          return Effect.void;
        }),
      });
      const barriersLayer = StartupBarriers.layer;
      const fullLayer = Layer.mergeAll(
        workReconcilerLayer.pipe(
          Layer.provide(threads),
          Layer.provide(barriersLayer),
          Layer.provide(Scheduler.layer),
        ),
        barriersLayer,
      );

      yield* Effect.gen(function* () {
        yield* seedPlatform;
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore.OrchestrationEventStore;
        const { childThreadId, runId, attemptId } = yield* seedRunningWorker("wake");

        yield* Effect.gen(function* () {
          const barriers = yield* StartupBarriers.StartupBarrierRegistry;
          yield* barriers.loadBarriers();
          yield* barriers.markReady;
          yield* TestClock.adjust("2 seconds");
          yield* waitForEffects;
          counts.workPollQueries = 0;

          // While the attempt is running and only has a 'confirmed' (non-actionable until terminal)
          // obligation, idle sweeps must sleep completely.
          yield* advanceSeconds(30);
          yield* waitForEffects;
          assert.equal(counts.workPollQueries, 0);
          assert.deepEqual(delivered, []);

          // Transition run to completed; settle fails origin dispatch once, then retry clears it.
          const msgId = MessageId.make("msg-child-result");
          yield* sql`
            UPDATE exodus_runs SET status = 'completed' WHERE run_id = ${runId}
          `;
          yield* sql`
            INSERT INTO exodus_messages (
              message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (${msgId}, ${childThreadId}, ${runId}, 'assistant', 0, ${t1}, ${t1}, ${JSON.stringify({ text: "done" })})
          `;
          const reconciler = yield* WorkReconciler;
          yield* reconciler.settle(childThreadId);
          assert.equal((yield* readWorkAttemptInTx(attemptId))?.phase, "result_committed");

          yield* events.notifyExodusCommitted;
          yield* TestClock.adjust("1 second");
          yield* waitForEffects;
          assert.equal(delivered.length, 1);

          // Once delivered, idle sweeps must drop back to 0 polling wakeups.
          counts.workPollQueries = 0;
          yield* advanceSeconds(30);
          yield* waitForEffects;
          assert.equal(counts.workPollQueries, 0);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(dbLayer));
    }),
);

it.effect("reconciles unresolved attempts on startup recovery without lingering polling", () =>
  Effect.gen(function* () {
    const counts = { workPollQueries: 0 };
    const dbLayer = makeCountingDatabaseLayer(counts);
    const delivered: string[] = [];
    const threads = mockWorkThreadCommands({
      dispatch: asDispatch((command) => {
        if (command.type === "message.dispatch") {
          delivered.push(String(command.messageId));
        }
        return Effect.void;
      }),
    });
    const barriersLayer = StartupBarriers.layer;
    const fullLayer = Layer.mergeAll(
      workReconcilerLayer.pipe(
        Layer.provide(threads),
        Layer.provide(barriersLayer),
        Layer.provide(Scheduler.layer),
      ),
      barriersLayer,
    );

    yield* Effect.gen(function* () {
      yield* seedPlatform;
      const sql = yield* SqlClient.SqlClient;
      const childBindingId = BindingId.make("bind-startup-rec");
      const childThreadId = ThreadId.make("thread-startup-rec");
      const snapshotId = ExecutionSnapshotId.make("snap-startup-rec");
      const runId = RunId.make("run-startup-rec");
      const attemptId = WorkAttemptId.make("attempt-startup-rec");

      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${childBindingId}, ${origin.conversationId}, ${botId}, 'ephemeral_worker', 1, NULL,
          '/isolated', ${childThreadId}, 'valid', 1, ${t1}, ${t1}
        )
      `;
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
        VALUES (${snapshotId}, ${JSON.stringify({ snapshotId, bindingId: childBindingId, bindingGeneration: 1, t3ThreadId: childThreadId })}, ${runId})
      `;
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: WorkItemId.make("work-startup-rec"),
        goal: "Recover unresolved run",
        completionCondition: "Settle on startup",
        origin,
        responsibleBotId: botId,
        projectId: null,
        attemptId,
        bindingId: childBindingId,
        childThreadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        executionSnapshotId: snapshotId,
        now: t1,
      });
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (${runId}, ${childThreadId}, 1, 'pi', 'completed', ${t1}, ${JSON.stringify({ userMessageId: `worker-prompt-${attemptId}` })}, 'pi')
      `;
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (${MessageId.make("msg-startup")}, ${childThreadId}, ${runId}, 'assistant', 0, ${t1}, ${t1}, ${JSON.stringify({ text: "recovered" })})
      `;

      yield* Effect.gen(function* () {
        const barriers = yield* StartupBarriers.StartupBarrierRegistry;
        yield* barriers.loadBarriers();
        yield* barriers.markReady;
        yield* TestClock.adjust("2 seconds");
        yield* waitForEffects;
        assert.equal((yield* readWorkAttemptInTx(attemptId))?.phase, "result_committed");

        counts.workPollQueries = 0;
        yield* advanceSeconds(60);
        yield* waitForEffects;
        assert.equal(counts.workPollQueries, 0);
      }).pipe(Effect.provide(fullLayer));
    }).pipe(Effect.provide(dbLayer));
  }),
);

it.effect(
  "resumes after a lost subscription and settles the next worker despite a pending stop",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const stopping = yield* seedRunningWorker("stopping");
      const finishing = yield* seedRunningWorker("finishing");
      const initial = yield* events.latestApplicationSequence;
      const cursors: number[] = [];
      let closed = 0;
      let stops = 0;
      const delivered: string[] = [];
      const threads = mockWorkThreadCommands({
        dispatch: asDispatch((command) => {
          if (command.type === "thread.stop") {
            stops++;
            return Effect.fail(originDispatchUnavailable);
          }
          if (command.type === "message.dispatch") delivered.push(String(command.messageId));
          return Effect.void;
        }),
      });
      const interruptedStore: OrchestrationEventStore.OrchestrationEventStore["Service"] = {
        ...events,
        streamApplicationEvents(input) {
          return interruptedStore.streamProjectedApplicationEvents({
            ...input,
            project: (stored) => stored,
          });
        },
        streamProjectedApplicationEvents(input) {
          cursors.push(input.afterSequence ?? 0);
          const stream = events.streamProjectedApplicationEvents(input);
          const source =
            cursors.length === 1
              ? stream.pipe(
                  Stream.take(1),
                  Stream.concat(Stream.fail(new PersistenceSqlError({ operation: "buffer" }))),
                )
              : stream;
          return source.pipe(
            Stream.ensuring(
              Effect.sync(() => {
                closed++;
              }),
            ),
          );
        },
      };

      yield* Effect.gen(function* () {
        yield* advanceSeconds(2);
        yield* cancelWorkItemInTx({ workItemId: stopping.workItemId, expectedVersion: null });
        yield* sql`
          UPDATE exodus_runs SET status = 'completed'
          WHERE run_id = ${finishing.runId}
        `;
        yield* sql`
          INSERT INTO exodus_messages (
            message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            'msg-result', ${finishing.childThreadId}, ${finishing.runId}, 'assistant',
            0, ${t1}, ${t1}, ${JSON.stringify({ text: "done" })}
          )
        `;
        const now = yield* DateTime.now;
        const instanceId = ProviderInstanceId.make("pi");
        const stored = yield* events.appendAgentEvents({
          events: [stopping, finishing].map<OrchestrationV2DomainEvent>(
            ({ runId, childThreadId }) => ({
              id: EventId.make(`event:${runId}`),
              type: "run.updated",
              threadId: childThreadId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: childThreadId,
                ordinal: 1,
                providerInstanceId: instanceId,
                modelSelection: ModelSelection.make({ instanceId, model: "test" }),
                providerThreadId: null,
                userMessageId: MessageId.make(`msg:${runId}`),
                rootNodeId: null,
                activeAttemptId: null,
                status: runId === stopping.runId ? "running" : "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: runId === stopping.runId ? null : now,
                checkpointId: null,
                contextHandoffId: null,
              },
            }),
          ),
        });
        yield* events.publishCommitted(stored);
        yield* advanceSeconds(5);
        assert.isAtLeast(stops, 2);
        assert.notEqual(
          (yield* readWorkAttemptInTx(stopping.attemptId))?.phase,
          "result_committed",
        );
        assert.equal((yield* readWorkAttemptInTx(finishing.attemptId))?.phase, "result_committed");
        assert.deepEqual(cursors, [initial, stored[0]!.sequence]);
        assert.lengthOf(delivered, 1);
        assert.equal(closed, 1);
      }).pipe(
        Effect.provide(workReconcilerLayer.pipe(Layer.provide(threads))),
        Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, interruptedStore),
      );
      yield* advanceSeconds(2);
      assert.equal(closed, 2);
      assert.lengthOf(cursors, 2);
    }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

const seedQuestion = Effect.fn("seedQuestion")(function* (
  childThreadId: ThreadId,
  runId: RunId,
  status: "pending" | "resolved",
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_runtime_interactions (runtime_request_id, thread_id, node_id, run_id, kind, status, created_at, payload_json)
    VALUES ('question', ${childThreadId}, 'question-node', ${runId}, 'user_input', ${status}, ${t1},
      '{"responseCapability":{"type":"message"}}')
  `;
});

it.effect("requires the original prompt and never replaces the admitted Run", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* seedRunningWorker("identity");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_runs SET payload_json = '{"userMessageId":"unrelated"}' WHERE run_id = ${worker.runId}`;
    let attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
    assert.equal((yield* readAttemptAdmissionInTx(attempt)).confirmed, false);
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.runId, null);
    yield* sql`UPDATE exodus_runs SET payload_json = ${JSON.stringify({ userMessageId: `worker-prompt-${worker.attemptId}` })} WHERE run_id = ${worker.runId}`;
    yield* settleAttemptInTx(attempt, t1);
    attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
    assert.equal(attempt.runId, worker.runId);
    yield* sql`UPDATE exodus_execution_snapshots SET run_id = 'unrelated-run' WHERE snapshot_id = ${attempt.executionSnapshotId}`;
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.runId, worker.runId);
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "result_pending");
  }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

it.effect("accepts a dispatch receipt without inventing a Run before it is visible", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* seedRunningWorker("receipt");
    const sql = yield* SqlClient.SqlClient;
    const attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
    yield* sql`DELETE FROM exodus_runs WHERE run_id = ${worker.runId}`;
    yield* sql`UPDATE exodus_execution_snapshots SET run_id = NULL WHERE snapshot_id = ${attempt.executionSnapshotId}`;
    yield* sql`
      INSERT INTO exodus_effect_outbox (effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at)
      VALUES ('receipt-effect', 'receipt-command', ${worker.childThreadId}, 'exodus.native.dispatch',
        ${JSON.stringify({ snapshotId: attempt.executionSnapshotId, message: { worker: { attemptId: worker.attemptId } } })},
        'running', ${t1}, ${t1}, ${t1})
    `;
    yield* sql`
      INSERT INTO exodus_command_receipts (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
      VALUES ('server:exodus:dispatch:receipt-effect', 'thread', ${worker.childThreadId}, 'message.dispatch', ${t1}, 0, 'accepted', NULL)
    `;
    assert.deepEqual(yield* readAttemptAdmissionInTx(attempt), { confirmed: true, runId: null });
    yield* cancelWorkItemInTx({ workItemId: worker.workItemId, expectedVersion: null });
    assert.notEqual((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "result_committed");
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.runId, null);
    assert.notEqual((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "result_committed");
    yield* sql`UPDATE exodus_command_receipts SET status = 'rejected' WHERE command_id = 'server:exodus:dispatch:receipt-effect'`;
    assert.deepEqual(yield* readAttemptAdmissionInTx(attempt), { confirmed: false, runId: null });
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.terminalOutcome, "cancelled");
    assert.isFalse(yield* localWorkerResultPending(sql, worker.childThreadId));
  }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

it.effect(
  "requires response lineage for continuation settlement and preserves the admission Run",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const worker = yield* seedRunningWorker("lineage");
      const sql = yield* SqlClient.SqlClient;
      const attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
      yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
      SELECT 'worker-response:' || snapshot_id || ':answer-command',
        json_set(snapshot_json, '$.snapshotId', 'worker-response:' || snapshot_id || ':answer-command'), 'continuation-run'
      FROM exodus_execution_snapshots WHERE snapshot_id = ${attempt.executionSnapshotId}
    `;
      yield* sql`
      INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id)
      VALUES ('continuation-run', ${worker.childThreadId}, 2, 'pi', 'failed', ${t1}, '{"userMessageId":"async-answer:question"}', 'pi')
    `;
      yield* reconcileWorkOnStartup();
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "result_pending");
      yield* seedQuestion(worker.childThreadId, worker.runId, "resolved");
      yield* sql`
      INSERT INTO exodus_command_receipts (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
      VALUES ('answer-command', 'thread', ${worker.childThreadId}, 'runtime-request.respond', ${t1}, 0, 'accepted', NULL)
    `;
      yield* settleAttemptInTx((yield* readWorkAttemptInTx(worker.attemptId))!, t1);
      const settled = (yield* readWorkAttemptInTx(worker.attemptId))!;
      assert.equal(settled.phase, "result_committed");
      assert.equal(settled.terminalOutcome, "failed");
      assert.equal(settled.runId, worker.runId);
      yield* reconcileWorkOnStartup();
      assert.deepEqual(yield* readWorkAttemptInTx(worker.attemptId), settled);
    }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

it.effect(
  "preserves the admitted delegation identity through settlement and startup recovery",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const taskId = NodeId.make("node:admitted-worker-task");
      const worker = yield* seedRunningWorker("frozen-delegation", taskId);
      const sql = yield* SqlClient.SqlClient;
      const attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
      yield* sql`UPDATE exodus_runs SET status = 'failed' WHERE run_id = ${worker.runId}`;
      yield* settleAttemptInTx(attempt, t1);
      const settled = (yield* readWorkAttemptInTx(worker.attemptId))!;
      assert.equal(settled.delegatedTaskId, taskId);
      assert.equal(settled.runId, worker.runId);
      assert.equal(settled.terminalOutcome, "failed");
      assert.isFalse(yield* localWorkerResultPending(sql, worker.childThreadId, taskId));
      assert.isTrue(
        yield* localWorkerResultPending(sql, worker.childThreadId, NodeId.make("node:other-task")),
      );
      yield* reconcileWorkOnStartup();
      assert.deepEqual(yield* readWorkAttemptInTx(worker.attemptId), settled);
    }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

it.effect("keeps pending message questions as a terminal fence online and after restart", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* seedRunningWorker("question-fence");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_runs SET status = 'failed' WHERE run_id = ${worker.runId}`;
    yield* seedQuestion(worker.childThreadId, worker.runId, "pending");
    yield* settleAttemptInTx((yield* readWorkAttemptInTx(worker.attemptId))!, t1);
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "result_pending");
    assert.isTrue(yield* localWorkerResultPending(sql, worker.childThreadId));
    yield* sql`UPDATE exodus_runtime_interactions SET status = 'resolved' WHERE runtime_request_id = 'question'`;
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.terminalOutcome, "failed");
    assert.isFalse(yield* localWorkerResultPending(sql, worker.childThreadId));
    // A late message question fences a committed result without reconstructing task progress.
    yield* sql`UPDATE exodus_runtime_interactions SET status = 'pending' WHERE runtime_request_id = 'question'`;
    assert.isTrue(yield* localWorkerResultPending(sql, worker.childThreadId));
  }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);

it.effect("keeps an unknown dispatch recoverable when cancelled before its Run appears", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* seedRunningWorker("late-cancel");
    const sql = yield* SqlClient.SqlClient;
    const attempt = (yield* readWorkAttemptInTx(worker.attemptId))!;
    yield* sql`UPDATE exodus_execution_snapshots SET run_id = NULL WHERE snapshot_id = ${attempt.executionSnapshotId}`;
    yield* markAttemptDispatchUnknownInTx({ attemptId: worker.attemptId, now: t1 });
    yield* cancelWorkItemInTx({ workItemId: worker.workItemId, expectedVersion: null });
    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
    assert.isTrue(yield* localWorkerResultPending(sql, worker.childThreadId));
    yield* sql`UPDATE exodus_execution_snapshots SET run_id = ${worker.runId} WHERE snapshot_id = ${attempt.executionSnapshotId}`;
    yield* sql`UPDATE exodus_runs SET status = 'interrupted' WHERE run_id = ${worker.runId}`;
    yield* reconcileWorkOnStartup();
    const recovered = (yield* readWorkAttemptInTx(worker.attemptId))!;
    assert.equal(recovered.runId, worker.runId);
    assert.equal(recovered.terminalOutcome, "interrupted");
    assert.isTrue(recovered.isArchivedLateResult);
    assert.isFalse(yield* localWorkerResultPending(sql, worker.childThreadId));
    yield* reconcileWorkOnStartup();
    assert.deepEqual(yield* readWorkAttemptInTx(worker.attemptId), recovered);
    assert.isFalse(yield* localWorkerResultPending(sql, worker.childThreadId));
  }).pipe(Effect.provide(makeCountingDatabaseLayer({ workPollQueries: 0 }))),
);
