import {
  CommandId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  CommandReceiptResultProof,
  CommandReceiptResultProofJson,
} from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as OrchestrationCommandReceipts from "../../../platform/sqlite/OrchestrationCommandReceipts.ts";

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

export const CommandReceiptStoreV2Error = Schema.Union([
  CommandReceiptStoreWriteError,
  CommandReceiptStoreReadError,
]);
export type CommandReceiptStoreV2Error = typeof CommandReceiptStoreV2Error.Type;

export const CommandReceiptV2Status = Schema.Literals(["accepted", "rejected"]);
export type CommandReceiptV2Status = typeof CommandReceiptV2Status.Type;

export const CommandReceiptV2 = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  commandType: Schema.String,
  acceptedAt: Schema.DateTimeUtc,
  resultSequence: NonNegativeInt,
  status: CommandReceiptV2Status,
  error: Schema.NullOr(Schema.String),
  resultProof: Schema.optionalKey(Schema.NullOr(CommandReceiptResultProof)),
});
export type CommandReceiptV2 = typeof CommandReceiptV2.Type;

export const ProjectCommandReceiptV2 = Schema.Struct({
  commandId: CommandId,
  projectId: ProjectId,
  commandType: Schema.String,
  acceptedAt: Schema.DateTimeUtc,
  resultSequence: NonNegativeInt,
  status: CommandReceiptV2Status,
  error: Schema.NullOr(Schema.String),
  resultProof: Schema.optionalKey(Schema.NullOr(CommandReceiptResultProof)),
});
export type ProjectCommandReceiptV2 = typeof ProjectCommandReceiptV2.Type;

type AnyCommandReceiptV2 = CommandReceiptV2 | ProjectCommandReceiptV2;

export interface CommandReceiptStoreV2Shape {
  readonly insertIfAbsent: (
    receipt: AnyCommandReceiptV2,
  ) => Effect.Effect<boolean, CommandReceiptStoreV2Error>;
  readonly upsert: (
    receipt: AnyCommandReceiptV2,
  ) => Effect.Effect<void, CommandReceiptStoreV2Error>;
  /** None for project command ids. */
  readonly getByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<Option.Option<CommandReceiptV2>, CommandReceiptStoreV2Error>;
  /** None for thread command ids. */
  readonly getProjectByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<Option.Option<ProjectCommandReceiptV2>, CommandReceiptStoreV2Error>;
}

export class CommandReceiptStoreV2 extends Context.Service<
  CommandReceiptStoreV2,
  CommandReceiptStoreV2Shape
>()("@exodus/server/execution/engine/journal/CommandReceiptStore/CommandReceiptStoreV2") {}

const decodeReceipt = Schema.decodeUnknownEffect(
  CommandReceiptV2.mapFields((fields) => ({
    ...fields,
    acceptedAt: Schema.DateTimeUtcFromString,
  })),
);
const decodeProjectReceipt = Schema.decodeUnknownEffect(
  ProjectCommandReceiptV2.mapFields((fields) => ({
    ...fields,
    acceptedAt: Schema.DateTimeUtcFromString,
  })),
);
const encodeProofJson = Schema.encodeEffect(CommandReceiptResultProofJson);
const decodeProofJson = Schema.decodeUnknownEffect(Schema.NullOr(CommandReceiptResultProofJson));

function toApplicationReceipt(
  receipt: AnyCommandReceiptV2,
): OrchestrationCommandReceipts.OrchestrationCommandReceipt {
  return {
    commandId: receipt.commandId,
    ...("projectId" in receipt
      ? { aggregateKind: "project" as const, aggregateId: receipt.projectId }
      : { aggregateKind: "thread" as const, aggregateId: receipt.threadId }),
    commandType: receipt.commandType,
    acceptedAt: DateTime.formatIso(receipt.acceptedAt),
    resultSequence: receipt.resultSequence,
    status: receipt.status,
    error: receipt.error,
  };
}

const layerBase: Layer.Layer<
  CommandReceiptStoreV2,
  never,
  OrchestrationCommandReceipts.OrchestrationCommandReceiptRepository
