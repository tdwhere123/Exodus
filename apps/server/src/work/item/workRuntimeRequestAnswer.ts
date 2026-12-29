import {
  AnswerWorkRuntimeRequestPayload,
  LOCAL_TARGET_ENVIRONMENT,
  WorkAnswerRuntimeRequestCommand,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isIdenticalResolvedReplay } from "../../execution/commands/thread/runtimeRequests.ts";
import {
  decodeRuntimeRequestPayload,
  decodeTurnItemPayload,
} from "../../execution/projection/codecs.ts";
import { nativeDispatchCommandId } from "../../protocol/command/DispatchEffect.ts";
import { readReceipt } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { answerRemoteWorkerAttempt } from "../remote/remoteWorkerDriver.ts";
import { prepareMatterWorkControl } from "../matter/matterWorkControl.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;
const decodeAnswerWorkRuntimeRequestPayload = Schema.decodeEffect(AnswerWorkRuntimeRequestPayload);

const answerRemoteWorkRuntimeRequest = Effect.fn("WorkService.answerRemoteRuntimeRequest")(
  function* (
    admission: CommandAdmission["Service"],
    envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand>,
    payload: AnswerWorkRuntimeRequestPayload,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const stored = yield* readReceipt(sql, envelope.requestId).pipe(
      Effect.mapError(() => internalFault),
    );
    if (stored !== undefined) {
      return yield* admission.admit(envelope, Effect.fail(internalFault));
    }
    const routed = yield* answerRemoteWorkerAttempt(payload).pipe(Effect.result);
    if (Result.isFailure(routed)) {
      if (routed.failure._tag === "configuration_unavailable") {
        return yield* Effect.fail(unavailable);
      }
      if (routed.failure._tag === "target_invalidated") {
        return yield* admission.admit(envelope, Effect.fail(invalidated));
      }
      return yield* Effect.fail(internalFault);
    }
    return yield* admission.admit(
      envelope,
      Effect.succeed({
        value: routed.success,
        changes: [] as const,
        effects: [] as const,
      }),
    );
  },
);

const isRemoteWorkAttempt = Effect.fn("WorkService.isRemoteAttempt")(function* (
  attemptId: AnswerWorkRuntimeRequestPayload["attemptId"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly target_environment_id: string }>`
    SELECT target_environment_id FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
  `.pipe(Effect.mapError(() => internalFault));
  return row !== undefined && row.target_environment_id !== LOCAL_TARGET_ENVIRONMENT;
});

const readActiveInteraction = Effect.fn("WorkService.readActiveInteraction")(function* (
  payload: AnswerWorkRuntimeRequestPayload,
) {
      const tx = yield* SqlClient.SqlClient;
      const [request] = yield* tx<{
        readonly status: "pending" | "resolved";
        readonly payload: string;
        readonly nodeId: string;
        readonly active: 0 | 1;
      }>`
        SELECT request.status, request.payload_json AS payload, request.node_id AS nodeId,
          CASE WHEN work.current_attempt_id = attempt.attempt_id
            AND attempt.phase <> 'result_committed'
            AND work.status IN ('open', 'running', 'waiting') AND binding.status = 'valid'
            THEN 1 ELSE 0 END AS active
        FROM exodus_runtime_interactions AS request
        JOIN exodus_work_attempts AS attempt ON attempt.child_thread_id = request.thread_id
        JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
        JOIN exodus_execution_bindings AS binding ON binding.binding_id = attempt.binding_id
        WHERE request.runtime_request_id = ${payload.runtimeRequestId}
          AND request.thread_id = ${payload.childThreadId}
          AND attempt.attempt_id = ${payload.attemptId}
          AND attempt.work_item_id = ${payload.workItemId}
          AND request.status IN ('pending', 'resolved')
          AND ${
            payload.response.kind === "user_input"
              ? tx`request.kind = 'user_input'`
              : tx`request.kind NOT IN ('user_input', 'dynamic_tool_call', 'auth_refresh')`
          }
      `;
      if (request === undefined || (request.status === "pending" && request.active !== 1)) {
        return yield* Effect.fail(invalidated);
      }
  return request;
});

