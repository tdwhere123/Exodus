// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical fingerprinting uses a synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import {
  IsoDateTime,
  ReceiptId,
  RequestId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import {
  CommandError,
  CommandReceipt,
  type CommandEnvelope,
  type ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { NativeCommandReference } from "./DispatchEffect.ts";

const StoredOutcomeJson = Schema.fromJsonString(Schema.Unknown);
const StoredReceiptRow = Schema.Struct({
  requestId: RequestId,
  receiptId: ReceiptId,
  command: Schema.String,
  outcome: StoredOutcomeJson,
  createdAt: IsoDateTime,
  requestDigest: Schema.String,
  payloadHash: Schema.String,
});
export const InternalCommandOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("success"), value: Schema.Json }),
  Schema.Struct({ kind: Schema.Literal("error"), error: CommandError }),
]);
export type InternalCommandOutcome = typeof InternalCommandOutcome.Type;

const decodeStoredRow = Schema.decodeUnknownEffect(StoredReceiptRow);
const decodeCommandReceipt = Schema.decodeUnknownEffect(CommandReceipt);
const encodeCommandReceipt = Schema.encodeEffect(CommandReceipt);
const encodeStoredOutcome = Schema.encodeEffect(StoredOutcomeJson);
const decodeInternalOutcome = Schema.decodeUnknownEffect(InternalCommandOutcome);
const encodeInternalOutcome = Schema.encodeEffect(Schema.fromJsonString(InternalCommandOutcome));
const encodeNativeCommands = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(NativeCommandReference)),
);
const encodeStoredAttemptId = Schema.encodeUnknownEffect(Schema.NullOr(WorkAttemptId));

export type StoredCommandReceipt = {
  readonly receipt: CommandReceipt;
  readonly requestDigest: string;
  readonly payloadHash: string;
};

export type InternalCommandReceipt = {
  readonly requestId: RequestId;
  readonly receiptId: ReceiptId;
  readonly createdAt: string;
  readonly outcome:
    | { readonly kind: "success"; readonly value: Schema.Json }
    | { readonly kind: "error"; readonly error: CommandError };
};

export type StoredInternalCommandReceipt = {
  readonly command: string;
  readonly receipt: InternalCommandReceipt;
  readonly requestDigest: string;
  readonly payloadHash: string;
};

export function isCommandReceiptFor<K extends ExodusCommandTag>(
  receipt: CommandReceipt,
  command: K,
): receipt is CommandReceipt<K> {
  return receipt.command === command;
}

export const encodeReceiptOutcome = Effect.fn("ExodusCommandReceipts.encodeOutcome")(function* (
  receipt: CommandReceipt,
): Effect.fn.Return<string, Schema.SchemaError> {
  // The command literal selects the result and error codecs before serialization.
  const { outcome } = yield* encodeCommandReceipt(receipt);
  return yield* encodeStoredOutcome(outcome);
});

const decodeReceipt = Effect.fn("ExodusCommandReceipts.decode")(function* (
  row: unknown,
): Effect.fn.Return<StoredCommandReceipt, Schema.SchemaError> {
  const decoded = yield* decodeStoredRow(row);
  const receipt = yield* decodeCommandReceipt({
    requestId: decoded.requestId,
    receiptId: decoded.receiptId,
    command: decoded.command,
    outcome: decoded.outcome,
    createdAt: decoded.createdAt,
  });
  return {
    receipt,
    requestDigest: decoded.requestDigest,
    payloadHash: decoded.payloadHash,
  };
});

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

export function fingerprintRequest(
  envelope:
    | CommandEnvelope
    | {
        readonly command: string;
        readonly expectedVersion?: unknown;
        readonly payload: unknown;
      },
) {
  const expectedVersion = "expectedVersion" in envelope ? (envelope.expectedVersion ?? null) : null;
  const payloadHash = canonicalJsonDigest(envelope.payload);
  return {
    requestDigest: canonicalJsonDigest([envelope.command, expectedVersion, payloadHash]),
    payloadHash,
  };
}

