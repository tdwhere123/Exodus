import {
  CommandReceipt,
  EvidenceQueryResponse,
  WorkAttemptId,
  type EvidenceQueryRequest,
} from "@t3tools/contracts/exodus";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { admissionEffectCommandId } from "../effects/DispatchEffect.ts";
import { NativeCommandIdsJson } from "../persistence/CommandReceipts.ts";

const ReceiptEvidence = Schema.Struct({
  requestId: CommandReceipt.fields.requestId,
  receiptId: CommandReceipt.fields.receiptId,
  attemptId: Schema.NullOr(WorkAttemptId),
  receiptOutcome: Schema.Literals(["success", "error"]),
  commandIds: NativeCommandIdsJson,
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
          : sql`json_extract(outcome_json, '$.value.attemptId') = ${request.attemptId}
                ORDER BY created_at DESC, receipt_id DESC`;
    const [row] = yield* sql`
      SELECT request_id AS requestId, receipt_id AS receiptId,
             json_extract(outcome_json, '$.value.attemptId') AS attemptId,
             json_extract(outcome_json, '$.kind') AS receiptOutcome,
             native_command_ids_json AS commandIds
      FROM exodus_command_receipts WHERE ${where} LIMIT 1
    `;
    if (row === undefined) return { kind: "not_found" } as const;
    const { commandIds, ...receipt } = yield* decodeReceipt(row);
    const effects = yield* sql`
      SELECT effect_id AS effectId, status
      FROM orchestration_v2_effect_outbox
      WHERE command_id = ${admissionEffectCommandId(receipt.receiptId)}
      ORDER BY effect_id
    `;
    // The create key belongs to the thread. A dispatch receipt links it to this request.
    const native =
      commandIds.length === 0
        ? []
        : yield* sql`
            WITH accepted AS (
              SELECT command_id, aggregate_id, command_type, result_sequence
              FROM orchestration_command_receipts
              WHERE command_id IN ${sql.in(commandIds)}
                AND aggregate_kind = 'thread' AND status = 'accepted'
            )
            SELECT r.command_id AS commandId, r.aggregate_id AS threadId,
                   (
                     SELECT CASE WHEN e.event_type IN ('run.created', 'run.updated')
                                 THEN json_extract(e.payload_json, '$.id')
                                 ELSE json_extract(e.payload_json, '$.runId') END
                     FROM orchestration_events AS e
                     WHERE e.command_id = r.command_id AND e.aggregate_kind = 'thread'
                       AND e.stream_id = r.aggregate_id
                       AND e.event_type IN ('message.updated', 'run.created', 'run.updated')
                       AND CASE WHEN e.event_type IN ('run.created', 'run.updated')
                                THEN json_type(e.payload_json, '$.id')
                                ELSE json_type(e.payload_json, '$.runId') END = 'text'
                     ORDER BY e.sequence LIMIT 1
                   ) AS runId
            FROM accepted AS r
            WHERE r.command_type <> 'thread.create' OR EXISTS (
                SELECT 1 FROM accepted AS dispatch
                WHERE dispatch.command_type = 'message.dispatch'
                  AND dispatch.aggregate_id = r.aggregate_id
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