> = Layer.effect(
  CommandReceiptStoreV2,
  Effect.gen(function* () {
    const receipts = yield* OrchestrationCommandReceipts.OrchestrationCommandReceiptRepository;
    const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);

    const encodeOptionalProof = Effect.fn("CommandReceiptStore.encodeProof")(function* (
      proof: CommandReceiptResultProof | null | undefined,
    ) {
      if (proof === undefined || proof === null) return null;
      return yield* encodeProofJson(proof);
    });

    const readResultProof = Effect.fn("CommandReceiptStore.readResultProof")(function* (
      commandId: CommandId,
    ) {
      if (Option.isNone(sqlOption)) return null;
      const rows = yield* sqlOption.value<{ readonly result_proof_json: string | null }>`
        SELECT result_proof_json
        FROM orchestration_command_receipts
        WHERE command_id = ${commandId}
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
      const raw = rows[0]?.result_proof_json ?? null;
      return yield* decodeProofJson(raw);
    });

    const writeResultProofInTx = Effect.fn("CommandReceiptStore.writeResultProof")(function* (
      commandId: CommandId,
      proofJson: string | null,
    ) {
      if (Option.isNone(sqlOption)) return;
      yield* sqlOption.value`
        UPDATE orchestration_command_receipts
        SET result_proof_json = ${proofJson}
        WHERE command_id = ${commandId}
      `;
    });

    return CommandReceiptStoreV2.of({
      insertIfAbsent: Effect.fn("CommandReceiptStore.insertIfAbsent")(function* (receipt) {
        return yield* Effect.gen(function* () {
          const proofJson = yield* encodeOptionalProof(receipt.resultProof);
          const runInsert = Effect.gen(function* () {
            const inserted = yield* receipts.insertIfAbsent(toApplicationReceipt(receipt));
            if (inserted && proofJson !== null) {
              yield* writeResultProofInTx(receipt.commandId, proofJson);
            }
            return inserted;
          });
          return Option.isSome(sqlOption)
            ? yield* sqlOption.value.withTransaction(runInsert)
            : yield* runInsert;
        }).pipe(
          Effect.mapError(
            (cause) =>
              new CommandReceiptStoreWriteError({
                commandId: receipt.commandId,
                cause,
              }),
          ),
        );
      }),
      upsert: Effect.fn("CommandReceiptStore.upsert")(function* (receipt) {
        return yield* Effect.gen(function* () {
          const hasProofField = receipt.resultProof !== undefined;
          const proofJson = hasProofField ? yield* encodeOptionalProof(receipt.resultProof) : null;
          const runUpsert = Effect.gen(function* () {
            yield* receipts.upsert(toApplicationReceipt(receipt));
            if (hasProofField) {
              yield* writeResultProofInTx(receipt.commandId, proofJson);
            }
          });
          if (Option.isSome(sqlOption)) {
            yield* sqlOption.value.withTransaction(runUpsert);
          } else {
            yield* runUpsert;
          }
        }).pipe(
          Effect.mapError(
            (cause) =>
              new CommandReceiptStoreWriteError({
                commandId: receipt.commandId,
                cause,
              }),
          ),
        );
      }),
      getByCommandId: Effect.fn("CommandReceiptStore.getByCommandId")(function* (commandId) {
        return yield* receipts.getByCommandId({ commandId }).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeedNone,
              onSome: (receipt) =>
                receipt.aggregateKind !== "thread"
                  ? Effect.succeedNone
                  : Effect.gen(function* () {
                      const resultProof = yield* readResultProof(commandId);
                      return yield* decodeReceipt({
                        commandId: receipt.commandId,
                        threadId: receipt.aggregateId,
                        commandType: receipt.commandType,
                        acceptedAt: receipt.acceptedAt,
                        resultSequence: receipt.resultSequence,
                        status: receipt.status,
                        error: receipt.error,
                        resultProof,
                      });
                    }).pipe(Effect.asSome),
            }),
          ),
          Effect.mapError(
            (cause) =>
              new CommandReceiptStoreReadError({
                commandId,
                cause,
              }),
          ),
        );
      }),
      getProjectByCommandId: Effect.fn("CommandReceiptStore.getProjectByCommandId")(
        function* (commandId) {
          return yield* receipts.getByCommandId({ commandId }).pipe(
            Effect.flatMap((receipt) =>
              Option.isNone(receipt) || receipt.value.aggregateKind !== "project"
                ? Effect.succeedNone
                : Effect.gen(function* () {
                    const resultProof = yield* readResultProof(commandId);
                    return yield* decodeProjectReceipt({
                      commandId: receipt.value.commandId,
                      projectId: receipt.value.aggregateId,
                      commandType: receipt.value.commandType,
                      acceptedAt: receipt.value.acceptedAt,
                      resultSequence: receipt.value.resultSequence,
                      status: receipt.value.status,
                      error: receipt.value.error,
                      resultProof,
                    });
                  }).pipe(Effect.asSome),
            ),
            Effect.mapError((cause) => new CommandReceiptStoreReadError({ commandId, cause })),
          );
        },
      ),
    } satisfies CommandReceiptStoreV2Shape);
  }),
);

export const layer = layerBase.pipe(Layer.provide(OrchestrationCommandReceipts.layer));

export const layerFromApplicationReceipts = layerBase;
