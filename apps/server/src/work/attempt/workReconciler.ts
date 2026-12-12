import { EventId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import type {
  ApplicationStoredEvent,
  DomainProjectionChange,
} from "@exodus/contracts/protocol/projection";
import type { WorkAttempt, WorkDeliveryProjection, WorkItem } from "@exodus/contracts/work";
import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  dispatchNative,
  workerDelegationCommandId,
  type ExodusDispatchEffect,
} from "../../execution/binding/DispatchEffect.ts";
import { recordTerminalOriginObligationsInTx } from "../item/workTerminalOriginObligation.ts";
import {
  StartupBarrierRegistry,
  awaitStartupRecovery,
} from "../../execution/recovery/startupBarriers.ts";
import { DispatchExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { workerContinuationSnapshotPrefix } from "../../execution/binding/executionDispatch.ts";
import {
  hasWorkerGrant,
  readWorkerOrigin,
  requireWorkflowAncestorBotsInTx,
  verifyWorkflowStepRunningInTx,
} from "./workAdmission.ts";
import { reserveWorkerCausalityInTx } from "./workCausalGuards.ts";
import {
  settleWorkerResultInTx,
  verifyWorkerSnapshotAccessInTx,
} from "../result/workResultPublication.ts";
import { workerStopCommand } from "../item/workService.ts";
import {
  registerIdleSweep,
  sweepCancelledAttempts,
  sweepUnresolvedAttempts,
} from "./workReconcilerSweeps.ts";
import {
  confirmedWorkerFollowUpText,
  flushOwedOriginConfirmation,
  flushOwedOriginConfirmations,
  settleObservedOriginNoticeInTx,
} from "./originConfirmation.ts";

export { deliverWorkerOriginNotice, unconfirmedWorkerNoticeText } from "./originConfirmation.ts";
import { reconcileRemoteWorkers } from "../remote/remoteWorkerDriver.ts";
import {
  attachAttemptRunIdInTx,
  markAttemptDispatchUnknownInTx,
  markWorkItemWaitingUserDecisionInTx,
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptByDelegatedTaskInTx,
  listWorkDeliveriesForItemInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  recordDeliveryObservedByRunInTx,
  settleUnstartedCancellationInTx,
  workAttemptChange,
} from "../item/workStore.ts";

type WorkerEffect = {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
};
type WorkerObservation = {
  readonly taskId: NonNullable<WorkAttempt["delegatedTaskId"]>;
  readonly resultRunId: RunId;
  readonly credential: Parameters<SourceAuthorization["Service"]["authorizeExecution"]>[0];
};
const encodeWorkerDeliveryJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function observableWorkerDelivery(
  deliveries: ReadonlyArray<WorkDeliveryProjection>,
  attemptId: WorkAttempt["attemptId"],
  bindingId: WorkAttempt["bindingId"],
): WorkDeliveryProjection | undefined {
  const matches = (delivery: WorkDeliveryProjection, kind: WorkDeliveryProjection["kind"]) =>
    delivery.attemptId === attemptId &&
    delivery.targetBindingId === bindingId &&
    delivery.kind === kind;
  return (
    deliveries.find((delivery) => matches(delivery, "result_published")) ??
    deliveries.find((delivery) => matches(delivery, "cancelled_notice")) ??
    deliveries.find((delivery) => matches(delivery, "waiting_notice"))
  );
}

export type DispatchFailureAction =
  | { readonly action: "fail"; readonly reason: string }
  | { readonly action: "retry" }
  | { readonly action: "unknown" };

function terminalDetail(value: unknown, fallback: string): string {
  const text = typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
  return text.endsWith(".") ? text : `${text}.`;
}

function terminalDispatchReason(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("_tag" in value)) return null;
  const tagged = value as {
    readonly _tag?: unknown;
    readonly reason?: unknown;
    readonly cause?: unknown;
    readonly detail?: unknown;
  };
  if (tagged._tag === "RuntimePolicyResolveError" && tagged.reason === "missing_record") {
    return terminalDetail(tagged.cause, "Worker dispatch was rejected by runtime policy.");
  }
  if (
    tagged._tag === "OrchestratorCommandPreviouslyRejectedError" ||
    tagged._tag === "OrchestratorCommandRejectedError"
  ) {
    return terminalDetail(tagged.detail, "Worker dispatch was rejected.");
  }
  return null;
}

