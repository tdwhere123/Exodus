import { EventId, ReceiptId, type RequestId } from "@exodus/contracts/protocol/identity";
import type {
  CommandEnvelope,
  CommandError,
  CommandOutcome,
  CommandReceipt,
  CommandResultFor,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import type { NativeCommandReference } from "../../protocol/command/DispatchEffect.ts";
import {
  encodeReceiptOutcome,
  fingerprintRequest,
  insertReceipt,
  isCommandReceiptFor,
  readReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";

type Reservation = {
  readonly intent: Schema.Json;
  readonly nativeCommands: ReadonlyArray<NativeCommandReference>;
};

type ReservedWrite<K extends ExodusCommandTag = ExodusCommandTag> = Effect.Effect<
  { readonly value: CommandResultFor<K>; readonly changes: ReadonlyArray<DomainProjectionChange> },
  CommandError | SqlError,
  SqlClient.SqlClient
>;

const internalFault = { _tag: "internal_fault" } as const;
const encodeIntent = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const decodeIntent = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const readReservedIntent = Effect.fn("ExodusCommandReservation.readIntent")(function* (
  sql: SqlClient.SqlClient,
  requestId: RequestId,
) {
  const [row] = yield* sql<{ intent: string | null }>`
    SELECT outcome_json -> '$.nativeControlIntent' AS intent
    FROM exodus_command_receipts WHERE request_id = ${requestId}
  `;
  return row?.intent == null ? undefined : yield* decodeIntent(row.intent);
});

const reserveRequest = Effect.fn("ExodusCommandReservation.reserve")(function* (
  sql: SqlClient.SqlClient,
  envelope: CommandEnvelope,
  prepare: Effect.Effect<Reservation, CommandError | SqlError, SqlClient.SqlClient>,
): Effect.fn.Return<
  { readonly receipt: CommandReceipt; readonly intent: Schema.Json | undefined },
  CommandError | SqlError | Schema.SchemaError,
  SqlClient.SqlClient
> {
  const { requestId, command } = envelope;
  const fingerprint = fingerprintRequest(envelope);
  const stored = yield* readReceipt(sql, requestId);
  if (stored !== undefined) {
    if (
      stored.requestDigest !== fingerprint.requestDigest ||
      stored.payloadHash !== fingerprint.payloadHash ||
      !isCommandReceiptFor(stored.receipt, command)
    ) {
      return yield* Effect.fail({ _tag: "request_conflict", requestId } as const);
    }
    return { receipt: stored.receipt, intent: yield* readReservedIntent(sql, requestId) };
  }
  const { intent, nativeCommands } = yield* prepare;
  const intentJson = yield* encodeIntent(intent);
  const receipt = {
    requestId,
    receiptId: ReceiptId.make(uuidV4Unsafe()),
    command,
    createdAt: DateTime.formatIso(yield* DateTime.now),
    outcome: { kind: "error", error: { _tag: "unknown_outcome", requestId } },
  } as CommandReceipt;
  yield* insertReceipt(sql, fingerprint, receipt, { attemptId: null, nativeCommands });
  // The public receipt reports an unknown outcome until the frozen native intent settles.
  yield* sql`
    UPDATE exodus_command_receipts
    SET outcome_json = json_set(outcome_json, '$.nativeControlIntent', json(${intentJson}))
    WHERE request_id = ${requestId}
  `;
  return { receipt, intent };
});

const settleReservation = Effect.fn("ExodusCommandReservation.settle")(function* (
  sql: SqlClient.SqlClient,
  events: OrchestrationEventStore["Service"],
  reserved: CommandReceipt,
  write: ReservedWrite,
): Effect.fn.Return<
  { readonly receipt: CommandReceipt; readonly changed: boolean },
  CommandError | SqlError | Schema.SchemaError,
  SqlClient.SqlClient
> {
  const { requestId, receiptId, command } = reserved;
  const stored = yield* readReceipt(sql, requestId);
  if (stored?.receipt.receiptId !== receiptId || !isCommandReceiptFor(stored.receipt, command)) {
    return yield* Effect.fail(internalFault);
  }
  const receipt = stored.receipt;
  if ((yield* readReservedIntent(sql, requestId)) === undefined) return { receipt, changed: false };

  const result = yield* Effect.result(sql.withTransaction(write));
  let outcome: CommandOutcome;
  if (Result.isSuccess(result)) {
    outcome = { kind: "success", value: result.success.value };
  } else {
    if (result.failure._tag === "SqlError") return yield* result.failure;
    outcome = { kind: "error", error: result.failure };
  }
  const changes = Result.isSuccess(result) ? result.success.changes : [];
  const settledReceipt = { ...receipt, outcome } as CommandReceipt;
  const outcomeJson = yield* encodeReceiptOutcome(settledReceipt);
  if (changes.length > 0) {
    const occurredAt = DateTime.formatIso(yield* DateTime.now);
    yield* events
      .appendExodusEvents(
        changes.map((change) => ({
          eventId: EventId.make(uuidV4Unsafe()),
          requestId,
          occurredAt,
          change,
        })),
      )
      .pipe(
        Effect.tapError((cause) =>
          Effect.logError("Exodus command reservation settlement failed", cause),
        ),
        Effect.mapError(() => internalFault),
      );
  }
  yield* sql`
    UPDATE exodus_command_receipts SET outcome_json = ${outcomeJson}
    WHERE request_id = ${requestId} AND receipt_id = ${receiptId}
  `;
  return {
    receipt: settledReceipt,
    changed: changes.length > 0,
  };
});

export const makeReservedCommandAdmission = Effect.fn("ExodusCommandReservation.make")(function* (
  sql: SqlClient.SqlClient,
  events: OrchestrationEventStore["Service"],
) {
  const locks = yield* KeyedLock.make<RequestId>();
  const run = Effect.fn("ExodusCommandReservation.run")(function* (
    envelope: CommandEnvelope,
    prepare: Effect.Effect<Reservation, CommandError | SqlError, SqlClient.SqlClient>,
    execute: (
      intent: Schema.Json,
    ) => Effect.Effect<ReservedWrite | undefined, CommandError | SqlError, SqlClient.SqlClient>,
  ): Effect.fn.Return<CommandReceipt, CommandError> {
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
      return yield* Effect.fail(internalFault);
    }
    return yield* locks.withLock(
      envelope.requestId,
      Effect.gen(function* () {
        const { receipt, intent } = yield* sql.withTransaction(
          reserveRequest(sql, envelope, prepare),
        );
        if (intent === undefined) return receipt;
        const write = yield* execute(intent);
        if (write === undefined) return receipt;
        return yield* Effect.uninterruptibleMask((restore) =>
          sql.withTransaction(restore(settleReservation(sql, events, receipt, write))).pipe(
            Effect.tap(({ changed }) => (changed ? events.notifyExodusCommitted : Effect.void)),
            Effect.map(({ receipt }) => receipt),
          ),
        );
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tapError((cause) =>
          cause._tag === "SqlError" || cause._tag === "SchemaError"
            ? Effect.logError("Exodus command reservation failed", cause)
            : Effect.void,
        ),
        Effect.mapError((cause) =>
          cause._tag === "SqlError" || cause._tag === "SchemaError" ? internalFault : cause,
        ),
      ),
    );
  });

  function admitReserved<E extends CommandEnvelope>(
    envelope: E,
    prepare: Effect.Effect<Reservation, CommandError | SqlError, SqlClient.SqlClient>,
    execute: (
      intent: Schema.Json,
    ) => Effect.Effect<
      ReservedWrite<E["command"]> | undefined,
      CommandError | SqlError,
      SqlClient.SqlClient
    >,
  ): Effect.Effect<CommandReceipt<E["command"]>, CommandError>;
  function admitReserved(
    envelope: CommandEnvelope,
    prepare: Effect.Effect<Reservation, CommandError | SqlError, SqlClient.SqlClient>,
    execute: (
      intent: Schema.Json,
    ) => Effect.Effect<ReservedWrite | undefined, CommandError | SqlError, SqlClient.SqlClient>,
  ) {
    return run(envelope, prepare, execute);
  }
  return admitReserved;
});
