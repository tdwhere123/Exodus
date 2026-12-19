import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  restartContinuationPredicate,
  transitionEffectInTx,
} from "../engine/journal/effectOutboxWrites.ts";
import { RECONCILE_BEFORE_RETRY_EFFECT_TYPES } from "../engine/journal/effectRequests.ts";
import {
  ExodusDispatchEffect,
  ExodusWorkerAnswerEffect,
  nativeCommandReferences,
} from "../../protocol/command/DispatchEffect.ts";
import { blockedRestartThread } from "./startupBarriers.ts";

export const unknownNativeEffectReason = "Native effect outcome is unknown after process loss.";
export const nativeRejectionPrefix = "Native command was rejected.";
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([ExodusDispatchEffect, ExodusWorkerAnswerEffect])),
);

export const reconcileNativeEffectsInTx = Effect.fn("NativeEffectRecovery.reconcileNative")(
  function* (
    sql: SqlClient.SqlClient,
    now: string,
    claim?: { readonly effectId: string; readonly workerId: string },
  ) {
    const rows = yield* sql<{
      id: string;
      threadId: ThreadId;
      payload: string;
      held: 0 | 1;
    }>`
    SELECT effect_id AS id, thread_id AS threadId, payload_json AS payload,
      (status = 'cancelled') AS held
    FROM exodus_effect_outbox effect
    WHERE (status = 'running' OR (status = 'pending' AND attempt_count > 0)
      OR (status = 'cancelled' AND outcome_code = 'unknown_native_effect'))
      AND effect_type IN ${sql.in(RECONCILE_BEFORE_RETRY_EFFECT_TYPES)}
      AND ${
        claim === undefined
          ? sql`1 = 1`
          : sql`effect_id = ${claim.effectId}
        AND status = 'running' AND lease_owner = ${claim.workerId}`
      }
      AND NOT (effect_type = 'exodus.native.dispatch' AND EXISTS (
        SELECT 1 FROM exodus_recipient_deliveries delivery
        JOIN exodus_execution_bindings binding ON binding.binding_id = delivery.binding_id
        WHERE delivery.command_id = CASE
            WHEN json_valid(effect.payload_json)
            THEN json_extract(effect.payload_json, '$.message.messageId')
          END
          AND binding.thread_id = effect.thread_id
          AND delivery.status NOT IN ('cancelled', 'rejected')
      ))
    ORDER BY effect_id
  `;
    const settled: string[] = [];
    let cancelled = 0;
    for (const { id, threadId, payload, held } of rows) {
      const decoded = yield* Effect.result(decodeRequest(payload));
      const request = Result.isSuccess(decoded) ? decoded.success : undefined;
      const reference =
        request === undefined
          ? undefined
          : nativeCommandReferences({ id, threadId, request }).at(-1);
      const expectedType =
        request?.type === "exodus.worker.answer"
          ? "runtime-request.respond"
          : request?.message.worker?.launchMode === "parent_run_delegation"
            ? "delegated_task.request"
            : "message.dispatch";
      const [receipt] =
        reference === undefined
          ? []
          : yield* sql<{ status: string; error: string | null }>`
      SELECT status, error FROM exodus_command_receipts
      WHERE command_id = ${reference.commandId} AND aggregate_kind = 'thread'
        AND command_type = ${expectedType} AND (
          aggregate_id = ${threadId}
          OR (${expectedType} = 'delegated_task.request' AND aggregate_id = (
            SELECT parent.thread_id FROM exodus_work_attempts attempt
            JOIN orchestration_v2_projection_runs parent ON parent.run_id = attempt.parent_run_id
            WHERE attempt.child_thread_id = ${threadId}
          ))
        )
    `;
      const rejected = receipt?.status === "rejected";
      const snapshotId =
        request?.type === "exodus.native.dispatch" ? request.snapshotId : undefined;
      const [admitted] =
        rejected || snapshotId === undefined
          ? []
          : yield* sql`
      SELECT 1 FROM exodus_execution_snapshots snapshot
      JOIN orchestration_v2_projection_runs run
        ON run.run_id = snapshot.run_id AND run.thread_id = snapshot.thread_id
      WHERE snapshot.snapshot_id = ${snapshotId} AND snapshot.thread_id = ${threadId}
        AND json_extract(run.payload_json, '$.userMessageId') = ${reference?.messageId ?? null}
    `;
      const accepted = receipt?.status === "accepted" || admitted !== undefined;
      if (held === 1 && !accepted && !rejected) continue;
      yield* transitionEffectInTx(
        sql,
        sql`effect_id = ${id}`,
        accepted
          ? { status: "succeeded", outcomeCode: "succeeded", lastError: null }
          : rejected
            ? {
                status: "failed",
                outcomeCode: "denied",
                lastError:
                  receipt.error === null
                    ? nativeRejectionPrefix
                    : `${nativeRejectionPrefix} ${receipt.error}`,
              }
            : {
                status: "cancelled",
                outcomeCode: "unknown_native_effect",
                lastError: unknownNativeEffectReason,
              },
        { at: now, discardIds: true },
      );
      settled.push(id);
      if (!accepted && !rejected) cancelled++;
    }
    return { settled, cancelled };
  },
);