/** A confirmed missing record or an explicit command rejection is final. A lookup stays retryable. */
export function dispatchFailureAction(cause: unknown, willRetry: boolean): DispatchFailureAction {
  const seen = new Set<unknown>();
  const queue: unknown[] = [cause];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === null || current === undefined || seen.has(current)) continue;
    if (typeof current !== "object") continue;
    seen.add(current);
    const terminal = terminalDispatchReason(current);
    if (terminal !== null) return { action: "fail", reason: terminal };
    if ("cause" in current) queue.push((current as { readonly cause?: unknown }).cause);
  }
  return willRetry ? { action: "retry" } : { action: "unknown" };
}

class WorkerDispatchError extends Schema.TaggedError<
  WorkerDispatchError,
  { readonly brand: unique symbol }
>()("WorkerDispatchError", { cause: Schema.Defect() }) {}

export class WorkReconciler extends Context.Service<
  WorkReconciler,
  {
    readonly dispatch: (
      effect: WorkerEffect,
      willRetry: boolean,
    ) => Effect.Effect<void, WorkerDispatchError>;
    readonly observe: (
      input: WorkerObservation,
      authorization: SourceAuthorization["Service"],
    ) => Effect.Effect<string | null, WorkerDispatchError>;
    readonly settle: (threadId: ThreadId) => Effect.Effect<void, WorkerDispatchError>;
  }
>()("@exodus/server/work/attempt/workReconciler") {}

