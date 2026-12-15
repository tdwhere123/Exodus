import {
  CommandId,
  EventId,
  MessageId,
  ThreadId,
  type IsoDateTime,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type {
  RemoteRunLocator,
  WorkAttempt,
  WorkCompletionWake,
  WorkItem,
  WorkOrigin,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { recordUsageCostInTx } from "../../execution/usage/usageBudget.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  confirmedWorkerFollowUpText,
  deliverWorkerOriginNotice,
  recordConfirmedOriginObligationInTx,
} from "../attempt/originConfirmation.ts";
import { encodeRemoteRunJson } from "../item/workRowCodec.ts";
import {
  readWorkAttemptInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
  workAttemptChange,
} from "../item/workStore.ts";
import {
  completionWakeOf,
  locatorFromLease,
  type RemoteLeaseView as RemoteLease,
  type RemoteWorkerReturn,
} from "./remoteLease.ts";

// Peer calls have already completed. Publish the same redacted attempt as a reconnect snapshot.
const commitReceipt = Effect.fn("RemoteWorker.commitReceipt")(function* <
  A extends { readonly changes: ReadonlyArray<DomainProjectionChange> },
  E,
>(now: IsoDateTime, write: Effect.Effect<A, E, SqlClient.SqlClient>) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* Effect.serviceOption(OrchestrationEventStore);
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const result = yield* write;
      if (Option.isSome(events) && result.changes.length > 0) {
        yield* events.value.appendExodusEvents(
          result.changes.map((change) => ({
            eventId: EventId.make(uuidV4Unsafe()),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
      }
      return result;
    }),
  );
  if (Option.isSome(events) && result.changes.length > 0) yield* events.value.notifyExodusCommitted;
  return result;
});

interface RemoteProgress {
  readonly attempt: WorkAttempt;
  readonly lease: RemoteLease;
  readonly environmentId: string;
  readonly now: IsoDateTime;
}

const writeRemoteProgress = Effect.fn("RemoteWorker.writeProgress")(function* (
  input: RemoteProgress,
) {
  const { attemptId, dispatchReceiptKey } = input.attempt;
  const locator = locatorFromLease(input.environmentId, input.lease, dispatchReceiptKey);
  const remoteRunJson =
    locator === null ? null : yield* encodeRemoteRunJson(locator).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  const updated = yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'result_pending',
        run_id = COALESCE(run_id, ${input.lease.runId}),
        remote_run_json = ${remoteRunJson},
        version = version + 1,
        updated_at = ${input.now}
    WHERE attempt_id = ${attemptId} AND phase <> 'result_committed'
      AND (phase <> 'result_pending' OR remote_run_json IS NOT ${remoteRunJson})
    RETURNING attempt_id
  `;
  const changes: DomainProjectionChange[] = [];
  if (updated.length === 0) return { changes };
  const itemUpdated = yield* sql`
    UPDATE exodus_work_items
    SET status = 'running', waiting_reason = NULL, version = version + 1, updated_at = ${input.now}
    WHERE current_attempt_id = ${attemptId} AND status = 'open'
    RETURNING work_item_id
  `;
  // A terminal receipt publishes the final attempt in this same transaction.
  if (input.lease.phase !== "running") return { changes };
  const attempt = yield* readWorkAttemptInTx(attemptId);
  if (attempt) changes.push(workAttemptChange(attempt));
  if (itemUpdated.length > 0) {
    const value = yield* readWorkItemInTx(input.attempt.workItemId);
    if (value) changes.push({ kind: "upsert", entity: { entity: "work_item", value } });
  }
  return { changes };
});

export const writeDispatchUnknown = Effect.fn("RemoteWorker.writeUnknown")(function* (
  attemptId: string,
  now: IsoDateTime,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'dispatch_unknown', version = version + 1, updated_at = ${now}
    WHERE attempt_id = ${attemptId} AND phase = 'accepted'
  `;
});

const usageFacts = (usage: RemoteRunLocator["usage"] | null) => {
  if (usage === null) {
    return {
      inputTokens: null,
      outputTokens: null,
      costUnits: null,
      tokenState: "unknown" as const,
      costState: "unknown" as const,
    };
  }
  const inputTokens = usage.inputTokens;
  const outputTokens = usage.outputTokens;
  const costUnits = usage.costUnits;
  const tokenState =
    inputTokens !== null && outputTokens !== null
      ? ("known" as const)
      : inputTokens === null && outputTokens === null
        ? ("unknown" as const)
        : ("partial" as const);
  return {
    inputTokens: tokenState === "unknown" ? null : inputTokens,
    outputTokens: tokenState === "unknown" ? null : outputTokens,
    costUnits,
    tokenState,
    costState: costUnits === null ? ("unknown" as const) : ("known" as const),
  };
};

const recordRemoteUsage = Effect.fn("RemoteWorker.recordUsage")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly botId: string;
  readonly environmentId: string;
  readonly now: IsoDateTime;
}) {
  const facts = usageFacts(input.attempt.remoteRun?.usage ?? null);
  const receipt = input.attempt.dispatchReceiptKey ?? input.attempt.attemptId;
  yield* recordUsageCostInTx({
    runId: `remote:${receipt}`,
    attemptId: input.attempt.attemptId,
    botId: input.botId,
    providerInstanceId: `remote:${input.environmentId}`,
    occurredAt: input.now,
    ...facts,
  });
});