export const reconcileEffectsAfterProcessLoss = Effect.fn("NativeEffectRecovery.reconcileOutbox")(
  function* (
    sql: SqlClient.SqlClient,
    now: string,
    types: {
      readonly processBound: ReadonlyArray<string>;
      readonly replaySafe: ReadonlyArray<string>;
    },
  ) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const cancelled = yield* transitionEffectInTx(
          sql,
          sql`status IN ('pending', 'running') AND (
          effect_type IN ${sql.in(types.processBound)}
          OR ((${restartContinuationPredicate(sql, sql`effect.effect_type`, sql`effect.payload_json`)}) AND
            ${blockedRestartThread(sql, sql`effect.thread_id`)})
          OR (effect_type = 'exodus.worker.answer' AND effect.attempt_count = 0 AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests request
            WHERE request.runtime_request_id = CASE
                WHEN json_valid(effect.payload_json)
                THEN json_extract(effect.payload_json, '$.requestId')
              END
              AND request.thread_id = effect.thread_id AND request.status <> 'pending'
              -- An unstarted human override still has work to do after a Bot resolves the question.
              AND NOT EXISTS (
                SELECT 1
                FROM exodus_work_attempts AS attempt
                JOIN exodus_work_items AS work ON work.current_attempt_id = attempt.attempt_id
                JOIN exodus_execution_bindings AS binding ON binding.binding_id = attempt.binding_id
                WHERE attempt.child_thread_id = request.thread_id
                  AND attempt.phase <> 'result_committed'
                  AND work.status IN ('open', 'running', 'waiting') AND binding.status = 'valid'
                  AND request.status = 'resolved' AND request.kind = 'user_input'
                  AND json_extract(request.payload_json, '$.answeredBy.kind') = 'bot'
                  AND CASE WHEN json_valid(effect.payload_json)
                    THEN json_extract(effect.payload_json, '$.response.kind') END = 'user_input'
              )
          ))
        )
          `,
          {
            status: "cancelled",
            outcomeCode: "cancelled",
            lastError: "Cancelled because the server process ended before the effect completed.",
          },
          { at: now },
        );
        const requeued = yield* transitionEffectInTx(
          sql,
          sql`status = 'running' AND effect_type IN ${sql.in(types.replaySafe)}`,
          {
            status: "pending",
            availableAt: now,
            lastError: "Requeued after the previous server process ended.",
          },
          { at: now },
        );
        const native = yield* reconcileNativeEffectsInTx(sql, now);
        return {
          cancelled: cancelled.length + native.cancelled,
          requeued: requeued.length,
          settled: [...cancelled.map(({ effect_id }) => effect_id), ...native.settled],
        };
      }),
    );
  },
);