// Only identifiers are needed to reconcile against the current durable projection.
function workerSignal(stored: ApplicationStoredEvent) {
  const { sequence } = stored;
  const event = "event" in stored ? stored.event : null;
  switch (event?.type) {
    case "run.created":
    case "run.updated":
      return { sequence, threadId: event.threadId, confirmedOnly: false };
    case "runtime-request.updated":
      return { sequence, threadId: event.threadId, confirmedOnly: true };
    case "subagent.updated":
      if (
        event.payload.origin === "app_owned" &&
        (event.payload.completionWake === "always" || event.payload.completionWake === "never")
      ) {
        return { sequence, threadId: event.payload.childThreadId, confirmedOnly: true };
      }
  }
  return { sequence, threadId: null, confirmedOnly: false };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const threads = yield* ThreadManagementService;

  const commit = Effect.fn("WorkReconciler.commit")(function* <A, E>(
    write: Effect.Effect<
      { readonly value: A; readonly changes: ReadonlyArray<DomainProjectionChange> },
      E,
      SqlClient.SqlClient
    >,
  ) {
    return yield* Effect.uninterruptibleMask((restore) =>
      sql
        .withTransaction(
          restore(
            Effect.gen(function* () {
              const result = yield* write;
              if (result.changes.length > 0) {
                const occurredAt = DateTime.formatIso(yield* DateTime.now);
                yield* events.appendExodusEvents(
                  result.changes.map((change) => ({
                    eventId: EventId.make(uuidV4Unsafe()),
                    requestId: null,
                    occurredAt,
                    change,
                  })),
                );
              }
              return result;
            }),
          ),
        )
        .pipe(
          Effect.tap(({ changes }) =>
            changes.length > 0 ? events.notifyExodusCommitted : Effect.void,
          ),
          Effect.map(({ value }) => value),
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
    );
  });

  const settle = Effect.fn("WorkReconciler.settle")(function* (threadId: ThreadId) {
    const outcome = yield* commit(
      Effect.gen(function* () {
        const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
        if (attempt === undefined) return { value: null, changes: [] };
        if (attempt.executionSnapshotId == null || attempt.phase === "result_committed") {
          return { value: undefined, changes: [] };
        }
        const prefix = workerContinuationSnapshotPrefix(attempt.executionSnapshotId);
        const [run] = yield* sql<
          Pick<OrchestrationV2Run, "id" | "status"> & {
            readonly confirmedRunId: RunId;
          }
        >`
        SELECT run.run_id AS id, run.status, frozen.run_id AS confirmedRunId
        FROM orchestration_v2_projection_runs run
        JOIN exodus_execution_snapshots snapshot ON snapshot.run_id = run.run_id
        JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = ${attempt.executionSnapshotId}
          AND frozen.run_id IS NOT NULL
        WHERE run.thread_id = ${threadId} AND snapshot.thread_id = ${threadId}
          AND snapshot.binding_id = ${attempt.bindingId}
          AND (snapshot.snapshot_id = ${attempt.executionSnapshotId} OR instr(snapshot.snapshot_id, ${prefix}) = 1)
        ORDER BY run.ordinal DESC LIMIT 1
      `;
        if (run === undefined) return { value: undefined, changes: [] };
        const runId = run.id;
        const delegatedTaskId =
          attempt.parentRunId === null
            ? undefined
            : derive.delegatedTaskNode({
                commandId: workerDelegationCommandId(attempt.executionSnapshotId),
              });
        if (delegatedTaskId !== undefined) {
          const [confirmed] = yield* sql`
            SELECT 1 FROM orchestration_v2_projection_subagents
            WHERE subagent_id = ${delegatedTaskId} AND run_id = ${attempt.parentRunId}
              AND child_thread_id = ${threadId} AND origin = 'app_owned'
              AND json_extract(payload_json, '$.completionWake') IN ('always', 'never')
          `;
          if (confirmed === undefined) return { value: undefined, changes: [] };
        }
        const attached = yield* attachAttemptRunIdInTx({
          attemptId: attempt.attemptId,
          // The admission Run ID is immutable. The latest bound snapshot supplies the outcome.
          runId: run.confirmedRunId,
          ...(delegatedTaskId === undefined ? {} : { delegatedTaskId }),
        });
        const terminal =
          run.status === "completed" ||
          run.status === "failed" ||
          run.status === "interrupted" ||
          run.status === "cancelled";
        const active =
          attached.workItem.currentAttemptId === attempt.attemptId &&
          (attached.workItem.status === "running" || attached.workItem.status === "waiting");
        const [pending] = active
          ? yield* sql<{ hasAnyPendingRequest: number; needsHumanDecision: 0 | 1 }>`
            SELECT count(*) AS hasAnyPendingRequest, COALESCE(MAX(
              request.kind <> 'user_input'
              OR ${attached.workItem.origin.initiator.kind} <> 'bot'
              OR json_extract(request.payload_json, '$.escalatedToUserAt') IS NOT NULL
            ), 0) AS needsHumanDecision
            FROM orchestration_v2_projection_runtime_requests request
            JOIN orchestration_v2_projection_nodes node ON node.node_id = request.node_id
            WHERE request.thread_id = ${threadId} AND node.run_id = ${runId}
              AND request.status = 'pending'
              AND request.kind <> 'dynamic_tool_call' AND request.kind <> 'auth_refresh'
              AND (${terminal ? 1 : 0} = 0 OR (
                request.kind = 'user_input'
                AND json_extract(request.payload_json, '$.responseCapability.type') = 'message'
              ))
          `
          : [];
        if (!terminal || (pending?.hasAnyPendingRequest ?? 0) > 0) {
          const requestChanges = active
            ? (yield* markWorkItemWaitingUserDecisionInTx({
                workItemId: attempt.workItemId,
                pending: pending?.needsHumanDecision === 1,
              })).changes
            : [];
          return {
            value: attached.workItem.status === "cancelled" ? attached.attempt : undefined,
            changes: [...attached.changes, ...requestChanges],
          };
        }
        const result =
          run.status === "completed"
            ? yield* settleWorkerResultInTx(
                threadId,
                attached.workItem,
                runId,
                DateTime.formatIso(yield* DateTime.now),
              )
            : { outcome: run.status, result: null };
        const settled = yield* recordAttemptTerminalInTx({
          attemptId: attempt.attemptId,
          ...result,
        });
        return { value: undefined, changes: [...attached.changes, ...settled.changes] };
      }),
    );
    if (outcome === null) return;
    // The attempt has already settled. Its durable origin notice has a separate
    // retry loop; failing it here would retry the same application event forever
    // and prevent a subsequent Worker (including a user retry) from settling.
    yield* flushOwedOriginConfirmation(threads.dispatch, threadId).pipe(
      Effect.catch((cause) => Effect.logWarning("Worker origin notice remains owed", cause)),
    );
    if (outcome !== undefined) {
      // Cancellation is durable; the cancelled sweep owns retries until the run is terminal.
      yield* threads
        .dispatch(workerStopCommand(outcome))
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Cancelled worker stop remains pending", cause),
          ),
        );
    }
  });

  const settleConfirmed = Effect.fn("WorkReconciler.settleConfirmed")(function* (
    attempt: WorkAttempt,
  ) {
    const [snapshot] = yield* sql<{ readonly runId: RunId | null }>`
      SELECT run_id AS runId FROM exodus_execution_snapshots WHERE snapshot_id = ${attempt.executionSnapshotId}
    `;
    if (snapshot?.runId == null) return false;
    yield* settle(attempt.childThreadId);
    return true;
  });

  const observe = Effect.fn("WorkReconciler.observe")(
    function* (
      { taskId, resultRunId, credential }: WorkerObservation,
      authorization: SourceAuthorization["Service"],
    ) {
      if (credential.execution === undefined) return null;
      const { runId, bindingId } = credential.execution;
      const [child] = yield* sql<{ threadId: ThreadId }>`
        SELECT child_thread_id AS threadId FROM orchestration_v2_projection_subagents
        WHERE subagent_id = ${taskId} AND thread_id = ${credential.threadId}
          AND origin = 'app_owned' AND child_thread_id IS NOT NULL
      `;
      if (child !== undefined) yield* settle(child.threadId);
      return yield* commit(
        Effect.gen(function* () {
          const denied = { value: null, changes: [] };
          if ((yield* authorization.authorizeExecution(credential)).decision !== "allow") {
            return denied;
          }
          const attempt = yield* readWorkAttemptByDelegatedTaskInTx(taskId);
          if (attempt === undefined) return denied;
          const delivery = observableWorkerDelivery(
            yield* listWorkDeliveriesForItemInTx(attempt.workItemId),
            attempt.attemptId,
            bindingId,
          );
          if (delivery?.kind === "waiting_notice" && attempt.phase === "dispatch_unknown") {
            const work = yield* readWorkItemInTx(attempt.workItemId);
            if (
              attempt.phase !== "dispatch_unknown" ||
              work?.status !== "waiting" ||
              work.waitingReason !== "unknown_outcome"
            ) {
              return denied;
            }
            const blocker = attempt.failureReason ?? "Worker dispatch was not confirmed.";
            const value = yield* encodeWorkerDeliveryJson({
              status: "unconfirmed",
              author: null,
              outcome: null,
              blocker,
              text: `${blocker} Retry is disabled until reconciliation.`,
            });
            if (delivery.observedByRunId !== null) return { value, changes: [] };
            const { changes } = yield* recordDeliveryObservedByRunInTx({
              deliveryId: delivery.deliveryId,
              runId,
            });
            return { value, changes };
          }
          if (
            delivery !== undefined &&
            (delivery.kind === "cancelled_notice" ||
              (delivery.kind === "waiting_notice" &&
                attempt.phase === "result_committed" &&
                attempt.terminalOutcome !== null &&
                attempt.terminalOutcome !== "completed"))
          ) {
            const work = yield* readWorkItemInTx(attempt.workItemId);
            const outcome = attempt.terminalOutcome ?? "failed";
            const text = confirmedWorkerFollowUpText({
              outcome,
              failureReason: attempt.failureReason,
              resultText: null,
              cancelled: work?.status === "cancelled" || delivery.kind === "cancelled_notice",
            });
            const value = yield* encodeWorkerDeliveryJson({
              status: work?.status === "cancelled" ? "cancelled" : "failed",
              author: null,
              outcome,
              blocker: attempt.failureReason,
              text,
            });
            // The result is read by the authorized destination binding. Do not queue
            // a second terminal notice or retry the legacy path after a real tool read.
            yield* settleObservedOriginNoticeInTx(attempt.attemptId);
            if (delivery.observedByRunId !== null) return { value, changes: [] };
            const { changes } = yield* recordDeliveryObservedByRunInTx({
              deliveryId: delivery.deliveryId,
              runId,
            });
            return { value, changes };
          }
          if (attempt.result == null || delivery?.kind !== "result_published") return denied;
          const caller = yield* authorization.readLiveCallerByThread(credential.threadId);
          const source = yield* lookupFormalSource(attempt.result.sourceId);
          if (
            caller === undefined ||
            source === undefined ||
            source.revision !== attempt.result.revision ||
            (yield* authorization.authorizeSourceRead(caller, source)).decision !== "allow"
          ) {
            return denied;
          }
          const [published] = yield* sql<{ text: string }>`
            SELECT json_extract(message.payload_json, '$.text') AS text
            FROM exodus_source_refs AS source
            JOIN orchestration_v2_projection_messages AS message
              ON message.message_id = source.native_id AND message.thread_id = source.native_scope_id
            WHERE source.source_id = ${attempt.result.sourceId} AND source.revision = ${attempt.result.revision}
              AND source.native_kind = 'thread_message' AND message.run_id = ${resultRunId}
          `;
          if (published === undefined) return denied;
          const value = yield* encodeWorkerDeliveryJson({
            author: source.author,
            outcome: attempt.terminalOutcome,
            blocker: attempt.failureReason,
            text: published.text,
          });
          if (delivery.observedByRunId !== null) return { value, changes: [] };
          const { changes } = yield* recordDeliveryObservedByRunInTx({
            deliveryId: delivery.deliveryId,
            runId,
          });
          return { value, changes };
        }),
      );
    },
    Effect.mapError((cause) => new WorkerDispatchError({ cause })),
  );

  const failedDispatch = Effect.fn("WorkReconciler.failedDispatch")(function* (
    attempt: WorkAttempt,
    outcome: "failed" | "unknown",
    reason: string,
  ) {
    yield* commit(
      Effect.gen(function* () {
        const live = yield* readWorkAttemptByChildThreadInTx(attempt.childThreadId);
        if (live === undefined || live.phase === "result_committed" || live.runId !== null) {
          return { value: undefined, changes: [] };
        }
        const { changes } =
          outcome === "unknown"
            ? yield* markAttemptDispatchUnknownInTx({ attemptId: live.attemptId, wait: true })
            : yield* recordAttemptTerminalInTx({
                attemptId: live.attemptId,
                outcome: "failed",
                result: null,
                failureReason: reason,
              });
        return { value: undefined, changes };
      }),
    );
    // An unconfirmed attempt carries an owed notice from the same transaction.
    // Only the independent delivery loop should retry a rejected origin notice.
  });

  const isDetachedWorkerDispatchAuthorizedInTx = Effect.fn(
    "WorkReconciler.isDetachedWorkerDispatchAuthorized",
  )(function* (work: WorkItem, worker: NonNullable<ExodusDispatchEffect["message"]["worker"]>) {
    if (work.origin.conversationId !== null) return true;
    if (work.origin.bindingId !== null) return false;
    if (work.origin.initiator.kind === "automation") {
      const [liveAuto] = yield* sql<{
        readonly ruleStatus: string;
        readonly subStatus: string;
        readonly grantRevokedAt: string | null;
      }>`
        SELECT rule.status AS ruleStatus, sub.status AS subStatus, grant_row.revoked_at AS grantRevokedAt
        FROM exodus_observation_deliveries AS del
        JOIN exodus_observation_rules AS rule ON rule.rule_id = del.rule_id
        JOIN exodus_observation_subscriptions AS sub ON sub.subscription_id = del.subscription_id
        LEFT JOIN exodus_automation_grants AS grant_row ON grant_row.grant_id = rule.grant_id
        WHERE del.delivery_id = ${work.origin.initiator.deliveryId}
          AND rule.responsible_bot_id = ${work.responsibleBotId}
        LIMIT 1
      `;
      return (
        liveAuto !== undefined &&
        liveAuto.ruleStatus === "active" &&
        liveAuto.subStatus === "active" &&
        liveAuto.grantRevokedAt === null
      );
    }
    if (work.origin.initiator.kind === "workflow_step") {
      const actor = { ...work.origin.initiator, ancestorBotIds: worker.ancestorBotIds ?? [] };
      return yield* verifyWorkflowStepRunningInTx(actor).pipe(
        Effect.andThen(requireWorkflowAncestorBotsInTx(actor, work.projectId)),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.as(true),
        Effect.catchTags({
          target_invalidated: () => Effect.succeed(false),
          permission_denied: () => Effect.succeed(false),
        }),
      );
    }
    return false;
  });

  const executeConfirmedWorkerDispatch = Effect.fn("WorkReconciler.executeConfirmedDispatch")(
    function* (
      effect: WorkerEffect,
      attempt: WorkAttempt,
      origin: Effect.Success<ReturnType<typeof readWorkerOrigin>> | null,
      completionWake: "always" | "never",
      willRetry: boolean,
    ) {
      const run = Effect.gen(function* () {
        if (attempt.parentRunId === null || origin === null) {
          yield* dispatchNative(threads.dispatch, effect);
        } else {
          const { runs } = yield* threads.getThreadRecords(origin.threadId, ["runs"], {
            runIds: [attempt.parentRunId],
          });
          const parentNodeId = runs[0]?.rootNodeId;
          if (parentNodeId == null) {
            return yield* failedDispatch(
              attempt,
              "failed",
              "The Worker parent Run is no longer available.",
            );
          }
          yield* threads
            .dispatch({
              type: "delegated_task.request",
              commandId: workerDelegationCommandId(attempt.executionSnapshotId!),
              parentThreadId: origin.threadId,
              parentRunId: attempt.parentRunId,
              parentNodeId,
              projectId: effect.request.create!.projectId,
              title: effect.request.create!.title,
              task: effect.request.message.text,
              modelSelection: effect.request.message.modelSelection!,
              runtimeMode: effect.request.create!.runtimeMode,
              interactionMode: "default",
              createdBy: effect.request.message.createdBy,
              creationSource: effect.request.message.creationSource,
              completionWake,
            })
            .pipe(Effect.provideService(DispatchExecutionSnapshot, attempt.executionSnapshotId!));
        }
        yield* settleConfirmed(attempt);
      });
      yield* run.pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (yield* settleConfirmed(attempt)) return;
            const action = dispatchFailureAction(cause, willRetry);
            if (action.action === "fail") {
              yield* failedDispatch(attempt, "failed", action.reason);
              return;
            }
            if (action.action === "unknown") {
              yield* failedDispatch(
                attempt,
                "unknown",
                "Native Worker dispatch could not be confirmed.",
              );
            }
            return yield* Effect.fail(cause);
          }),
        ),
      );
    },
  );

  const dispatch = Effect.fn("WorkReconciler.dispatch")(function* (
    effect: WorkerEffect,
    willRetry: boolean,
  ) {
    const attempt = yield* readWorkAttemptByChildThreadInTx(effect.threadId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    if (
      attempt === undefined ||
      effect.request.message.worker?.attemptId !== attempt.attemptId ||
      effect.request.message.worker.launchMode !== attempt.launchMode ||
      attempt.executionSnapshotId === null ||
      effect.request.snapshotId !== attempt.executionSnapshotId ||
      effect.request.create === null
    ) {
      return yield* Effect.fail("Worker dispatch does not match its frozen admission.");
    }
    if (yield* settleConfirmed(attempt)) return;
    const work = yield* readWorkItemInTx(attempt.workItemId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    if (work?.status === "cancelled") {
      return yield* commit(
        Effect.gen(function* () {
          const cancelled = yield* settleUnstartedCancellationInTx(
            attempt.attemptId,
            DateTime.formatIso(yield* DateTime.now),
          );
          return {
            value: undefined,
            changes: cancelled === null ? [] : [workAttemptChange(cancelled)],
          };
        }),
      );
    }
    if (work === undefined || work.currentAttemptId !== attempt.attemptId) return;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const [binding] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings binding
      JOIN exodus_bots bot ON bot.bot_id = binding.bot_id
      WHERE binding.binding_id = ${attempt.bindingId} AND binding.status = 'valid'
        AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
    `;
    const origin =
      work.origin.conversationId === null
        ? null
        : yield* readWorkerOrigin(work.origin).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchTags({
              target_invalidated: () => Effect.undefined,
              permission_denied: () => Effect.undefined,
            }),
          );
    const detachedAuthorized = yield* isDetachedWorkerDispatchAuthorizedInTx(
      work,
      effect.request.message.worker,
    );
    const snapshotAuthorized = yield* verifyWorkerSnapshotAccessInTx({
      workItem: work,
      attempt,
      now: nowIso,
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => false),
    );
    if (
      binding === undefined ||
      origin === undefined ||
      !detachedAuthorized ||
      !snapshotAuthorized ||
      (work.projectId !== null &&
        !(yield* hasWorkerGrant(work.responsibleBotId, work.projectId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        )))
    ) {
      return yield* failedDispatch(
        attempt,
        "failed",
        "Worker execution permission changed before dispatch.",
      );
    }
    const causalRejection = yield* commit(reserveWorkerCausalityInTx(work, attempt, nowIso));
    if (causalRejection !== undefined) {
      return yield* failedDispatch(attempt, "failed", causalRejection);
    }
    yield* executeConfirmedWorkerDispatch(
      effect,
      attempt,
      origin,
      work.origin.initiator.kind === "bot" ? "always" : "never",
      willRetry,
    );
  });

  let cursor = yield* events.latestApplicationSequence.pipe(Effect.orDie);
  yield* Effect.forkScoped(
    sweepUnresolvedAttempts(settle).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.retry(Schedule.spaced("1 second")),
    ),
  );
  // A cancel whose stop fails, and whose run then emits nothing, is invisible to the event
  // stream. Keep asking until the attempt is terminal, then park until woken.
  const wakeCancelled = yield* registerIdleSweep({
    name: "workReconciler.cancelledStop",
    intervalMs: 1_000,
    errorMessage: "Cancelled worker stop will be retried",
    sweep: sweepCancelledAttempts(settle).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  });
  // Full host startup repairs all terminal obligations before opening its barrier.
  // A standalone reconciler has no such owner and performs that repair once on open.
  const startup = yield* Effect.serviceOption(StartupBarrierRegistry);
  const ready = Option.isSome(startup)
    ? startup.value.awaitReady
    : recordTerminalOriginObligationsInTx("repair-on-startup").pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Worker origin recovery will be retried", cause),
        ),
        Effect.retry(Schedule.spaced("1 second")),
      );
  let originReadyDone = false;
  const wakeOrigin = yield* registerIdleSweep({
    name: "workReconciler.originConfirmation",
    intervalMs: 1_000,
    errorMessage: "Worker origin confirmation retry failed",
    deferStandaloneDelivery: true,
    sweep: Effect.gen(function* () {
      if (!originReadyDone) {
        yield* ready.pipe(Effect.provideService(SqlClient.SqlClient, sql));
        originReadyDone = true;
      }
      return yield* flushOwedOriginConfirmations(threads.dispatch).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
    }),
  });
  const wakeRemote = yield* registerIdleSweep({
    name: "workReconciler.remoteWorkers",
    intervalMs: 2_000,
    errorMessage: "Remote worker reconciliation failed",
    sweep: Effect.gen(function* () {
      yield* awaitStartupRecovery;
      return yield* reconcileRemoteWorkers().pipe(Effect.provideService(SqlClient.SqlClient, sql));
    }),
  });
  const wakeIdleSweeps = Effect.all([wakeCancelled, wakeOrigin, wakeRemote], {
    concurrency: "unbounded",
    discard: true,
  });
  const commits = yield* events.subscribeExodusCommits;
  yield* Effect.forever(PubSub.take(commits.commits).pipe(Effect.andThen(wakeIdleSweeps))).pipe(
    Effect.forkScoped,
  );
  const wakeRelevant = wakeCancelled.pipe(Effect.andThen(wakeOrigin));
  yield* Effect.suspend(() =>
    Stream.runForEach(
      events.streamProjectedApplicationEvents({ afterSequence: cursor, project: workerSignal }),
      Effect.fn("WorkReconciler.consumeApplicationEvent")(function* (signal) {
        if (signal.threadId !== null) {
          if (signal.confirmedOnly) {
            const attempt = yield* readWorkAttemptByChildThreadInTx(signal.threadId);
            if (attempt !== undefined) yield* settleConfirmed(attempt);
          } else {
            yield* settle(signal.threadId);
          }
          yield* wakeRelevant;
        }
        // Reopen from the last handled sequence, never from the failed event or a new high water.
        cursor = signal.sequence;
      }),
    ),
  ).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.tapError((cause) => Effect.logWarning("Worker event stream will resume", cause)),
    Effect.retry(Schedule.spaced("1 second")),
    Effect.forkScoped,
  );
  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    effect.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  return WorkReconciler.of({
    observe: Effect.fn("WorkReconciler.observe")(
      (input: WorkerObservation, authorization: SourceAuthorization["Service"]) =>
        withSql(observe(input, authorization)),
    ),
    settle: Effect.fn("WorkReconciler.settle")((threadId: ThreadId) =>
      withSql(
        settle(threadId).pipe(Effect.mapError((cause) => new WorkerDispatchError({ cause }))),
      ),
    ),
    dispatch: Effect.fn("WorkReconciler.runDispatch")((effect, willRetry) =>
      withSql(
        dispatch(effect, willRetry).pipe(
          Effect.mapError((cause) => new WorkerDispatchError({ cause })),
        ),
      ),
    ),
  });
});

export const layer = Layer.effect(WorkReconciler, make);