export const answerWorkRuntimeRequest = Effect.fn("WorkService.answerRuntimeRequest")(function* (
  admission: CommandAdmission["Service"],
  envelope: CommandEnvelope<typeof WorkAnswerRuntimeRequestCommand>,
) {
  const payload = yield* decodeAnswerWorkRuntimeRequestPayload(envelope.payload).pipe(
    Effect.mapError(() => unavailable),
  );
  if (yield* isRemoteWorkAttempt(payload.attemptId)) {
    return yield* answerRemoteWorkRuntimeRequest(admission, envelope, payload);
  }
  // A refusal/cancellation does not resume execution and remains available while paused.
  const refusal =
    payload.response.kind === "approval" &&
    (payload.response.decision === "decline" || payload.response.decision === "cancel");
  const matterCheck = refusal
    ? Effect.succeed(true)
    : yield* prepareMatterWorkControl(payload.workItemId).pipe(
        Effect.mapError(() => internalFault),
      );
  return yield* admission.admit(
    envelope,
    Effect.gen(function* () {
      const tx = yield* SqlClient.SqlClient;
      const request = yield* readActiveInteraction(payload);
      let alreadyResolved = false;
      if (request.status === "resolved") {
        const resolved = yield* decodeRuntimeRequestPayload(request.payload).pipe(
          Effect.mapError(() => internalFault),
        );
        const [row] = yield* tx<{ readonly payload: string }>`
          SELECT payload_json AS payload FROM exodus_timeline_items
          WHERE thread_id = ${payload.childThreadId} AND node_id = ${request.nodeId}
            AND type = 'user_input_request'
            AND json_extract(payload_json, '$.requestId') = ${payload.runtimeRequestId}
          ORDER BY ordinal LIMIT 1
        `;
        const item =
          row === undefined
            ? undefined
            : yield* decodeTurnItemPayload(row.payload).pipe(Effect.mapError(() => internalFault));
        const { kind: _kind, ...response } = payload.response;
        alreadyResolved = yield* isIdenticalResolvedReplay(
          resolved,
          item,
          response,
          payload.childThreadId,
        ).pipe(Effect.mapError(() => internalFault));
        const canOverride =
          request.active === 1 &&
          payload.response.kind === "user_input" &&
          resolved.kind === "user_input" &&
          resolved.answeredBy?.kind === "bot";
        if (alreadyResolved && canOverride) {
          // The projection may still show Blue while an accepted Green is waiting for
          // the native answer lane. Let the executor compare again in admission order.
          const [inFlight] = yield* tx<{ readonly id: string }>`
            SELECT effect_id AS id FROM exodus_effect_outbox
            WHERE thread_id = ${payload.childThreadId} AND effect_type = 'exodus.worker.answer'
              AND status IN ('pending', 'running')
              AND json_extract(payload_json, '$.requestId') = ${payload.runtimeRequestId}
            ORDER BY rowid DESC LIMIT 1
          `;
          if (inFlight) {
            const [committed] = yield* tx`
              SELECT 1 FROM exodus_command_receipts
              WHERE command_id = ${nativeDispatchCommandId(inFlight.id)}
                AND aggregate_kind = 'thread' AND aggregate_id = ${payload.childThreadId}
                AND command_type = 'runtime-request.respond' AND status = 'accepted'
            `;
            if (!committed) alreadyResolved = false;
          }
        }
        if (!alreadyResolved && !canOverride) return yield* Effect.fail(invalidated);
      }
      if (!alreadyResolved && !(yield* matterCheck.pipe(Effect.mapError(() => internalFault))))
        return yield* Effect.fail(invalidated);
      return {
        value: {
          workItemId: payload.workItemId,
          attemptId: payload.attemptId,
          childThreadId: payload.childThreadId,
          runtimeRequestId: payload.runtimeRequestId,
          alreadyResolved,
        },
        changes: [] as const,
        effects: alreadyResolved
          ? ([] as const)
          : [
              {
                threadId: payload.childThreadId,
                request: {
                  type: "exodus.worker.answer" as const,
                  requestId: payload.runtimeRequestId,
                  response: payload.response,
                },
              },
            ],
      };
    }),
  );
});
