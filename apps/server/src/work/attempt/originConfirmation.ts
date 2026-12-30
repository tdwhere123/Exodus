import { staleRoomWorkOrigin } from "../../access/disclosure/roomSourceAuthorization.ts";
import {
  CommandId,
  MessageId,
  type ThreadId,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { WorkAttempt, WorkAttemptTerminalOutcome, WorkItem } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkOriginNoticeWrites } from "../../execution/kernel/BindingExecution.ts";
import { prepareOriginNoticeExecutionSnapshot } from "../../execution/binding/systemWakeSnapshot.ts";
import { readWorkerOrigin } from "./workAdmission.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "../item/workStore.ts";
import {
  readPendingRemoteWorkerNotices,
  readRemoteNoticeOrigin,
} from "../remote/remoteWorkerNotices.ts";

// The row is the owed origin-thread delivery. It survives dispatch_unknown,
// result_pending, and result_committed. It is removed after the notice is delivered
// or the source conversation is permanently gone. A temporary permission failure stays owed.
export const recordUnconfirmedOriginObligationInTx = Effect.fn(
  "WorkOriginConfirmation.recordUnconfirmed",
)(function* (attemptId: WorkAttemptId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_work_origin_confirmations (attempt_id, kind, owed_at)
    VALUES (${attemptId}, 'unconfirmed', ${DateTime.formatIso(yield* DateTime.now)})
    ON CONFLICT (attempt_id) DO NOTHING
  `;
});

export const recordConfirmedOriginObligationInTx = Effect.fn(
  "WorkOriginConfirmation.recordConfirmed",
)(function* (attemptId: WorkAttemptId) {
  const sql = yield* SqlClient.SqlClient;
  const owedAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO exodus_work_origin_confirmations (attempt_id, kind, owed_at)
    VALUES (${attemptId}, 'confirmed', ${owedAt})
    ON CONFLICT (attempt_id) DO UPDATE SET kind = 'confirmed'
  `;
});

const clearOriginObligationInTx = Effect.fn("WorkOriginConfirmation.clear")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${attemptId}`;
});

const recordFinalOriginReceiptInTx = Effect.fn("WorkOriginConfirmation.recordFinal")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_work_origin_notice_receipts (attempt_id, delivered_at)
    VALUES (${attemptId}, ${DateTime.formatIso(yield* DateTime.now)})
    ON CONFLICT (attempt_id) DO NOTHING
  `;
});

// An authorized tool read is stronger evidence than a queued legacy notice.
export const settleObservedOriginNoticeInTx = Effect.fn("WorkOriginConfirmation.settleObserved")(
  function* (attemptId: WorkAttemptId) {
    yield* recordFinalOriginReceiptInTx(attemptId);
    yield* clearOriginObligationInTx(attemptId);
  },
);

const originReceiptIsFinal = Effect.fn("WorkOriginConfirmation.receiptIsFinal")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM exodus_work_origin_notice_receipts WHERE attempt_id = ${attemptId}
    `;
  return row !== undefined;
});

const advanceOriginObligationInTx = Effect.fn("WorkOriginConfirmation.advance")(function* (
  attemptId: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_work_origin_confirmations SET kind = 'confirmed'
    WHERE attempt_id = ${attemptId} AND kind = 'unconfirmed'
  `;
});

export function unconfirmedWorkerNoticeText(reason: string): string {
  const blocker = reason.trim().length > 0 ? reason.trim() : "Worker dispatch was not confirmed.";
  const sentence = blocker.endsWith(".") ? blocker : `${blocker}.`;
  return `${sentence} The outcome is unconfirmed. Retry is disabled until reconciliation.`;
}

export function confirmedWorkerFollowUpText(input: {
  readonly outcome: WorkAttemptTerminalOutcome;
  readonly failureReason: string | null;
  readonly resultText: string | null;
  readonly cancelled?: boolean;
}): string {
  const detail = input.resultText?.trim() || input.failureReason?.trim() || "";
  const body = detail.length === 0 ? "" : detail.endsWith(".") ? `${detail} ` : `${detail}. `;
  const prefix = input.cancelled === true ? "The work was cancelled. " : "";
  return `${prefix}${body}The outcome is confirmed: ${input.outcome}.`;
}

export const deliverWorkerOriginNotice = Effect.fn("WorkReconciler.deliverOriginNotice")(function* (
  deliver: WorkOriginNoticeWrites["Service"]["deliver"],
  input: {
    readonly threadId: ThreadId;
    readonly attemptId: WorkAttemptId;
    readonly kind: "unconfirmed" | "confirmed";
    readonly workerOutcome?: WorkAttemptTerminalOutcome;
    readonly text: string;
  },
  admit?: (
    messageId: MessageId,
  ) => NonNullable<Parameters<WorkOriginNoticeWrites["Service"]["deliver"]>[1]>,
) {
  const messageId = MessageId.make(
    input.kind === "unconfirmed"
      ? `worker-unconfirmed:${input.attemptId}`
      : `worker-result:${input.attemptId}`,
  );
  const workerOutcome = input.workerOutcome ?? "unknown";
  // The envelope outcome is the Worker status. Sending the message is not itself "completed".
  const outcome =
    input.kind === "unconfirmed" || workerOutcome === "unknown" ? "unknown" : workerOutcome;
  yield* deliver(
    {
      commandId: CommandId.make(`server:${messageId}`),
      threadId: input.threadId,
      messageId,
      text: input.text,
      notification: {
        source: { kind: "command" },
        outcome,
        summary:
          input.kind === "unconfirmed"
            ? "Worker outcome is unconfirmed"
            : `Worker outcome is ${workerOutcome}`,
        detail: input.text,
      },
    },
    admit?.(messageId),
  );
});

