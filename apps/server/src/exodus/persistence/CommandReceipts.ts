// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical fingerprinting uses a synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import {
  CommandReceipt,
  CommandOutcome,
  type CommandEnvelope,
  type RequestId,
  type WorkAttemptId,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { NativeCommandReference } from "../effects/DispatchEffect.ts";

const ReceiptRow = Schema.Struct({
  ...CommandReceipt.fields,
  outcome: Schema.fromJsonString(CommandOutcome),
  requestDigest: Schema.String,
  payloadHash: Schema.String,
});
const decodeReceipt = Schema.decodeUnknownEffect(ReceiptRow);
const encodeOutcome = Schema.encodeEffect(Schema.fromJsonString(CommandOutcome));
const encodeNativeCommands = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(NativeCommandReference)),
);

function canonicalJson(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item) => canonicalJson(item) ?? "null").join(",")}]`;
  }
  const record = value as Readonly<Record<string, unknown>>;
  const entries: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const entry = canonicalJson(record[key]);
    if (entry !== undefined) entries.push(`${JSON.stringify(key)}:${entry}`);
  }
  return `{${entries.join(",")}}`;
}

export function canonicalJsonDigest(value: unknown): string {
  const json = canonicalJson(value);
  if (json === undefined) throw new TypeError("A JSON digest requires a serializable value.");
  return NodeCrypto.createHash("sha256").update(json).digest("hex");
}

export function fingerprintRequest({ command, expectedVersion, payload }: CommandEnvelope) {
  const payloadHash = canonicalJsonDigest(payload);
  return {
    requestDigest: canonicalJsonDigest([command, expectedVersion, payloadHash]),
    payloadHash,
  };
}

type CanonicalRequestFingerprint = ReturnType<typeof fingerprintRequest>;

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
  metadata: {
    readonly attemptId: WorkAttemptId | null;
    readonly nativeCommands: ReadonlyArray<NativeCommandReference>;
  },
) {
  const outcome = yield* encodeOutcome(receipt.outcome);
  const nativeCommands = yield* encodeNativeCommands(metadata.nativeCommands);
  yield* sql`
    INSERT INTO exodus_command_receipts
      (request_id, receipt_id, command, request_digest, payload_hash, outcome_json,
       attempt_id, native_commands_json, created_at)
    VALUES (${receipt.requestId}, ${receipt.receiptId}, ${command}, ${fingerprint.requestDigest},
            ${fingerprint.payloadHash}, ${outcome}, ${metadata.attemptId}, ${nativeCommands},
            ${receipt.createdAt})
  `;
});