type CanonicalRequestFingerprint = ReturnType<typeof fingerprintRequest>;

const decodeStoredInternalReceipt = Effect.fn("ExodusCommandReceipts.decodeInternal")(function* (
  row: unknown,
): Effect.fn.Return<StoredInternalCommandReceipt, Schema.SchemaError> {
  const decoded = yield* decodeStoredRow(row);
  const outcome = yield* decodeInternalOutcome(decoded.outcome);
  return {
    command: decoded.command,
    receipt: {
      requestId: decoded.requestId,
      receiptId: decoded.receiptId,
      createdAt: decoded.createdAt,
      outcome,
    },
    requestDigest: decoded.requestDigest,
    payloadHash: decoded.payloadHash,
  };
});

export const readInternalReceipt = Effect.fn("ExodusCommandReceipts.readInternal")(function* (
  sql: SqlClient.SqlClient,
  requestId: RequestId,
) {
  const [row] = yield* sql`
    SELECT request_id AS requestId, receipt_id AS receiptId, command, outcome_json AS outcome,
           created_at AS createdAt, request_digest AS requestDigest, payload_hash AS payloadHash
    FROM exodus_command_receipts WHERE request_id = ${requestId}
  `;
  return row === undefined ? undefined : yield* decodeStoredInternalReceipt(row);
});

export const readReceipt = Effect.fn("ExodusCommandReceipts.read")(function* (
  sql: SqlClient.SqlClient,
  requestId: RequestId,
) {
  const [row] = yield* sql`
    SELECT request_id AS requestId, receipt_id AS receiptId, command, outcome_json AS outcome,
           created_at AS createdAt, request_digest AS requestDigest, payload_hash AS payloadHash
    FROM exodus_command_receipts WHERE request_id = ${requestId}
  `;
  return row === undefined ? undefined : yield* decodeReceipt(row);
});

export const insertReceipt = Effect.fn("ExodusCommandReceipts.insert")(function* (
  sql: SqlClient.SqlClient,
  fingerprint: CanonicalRequestFingerprint,
  receipt: CommandReceipt,
  metadata: {
    readonly attemptId: WorkAttemptId | null;
    readonly nativeCommands: ReadonlyArray<NativeCommandReference>;
  },
) {
  const outcome = yield* encodeReceiptOutcome(receipt);
  const nativeCommands = yield* encodeNativeCommands(metadata.nativeCommands);
  const attemptId = yield* encodeStoredAttemptId(metadata.attemptId);
  yield* sql`
    INSERT INTO exodus_command_receipts
      (request_id, receipt_id, command, request_digest, payload_hash, outcome_json,
       attempt_id, native_commands_json, created_at)
    VALUES (${receipt.requestId}, ${receipt.receiptId}, ${receipt.command},
            ${fingerprint.requestDigest}, ${fingerprint.payloadHash}, ${outcome},
            ${attemptId}, ${nativeCommands}, ${receipt.createdAt})
  `;
});

export const insertInternalReceipt = Effect.fn("ExodusCommandReceipts.insertInternal")(function* (
  sql: SqlClient.SqlClient,
  command: string,
  fingerprint: CanonicalRequestFingerprint,
  receipt: InternalCommandReceipt,
  metadata: {
    readonly attemptId: WorkAttemptId | null;
    readonly nativeCommands: ReadonlyArray<NativeCommandReference>;
  },
) {
  const outcome = yield* encodeInternalOutcome(receipt.outcome);
  const nativeCommands = yield* encodeNativeCommands(metadata.nativeCommands);
  const attemptId = yield* encodeStoredAttemptId(metadata.attemptId);
  yield* sql`
    INSERT INTO exodus_command_receipts
      (request_id, receipt_id, command, request_digest, payload_hash, outcome_json,
       attempt_id, native_commands_json, created_at)
    VALUES (${receipt.requestId}, ${receipt.receiptId}, ${command},
            ${fingerprint.requestDigest}, ${fingerprint.payloadHash}, ${outcome},
            ${attemptId}, ${nativeCommands}, ${receipt.createdAt})
  `;
});
