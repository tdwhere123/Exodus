import { assert, it } from "@effect/vitest";
import {
  ExecutionSnapshotId,
  type OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import {
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementService,
} from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as StartupBarriers from "../../../src/execution/recovery/startupBarriers.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import { recordConfirmedOriginObligationInTx } from "../../../src/work/attempt/originConfirmation.ts";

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
    const threads = Layer.mock(ThreadManagementService)({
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

it.effect(
  "wakes immediately on attempt submission/settlement, retries actionable owed confirmations, and returns to zero idle ticks",
  () =>
    Effect.gen(function* () {
      const counts = { workPollQueries: 0 };
      const dbLayer = makeCountingDatabaseLayer(counts);
      let failOriginDispatch = true;
      const delivered: string[] = [];
      const threads = Layer.mock(ThreadManagementService)({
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
        const childBindingId = BindingId.make("bind-child-wake");
        const childThreadId = ThreadId.make("thread-child-wake");
        const snapshotId = ExecutionSnapshotId.make("snap-child-wake");
        const runId = RunId.make("run-child-wake");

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
          workItemId: WorkItemId.make("work-wake"),
          goal: "Check idle wakeup",
          completionCondition: "Settle and confirm",
          origin,
          responsibleBotId: botId,
          projectId: null,
          attemptId: WorkAttemptId.make("attempt-wake"),
          bindingId: childBindingId,
          childThreadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          executionSnapshotId: snapshotId,
          now: t1,
        });
        yield* recordConfirmedOriginObligationInTx(created.attempt.attemptId);
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
          ) VALUES (${runId}, ${childThreadId}, 1, 'pi', 'running', ${t1}, '{}', 'pi')
        `;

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
            UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE run_id = ${runId}
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (${msgId}, ${childThreadId}, ${runId}, 'assistant', 0, ${t1}, ${t1}, ${JSON.stringify({ text: "done" })})
          `;
          const reconciler = yield* WorkReconciler;
          yield* reconciler.settle(childThreadId);
          assert.equal(
            (yield* readWorkAttemptInTx(created.attempt.attemptId))?.phase,
            "result_committed",
          );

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
    const threads = Layer.mock(ThreadManagementService)({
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
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (${runId}, ${childThreadId}, 1, 'pi', 'completed', ${t1}, '{}', 'pi')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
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
