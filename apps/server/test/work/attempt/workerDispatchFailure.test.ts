import { assert, it } from "@effect/vitest";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  ProjectId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { OrchestratorCommandPreviouslyRejectedError } from "../../../src/execution/engine/commands/router/errors.ts";
import { RuntimePolicyResolveError } from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import {
  dispatchFailureAction,
  observableWorkerDelivery,
} from "../../../src/work/attempt/workReconciler.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  listWorkDeliveriesForItemInTx,
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  recordDeliveryObservedByRunInTx,
} from "../../../src/work/item/workStore.ts";

const providerInstanceId = "pi" as never;
const projectId = ProjectId.make("project-1");

it("keeps a lookup failure retryable and fails a missing record or an explicit rejection", () => {
  const missing = new RuntimePolicyResolveError({
    projectId,
    providerInstanceId,
    reason: "missing_record",
    cause: "Missing isolated worker cwd.",
  });
  const rejected = new OrchestratorCommandPreviouslyRejectedError({
    commandId: CommandId.make("server:exodus:dispatch:effect-1"),
    commandType: "message.dispatch",
    detail: "Worker execution was rejected",
  });
  const readFailed = new RuntimePolicyResolveError({
    projectId,
    providerInstanceId,
    reason: "snapshot_read",
    cause: "Missing isolated worker cwd.",
  });
  assert.deepEqual(dispatchFailureAction(missing, true), {
    action: "fail",
    reason: "Missing isolated worker cwd.",
  });
  assert.deepEqual(dispatchFailureAction(rejected, true), {
    action: "fail",
    reason: "Worker execution was rejected.",
  });
  assert.deepEqual(dispatchFailureAction({ cause: readFailed }, true), { action: "retry" });
  assert.deepEqual(
    dispatchFailureAction(
      { reason: "missing_record", cause: "Missing isolated worker cwd." },
      true,
    ),
    { action: "retry" },
  );
  assert.deepEqual(
    dispatchFailureAction(
      new RuntimePolicyResolveError({
        projectId,
        providerInstanceId,
        reason: "storage",
        cause: new Error("sqlite busy"),
      }),
      true,
    ),
    { action: "retry" },
  );
  assert.deepEqual(
    dispatchFailureAction(
      new RuntimePolicyResolveError({
        projectId,
        providerInstanceId,
        reason: "enumeration",
        cause: "Active project enumeration failed.",
      }),
      true,
    ),
    { action: "retry" },
  );
  assert.equal(dispatchFailureAction(new Error("socket hang up"), false).action, "unknown");
});

const t1 = "2026-11-26T00:00:00.000Z";
const botId = BotId.make("bot-1");
const origin = {
  conversationId: ConversationId.make("conv-main"),
  bindingId: BindingId.make("bind-main"),
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};

