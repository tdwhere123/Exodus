import { EventId, ReceiptId, type WorkAttemptId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import type {
  CommandEnvelope,
  CommandError,
  CommandOutcome,
  CommandReceipt,
  CommandResultFor,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type { SchemaError } from "effect/Schema";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as EffectOutbox from "../engine/journal/EffectOutbox.ts";
import type { EventSinkV2Shape } from "../engine/commit/EventSink.ts";
import * as EventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  fingerprintRequest,
  insertInternalReceipt,
  insertReceipt,
  isCommandReceiptFor,
  readInternalReceipt,
  readReceipt,
  type InternalCommandReceipt,
} from "../../protocol/command/CommandReceipts.ts";
import {
  admissionEffectCommandId,
  nativeCommandReferences,
  type ExodusDispatchEffect,
  type ExodusWorkerAnswerEffect,
  type NativeCommandReference,
} from "../../protocol/command/DispatchEffect.ts";
import {
  freezeExecutionSnapshot,
  SnapshotPersonaVersions,
  type ExecutionSnapshotAdmission,
} from "./executionSnapshots.ts";
import { executionDispatchSelection } from "./executionStart.ts";
import { makeReservedCommandAdmission } from "./requestReservation.ts";

type AdmissionWriteFields<Value> = {
  readonly value: Value;
  readonly attemptId?: WorkAttemptId | null;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
  readonly agentEvents?: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly effects: ReadonlyArray<
    | {
        readonly threadId: EffectOutbox.PendingOrchestrationEffectV2["threadId"];
        readonly request: Omit<ExodusDispatchEffect, "snapshotId">;
        readonly snapshot?: ExecutionSnapshotAdmission;
      }
    | {
        readonly threadId: EffectOutbox.PendingOrchestrationEffectV2["threadId"];
        readonly request: ExodusWorkerAnswerEffect;
        readonly snapshot?: never;
      }
  >;
};

export type AdmissionWrite<K extends ExodusCommandTag = ExodusCommandTag> = AdmissionWriteFields<
  CommandResultFor<K>
>;

export type InternalAdmissionWrite<Value = Schema.Json> = AdmissionWriteFields<Value>;

export type InternalAdmissionRequest<Value = Schema.Json> = {
  readonly requestId: CommandEnvelope["requestId"];
  readonly command: string;
  readonly expectedVersion?: unknown;
  readonly payload: unknown;
  readonly encodeValue: (value: Value) => Effect.Effect<Schema.Json, SchemaError>;
};

export type PreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "PersonaIntegrityError"
      | "PersonaDocumentTooLargeError"
      | "internal_fault";
  }
>;

export type CommandWrite<K extends ExodusCommandTag = ExodusCommandTag> = Effect.Effect<
  AdmissionWrite<K>,
  PreconditionError | SqlError,
  SqlClient.SqlClient
>;

const freezeAdmissionEffects = Effect.fn("ExodusCommandAdmission.freezeEffects")(function* <Value>(
  write: AdmissionWriteFields<Value>,
) {
  const effects = yield* Effect.forEach(write.effects, ({ threadId, request, snapshot }) =>
    Effect.gen(function* () {
      if (request.type === "exodus.worker.answer") return { threadId, request };
      const { type, create, message } = request;
      if (snapshot === undefined) return { threadId, request: { type, create, message } };
      if (
        snapshot.t3ThreadId !== threadId ||
        !(yield* freezeExecutionSnapshot(snapshot).pipe(
          Effect.mapError((error) =>
            error._tag === "SqlError" ? error : ({ _tag: "internal_fault" } as const),
          ),
        ))
      ) {
        return yield* Effect.fail({ _tag: "target_invalidated" } as const);
      }
      return {
        threadId,
        request: {
          ...request,
          snapshotId: snapshot.snapshotId,
          message: {
            ...request.message,
            modelSelection: executionDispatchSelection(snapshot.modelSelection),
          },
        },
      };
    }),
  );
  return { ...write, effects };
});

export class CommandAdmission extends Context.Service<
  CommandAdmission,
  {
    // The supplied program may only perform domain writes and checks on the transaction's SqlClient.
    readonly admit: <E extends CommandEnvelope>(
      envelope: E,
      write: Effect.Effect<
        AdmissionWrite<E["command"]>,
        PreconditionError | SqlError,
        SqlClient.SqlClient
      >,
      eventSink?: Pick<EventSinkV2Shape, "withProviderBatch" | "write">,
      prepare?: (commit: Effect.Effect<CommandReceipt<E["command"]>, CommandError>) =>
        Effect.Effect<CommandReceipt<E["command"]>, CommandError, SqlClient.SqlClient>,
    ) => Effect.Effect<CommandReceipt<E["command"]>, CommandError>;
    readonly admitInternal: <Value = Schema.Json>(
      request: InternalAdmissionRequest<Value>,
      write: Effect.Effect<
        InternalAdmissionWrite<Value>,
        PreconditionError | SqlError,
        SqlClient.SqlClient
      >,
    ) => Effect.Effect<InternalCommandReceipt, CommandError>;
    readonly admitWithNativeControl?: Effect.Success<
      ReturnType<typeof makeReservedCommandAdmission>
    >;
  }
