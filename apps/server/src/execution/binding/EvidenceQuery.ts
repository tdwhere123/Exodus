import { ReceiptId, RequestId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { EvidenceQueryResponse, type EvidenceQueryRequest } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { admissionEffectCommandId } from "../../protocol/command/DispatchEffect.ts";

const ReceiptEvidence = Schema.Struct({
  requestId: RequestId,
  receiptId: ReceiptId,
  attemptId: Schema.NullOr(WorkAttemptId),
  receiptOutcome: Schema.Literals(["success", "error"]),
  nativeCommands: Schema.String,
});
const decodeReceipt = Schema.decodeUnknownEffect(ReceiptEvidence);
const decodeResponse = Schema.decodeUnknownEffect(EvidenceQueryResponse);

export const makeEvidenceQuery = Effect.fn("ExodusEvidenceQuery.make")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const read = Effect.fn("ExodusEvidenceQuery.read")(function* (request: EvidenceQueryRequest) {
    const where =
      request.kind === "request"
        ? sql`request_id = ${request.requestId}`
        : request.kind === "receipt"
          ? sql`receipt_id = ${request.receiptId}`
          : sql`attempt_id = ${request.attemptId}
                ORDER BY created_at DESC, receipt_id DESC`;
    const [row] = yield* sql`
      SELECT request_id AS requestId, receipt_id AS receiptId,
             attempt_id AS attemptId,
             json_extract(outcome_json, '$.kind') AS receiptOutcome,
             native_commands_json AS nativeCommands
      FROM exodus_command_receipts WHERE ${where} LIMIT 1
    `;
    if (row === undefined) return { kind: "not_found" } as const;
    const { nativeCommands, ...receipt } = yield* decodeReceipt(row);
    const effects = yield* sql`
      SELECT effect_id AS effectId, status
      FROM orchestration_v2_effect_outbox
      WHERE command_id = ${admissionEffectCommandId(receipt.receiptId)}
      ORDER BY effect_id
    `;
    // The create key belongs to the thread. A dispatch receipt links it to this request.
    const native = yield* sql`
      WITH accepted AS (
        SELECT DISTINCT r.command_id, r.aggregate_id, r.command_type, r.result_sequence,
               ref.value ->> '$.messageId' AS message_id
        FROM json_each(${nativeCommands}) AS ref
        JOIN orchestration_command_receipts AS r ON r.command_id = ref.value ->> '$.commandId'
        WHERE r.aggregate_kind = 'thread' AND r.status = 'accepted'
      )
      SELECT r.command_id AS commandId, r.aggregate_id AS threadId,
             (
               SELECT e.payload_json ->> '$.runId'
               FROM orchestration_events AS e
               WHERE r.command_type = 'message.dispatch' AND e.command_id = r.command_id
                 AND e.aggregate_kind = 'thread' AND e.stream_id = r.aggregate_id
                 AND e.event_type = 'message.updated' AND e.payload_json ->> '$.id' = r.message_id
                 AND json_type(e.payload_json, '$.runId') = 'text'
               ORDER BY e.sequence LIMIT 1
             ) AS runId
      FROM accepted AS r
      WHERE r.command_type <> 'thread.create' OR EXISTS (
        SELECT 1 FROM accepted AS dispatch
        WHERE dispatch.command_type = 'message.dispatch' AND dispatch.aggregate_id = r.aggregate_id
      )
      ORDER BY r.result_sequence, r.command_id
    `;
    return yield* decodeResponse({ kind: "found", ...receipt, effects, native });
  });

  return (request: EvidenceQueryRequest) =>
    sql.withTransaction(read(request)).pipe(
      NodeSqliteClient.readOnly,
      Effect.tapError((cause) => Effect.logError("Exodus evidence query failed", cause)),
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
});
