import {
  CommandId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { CommandReceiptResultProof } from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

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

const StoredCommandReceiptResultProof = Schema.Struct({
  ...CommandReceiptResultProof.fields,
  payloadHash: Schema.optionalKey(Schema.String),
});
export type StoredCommandReceiptResultProof = typeof StoredCommandReceiptResultProof.Type;
const StoredCommandReceiptResultProofJson = Schema.fromJsonString(StoredCommandReceiptResultProof);

const receiptFields = {
  commandId: CommandId,
  commandType: Schema.String,
  acceptedAt: Schema.DateTimeUtcFromString,
  resultSequence: NonNegativeInt,
  status: Schema.Literals(["accepted", "rejected"]),
  error: Schema.NullOr(Schema.String),
  resultProof: Schema.optionalKey(Schema.NullOr(StoredCommandReceiptResultProofJson)),
};
const StoredReceipt = Schema.Union([
  Schema.Struct({
    ...receiptFields,
    aggregateKind: Schema.Literal("thread"),
    aggregateId: ThreadId,
  }),
  Schema.Struct({
    ...receiptFields,
    aggregateKind: Schema.Literal("project"),
    aggregateId: ProjectId,
  }),
]);
const encodeReceipt = Schema.encodeEffect(StoredReceipt);
const decodeReceipt = Schema.decodeUnknownEffect(StoredReceipt);

type ReceiptFields = Omit<typeof StoredReceipt.Type, "aggregateKind" | "aggregateId">;
export type ThreadCommandReceipt = ReceiptFields & { readonly threadId: ThreadId };
export type ProjectCommandReceipt = ReceiptFields & { readonly projectId: ProjectId };
type AnyCommandReceipt = ThreadCommandReceipt | ProjectCommandReceipt;

export class CommandReceipts extends Context.Service<
  CommandReceipts,
  {
    readonly insertIfAbsent: (
      receipt: AnyCommandReceipt,
    ) => Effect.Effect<boolean, CommandReceiptStoreWriteError>;
    /** Check the shared native command ID on the committing transaction's connection. */
    readonly lookupForCommit: (
      commandId: CommandId,
    ) => Effect.Effect<AnyCommandReceipt | undefined, CommandReceiptStoreReadError>;
    readonly getByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<ThreadCommandReceipt>, CommandReceiptStoreReadError>;
    readonly getProjectByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<ProjectCommandReceipt>, CommandReceiptStoreReadError>;
  }
>()("@exodus/server/execution/kernel/CommandReceiptStore/CommandReceipts") {}

// Read the proof and its owning receipt in the same snapshot, including during recovery.
const readReceipt = Effect.fn("CommandReceiptStore.read")(function* (
  sql: SqlClient.SqlClient,
  commandId: CommandId,
): Effect.fn.Return<AnyCommandReceipt | undefined, SqlError | Schema.SchemaError> {
  const [row] = yield* sql`
    SELECT command_id AS "commandId", aggregate_kind AS "aggregateKind",
      aggregate_id AS "aggregateId", command_type AS "commandType",
      accepted_at AS "acceptedAt", result_sequence AS "resultSequence",
      status, error, result_proof_json AS "resultProof"
    FROM exodus_command_receipts WHERE command_id = ${commandId}
  `;
  if (row === undefined) return;
  const { aggregateKind, aggregateId, ...receipt } = yield* decodeReceipt(row);
  return aggregateKind === "thread"
    ? { ...receipt, threadId: aggregateId }
    : { ...receipt, projectId: aggregateId };
});

// A foreign receipt is a conflict, never permission to retry the reserved control.
export const readNativeControlReceipt = Effect.fn("CommandReceiptStore.readNativeControl")(
  function* (
    sql: SqlClient.SqlClient,
    command: { readonly commandId: CommandId; readonly threadId: ThreadId; readonly type: string },
  ) {
    const receipt = yield* readReceipt(sql, command.commandId).pipe(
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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertIfAbsent = Effect.fn("CommandReceiptStore.insertIfAbsent")(
    function* (receipt: AnyCommandReceipt) {
      const row = yield* encodeReceipt(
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

  const find = (commandId: CommandId) =>
    readReceipt(sql, commandId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new CommandReceiptStoreReadError({ commandId, cause })),
    );

  return CommandReceipts.of({
    insertIfAbsent,
    lookupForCommit: Effect.fn("CommandReceiptStore.lookupForCommit")(function* (commandId) {
      if (Option.isNone(yield* Effect.serviceOption(sql.transactionService))) {
        return yield* new CommandReceiptStoreReadError({
          commandId,
          cause: "Command commit lookup requires a SQLite transaction.",
        });
      }
      return yield* readReceipt(sql, commandId).pipe(
        Effect.mapError((cause) => new CommandReceiptStoreReadError({ commandId, cause })),
      );
    }),
    getByCommandId: Effect.fn("CommandReceiptStore.getByCommandId")(function* (commandId) {
      const receipt = yield* find(commandId);
      return receipt !== undefined && "threadId" in receipt ? Option.some(receipt) : Option.none();
    }),
    getProjectByCommandId: Effect.fn("CommandReceiptStore.getProjectByCommandId")(
      function* (commandId) {
        const receipt = yield* find(commandId);
        return receipt !== undefined && "projectId" in receipt
          ? Option.some(receipt)
          : Option.none();
      },
    ),
  });
});

export const layer = Layer.effect(CommandReceipts, make);
