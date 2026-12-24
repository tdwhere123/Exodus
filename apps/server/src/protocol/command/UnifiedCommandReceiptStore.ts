// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical fingerprinting uses a synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import { CommandReceiptResultProof } from "@exodus/contracts/execution";
import {
  CommandError,
  CommandReceipt,
  type CommandEnvelope,
  type ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ReceiptId,
  RequestId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { NativeCommandReference } from "./DispatchEffect.ts";

export class CommandReceiptStoreWriteError extends Schema.TaggedError<CommandReceiptStoreWriteError>()(
  "CommandReceiptStoreWriteError",
  {
    commandId: CommandId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to write native command receipt ${this.commandId}.`;
  }
}

export class CommandReceiptStoreReadError extends Schema.TaggedError<CommandReceiptStoreReadError>()(
  "CommandReceiptStoreReadError",
  {
    commandId: CommandId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read native command receipt ${this.commandId}.`;
  }
}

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

export type RequestReceiptMetadata = {
  readonly attemptId: WorkAttemptId | null;
  readonly nativeCommands: ReadonlyArray<NativeCommandReference>;
};

const StoredCommandReceiptResultProof = Schema.Struct({
  ...CommandReceiptResultProof.fields,
  payloadHash: Schema.optionalKey(Schema.String),
});
export type StoredCommandReceiptResultProof = typeof StoredCommandReceiptResultProof.Type;
const StoredCommandReceiptResultProofJson = Schema.fromJsonString(StoredCommandReceiptResultProof);

const nativeReceiptFields = {
  commandId: CommandId,
  commandType: Schema.String,
  acceptedAt: Schema.DateTimeUtcFromString,
  resultSequence: NonNegativeInt,
  status: Schema.Literals(["accepted", "rejected"]),
  error: Schema.NullOr(Schema.String),
  resultProof: Schema.optionalKey(Schema.NullOr(StoredCommandReceiptResultProofJson)),
};
const StoredNativeReceipt = Schema.Union([
  Schema.Struct({
    ...nativeReceiptFields,
    aggregateKind: Schema.Literal("thread"),
    aggregateId: ThreadId,
  }),
  Schema.Struct({
    ...nativeReceiptFields,
    aggregateKind: Schema.Literal("project"),
    aggregateId: ProjectId,
  }),
]);
const encodeNativeReceipt = Schema.encodeEffect(StoredNativeReceipt);
const decodeNativeReceipt = Schema.decodeUnknownEffect(StoredNativeReceipt);

type NativeReceiptFields = Omit<typeof StoredNativeReceipt.Type, "aggregateKind" | "aggregateId">;
export type ThreadCommandReceipt = NativeReceiptFields & { readonly threadId: ThreadId };
export type ProjectCommandReceipt = NativeReceiptFields & { readonly projectId: ProjectId };
export type AnyNativeCommandReceipt = ThreadCommandReceipt | ProjectCommandReceipt;

export function isCommandReceiptFor<K extends ExodusCommandTag>(
  receipt: CommandReceipt,
  command: K,
): receipt is CommandReceipt<K> {
  return receipt.command === command;
}

export const encodeReceiptOutcome = Effect.fn("UnifiedCommandReceiptStore.encodeOutcome")(
  function* (receipt: CommandReceipt): Effect.fn.Return<string, Schema.SchemaError> {
    // The command literal selects the result and error codecs before serialization.
    const { outcome } = yield* encodeCommandReceipt(receipt);
    return yield* encodeStoredOutcome(outcome);
  },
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

export type CanonicalRequestFingerprint = ReturnType<typeof fingerprintRequest>;

const decodeProductReceipt = Effect.fn("UnifiedCommandReceiptStore.decodeProduct")(function* (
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

const decodeStoredInternalReceipt = Effect.fn("UnifiedCommandReceiptStore.decodeInternal")(
  function* (row: unknown): Effect.fn.Return<StoredInternalCommandReceipt, Schema.SchemaError> {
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
  },
);

export const readInternalReceipt = Effect.fn("UnifiedCommandReceiptStore.readInternal")(function* (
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

export const readReceipt = Effect.fn("UnifiedCommandReceiptStore.readProduct")(function* (
  sql: SqlClient.SqlClient,
  requestId: RequestId,
) {
  const [row] = yield* sql`
    SELECT request_id AS requestId, receipt_id AS receiptId, command, outcome_json AS outcome,
           created_at AS createdAt, request_digest AS requestDigest, payload_hash AS payloadHash
    FROM exodus_command_receipts WHERE request_id = ${requestId}
  `;
  return row === undefined ? undefined : yield* decodeProductReceipt(row);
});

export const insertReceipt = Effect.fn("UnifiedCommandReceiptStore.insertProduct")(function* (
  sql: SqlClient.SqlClient,
  fingerprint: CanonicalRequestFingerprint,
  receipt: CommandReceipt,
  metadata: RequestReceiptMetadata,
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

export const insertInternalReceipt = Effect.fn("UnifiedCommandReceiptStore.insertInternal")(
  function* (
    sql: SqlClient.SqlClient,
    command: string,
    fingerprint: CanonicalRequestFingerprint,
    receipt: InternalCommandReceipt,
    metadata: RequestReceiptMetadata,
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
  },
);

// Read the proof and its owning receipt in the same snapshot, including during recovery.
const readNativeReceipt = Effect.fn("UnifiedCommandReceiptStore.readNative")(function* (
  sql: SqlClient.SqlClient,
  commandId: CommandId,
): Effect.fn.Return<AnyNativeCommandReceipt | undefined, SqlError | Schema.SchemaError> {
  const [row] = yield* sql`
    SELECT command_id AS "commandId", aggregate_kind AS "aggregateKind",
      aggregate_id AS "aggregateId", command_type AS "commandType",
      accepted_at AS "acceptedAt", result_sequence AS "resultSequence",
      status, error, result_proof_json AS "resultProof"
    FROM exodus_command_receipts WHERE command_id = ${commandId}
  `;
  if (row === undefined) return;
  const { aggregateKind, aggregateId, ...receipt } = yield* decodeNativeReceipt(row);
  return aggregateKind === "thread"
    ? { ...receipt, threadId: aggregateId }
    : { ...receipt, projectId: aggregateId };
});

// A foreign receipt is a conflict, never permission to retry the reserved control.
export const readNativeControlReceipt = Effect.fn("UnifiedCommandReceiptStore.readNativeControl")(
  function* (
    sql: SqlClient.SqlClient,
    command: { readonly commandId: CommandId; readonly threadId: ThreadId; readonly type: string },
  ) {
    const receipt = yield* readNativeReceipt(sql, command.commandId).pipe(
      Effect.mapError((error) =>
        error._tag === "SqlError" ? error : ({ _tag: "internal_fault" } as const),
      ),
    );
    if (receipt === undefined) return;
    if (
      !("threadId" in receipt) ||
      receipt.threadId !== command.threadId ||
      receipt.commandType !== command.type
    ) {
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    }
    return { status: receipt.status, error: receipt.error, proof: receipt.resultProof };
  },
);

export class UnifiedCommandReceiptStore extends Context.Service<
  UnifiedCommandReceiptStore,
  {
    readonly insertIfAbsent: (
      receipt: AnyNativeCommandReceipt,
    ) => Effect.Effect<boolean, CommandReceiptStoreWriteError>;
    /** Check the shared native command ID on the committing transaction's connection. */
    readonly lookupForCommit: (
      commandId: CommandId,
    ) => Effect.Effect<AnyNativeCommandReceipt | undefined, CommandReceiptStoreReadError>;
    readonly getByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<ThreadCommandReceipt>, CommandReceiptStoreReadError>;
    readonly getProjectByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<ProjectCommandReceipt>, CommandReceiptStoreReadError>;
    readonly readRequestReceipt: (
      requestId: RequestId,
    ) => Effect.Effect<StoredCommandReceipt | undefined, SqlError | Schema.SchemaError>;
    readonly readInternalRequestReceipt: (
      requestId: RequestId,
    ) => Effect.Effect<StoredInternalCommandReceipt | undefined, SqlError | Schema.SchemaError>;
    readonly insertRequestReceipt: (
      fingerprint: CanonicalRequestFingerprint,
      receipt: CommandReceipt,
      metadata: RequestReceiptMetadata,
    ) => Effect.Effect<void, SqlError | Schema.SchemaError>;
    readonly insertInternalRequestReceipt: (
      command: string,
      fingerprint: CanonicalRequestFingerprint,
      receipt: InternalCommandReceipt,
      metadata: RequestReceiptMetadata,
    ) => Effect.Effect<void, SqlError | Schema.SchemaError>;
  }
>()("@exodus/server/protocol/command/UnifiedCommandReceiptStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertIfAbsent = Effect.fn("UnifiedCommandReceiptStore.insertIfAbsent")(
    function* (receipt: AnyNativeCommandReceipt) {
      const row = yield* encodeNativeReceipt(
        "projectId" in receipt
          ? { ...receipt, aggregateKind: "project", aggregateId: receipt.projectId }
          : { ...receipt, aggregateKind: "thread", aggregateId: receipt.threadId },
      );
      const rows = yield* sql`
        INSERT INTO exodus_command_receipts (
          command_id, aggregate_kind, aggregate_id, command_type, accepted_at,
          result_sequence, status, error, result_proof_json
        ) VALUES (
          ${row.commandId}, ${row.aggregateKind}, ${row.aggregateId}, ${row.commandType},
          ${row.acceptedAt}, ${row.resultSequence}, ${row.status}, ${row.error}, ${row.resultProof ?? null}
        )
        ON CONFLICT (command_id) DO NOTHING
        RETURNING command_id
      `;
      return rows.length === 1;
    },
    (effect, receipt) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new CommandReceiptStoreWriteError({ commandId: receipt.commandId, cause }),
        ),
      ),
  );

  const findNative = (commandId: CommandId) =>
    readNativeReceipt(sql, commandId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new CommandReceiptStoreReadError({ commandId, cause })),
    );

  return UnifiedCommandReceiptStore.of({
    insertIfAbsent,
    lookupForCommit: Effect.fn("UnifiedCommandReceiptStore.lookupForCommit")(function* (commandId) {
      if (Option.isNone(yield* Effect.serviceOption(sql.transactionService))) {
        return yield* new CommandReceiptStoreReadError({
          commandId,
          cause: "Command commit lookup requires a SQLite transaction.",
        });
      }
      return yield* readNativeReceipt(sql, commandId).pipe(
        Effect.mapError((cause) => new CommandReceiptStoreReadError({ commandId, cause })),
      );
    }),
    getByCommandId: Effect.fn("UnifiedCommandReceiptStore.getByCommandId")(function* (commandId) {
      const receipt = yield* findNative(commandId);
      return receipt !== undefined && "threadId" in receipt ? Option.some(receipt) : Option.none();
    }),
    getProjectByCommandId: Effect.fn("UnifiedCommandReceiptStore.getProjectByCommandId")(
      function* (commandId) {
        const receipt = yield* findNative(commandId);
        return receipt !== undefined && "projectId" in receipt
          ? Option.some(receipt)
          : Option.none();
      },
    ),
    readRequestReceipt: Effect.fn("UnifiedCommandReceiptStore.readRequestReceipt")((requestId) =>
      readReceipt(sql, requestId),
    ),
    readInternalRequestReceipt: Effect.fn("UnifiedCommandReceiptStore.readInternalRequestReceipt")(
      (requestId) => readInternalReceipt(sql, requestId),
    ),
    insertRequestReceipt: Effect.fn("UnifiedCommandReceiptStore.insertRequestReceipt")(
      (fingerprint, receipt, metadata) => insertReceipt(sql, fingerprint, receipt, metadata),
    ),
    insertInternalRequestReceipt: Effect.fn(
      "UnifiedCommandReceiptStore.insertInternalRequestReceipt",
    )((command, fingerprint, receipt, metadata) =>
      insertInternalReceipt(sql, command, fingerprint, receipt, metadata),
    ),
  });
});

export const layer = Layer.effect(UnifiedCommandReceiptStore, make);