const readBotOriginDelivery = Effect.fn("WorkOriginConfirmation.readBotOrigin")(function* (
  workItemId: WorkItem["workItemId"],
) {
  const work = yield* readWorkItemInTx(workItemId);
  if (
    work?.origin.initiator.kind !== "bot" ||
    work.origin.conversationId === null ||
    work.origin.bindingId === null
  ) {
    return { status: "absent" as const };
  }
  return yield* readWorkerOrigin(work.origin).pipe(
    Effect.map((binding) => ({ status: "ready" as const, binding })),
    Effect.catchTags({
      target_invalidated: () => Effect.succeed({ status: "absent" as const }),
      permission_denied: () => Effect.succeed({ status: "unavailable" as const }),
    }),
  );
});

const readTerminalResultText = Effect.fn("WorkOriginConfirmation.readResultText")(function* (
  attempt: WorkAttempt,
) {
  if (attempt.result == null) return null;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly text: string | null }>`
    SELECT json_extract(message.payload_json, '$.text') AS text
    FROM exodus_source_refs AS source
    JOIN exodus_messages AS message
      ON message.message_id = source.native_id AND message.thread_id = source.native_scope_id
    WHERE source.source_id = ${attempt.result.sourceId}
      AND source.revision = ${attempt.result.revision}
      AND source.native_kind = 'thread_message'
  `;
  return row?.text ?? null;
});

// Online settlement and restart recovery consume the same frozen remote command.
const admitRemoteOriginNotice = Effect.fn("WorkOriginConfirmation.admitRemoteNotice")(function* (
  attemptId: WorkAttemptId,
  noticeId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const notice = (yield* readPendingRemoteWorkerNotices(attemptId)).find(
        (candidate) => candidate.notice_id === noticeId,
      );
      const origin = notice === undefined ? undefined : yield* readRemoteNoticeOrigin(notice);
      const attempt = yield* readWorkAttemptInTx(attemptId);
      if (
        notice === undefined ||
        origin === undefined ||
        attempt === undefined ||
        (notice.kind === "confirmed" &&
          (attempt.phase !== "result_committed" || attempt.terminalOutcome !== notice.outcome))
      ) {
        return yield* Effect.fail("Remote worker notice is no longer authorized.");
      }
      return yield* prepareOriginNoticeExecutionSnapshot(
        origin,
        MessageId.make(notice.notice_id),
        attempt.parentRunId,
      );
    }),
  );
});