>()("@exodus/server/execution/binding/CommandAdmission") {}

const persistAcceptedEffectsInTx = Effect.fnUntraced(function* (input: {
  readonly receiptId: ReceiptId;
  readonly requestId: CommandEnvelope["requestId"];
  readonly createdAt: string;
  readonly accepted: AdmissionWriteFields<unknown>;
  readonly events: EventStore.OrchestrationEventStore["Service"];
  readonly outbox: EffectOutbox.EffectOutboxV2["Service"];
  readonly eventSink?: Pick<EventSinkV2Shape, "withProviderBatch" | "write">;
}) {
  const { receiptId, requestId, createdAt, accepted, events, outbox, eventSink } = input;
  const agentEvents = accepted.agentEvents ?? [];
  if (agentEvents.length > 0) {
    if (eventSink === undefined) return yield* Effect.fail({ _tag: "internal_fault" } as const);
    yield* eventSink.write({ commandId: admissionEffectCommandId(receiptId), events: agentEvents });
  }
  yield* events.appendExodusEvents(
    accepted.changes.map((change) => ({
      eventId: EventId.make(uuidV4Unsafe()),
      requestId,
      occurredAt: createdAt,
      change,
    })),
  );
  const effects = accepted.effects.map((effect, index) => ({
    ...effect,
    id: `${receiptId}:${index}`,
    commandId: admissionEffectCommandId(receiptId),
  }));
  yield* outbox.enqueue(effects);
  return effects.flatMap(nativeCommandReferences);
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.OrchestrationEventStore;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const documents = yield* Effect.serviceOption(SnapshotPersonaVersions);

  const admitImpl = Effect.fn("ExodusCommandAdmission.admit")(function* (
    envelope: CommandEnvelope,
    write: Effect.Effect<AdmissionWrite, PreconditionError | SqlError, SqlClient.SqlClient>,
    eventSink?: Pick<EventSinkV2Shape, "withProviderBatch" | "write">,
    prepare?: (
      commit: Effect.Effect<CommandReceipt, CommandError>,
    ) => Effect.Effect<CommandReceipt, CommandError, SqlClient.SqlClient>,
  ) {
      // Nested admission would notify subscribers before the outer commit.
      if (
        yield* Effect.serviceOption(sql.transactionService).pipe(
          Effect.map((tx) => tx._tag === "Some"),
        )
      ) {
        return yield* Effect.fail({ _tag: "internal_fault" } as const);
      }
      const { requestId, command } = envelope;
      const fingerprint = fingerprintRequest(envelope);

      const commit = Effect.gen(function* () {
        const stored = yield* readReceipt(sql, requestId);
        if (stored !== undefined) {
          if (
            stored.requestDigest !== fingerprint.requestDigest ||
            stored.payloadHash !== fingerprint.payloadHash ||
            !isCommandReceiptFor(stored.receipt, command)
          ) {
            return yield* Effect.fail({ _tag: "request_conflict", requestId } as const);
          }
          return { receipt: stored.receipt, changed: false, effectCount: 0 };
        }

        // Roll back any writes preceding a business rejection, while recording that rejection.
        const freeze = write.pipe(Effect.flatMap(freezeAdmissionEffects));
        const result = yield* Effect.result(
          sql.withTransaction(
            Option.isSome(documents)
              ? freeze.pipe(Effect.provideService(SnapshotPersonaVersions, documents.value))
              : freeze,
          ),
        );
        const receiptId = ReceiptId.make(uuidV4Unsafe());
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        let outcome: CommandOutcome;
        let nativeCommands: ReadonlyArray<NativeCommandReference> = [];
        if (Result.isFailure(result)) {
          if (result.failure._tag === "SqlError") return yield* result.failure;
          outcome = { kind: "error", error: result.failure };
        } else {
          outcome = { kind: "success", value: result.success.value };
          nativeCommands = yield* persistAcceptedEffectsInTx({
            receiptId,
            requestId,
            createdAt,
            accepted: result.success,
            events,
            outbox,
            ...(eventSink === undefined ? {} : { eventSink }),
          });
        }
        const receipt = { requestId, receiptId, command, createdAt, outcome } as CommandReceipt;
        yield* insertReceipt(sql, fingerprint, receipt, {
          attemptId: Result.isSuccess(result) ? (result.success.attemptId ?? null) : null,
          nativeCommands,
        });
        return {
          receipt,
          changed: Result.isSuccess(result) && result.success.changes.length > 0,
          effectCount: Result.isSuccess(result) ? result.success.effects.length : 0,
        };
      });

      const transact = Effect.uninterruptibleMask((restore) =>
        // The event sink supplies the outer transaction and publishes agent events after commit.
        (eventSink === undefined
          ? sql.withTransaction(restore(commit))
          : eventSink.withProviderBatch(restore(commit))
        ).pipe(
          Effect.tap(({ changed, effectCount }) =>
            Effect.andThen(
              changed ? events.notifyExodusCommitted : Effect.void,
              outbox.notifyAvailable(effectCount),
            ),
          ),
          Effect.map(({ receipt }) => receipt),
        ),
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tapError((cause) =>
          cause._tag === "request_conflict"
            ? Effect.void
            : Effect.logError("Exodus command admission failed", cause),
        ),
        Effect.mapError((cause) =>
          cause._tag === "request_conflict" ? cause : ({ _tag: "internal_fault" } as const),
        ),
      );
      if (prepare === undefined) return yield* transact;
      const stored = yield* readReceipt(sql, requestId).pipe(
        Effect.mapError(() => ({ _tag: "internal_fault" } as const)),
      );
      // Replay validates the fingerprint in the transaction and needs no staged files.
      return yield* stored === undefined
        ? prepare(transact).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        : transact;
    },
  );
  const admit: CommandAdmission["Service"]["admit"] = <E extends CommandEnvelope>(
    envelope: E,
    write: Effect.Effect<
      AdmissionWrite<E["command"]>,
      PreconditionError | SqlError,
      SqlClient.SqlClient
    >,
    eventSink?: Pick<EventSinkV2Shape, "withProviderBatch" | "write">,
    prepare?: (
      commit: Effect.Effect<CommandReceipt<E["command"]>, CommandError>,
    ) => Effect.Effect<CommandReceipt<E["command"]>, CommandError, SqlClient.SqlClient>,
  ) =>
    admitImpl(
      envelope,
      write,
      eventSink,
      prepare === undefined
        ? undefined
        : (commit) =>
            prepare(commit.pipe(Effect.map((receipt) => receipt as CommandReceipt<E["command"]>))),
    ).pipe(Effect.map((receipt) => receipt as CommandReceipt<E["command"]>));
  const admitInternalImpl = Effect.fn("ExodusCommandAdmission.admitInternal")(function* <Value>(
    request: InternalAdmissionRequest<Value>,
    write: Effect.Effect<
      InternalAdmissionWrite<Value>,
      PreconditionError | SqlError,
      SqlClient.SqlClient
    >,
  ) {
    if (
      yield* Effect.serviceOption(sql.transactionService).pipe(
        Effect.map((tx) => tx._tag === "Some"),
      )
    ) {
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    }
    const { requestId, command } = request;
    const fingerprint = fingerprintRequest(request);

    const commit = Effect.gen(function* () {
      const stored = yield* readInternalReceipt(sql, requestId);
      if (stored !== undefined) {
        if (
          stored.requestDigest !== fingerprint.requestDigest ||
          stored.payloadHash !== fingerprint.payloadHash ||
          stored.command !== command
        ) {
          return yield* Effect.fail({ _tag: "request_conflict", requestId } as const);
        }
        return { receipt: stored.receipt, changed: false, effectCount: 0 };
      }

      const freeze = write.pipe(Effect.flatMap(freezeAdmissionEffects));
      const result = yield* Effect.result(
        sql.withTransaction(
          Option.isSome(documents)
            ? freeze.pipe(Effect.provideService(SnapshotPersonaVersions, documents.value))
            : freeze,
        ),
      );
      const receiptId = ReceiptId.make(uuidV4Unsafe());
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      let outcome: InternalCommandReceipt["outcome"];
      let nativeCommands: ReadonlyArray<NativeCommandReference> = [];
      if (Result.isFailure(result)) {
        if (result.failure._tag === "SqlError") return yield* result.failure;
        outcome = { kind: "error", error: result.failure };
      } else {
        const value = yield* request.encodeValue(result.success.value);
        outcome = { kind: "success", value };
        nativeCommands = yield* persistAcceptedEffectsInTx({
          receiptId,
          requestId,
          createdAt,
          accepted: result.success,
          events,
          outbox,
        });
      }
      const receipt: InternalCommandReceipt = { requestId, receiptId, createdAt, outcome };
      yield* insertInternalReceipt(sql, command, fingerprint, receipt, {
        attemptId: Result.isSuccess(result) ? (result.success.attemptId ?? null) : null,
        nativeCommands,
      });
      return {
        receipt,
        changed: Result.isSuccess(result) && result.success.changes.length > 0,
        effectCount: Result.isSuccess(result) ? result.success.effects.length : 0,
      };
    });

    return yield* Effect.uninterruptibleMask((restore) =>
      sql.withTransaction(restore(commit)).pipe(
        Effect.tap(({ changed, effectCount }) =>
          Effect.andThen(
            changed ? events.notifyExodusCommitted : Effect.void,
            outbox.notifyAvailable(effectCount),
          ),
        ),
        Effect.map(({ receipt }) => receipt),
      ),
    ).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.tapError((cause) =>
        cause._tag === "request_conflict"
          ? Effect.void
          : Effect.logError("Exodus internal command admission failed", cause),
      ),
      Effect.mapError((cause) =>
        cause._tag === "request_conflict" ? cause : ({ _tag: "internal_fault" } as const),
      ),
    );
  });

  const admitWithNativeControl = yield* makeReservedCommandAdmission(sql, events);
  return CommandAdmission.of({ admit, admitInternal: admitInternalImpl, admitWithNativeControl });
});

export const layer = Layer.effect(CommandAdmission, make);