it.effect(
  "persists an explicit rejection, leaves a retryable lookup uncommitted, and notifies when dispatch stays unconfirmed",
  () =>
    Effect.gen(function* () {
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
        '/scratch', 'thread-main', 'valid', 1, ${t1}, ${t1}
      )
    `;
      const rejectedId = WorkItemId.make("work-rejected");
      const retryableId = WorkItemId.make("work-retryable");
      const rejectedAttempt = WorkAttemptId.make("attempt-rejected");
      const retryableAttempt = WorkAttemptId.make("attempt-retryable");
      const rejectedBinding = BindingId.make("bind-worker-rejected");
      const retryableBinding = BindingId.make("bind-worker-retryable");
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${rejectedBinding}, ${origin.conversationId}, ${botId},
        'ephemeral_worker', 1, NULL, '/isolated', 'thread-rejected', 'valid', 1, ${t1}, ${t1}
      ), (
        ${retryableBinding}, ${origin.conversationId}, ${botId},
        'ephemeral_worker', 2, NULL, '/isolated', 'thread-retryable', 'valid', 1, ${t1}, ${t1}
      )
    `;
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: rejectedId,
        goal: "Rejected worker",
        completionCondition: "Reject",
        origin,
        responsibleBotId: botId,
        projectId: null,
        attemptId: rejectedAttempt,
        bindingId: rejectedBinding,
        childThreadId: ThreadId.make("thread-rejected"),
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        now: t1,
      });
      yield* createWorkItemWithInitialAttemptInTx({
        workItemId: retryableId,
        goal: "Retryable worker",
        completionCondition: "Retry",
        origin,
        responsibleBotId: botId,
        projectId: null,
        attemptId: retryableAttempt,
        bindingId: retryableBinding,
        childThreadId: ThreadId.make("thread-retryable"),
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        now: t1,
      });

      const rejection = dispatchFailureAction(
        new RuntimePolicyResolveError({
          projectId: ProjectId.make("exodus-isolated-worker:attempt-rejected"),
          providerInstanceId,
          reason: "missing_record",
          cause: "Isolated worker snapshot was not found.",
        }),
        true,
      );
      assert.equal(rejection.action, "fail");
      if (rejection.action !== "fail") return;
      yield* recordAttemptTerminalInTx({
        attemptId: rejectedAttempt,
        outcome: "failed",
        result: null,
        failureReason: rejection.reason,
        deliveryId: DeliveryId.make("delivery-rejected"),
        now: "2026-11-26T00:01:00.000Z",
      });
      const enumeration = dispatchFailureAction(
        new RuntimePolicyResolveError({
          projectId,
          providerInstanceId,
          reason: "enumeration",
          cause: "Active project enumeration failed.",
        }),
        true,
      );
      assert.equal(enumeration.action, "retry");

      const reloadedItem = yield* readWorkItemInTx(rejectedId);
      const reloadedAttempt = yield* readWorkAttemptInTx(rejectedAttempt);
      const deliveries = yield* listWorkDeliveriesForItemInTx(rejectedId);
      assert.equal(reloadedItem?.status, "waiting");
      if (reloadedItem?.status === "waiting") assert.equal(reloadedItem.waitingReason, "failed");
      assert.equal(reloadedAttempt?.phase, "result_committed");
      assert.equal(reloadedAttempt?.terminalOutcome, "failed");
      assert.equal(reloadedAttempt?.failureReason, "Isolated worker snapshot was not found.");
      assert.equal(deliveries[0]?.kind, "waiting_notice");

      const untouched = yield* readWorkAttemptInTx(retryableAttempt);
      assert.notEqual(untouched?.phase, "result_committed");
      assert.isNull(untouched?.failureReason ?? null);
      assert.equal((yield* listWorkDeliveriesForItemInTx(retryableId)).length, 0);
      yield* markAttemptDispatchUnknownInTx({
        attemptId: retryableAttempt,
        wait: true,
        now: "2026-11-26T00:02:00.000Z",
      });
      const unconfirmed = yield* readWorkAttemptInTx(retryableAttempt);
      const unconfirmedItem = yield* readWorkItemInTx(retryableId);
      const notices = yield* listWorkDeliveriesForItemInTx(retryableId);
      assert.equal(unconfirmed?.phase, "dispatch_unknown");
      assert.isNull(unconfirmed?.terminalOutcome ?? null);
      assert.equal(unconfirmedItem?.status, "waiting");
      if (unconfirmedItem?.status === "waiting") {
        assert.equal(unconfirmedItem.waitingReason, "unknown_outcome");
      }
      assert.equal(notices.length, 1);
      assert.equal(notices[0]?.kind, "waiting_notice");
      assert.equal(notices[0]?.attemptId, retryableAttempt);
      const readable = observableWorkerDelivery(notices, retryableAttempt, origin.bindingId);
      assert.equal(readable?.deliveryId, notices[0]?.deliveryId);
      const parentRunId = RunId.make("run-parent");
      yield* recordDeliveryObservedByRunInTx({
        deliveryId: readable!.deliveryId,
        runId: parentRunId,
        observedAt: "2026-11-26T00:02:01.000Z",
      });
      const consumed = yield* listWorkDeliveriesForItemInTx(retryableId);
      assert.equal(consumed[0]?.observedByRunId, parentRunId);
      assert.equal(consumed[0]?.kind, "waiting_notice");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
