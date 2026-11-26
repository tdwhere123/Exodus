import { describe, expect, it } from "@effect/vitest";
import { NodeId, ProjectId, RunId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  Revision,
  SourceId,
  WorkAttemptId,
  WorkItemId,
  deriveWorkDelegationRowL1,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../persistence/Migrations.ts";
import { publishCompletedWorkResultInTx } from "./workResultPublication.ts";
import {
  appendRetryAttempt,
  cancelWorkItem,
  commitAttemptTerminalOutcome,
  createInitialWorkState,
  markDeliveryUiDelivered,
  markDeliveryUserViewed,
  recordDeliveryParentRunObservation,
} from "./workState.ts";
import {
  appendRetryAttemptInTx,
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  listWorkAttemptsForItemInTx,
  listWorkDeliveriesForItemInTx,
  listWorkSnapshotInTx,
  markAttemptDispatchUnknownInTx,
  markDeliveryUiDeliveredInTx,
  markDeliveryUserViewedInTx,
  markWorkItemWaitingUserDecisionInTx,
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptByDelegatedTaskInTx,
  readWorkAttemptInTx,
  readWorkDeliveryInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  recordDeliveryObservedByRunInTx,
} from "./workStore.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";
const t4 = "2026-11-26T00:03:00.000Z";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const botId = BotId.make("bot-1");
const originConversationId = ConversationId.make("conv-main");
const originBindingId = BindingId.make("bind-main");
const workerBinding1 = BindingId.make("bind-worker-1");
const workerBinding2 = BindingId.make("bind-worker-2");
const workerThread1 = ThreadId.make("thread-worker-1");
const workerThread2 = ThreadId.make("thread-worker-2");
const projectId = ProjectId.make("proj-1");
const sourceId1 = SourceId.make("src-1");
const sourceId2 = SourceId.make("src-2");
const artifactId1 = SourceId.make("art-1");

const origin = {
  conversationId: originConversationId,
  bindingId: originBindingId,
  messageId: null,
  initiator: { kind: "user" as const },
  audience: { kind: "bot_private" as const, botId },
};

const setupDatabase = Effect.gen(function* () {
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
    ) VALUES (${originConversationId}, 'main', ${botId}, NULL, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      (${originBindingId}, ${originConversationId}, ${botId}, 'bot_main', 1, NULL,
       '/scratch', 'thread-main', 'valid', 1, ${t1}, ${t1}),
      (${workerBinding1}, ${originConversationId}, ${botId}, 'ephemeral_worker', 1, ${projectId},
       '/proj-1', ${workerThread1}, 'valid', 1, ${t1}, ${t1}),
      (${workerBinding2}, ${originConversationId}, ${botId}, 'ephemeral_worker', 2, ${projectId},
       '/proj-1', ${workerThread2}, 'valid', 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES
      (${sourceId1}, 'restricted_work', 'work-1', 'work_artifact', 'work-1', 'r1.md',
       'bot', ${botId}, 1, 'digest-1', 'committed', ${t1}),
      (${sourceId2}, 'restricted_work', 'work-1', 'work_artifact', 'work-1', 'r2.md',
       'bot', ${botId}, 1, 'digest-2', 'committed', ${t1}),
      (${artifactId1}, 'project', ${projectId}, 'project_file', ${projectId}, 'report.md',
       'bot', ${botId}, 1, 'digest-art-1', 'committed', ${t1})
  `;
  return sql;
});

describe("workState pure state machine", () => {
  it.effect(
    "archives late superseded attempt results without overwriting terminal or active state",
    () =>
      Effect.gen(function* () {
        const workItemId = WorkItemId.make("work-pure-1");
        const attempt1Id = WorkAttemptId.make("att-pure-1");
        const attempt2Id = WorkAttemptId.make("att-pure-2");

        const initial = yield* createInitialWorkState({
          workItemId,
          goal: "Inspect flaky test",
          completionCondition: "Root cause verified",
          origin,
          responsibleBotId: botId,
          projectId,
          attemptId: attempt1Id,
          bindingId: workerBinding1,
          childThreadId: workerThread1,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now: t1,
        });

        const failedFirst = yield* commitAttemptTerminalOutcome({
          workItem: initial.workItem,
          attempt: initial.attempt,
          otherAttempts: [],
          outcome: "failed",
          result: null,
          failureReason: "Timed out",
          deliveryId: DeliveryId.make("del-wait-1"),
          now: t2,
        });
        expect(failedFirst.workItem.status).toBe("waiting");
        if (failedFirst.workItem.status === "waiting") {
          expect(failedFirst.workItem.waitingReason).toBe("failed");
        }
        expect(failedFirst.delivery?.kind).toBe("waiting_notice");

        const retried = yield* appendRetryAttempt({
          workItem: failedFirst.workItem,
          existingAttempts: [failedFirst.attempt],
          expectedVersion: failedFirst.workItem.version,
          attemptId: attempt2Id,
          bindingId: workerBinding2,
          childThreadId: workerThread2,
          launchMode: "parent_run_delegation",
          parentRunId: RunId.make("run-parent"),
          delegatedTaskId: NodeId.make("task-2"),
          now: t3,
        });
        expect(retried.workItem.currentAttemptId).toBe(attempt2Id);
        expect(retried.attempt.attemptOrdinal).toBe(2);

        // Cancelled WorkItem cannot resurrect or retry.
        const cancelled = yield* cancelWorkItem({
          workItem: retried.workItem,
          currentAttempt: retried.attempt,
          expectedVersion: retried.workItem.version,
          deliveryId: DeliveryId.make("del-cancel-1"),
          now: t4,
        });
        expect(cancelled.workItem.status).toBe("cancelled");
        expect(cancelled.delivery?.kind).toBe("cancelled_notice");

        const lateFromAttempt2 = yield* commitAttemptTerminalOutcome({
          workItem: cancelled.workItem,
          attempt: retried.attempt,
          otherAttempts: [failedFirst.attempt],
          outcome: "completed",
          result: { sourceId: sourceId2, revision: Revision.make(1) },
          deliveryId: DeliveryId.make("del-late-2"),
          now: t4,
        });
        expect(lateFromAttempt2.workItemChanged).toBe(false);
        expect(lateFromAttempt2.workItem.status).toBe("cancelled");
        expect(lateFromAttempt2.workItem.result).toBeNull();
        expect(lateFromAttempt2.attempt.isArchivedLateResult).toBe(true);
        expect(lateFromAttempt2.delivery?.kind).toBe("archived_late_result");

        const retryCancelled = yield* Effect.flip(
          appendRetryAttempt({
            workItem: cancelled.workItem,
            existingAttempts: [failedFirst.attempt, lateFromAttempt2.attempt],
            expectedVersion: cancelled.workItem.version,
            attemptId: WorkAttemptId.make("att-pure-3"),
            bindingId: workerBinding2,
            childThreadId: ThreadId.make("thread-worker-3"),
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            now: t4,
          }),
        );
        expect(retryCancelled._tag).toBe("target_invalidated");
      }),
  );

  it.effect("separates uiDeliveredAt, userViewedAt, and non-null observedByRunId", () =>
    Effect.gen(function* () {
      const base = {
        deliveryId: DeliveryId.make("del-1"),
        workItemId: WorkItemId.make("work-1"),
        attemptId: WorkAttemptId.make("att-1"),
        targetConversationId: originConversationId,
        targetBindingId: originBindingId,
        kind: "result_published" as const,
        result: { sourceId: sourceId1, revision: Revision.make(1) },
        publishedAt: t1,
        uiDeliveredAt: null,
        userViewedAt: null,
        observedByRunId: null,
        observedAt: null,
        version: EntityVersion.make(1),
      };

      const uiOnly = yield* markDeliveryUiDelivered(base, { deliveredAt: t2 });
      expect(uiOnly.delivery.uiDeliveredAt).toBe(t2);
      expect(uiOnly.delivery.userViewedAt).toBeNull();
      expect(uiOnly.delivery.observedByRunId).toBeNull();
      expect(uiOnly.delivery.observedAt).toBeNull();

      const viewedToo = yield* markDeliveryUserViewed(uiOnly.delivery, { viewedAt: t3 });
      expect(viewedToo.delivery.uiDeliveredAt).toBe(t2);
      expect(viewedToo.delivery.userViewedAt).toBe(t3);
      expect(viewedToo.delivery.observedByRunId).toBeNull();

      const nullObserveRejected = yield* Effect.flip(
        recordDeliveryParentRunObservation(viewedToo.delivery, {
          runId: null as unknown as RunId,
          observedAt: t4,
        }),
      );
      expect(nullObserveRejected._tag).toBe("configuration_unavailable");

      const observed = yield* recordDeliveryParentRunObservation(viewedToo.delivery, {
        runId: RunId.make("run-parent-next"),
        observedAt: t4,
      });
      expect(observed.delivery.observedByRunId).toBe("run-parent-next");
      expect(observed.delivery.observedAt).toBe(t4);
    }),
  );
});

describe("workStore SQLite persistence", () => {
  it.effect("publishes the final complete Worker block in projection order", () =>
    Effect.gen(function* () {
      const sql = yield* setupDatabase;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const { workItem } = yield* createWorkItemWithInitialAttemptInTx({
            goal: "Produce a result",
            completionCondition: "Result available",
            origin,
            responsibleBotId: botId,
            projectId,
            bindingId: workerBinding1,
            childThreadId: workerThread1,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            now: t1,
          });
          const runId = RunId.make("worker-result-run");
          yield* sql`
          INSERT INTO orchestration_v2_projection_messages
            (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
          VALUES
            ('worker-first', ${workerThread1}, ${runId}, 'assistant', 0, ${t3}, ${t4}, json_object('text', 'First block')),
            ('worker-final', ${workerThread1}, ${runId}, 'assistant', 0, ${t1}, ${t2}, json_object('text', 'Final block')),
            ('worker-empty', ${workerThread1}, ${runId}, 'assistant', 0, ${t2}, ${t2}, json_object('text', ' ')),
            ('worker-streaming', ${workerThread1}, ${runId}, 'assistant', 1, ${t2}, ${t2}, json_object('text', 'Partial'))
        `;
          const result = yield* publishCompletedWorkResultInTx(workerThread1, workItem, runId, t4);
          expect(result).toEqual({ sourceId: "worker-result:worker-final", revision: 1 });
          expect(
            yield* sql`
          SELECT owner_id, native_scope_id, native_id, publication_status
          FROM exodus_source_refs WHERE source_id = ${result!.sourceId}
        `,
          ).toEqual([
            {
              owner_id: workItem.workItemId,
              native_scope_id: workerThread1,
              native_id: "worker-final",
              publication_status: "committed",
            },
          ]);
        }),
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("moves a failed retry to waiting after its last superseded Run settles", () =>
    Effect.gen(function* () {
      const sql = yield* setupDatabase;
      const first = yield* sql.withTransaction(
        createWorkItemWithInitialAttemptInTx({
          goal: "Produce a result",
          completionCondition: "Result available",
          origin,
          responsibleBotId: botId,
          projectId,
          bindingId: workerBinding1,
          childThreadId: workerThread1,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now: t1,
        }),
      );
      const workItemId = first.workItem.workItemId;
      yield* sql.withTransaction(
        markAttemptDispatchUnknownInTx({ attemptId: first.attempt.attemptId, wait: true }),
      );
      const second = yield* sql.withTransaction(
        appendRetryAttemptInTx({
          workItemId,
          expectedVersion: null,
          bindingId: workerBinding2,
          childThreadId: workerThread2,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
        }),
      );
      yield* sql.withTransaction(
        attachAttemptRunIdInTx({
          attemptId: first.attempt.attemptId,
          runId: RunId.make("late-run"),
        }),
      );
      yield* sql.withTransaction(
        attachAttemptRunIdInTx({
          attemptId: second.attempt.attemptId,
          runId: RunId.make("retry-run"),
        }),
      );
      const failed = yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: second.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "Retry failed",
        }),
      );
      expect(failed.workItem.status).toBe("running");
      const archived = yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: first.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "Superseded failure",
        }),
      );
      expect(archived.attempt.isArchivedLateResult).toBe(true);
      expect(yield* readWorkItemInTx(workItemId)).toMatchObject({
        status: "waiting",
        waitingReason: "failed",
        currentAttemptId: second.attempt.attemptId,
        result: null,
      });
      expect(yield* readWorkAttemptInTx(second.attempt.attemptId)).toEqual(failed.attempt);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("commits cancellation for every unstarted Attempt", () =>
    Effect.gen(function* () {
      const sql = yield* setupDatabase;
      const first = yield* sql.withTransaction(
        createWorkItemWithInitialAttemptInTx({
          goal: "Produce a result",
          completionCondition: "Result available",
          origin,
          responsibleBotId: botId,
          projectId,
          bindingId: workerBinding1,
          childThreadId: workerThread1,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now: t1,
        }),
      );
      const workItemId = first.workItem.workItemId;
      yield* sql.withTransaction(
        markAttemptDispatchUnknownInTx({ attemptId: first.attempt.attemptId, wait: true }),
      );
      const second = yield* sql.withTransaction(
        appendRetryAttemptInTx({
          workItemId,
          expectedVersion: null,
          bindingId: workerBinding2,
          childThreadId: workerThread2,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
        }),
      );
      yield* sql.withTransaction(
        cancelWorkItemInTx({ workItemId, expectedVersion: second.workItem.version }),
      );
      const attempts = yield* listWorkAttemptsForItemInTx(workItemId);
      expect(
        attempts.map(({ phase, terminalOutcome, runId }) => ({ phase, terminalOutcome, runId })),
      ).toEqual([
        { phase: "result_committed", terminalOutcome: "cancelled", runId: null },
        { phase: "result_committed", terminalOutcome: "cancelled", runId: null },
      ]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "persists creation, run attachment, unknown/failed waiting, retry, late archiving, and delivery receipts",
    () =>
      Effect.gen(function* () {
        const sql = yield* setupDatabase;
        const workItemId = WorkItemId.make("work-1");
        const attempt1Id = WorkAttemptId.make("att-1");
        const attempt2Id = WorkAttemptId.make("att-2");
        const taskNodeId = NodeId.make("delegated-task-1");
        const childRun1 = RunId.make("run-child-1");
        const childRun2 = RunId.make("run-child-2");
        const parentRun = RunId.make("run-parent-1");

        const created = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            workItemId,
            title: "Audit repository",
            goal: "Check schema invariants",
            completionCondition: "All constraints verified",
            origin,
            responsibleBotId: botId,
            projectId,
            attemptId: attempt1Id,
            bindingId: workerBinding1,
            childThreadId: workerThread1,
            launchMode: "parent_run_delegation",
            parentRunId: parentRun,
            delegatedTaskId: taskNodeId,
            now: t1,
          }),
        );
        expect(created.workItem.status).toBe("open");
        expect(created.attempt.phase).toBe("accepted");
        expect(created.changes.map((c) => c.kind)).toEqual(["upsert", "upsert"]);

        expect(yield* readWorkItemInTx(workItemId)).toEqual(created.workItem);
        expect(yield* readWorkAttemptInTx(attempt1Id)).toEqual(created.attempt);
        expect(yield* readWorkAttemptByChildThreadInTx(workerThread1)).toEqual(created.attempt);
        expect(yield* readWorkAttemptByDelegatedTaskInTx(taskNodeId)).toEqual(created.attempt);

        // Dispatch unknown -> attach runId -> running.
        const unknownPhase = yield* sql.withTransaction(
          markAttemptDispatchUnknownInTx({ attemptId: attempt1Id, now: t2 }),
        );
        expect(unknownPhase.attempt.phase).toBe("dispatch_unknown");

        const attached = yield* sql.withTransaction(
          attachAttemptRunIdInTx({ attemptId: attempt1Id, runId: childRun1, now: t2 }),
        );
        expect(attached.workItem.status).toBe("running");
        expect(attached.attempt.phase).toBe("result_pending");
        expect(attached.attempt.runId).toBe(childRun1);

        // Simulate a retry scenario after unknown outcome: att-1 resolves unknown -> workItem waits.
        const firstTerminal = yield* sql.withTransaction(
          recordAttemptTerminalInTx({
            attemptId: attempt1Id,
            outcome: "unknown",
            result: null,
            failureReason: "Provider process exited without report",
            deliveryId: DeliveryId.make("del-unknown-1"),
            now: t2,
          }),
        );
        expect(firstTerminal.workItem.status).toBe("waiting");
        if (firstTerminal.workItem.status === "waiting") {
          expect(firstTerminal.workItem.waitingReason).toBe("unknown_outcome");
        }
        expect(firstTerminal.delivery?.kind).toBe("waiting_notice");

        // Retry with attempt 2 (idle standalone).
        const retried = yield* sql.withTransaction(
          appendRetryAttemptInTx({
            workItemId,
            expectedVersion: firstTerminal.workItem.version,
            attemptId: attempt2Id,
            bindingId: workerBinding2,
            childThreadId: workerThread2,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            now: t3,
          }),
        );
        expect(retried.workItem.status).toBe("open");
        expect(retried.workItem.currentAttemptId).toBe(attempt2Id);
        expect(retried.attempt.attemptOrdinal).toBe(2);

        const attached2 = yield* sql.withTransaction(
          attachAttemptRunIdInTx({ attemptId: attempt2Id, runId: childRun2, now: t3 }),
        );
        expect(attached2.workItem.status).toBe("running");

        // User decision waiting transition while running, then completion commits result.
        const waitingDecision = yield* sql.withTransaction(
          markWorkItemWaitingUserDecisionInTx({
            workItemId,
            expectedVersion: attached2.workItem.version,
            now: t3,
          }),
        );
        expect(waitingDecision.workItem.status).toBe("waiting");
        if (waitingDecision.workItem.status === "waiting") {
          expect(waitingDecision.workItem.waitingReason).toBe("user_decision");
        }

        const completed = yield* sql.withTransaction(
          recordAttemptTerminalInTx({
            attemptId: attempt2Id,
            outcome: "completed",
            result: { sourceId: sourceId2, revision: Revision.make(1) },
            artifacts: [{ sourceId: artifactId1, revision: Revision.make(1) }],
            deliveryId: DeliveryId.make("del-final-2"),
            now: t4,
          }),
        );
        expect(completed.workItem.status).toBe("completed");
        expect(completed.workItem.result).toEqual({
          sourceId: sourceId2,
          revision: Revision.make(1),
        });
        expect(completed.workItem.artifacts).toEqual([
          { sourceId: artifactId1, revision: Revision.make(1) },
        ]);
        expect(completed.delivery?.kind).toBe("result_published");

        // Independent UI delivery, user viewed, and parent Run observation updates.
        const finalDeliveryId = DeliveryId.make("del-final-2");
        const uiDelivered = yield* sql.withTransaction(
          markDeliveryUiDeliveredInTx({ deliveryId: finalDeliveryId, deliveredAt: t4 }),
        );
        expect(uiDelivered.delivery.uiDeliveredAt).toBe(t4);
        expect(uiDelivered.delivery.userViewedAt).toBeNull();
        expect(uiDelivered.delivery.observedByRunId).toBeNull();

        const userViewed = yield* sql.withTransaction(
          markDeliveryUserViewedInTx({ deliveryId: finalDeliveryId, viewedAt: t4 }),
        );
        expect(userViewed.delivery.userViewedAt).toBe(t4);
        expect(userViewed.delivery.observedByRunId).toBeNull();

        const runObserved = yield* sql.withTransaction(
          recordDeliveryObservedByRunInTx({
            deliveryId: finalDeliveryId,
            runId: RunId.make("run-parent-2"),
            observedAt: t4,
          }),
        );
        expect(runObserved.delivery.observedByRunId).toBe("run-parent-2");
        expect(runObserved.delivery.observedAt).toBe(t4);

        const rowL1 = deriveWorkDelegationRowL1({
          workItem: completed.workItem,
          latestDelivery: runObserved.delivery,
          hasPendingHumanRequest: false,
        });
        expect(rowL1.title).toBe("Audit repository");
        expect(rowL1.uiDeliveredAt).toBe(t4);
        expect(rowL1.userViewedAt).toBe(t4);

        const snapshot = yield* listWorkSnapshotInTx();
        expect(snapshot.workItems).toEqual([completed.workItem]);
        expect(snapshot.workAttempts).toHaveLength(2);
        expect(snapshot.workDeliveries).toHaveLength(2);
        expect(yield* listWorkAttemptsForItemInTx(workItemId)).toHaveLength(2);
        expect(yield* listWorkDeliveriesForItemInTx(workItemId)).toHaveLength(2);
        expect(yield* readWorkDeliveryInTx(finalDeliveryId)).toEqual(runObserved.delivery);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "cancels an active WorkItem and archives a subsequent late result without resurrection",
    () =>
      Effect.gen(function* () {
        const sql = yield* setupDatabase;
        const workItemId = WorkItemId.make("work-cancel-1");
        const attemptId = WorkAttemptId.make("att-cancel-1");

        const created = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            workItemId,
            goal: "Cancelable background work",
            completionCondition: "Cancelled cleanly",
            origin,
            responsibleBotId: botId,
            projectId,
            attemptId,
            bindingId: workerBinding1,
            childThreadId: workerThread1,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            now: t1,
          }),
        );
        const running = yield* sql.withTransaction(
          attachAttemptRunIdInTx({ attemptId, runId: RunId.make("run-cancel-1"), now: t2 }),
        );

        const cancelled = yield* sql.withTransaction(
          cancelWorkItemInTx({
            workItemId,
            expectedVersion: running.workItem.version,
            deliveryId: DeliveryId.make("del-cancel-1"),
            now: t3,
          }),
        );
        expect(cancelled.workItem.status).toBe("cancelled");
        expect(cancelled.delivery?.kind).toBe("cancelled_notice");
        expect(cancelled.cancelledAttempt?.attemptId).toBe(attemptId);

        // Late completion arrives after cancellation -> archived, WorkItem remains cancelled.
        const late = yield* sql.withTransaction(
          recordAttemptTerminalInTx({
            attemptId,
            outcome: "completed",
            result: { sourceId: sourceId1, revision: Revision.make(1) },
            deliveryId: DeliveryId.make("del-late-1"),
            now: t4,
          }),
        );
        expect(late.workItemChanged).toBe(false);
        expect(late.workItem.status).toBe("cancelled");
        expect(late.workItem.result).toBeNull();
        expect(late.attempt.isArchivedLateResult).toBe(true);
        expect(late.delivery?.kind).toBe("archived_late_result");
        expect(yield* readWorkItemInTx(workItemId)).toEqual(cancelled.workItem);
        expect(created.workItem.origin).toEqual(cancelled.workItem.origin);
      }).pipe(Effect.provide(sqlite)),
  );
});
