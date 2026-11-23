import {
  CommandReceipt,
  CommandOutcome,
  type CanonicalRequestFingerprint,
  type CommandEnvelope,
  type RequestId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const ReceiptRow = Schema.Struct({
  ...CommandReceipt.fields,
  outcome: Schema.fromJsonString(CommandOutcome),
  requestDigest: Schema.String,
  payloadHash: Schema.String,
});
const decodeReceipt = Schema.decodeUnknownEffect(ReceiptRow);
const encodeOutcome = Schema.encodeEffect(Schema.fromJsonString(CommandOutcome));

export const readReceipt = Effect.fn("ExodusCommandReceipts.read")(function* (
  sql: SqlClient.SqlClient,
  requestId: RequestId,
) {
  const [row] = yield* sql`
    SELECT request_id AS requestId, receipt_id AS receiptId, outcome_json AS outcome,
           created_at AS createdAt, request_digest AS requestDigest, payload_hash AS payloadHash
    FROM exodus_command_receipts WHERE request_id = ${requestId}
  `;
  return row === undefined ? undefined : yield* decodeReceipt(row);
});

export const insertReceipt = Effect.fn("ExodusCommandReceipts.insert")(function* (
  sql: SqlClient.SqlClient,
  command: CommandEnvelope["command"],
  fingerprint: CanonicalRequestFingerprint,
  receipt: CommandReceipt,
) {
  const outcome = yield* encodeOutcome(receipt.outcome);
  yield* sql`
    INSERT INTO exodus_command_receipts
      (request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at)
    VALUES (${receipt.requestId}, ${receipt.receiptId}, ${command}, ${fingerprint.requestDigest},
            ${fingerprint.payloadHash}, ${outcome}, ${receipt.createdAt})
  `;
});
