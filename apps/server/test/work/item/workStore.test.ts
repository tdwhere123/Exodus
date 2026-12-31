import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthFilesystemReadScope } from "@exodus/contracts/access";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { readWorkDetail } from "../../../src/work/item/history/workDetail.ts";
import {
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  Revision,
  RoomId,
  SourceDisclosureId,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import { deriveWorkDelegationRowL1 } from "@exodus/contracts/work";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  defaultSourceAccessLookupPort,
  SourceAccessLookupPort,
} from "../../../src/access/disclosure/sourceAccessPorts.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import { isPrivateObservationSourceLive } from "../../../src/observation/subscription/externalCollectionAuthority.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { publishCompletedWorkResultInTx } from "../../../src/work/result/workResultPublication.ts";
import {
  appendRetryAttempt,
  cancelWorkItem,
  commitAttemptTerminalOutcome,
  createInitialWorkState,
  markDeliveryUiDelivered,
  markDeliveryUserViewed,
  recordDeliveryParentRunObservation,
} from "../../../src/work/item/workState.ts";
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
} from "../../../src/work/item/workStore.ts";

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
  initiator: { kind: "bot" as const, botId },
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
  it.effect(
    "reads an exact historical Work with its canonical latest receipt under verified human read only",
    () =>
      Effect.gen(function* () {
        const sql = yield* setupDatabase;
        const principal = verifyHumanReadPrincipal({
          sessionId: "session-detail",
          subject: "owner",
          scopes: [AuthOrchestrationReadScope],
        });
        const noRead = verifyHumanReadPrincipal({
          sessionId: "session-no-read",
          subject: "owner",
          scopes: [AuthFilesystemReadScope],
        });
        const first = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            goal: "Historical selected Worker",
            completionCondition: "Ready",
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
        const id = first.workItem.workItemId;
        const input = { workItemId: id };
        expect(yield* readWorkDetail(input, undefined)).toEqual({ kind: "denied" });
        expect(yield* readWorkDetail(input, noRead)).toEqual({ kind: "denied" });
        expect(
          yield* readWorkDetail({ workItemId: WorkItemId.make("not-this-work") }, principal),
        ).toEqual({ kind: "not_found" });
        yield* sql.withTransaction(
          markAttemptDispatchUnknownInTx({
            attemptId: first.attempt.attemptId,
            wait: true,
            now: t3,
          }),
        );
        const [firstNotice] = yield* listWorkDeliveriesForItemInTx(id);
        expect(firstNotice?.kind).toBe("waiting_notice");
        const second = yield* sql.withTransaction(
          appendRetryAttemptInTx({
            workItemId: id,
            expectedVersion: null,
            bindingId: workerBinding2,
            childThreadId: workerThread2,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
          }),
        );
        yield* sql.withTransaction(
          markAttemptDispatchUnknownInTx({
            attemptId: second.attempt.attemptId,
            wait: true,
            now: t2,
          }),
        );
        const currentNotice = (yield* listWorkDeliveriesForItemInTx(id)).find(
          (receipt) => receipt.attemptId === second.attempt.attemptId,
        );
        expect(currentNotice?.kind).toBe("waiting_notice");
        yield* sql.withTransaction(
          attachAttemptRunIdInTx({
            attemptId: first.attempt.attemptId,
            runId: RunId.make("historical-late-run"),
          }),
        );
        const late = yield* sql.withTransaction(
          recordAttemptTerminalInTx({
            attemptId: first.attempt.attemptId,
            outcome: "failed",
            result: null,
            failureReason: "Late superseded attempt",
            deliveryId: DeliveryId.make("historical-late"),
            now: t4,
          }),
        );
        expect(late.delivery?.kind).toBe("archived_late_result");
        const before = yield* listWorkSnapshotInTx();
        const detail = yield* readWorkDetail(input, principal);
        expect(detail).toMatchObject({
          kind: "found",
          workItem: yield* readWorkItemInTx(id),
          currentAttempt: { attemptId: second.attempt.attemptId, workItemId: id },
          latestDelivery: { deliveryId: currentNotice!.deliveryId },
          workerBinding: {
            bindingId: workerBinding2,
            threadId: workerThread2,
            workLocationCwd: null,
          },
        });
        if (detail.kind === "found") expect(detail.currentAttempt).not.toHaveProperty("remoteRun");
        expect(yield* listWorkSnapshotInTx()).toEqual(before);
        yield* sql`DELETE FROM exodus_work_deliveries WHERE delivery_id = ${currentNotice!.deliveryId}`;
        expect(yield* readWorkDetail(input, principal)).toMatchObject({
          kind: "found",
          latestDelivery: { deliveryId: firstNotice!.deliveryId },
        });
        yield* sql`DELETE FROM exodus_work_deliveries WHERE delivery_id = ${firstNotice!.deliveryId}`;
        expect(yield* readWorkDetail(input, principal)).toMatchObject({
          kind: "found",
          latestDelivery: { deliveryId: "historical-late" },
        });
        yield* sql`UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${botId}`;
        expect(yield* readWorkDetail(input, principal)).toMatchObject({ kind: "found" });
        yield* sql`UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = ${t4} WHERE bot_id = ${botId}`;
        expect(yield* readWorkDetail(input, principal)).toEqual({ kind: "denied" });
      }).pipe(Effect.provide(sqlite)),
  );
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
          INSERT INTO exodus_messages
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

  it.effect("records the prepared scratch retry without relabelling legacy placement", () =>
    Effect.gen(function* () {
      const sql = yield* setupDatabase;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL, cwd = '/scratch/' || binding_id
        WHERE binding_id IN (${workerBinding1}, ${workerBinding2})`;
      const first = yield* createWorkItemWithInitialAttemptInTx({
        goal: "Retry a projectless Worker",
        completionCondition: "Report the result",
        origin,
        responsibleBotId: botId,
        projectId: null,
        bindingId: workerBinding1,
        childThreadId: workerThread1,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
      });
      const workItemId = first.workItem.workItemId;
      yield* markAttemptDispatchUnknownInTx({ attemptId: first.attempt.attemptId, wait: true });
      const retried = yield* appendRetryAttemptInTx({
        workItemId,
        expectedVersion: null,
        bindingId: workerBinding2,
        childThreadId: workerThread2,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        workspaceStrategy: "isolated_scratch",
      });
      expect(retried.attempt.workspaceStrategy).toBe("isolated_scratch");
      expect(
        yield* sql`
        SELECT w.workspace_strategy AS item, a.workspace_strategy AS attempt
        FROM exodus_work_attempts a JOIN exodus_work_items w ON w.work_item_id = a.work_item_id
        WHERE w.work_item_id = ${workItemId} ORDER BY a.attempt_ordinal
      `,
      ).toEqual([
        { item: "project_root", attempt: "project_root" },
        { item: "project_root", attempt: "isolated_scratch" },
      ]);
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

  it.effect("cancels the unstarted retry and keeps the earlier unknown dispatch recoverable", () =>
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
      const cancellation = yield* sql.withTransaction(
        cancelWorkItemInTx({ workItemId, expectedVersion: second.workItem.version }),
      );
      expect(cancellation.unstartedAttempts.map((attempt) => attempt.attemptId)).toEqual([
        second.attempt.attemptId,
      ]);
      const attempts = yield* listWorkAttemptsForItemInTx(workItemId);
      expect(
        attempts.map(({ phase, terminalOutcome, runId }) => ({ phase, terminalOutcome, runId })),
      ).toEqual([
        { phase: "dispatch_unknown", terminalOutcome: null, runId: null },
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

  it.effect(
    "withholds completed work publication when a pinned disclosure is revoked or targeted at a Room",
    () =>
      Effect.gen(function* () {
        const sql = yield* setupDatabase;
        const privSourceId = SourceId.make("src-user-priv");
        const subId = ObservationSubscriptionId.make("sub-pub");
        const ruleId = ObservationRuleId.make("rule-pub");
        const deliveryId = ObservationDeliveryId.make("del-pub");
        const discId = SourceDisclosureId.make("disc-pub-1");
        const discRoomId = SourceDisclosureId.make("disc-pub-room");
        const snapId = ExecutionSnapshotId.make("snap-pub-1");
        const snapRoomId = ExecutionSnapshotId.make("snap-pub-room");
        const roomId = RoomId.make("room-pub");
        const roomConvId = ConversationId.make("conv-room-pub");

        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${privSourceId}, 'user_private', 'user', 'environment_event', ${subId}, 'evt-priv-1',
            'system', NULL, 1, 'priv-digest', 'committed', ${t1}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_observation_subscriptions (
            subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
            owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
            status, version, created_at, updated_at
          ) VALUES (
            ${subId}, 'webhook', 'hook-pub', 'user:pub', 'all', 'user_private', 'user',
            NULL, NULL, NULL, NULL, 'active', 1, ${t1}, ${t1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_observation_rules (
            rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
            workflow_name, creator_kind, grant_id, grant_revision, action_json,
            pending_proposal_json, resume_after_sequence, coalesce_window_ms,
            offline_catchup_enabled, max_wakes_per_window, quota_window_ms, status,
            version, created_at, updated_at
          ) VALUES (
            ${ruleId}, ${subId}, 'bot_worker', ${botId}, NULL, NULL, 'user', NULL, NULL,
            ${JSON.stringify({
              schemaVersion: 1,
              executorKind: "bot_worker",
              subject: "Check private event",
              params: {},
              toolIds: [],
              audience: { kind: "bot_private", botId },
            })},
            NULL, NULL, 0, 0, 5, 60_000, 'active', 1, ${t1}, ${t1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_observation_deliveries (
            delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
            event_ids_json, source_refs_json, status, created_at, updated_at
          ) VALUES (
            ${deliveryId}, ${subId}, ${ruleId}, 1, 'worker_execution', ${deliveryId},
            '[]', '[]', 'admitted', ${t1}, ${t1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_command_receipts (
            request_id, receipt_id, command, request_digest, payload_hash,
            outcome_json, attempt_id, native_commands_json, created_at
          ) VALUES
            ('req-disc-pub', 'rec-disc-pub', 'disclosure.grant', 'd1', 'p1', '{"kind":"success","value":{}}', NULL, '[]', ${t1}),
            ('req-disc-room', 'rec-disc-room', 'disclosure.grant', 'd2', 'p2', '{"kind":"success","value":{}}', NULL, '[]', ${t1})
        `;
        yield* sql`
          INSERT INTO exodus_source_disclosure_grants (
            disclosure_id, target_bot_id, rule_id, source_id, source_revision,
            subscription_id, expires_at, revoked_at, revision, command_request_id,
            created_at, updated_at
          ) VALUES
            (${discId}, ${botId}, ${ruleId}, ${privSourceId}, 1, NULL, NULL, NULL, 1, 'req-disc-pub', ${t1}, ${t1}),
            (${discRoomId}, ${botId}, NULL, ${privSourceId}, 1, NULL, NULL, NULL, 1, 'req-disc-room', ${t1}, ${t1})
        `;

        const pinnedDisclosure = {
          disclosureId: discId,
          sourceId: privSourceId,
          sourceRevision: Revision.make(1),
          subscriptionId: null,
          expiresAt: null,
          revision: Revision.make(1),
        };
        yield* sql`
          INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json) VALUES (
            ${snapId},
            ${JSON.stringify({
              snapshotId: snapId,
              bindingId: workerBinding1,
              bindingGeneration: 1,
              conversationId: null,
              projectId: null,
              t3ThreadId: workerThread1,
              workspaceIdentity: {
                cwdSource: "override",
                cwd: "/isolated/pub",
                trackedRoots: [],
                extraRoots: [],
              },
              modelSelection: { instanceId: "pi", model: "local/baseline", effort: "off" },
              allowedToolIds: ["tool_search"],
              toolPolicyRevision: 1,
              allowedSkillIds: [],
              personaVersionRefs: {
                publicBaselineVersion: null,
                aboutMeVersion: null,
                selfAgreementVersion: null,
                selfHabitsVersion: null,
              },
              origin: { kind: "automation", deliveryId },
              disclosures: [pinnedDisclosure],
              sourceDependencies: [{ sourceId: privSourceId, revision: 1 }],
              audience: { kind: "bot_private", botId },
              createdAt: t1,
            })}
          )
        `;

        const workItemId = WorkItemId.make("work-pub-1");
        const attemptId = WorkAttemptId.make("att-pub-1");
        const detachedOrigin = {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: { kind: "automation" as const, deliveryId },
          audience: { kind: "bot_private" as const, botId },
        };
        const created = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            workItemId,
            goal: "Process private observation",
            completionCondition: "Publish restricted result",
            origin: detachedOrigin,
            responsibleBotId: botId,
            projectId: null,
            attemptId,
            bindingId: workerBinding1,
            childThreadId: workerThread1,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            executionSnapshotId: snapId,
            now: t1,
          }),
        );
        const run1 = RunId.make("run-pub-1");
        const run2 = RunId.make("run-pub-2");
        yield* sql`
          INSERT INTO exodus_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES
            ('msg-pub-1', ${workerThread1}, ${run1}, NULL, 'assistant', 0, ${t2}, ${t2}, '{"text":"Allowed detached summary"}'),
            ('msg-pub-2', ${workerThread1}, ${run2}, NULL, 'assistant', 0, ${t3}, ${t3}, '{"text":"Revoked summary"}')
        `;

        // Live disclosure allows publication.
        const published = yield* sql.withTransaction(
          publishCompletedWorkResultInTx(workerThread1, created.workItem, run1, t2),
        );
        expect(published).toEqual({
          sourceId: SourceId.make("worker-result:msg-pub-1"),
          revision: Revision.make(1),
        });

        // Revoking the pinned disclosure before settlement withholds publication.
        yield* sql`
          UPDATE exodus_source_disclosure_grants
          SET revoked_at = ${t3}, revision = 2, updated_at = ${t3}
          WHERE disclosure_id = ${discId}
        `;
        const withheld = yield* sql.withTransaction(
          publishCompletedWorkResultInTx(workerThread1, created.workItem, run2, t3),
        );
        expect(withheld).toBeNull();

        // Anti-laundering: even with a live disclosure, Room-audience work cannot publish.
        const workerBindingRoom = BindingId.make("bind-worker-room-launder");
        const workerThreadRoom = ThreadId.make("thread-worker-room-launder");
        yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES (${roomConvId}, 'room', NULL, ${roomId}, 1, ${t1}, ${t1})
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id,
            cwd, thread_id, status, version, created_at, updated_at
          ) VALUES (
            ${workerBindingRoom}, NULL, ${botId}, 'ephemeral_worker', 1, NULL,
            '/isolated/room', ${workerThreadRoom}, 'valid', 1, ${t1}, ${t1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json) VALUES (
            ${snapRoomId},
            ${JSON.stringify({
              snapshotId: snapRoomId,
              bindingId: workerBindingRoom,
              bindingGeneration: 1,
              conversationId: originConversationId,
              projectId: null,
              t3ThreadId: workerThreadRoom,
              workspaceIdentity: {
                cwdSource: "override",
                cwd: "/isolated/room",
                trackedRoots: [],
                extraRoots: [],
              },
              modelSelection: { instanceId: "pi", model: "local/baseline", effort: "off" },
              allowedToolIds: ["tool_search"],
              toolPolicyRevision: 1,
              allowedSkillIds: [],
              personaVersionRefs: {
                publicBaselineVersion: null,
                aboutMeVersion: null,
                selfAgreementVersion: null,
                selfHabitsVersion: null,
              },
              origin: { kind: "user" },
              disclosures: [
                {
                  disclosureId: discRoomId,
                  sourceId: privSourceId,
                  sourceRevision: 1,
                  subscriptionId: null,
                  expiresAt: null,
                  revision: 1,
                },
              ],
              sourceDependencies: [{ sourceId: privSourceId, revision: 1 }],
              audience: { kind: "room", roomId },
              createdAt: t1,
            })}
          )
        `;
        const roomWork = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            workItemId: WorkItemId.make("work-pub-room"),
            goal: "Attempt Room laundering",
            completionCondition: "Must be withheld",
            origin: {
              conversationId: originConversationId,
              bindingId: originBindingId,
              messageId: null,
              initiator: { kind: "bot", botId },
              audience: { kind: "room", roomId },
            },
            responsibleBotId: botId,
            projectId: null,
            attemptId: WorkAttemptId.make("att-pub-room"),
            bindingId: workerBindingRoom,
            childThreadId: workerThreadRoom,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            executionSnapshotId: snapRoomId,
            now: t1,
          }),
        );
        const runRoom = RunId.make("run-pub-room");
        yield* sql`
          INSERT INTO exodus_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES
            ('msg-pub-room', ${workerThreadRoom}, ${runRoom}, NULL, 'assistant', 0, ${t4}, ${t4}, '{"text":"Room launder attempt"}')
        `;
        const roomWithheld = yield* sql.withTransaction(
          publishCompletedWorkResultInTx(workerThreadRoom, roomWork.workItem, runRoom, t4),
        );
        expect(roomWithheld).toBeNull();
      }).pipe(
        Effect.provideServiceEffect(
          SourceAccessLookupPort,
          Effect.map(EnvironmentSourceRegistry, (registry) => ({
            ...defaultSourceAccessLookupPort,
            isPrivateObservationSourceLive: isPrivateObservationSourceLive(registry),
          })),
        ),
        Effect.provide(layerObservationSources.pipe(Layer.provideMerge(sqlite))),
      ),
  );

  it.effect.each(["completed", "failed"] as const)(
    "archives a superseded native result after an uncertain dispatch and a %s retry",
    (outcome) =>
      Effect.gen(function* () {
        const sql = yield* setupDatabase;
        const first = yield* sql.withTransaction(
          createWorkItemWithInitialAttemptInTx({
            goal: "Produce a file",
            completionCondition: "Report the result",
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
        const waiting = (yield* readWorkItemInTx(workItemId))!;
        expect(waiting).toMatchObject({ status: "waiting", waitingReason: "unknown_outcome" });
        const second = yield* sql.withTransaction(
          appendRetryAttemptInTx({
            workItemId,
            expectedVersion: waiting.version,
            bindingId: workerBinding2,
            childThreadId: workerThread2,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
          }),
        );
        expect(second.attempt.attemptOrdinal).toBe(2);

        if (outcome === "failed") {
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* attachAttemptRunIdInTx({
                attemptId: first.attempt.attemptId,
                runId: RunId.make("late-first-run"),
              });
              yield* attachAttemptRunIdInTx({
                attemptId: second.attempt.attemptId,
                runId: RunId.make("retry-run"),
              });
              const failed = yield* recordAttemptTerminalInTx({
                attemptId: second.attempt.attemptId,
                outcome,
                result: null,
                failureReason: "Retry failed",
              });
              expect(failed.workItem.status).toBe("running");
              const archived = yield* recordAttemptTerminalInTx({
                attemptId: first.attempt.attemptId,
                outcome,
                result: null,
                failureReason: "Original failed",
              });
              expect(archived.delivery?.kind).toBe("archived_late_result");
              expect(yield* readWorkItemInTx(workItemId)).toMatchObject({
                status: "waiting",
                waitingReason: "failed",
                currentAttemptId: second.attempt.attemptId,
                result: null,
              });
              expect(yield* readWorkAttemptInTx(second.attempt.attemptId)).toEqual(failed.attempt);
            }),
          );
          return;
        }

        const settle = Effect.fn("WorkerTest.settle")(function* (attempt: typeof first.attempt) {
          const sourceId = SourceId.make(`result:${attempt.attemptId}`);
          yield* sql`
            INSERT INTO exodus_source_refs (
              source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
              author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
            ) VALUES (
              ${sourceId}, 'restricted_work', ${workItemId}, 'thread_message',
              ${attempt.childThreadId}, ${sourceId}, 'user', NULL,
              1, 'digest', 'committed', ${t1}, NULL
            )
          `;
          yield* attachAttemptRunIdInTx({
            attemptId: attempt.attemptId,
            runId: RunId.make(`run:${attempt.attemptId}`),
          });
          return yield* recordAttemptTerminalInTx({
            attemptId: attempt.attemptId,
            outcome: "completed",
            result: { sourceId, revision: Revision.make(1) },
          });
        });
        const completed = yield* sql.withTransaction(settle(second.attempt));
        const late = yield* sql.withTransaction(settle(first.attempt));
        expect(late.attempt.isArchivedLateResult).toBe(true);
        expect(late.delivery?.kind).toBe("archived_late_result");
        expect(yield* readWorkItemInTx(workItemId)).toEqual(completed.workItem);
        expect(
          (yield* listWorkDeliveriesForItemInTx(workItemId)).map(({ kind }) => kind).sort(),
        ).toEqual(["archived_late_result", "result_published", "waiting_notice"]);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("settles unstarted work cancellation one time", () =>
    Effect.gen(function* () {
      const sql = yield* setupDatabase;
      const { workItem, attempt } = yield* sql.withTransaction(
        createWorkItemWithInitialAttemptInTx({
          goal: "Produce a file",
          completionCondition: "Report the result",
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
      yield* sql.withTransaction(
        cancelWorkItemInTx({ workItemId: workItem.workItemId, expectedVersion: workItem.version }),
      );
      expect(yield* readWorkAttemptInTx(attempt.attemptId)).toMatchObject({
        runId: null,
        phase: "result_committed",
        terminalOutcome: "cancelled",
      });
      expect(yield* readWorkItemInTx(workItem.workItemId)).toMatchObject({ status: "cancelled" });
    }).pipe(Effect.provide(sqlite)),
  );
});