const recordReturns = Effect.fn("RemoteWorker.recordReturns")(function* (input: {
  readonly attemptId: string;
  readonly initiatorKind: WorkOrigin["initiator"]["kind"];
  readonly completionWake: WorkCompletionWake;
  readonly originThreadId: string | null;
  readonly returns: ReadonlyArray<RemoteWorkerReturn>;
  readonly now: IsoDateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  for (const item of input.returns) {
    const audience =
      item.kind === "approval" ? "user" : input.initiatorKind === "bot" ? "bot" : "user";
    yield* sql`
      INSERT INTO exodus_remote_worker_returns (
        return_id, attempt_id, kind, audience, prompt, created_at
      ) VALUES (
        ${item.returnId}, ${input.attemptId}, ${item.kind}, ${audience}, ${item.prompt}, ${input.now}
      )
      ON CONFLICT(return_id) DO NOTHING
    `;
  }
  if (input.completionWake === "never" || input.originThreadId === null) return;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threads)) return;
  for (const item of input.returns) {
    yield* threads.value
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:remote-return:${item.returnId}`),
        threadId: ThreadId.make(input.originThreadId),
        messageId: MessageId.make(`remote-return:${item.returnId}`),
        text: item.prompt,
        notification: {
          source: { kind: "command" as const },
          outcome: "unknown" as const,
          summary: item.kind === "approval" ? "Remote worker approval" : "Remote worker question",
          detail: item.prompt,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" as const },
        createdBy: "agent" as const,
        creationSource: "server" as const,
      })
      .pipe(Effect.ignore);
  }
});

export const finishLocalAttempt = Effect.fn("RemoteWorker.finishLocal")(function* (input: {
  readonly attemptId: WorkAttemptId;
  readonly outcome: "completed" | "failed" | "cancelled" | "interrupted";
  readonly failureReason?: string;
  readonly receipt?: RemoteProgress;
  readonly now: IsoDateTime;
}) {
  const committed = yield* commitReceipt(
    input.now,
    Effect.gen(function* () {
      if (input.receipt) yield* writeRemoteProgress(input.receipt);
      return yield* recordAttemptTerminalInTx({
        attemptId: input.attemptId,
        outcome: input.outcome,
        result: null,
        failureReason:
          input.failureReason !== undefined
            ? input.failureReason
            : input.outcome === "completed"
              ? null
              : input.outcome,
        now: input.now,
      });
    }),
  );
  const attempt = committed.attempt;
  const workItem = committed.workItem;
  const wake = completionWakeOf(attempt.completionWake);
  const sql = yield* SqlClient.SqlClient;
  if (wake === "never") {
    yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${attempt.attemptId}`;
    return committed;
  }
  if (workItem.origin.initiator.kind === "bot") {
    yield* recordConfirmedOriginObligationInTx(attempt.attemptId);
    const threads = yield* Effect.serviceOption(ThreadManagementService);
    if (Option.isSome(threads) && workItem.origin.conversationId !== null) {
      const [originThread] = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM exodus_execution_bindings
        WHERE binding_id = ${workItem.origin.bindingId}
      `;
      if (originThread !== undefined) {
        yield* deliverWorkerOriginNotice(threads.value.dispatch, {
          threadId: originThread.thread_id as ThreadId,
          attemptId: attempt.attemptId,
          kind: "confirmed",
          workerOutcome: input.outcome,
          text: confirmedWorkerFollowUpText({
            outcome: input.outcome,
            failureReason: attempt.failureReason,
            resultText: attempt.remoteRun?.resultText ?? null,
            cancelled: workItem.status === "cancelled",
          }),
        }).pipe(Effect.ignore);
      }
    }
  }
  return committed;
});

export const applyLease = Effect.fn("RemoteWorker.applyLease")(function* (input: {
  readonly attempt: WorkAttempt;
  readonly workItem: WorkItem;
  readonly lease: RemoteLease;
  readonly now: IsoDateTime;
}) {
  const environmentId =
    input.attempt.targetEnvironmentId ?? input.workItem.targetEnvironmentId ?? "";
  if (input.lease.phase === "unknown") {
    if (input.attempt.phase === "accepted")
      yield* writeDispatchUnknown(input.attempt.attemptId, input.now);
    return;
  }
  const receipt = { attempt: input.attempt, lease: input.lease, environmentId, now: input.now };
  if (input.lease.phase === "running") {
    yield* commitReceipt(input.now, writeRemoteProgress(receipt));
    yield* recordReturns({
      attemptId: input.attempt.attemptId,
      initiatorKind: input.workItem.origin.initiator.kind,
      completionWake: completionWakeOf(input.attempt.completionWake),
      originThreadId: null,
      returns: input.lease.returns,
      now: input.now,
    });
    return;
  }
  const outcome =
    input.lease.phase === "completed"
      ? "completed"
      : input.lease.phase === "failed"
        ? "failed"
        : "cancelled";
  const finished = yield* finishLocalAttempt({
    attemptId: input.attempt.attemptId,
    receipt,
    outcome,
    now: input.now,
  });
  yield* recordRemoteUsage({
    attempt: finished.attempt,
    botId: input.workItem.responsibleBotId,
    environmentId,
    now: input.now,
  });
  yield* recordReturns({
    attemptId: input.attempt.attemptId,
    initiatorKind: input.workItem.origin.initiator.kind,
    completionWake: completionWakeOf(input.attempt.completionWake),
    originThreadId: null,
    returns: input.lease.returns,
    now: input.now,
  });
});
