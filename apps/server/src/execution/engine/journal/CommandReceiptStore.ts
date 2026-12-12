import {
  CommandId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { CommandReceiptResultProofJson } from "@exodus/contracts/execution";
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
    return `Failed to write orchestration V2 command receipt ${this.commandId}.`;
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
    return `Failed to read orchestration V2 command receipt ${this.commandId}.`;
  }
}

const receiptFields = {
  commandId: CommandId,
  commandType: Schema.String,
  acceptedAt: Schema.DateTimeUtcFromString,
  resultSequence: NonNegativeInt,
  status: Schema.Literals(["accepted", "rejected"]),
  error: Schema.NullOr(Schema.String),
  resultProof: Schema.optionalKey(Schema.NullOr(CommandReceiptResultProofJson)),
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
export type CommandReceiptV2 = ReceiptFields & { readonly threadId: ThreadId };
export type ProjectCommandReceiptV2 = ReceiptFields & { readonly projectId: ProjectId };
type AnyCommandReceiptV2 = CommandReceiptV2 | ProjectCommandReceiptV2;

export class CommandReceiptStoreV2 extends Context.Service<
  CommandReceiptStoreV2,
  {
    readonly insertIfAbsent: (
      receipt: AnyCommandReceiptV2,
    ) => Effect.Effect<boolean, CommandReceiptStoreWriteError>;
    readonly upsert: (
      receipt: AnyCommandReceiptV2,
    ) => Effect.Effect<void, CommandReceiptStoreWriteError>;
    readonly getByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<CommandReceiptV2>, CommandReceiptStoreReadError>;
    readonly getProjectByCommandId: (
      commandId: CommandId,
    ) => Effect.Effect<Option.Option<ProjectCommandReceiptV2>, CommandReceiptStoreReadError>;
  }
>()("@exodus/server/execution/engine/journal/CommandReceiptStore/CommandReceiptStoreV2") {}

// Read the proof and its owning receipt in the same snapshot, including during recovery.
const readReceipt = Effect.fn("CommandReceiptStore.read")(function* (
  sql: SqlClient.SqlClient,
  commandId: CommandId,
): Effect.fn.Return<AnyCommandReceiptV2 | undefined, SqlError | Schema.SchemaError> {
  const [row] = yield* sql`
    SELECT command_id AS "commandId", aggregate_kind AS "aggregateKind",
      aggregate_id AS "aggregateId", command_type AS "commandType",
      accepted_at AS "acceptedAt", result_sequence AS "resultSequence",
      status, error, result_proof_json AS "resultProof"
    FROM orchestration_command_receipts WHERE command_id = ${commandId}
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

  const write = Effect.fn("CommandReceiptStore.write")(
    function* (receipt: AnyCommandReceiptV2, mode: "insert" | "upsert") {
      const row = yield* encodeReceipt(
        "projectId" in receipt
          ? { ...receipt, aggregateKind: "project", aggregateId: receipt.projectId }
          : { ...receipt, aggregateKind: "thread", aggregateId: receipt.threadId },
      );
      // Omission preserves a settled proof. Explicit null clears it.
      const onConflict =
        mode === "insert"
          ? sql`DO NOTHING`
          : sql`
        DO UPDATE SET
          aggregate_kind = excluded.aggregate_kind,
          aggregate_id = excluded.aggregate_id,
          command_type = excluded.command_type,
          accepted_at = excluded.accepted_at,
          result_sequence = excluded.result_sequence,
          status = excluded.status,
          error = excluded.error,
          result_proof_json = ${row.resultProof === undefined ? sql`result_proof_json` : sql`excluded.result_proof_json`}
      `;
      const rows = yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, command_type, accepted_at,
          result_sequence, status, error, result_proof_json
        ) VALUES (
          ${row.commandId}, ${row.aggregateKind}, ${row.aggregateId}, ${row.commandType},
          ${row.acceptedAt}, ${row.resultSequence}, ${row.status}, ${row.error}, ${row.resultProof ?? null}
        )
        ON CONFLICT (command_id) ${onConflict}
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

  return CommandReceiptStoreV2.of({
    insertIfAbsent: Effect.fn("CommandReceiptStore.insertIfAbsent")(function* (receipt) {
      return yield* write(receipt, "insert");
    }),
    upsert: Effect.fn("CommandReceiptStore.upsert")(function* (receipt) {
      yield* write(receipt, "upsert");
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

export const layer = Layer.effect(CommandReceiptStoreV2, make);