export const flushRemoteWorkerNotices = Effect.fn("WorkOriginConfirmation.flushRemote")(function* (
  deliver: WorkOriginNoticeWrites["Service"]["deliver"],
  attemptId?: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  const pending = yield* readPendingRemoteWorkerNotices(attemptId);
  for (const notice of pending) {
    yield* Effect.gen(function* () {
      if (notice.kind === "confirmed" && (yield* originReceiptIsFinal(notice.attempt_id))) {
        yield* clearOriginObligationInTx(notice.attempt_id);
        return;
      }
      const origin = yield* readRemoteNoticeOrigin(notice);
      if (!origin) return;
      const admit = admitRemoteOriginNotice(notice.attempt_id, notice.notice_id).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) =>
          typeof cause === "string" ? cause : "Remote worker notice admission failed.",
        ),
      );
      if (notice.kind === "confirmed") {
        yield* deliverWorkerOriginNotice(
          deliver,
          {
            threadId: origin.threadId,
            attemptId: notice.attempt_id,
            kind: "confirmed",
            workerOutcome: notice.outcome,
            text: notice.text,
          },
          () => admit,
        );
      } else {
        yield* deliver(
          {
            commandId: CommandId.make(`server:${notice.notice_id}`),
            messageId: MessageId.make(notice.notice_id),
            threadId: origin.threadId,
            text: notice.text,
            notification: {
              source: { kind: "command" },
              outcome: "unknown",
              summary: "Remote worker question",
              detail: notice.text,
            },
          },
          admit,
        );
      }
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_remote_worker_notices SET delivered_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE notice_id = ${notice.notice_id}`;
          if (notice.kind === "confirmed") yield* settleObservedOriginNoticeInTx(notice.attempt_id);
        }),
      );
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("Remote worker notice delivery failed", cause)),
    );
  }
  const remaining = yield* readPendingRemoteWorkerNotices(attemptId);
  return remaining.length > 0;
});

export const flushOwedOriginConfirmation = Effect.fn("WorkOriginConfirmation.flush")(function* (
  deliver: WorkOriginNoticeWrites["Service"]["deliver"],
  threadId: ThreadId,
) {
  const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
  if (attempt === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const [owed] = yield* sql<{ readonly kind: "unconfirmed" | "confirmed" }>`
    SELECT kind FROM exodus_work_origin_confirmations WHERE attempt_id = ${attempt.attemptId}
  `;
  if (owed === undefined) return;
  if (attempt.targetEnvironmentId !== undefined && attempt.targetEnvironmentId !== "local") {
    yield* flushRemoteWorkerNotices(deliver, attempt.attemptId);
    return;
  }
  // A legacy obligation must not turn a quiet attempt into a new parent run.
  if (attempt.completionWake === "never" || (yield* originReceiptIsFinal(attempt.attemptId))) {
    yield* clearOriginObligationInTx(attempt.attemptId);
    return;
  }
  const origin = yield* readBotOriginDelivery(attempt.workItemId);
  // A missing grant can return. A deleted or invalidated source conversation cannot.
  if (origin.status === "unavailable") return;
  if (origin.status === "absent") {
    yield* recordFinalOriginReceiptInTx(attempt.attemptId);
    yield* clearOriginObligationInTx(attempt.attemptId);
    return;
  }
  // The writer invokes this only for a new command. A replay uses its existing receipt.
  const admit = (kind: "unconfirmed" | "confirmed") => (messageId: MessageId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [pending] = yield* sql`
            SELECT 1 FROM exodus_work_origin_confirmations
            WHERE attempt_id = ${attempt.attemptId} AND kind = ${kind}
          `;
          if (!pending || (yield* originReceiptIsFinal(attempt.attemptId))) {
            return yield* Effect.fail("Worker notice is no longer owed.");
          }
          return yield* prepareOriginNoticeExecutionSnapshot(
            origin.binding,
            messageId,
            attempt.parentRunId,
          );
        }),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) =>
          typeof cause === "string" ? cause : "Worker notice admission failed.",
        ),
      );
  if (owed.kind === "unconfirmed") {
    yield* deliverWorkerOriginNotice(
      deliver,
      {
        threadId: origin.binding.threadId,
        attemptId: attempt.attemptId,
        kind: "unconfirmed",
        text: unconfirmedWorkerNoticeText("Native Worker dispatch could not be confirmed."),
      },
      admit("unconfirmed"),
    );
    yield* advanceOriginObligationInTx(attempt.attemptId);
  }
  if (attempt.phase !== "result_committed" || attempt.terminalOutcome === null) return;
  const resultText = yield* readTerminalResultText(attempt);
  const work = yield* readWorkItemInTx(attempt.workItemId);
  yield* deliverWorkerOriginNotice(
    deliver,
    {
      threadId: origin.binding.threadId,
      attemptId: attempt.attemptId,
      kind: "confirmed",
      workerOutcome: attempt.terminalOutcome,
      text: confirmedWorkerFollowUpText({
        outcome: attempt.terminalOutcome,
        failureReason: attempt.failureReason,
        resultText,
        cancelled: work?.status === "cancelled",
      }),
    },
    admit("confirmed"),
  );
  yield* recordFinalOriginReceiptInTx(attempt.attemptId);
  yield* clearOriginObligationInTx(attempt.attemptId);
});

export const flushOwedOriginConfirmations = Effect.fn("WorkOriginConfirmation.flushOwed")(
  function* (deliver: WorkOriginNoticeWrites["Service"]["deliver"]) {
    const sql = yield* SqlClient.SqlClient;
    const remotePending = yield* flushRemoteWorkerNotices(deliver);
    const owed = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT attempt.child_thread_id AS threadId
      FROM exodus_work_origin_confirmations owed
      JOIN exodus_work_attempts attempt ON attempt.attempt_id = owed.attempt_id
      WHERE attempt.target_environment_id = 'local'
    `;
    for (const row of owed) {
      yield* flushOwedOriginConfirmation(deliver, row.threadId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Worker origin confirmation retry failed", cause),
        ),
      );
    }
    const remaining = yield* sql<{ readonly pending: number }>`
      SELECT 1 AS pending
      FROM exodus_work_origin_confirmations owed
      JOIN exodus_work_attempts attempt ON attempt.attempt_id = owed.attempt_id
      JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      WHERE attempt.target_environment_id = 'local'
        AND NOT EXISTS (${staleRoomWorkOrigin(sql, sql`work.origin_binding_id`)})
        AND (owed.kind = 'unconfirmed' OR attempt.phase = 'result_committed')
      LIMIT 1
    `;
    return remotePending || remaining.length > 0;
  },
  Effect.catch((cause) =>
    Effect.logWarning("Worker origin confirmation retry failed", cause).pipe(Effect.as(true)),
  ),
);
