import { EventId, ReceiptId, type WorkAttemptId } from "@exodus/contracts/protocol/identity";
import type { ExecutionDomainEvent } from "@exodus/contracts/execution";
import type {
  CommandEnvelope,
  CommandError,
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

import * as EffectOutbox from "../outbox/EffectOutbox.ts";
import type { EventSinkV2Shape } from "../commit/EventSink.ts";
import * as EventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  fingerprintRequest,
  insertInternalReceipt,
  insertReceipt,
  readInternalReceipt,
  readReceipt,
  type InternalCommandReceipt,
  type StoredInternalCommandReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  admissionEffectCommandId,
  nativeCommandReferences,
  type ExodusDispatchEffect,
  type ExodusWorkerAnswerEffect,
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
  readonly agentEvents?: ReadonlyArray<ExecutionDomainEvent>;
  readonly effects: ReadonlyArray<
    | {
        readonly threadId: EffectOutbox.PendingExecutionEffect["threadId"];
        readonly request: Omit<ExodusDispatchEffect, "snapshotId">;
        readonly snapshot?: ExecutionSnapshotAdmission;
      }
    | {
        readonly threadId: EffectOutbox.PendingExecutionEffect["threadId"];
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

type Write<Value> = Effect.Effect<
  AdmissionWriteFields<Value>,
  PreconditionError | SqlError,
  SqlClient.SqlClient
>;

export type CommandWrite<K extends ExodusCommandTag = ExodusCommandTag> = Write<
  CommandResultFor<K>
>;

type AdmissionSink = Pick<EventSinkV2Shape, "withProviderBatch" | "write">;
type Prepare<Receipt> = (
  commit: Effect.Effect<Receipt, CommandError>,
) => Effect.Effect<Receipt, CommandError, SqlClient.SqlClient>;

type ReceiptCodec<Value, Receipt> = {
  readonly read: Effect.Effect<
    (Omit<StoredInternalCommandReceipt, "receipt"> & { readonly receipt: Receipt }) | undefined,
    SqlError | SchemaError
  >;
  readonly encode: (
    draft: Omit<InternalCommandReceipt, "outcome"> & {
      readonly outcome:
        | { readonly kind: "success"; readonly value: Value }
        | { readonly kind: "error"; readonly error: PreconditionError };
    },
  ) => Effect.Effect<Receipt, SchemaError>;
  readonly insert: (
    fingerprint: ReturnType<typeof fingerprintRequest>,
    receipt: Receipt,
    metadata: Parameters<typeof insertReceipt>[3],
  ) => Effect.Effect<void, SqlError | SchemaError>;
};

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
      write: CommandWrite<E["command"]>,
      eventSink?: AdmissionSink,
      prepare?: Prepare<CommandReceipt<E["command"]>>,
    ) => Effect.Effect<CommandReceipt<E["command"]>, CommandError>;
    readonly admitInternal: <Value = Schema.Json>(
      request: InternalAdmissionRequest<Value>,
      write: Write<Value>,
      authorize?: Effect.Effect<void, PreconditionError | SqlError, SqlClient.SqlClient>,
      prepare?: Prepare<InternalCommandReceipt>,
    ) => Effect.Effect<InternalCommandReceipt, CommandError>;
    readonly admitWithNativeControl?: Effect.Success<
      ReturnType<typeof makeReservedCommandAdmission>
    >;
  }
>()("@exodus/server/execution/binding/CommandAdmission") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.OrchestrationEventStore;
  const outbox = yield* EffectOutbox.ExecutionOutbox;
  const documents = yield* Effect.serviceOption(SnapshotPersonaVersions);

  const transact = Effect.fn("ExodusCommandAdmission.transact")(function* <Value, Receipt>(
    request: Omit<InternalAdmissionRequest, "encodeValue">,
    write: Write<Value>,
    codec: ReceiptCodec<Value, Receipt>,
    eventSink?: AdmissionSink,
    prepare?: Prepare<Receipt>,
    authorize?: Effect.Effect<void, PreconditionError | SqlError, SqlClient.SqlClient>,
  ) {
    // Nested admission would notify subscribers before the outer commit.
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    }
    const { requestId, command } = request;
    const fingerprint = fingerprintRequest(request);

    const commit = Effect.gen(function* () {
      // Replays must satisfy live authorization in the same transaction as receipt lookup.
      if (authorize !== undefined) yield* authorize;
      const stored = yield* codec.read;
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
      const identity = { requestId, receiptId, createdAt };
      if (Result.isFailure(result)) {
        if (result.failure._tag === "SqlError") return yield* result.failure;
        const receipt = yield* codec.encode({
          ...identity,
          outcome: { kind: "error", error: result.failure },
        });
        yield* codec.insert(fingerprint, receipt, { attemptId: null, nativeCommands: [] });
        return { receipt, changed: false, effectCount: 0 };
      }

      const { value, changes, attemptId, agentEvents = [], effects } = result.success;
      const receipt = yield* codec.encode({ ...identity, outcome: { kind: "success", value } });
      const commandId = admissionEffectCommandId(receiptId);
      if (agentEvents.length > 0) {
        if (eventSink === undefined) return yield* Effect.fail({ _tag: "internal_fault" } as const);
        yield* eventSink.write({ commandId, events: agentEvents });
      }
      yield* events.appendExodusEvents(
        changes.map((change) => ({
          eventId: EventId.make(uuidV4Unsafe()),
          requestId,
          occurredAt: createdAt,
          change,
        })),
      );
      const pending = effects.map((effect, index) => ({
        ...effect,
        id: `${receiptId}:${index}`,
        commandId,
      }));
      yield* outbox.enqueue(pending);
      yield* codec.insert(fingerprint, receipt, {
        attemptId: attemptId ?? null,
        nativeCommands: pending.flatMap(nativeCommandReferences),
      });
      return { receipt, changed: changes.length > 0, effectCount: pending.length };
    });

    const run = Effect.uninterruptibleMask((restore) =>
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
        cause._tag === "request_conflict" || cause._tag === "permission_denied"
          ? cause
          : ({ _tag: "internal_fault" } as const),
      ),
    );
    if (prepare === undefined) return yield* run;
    const stored = yield* codec.read.pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    );
    // Replay validates the fingerprint in the transaction and needs no staged files.
    return yield* stored === undefined
      ? prepare(run).pipe(Effect.provideService(SqlClient.SqlClient, sql))
      : run;
  });

  const admit = Effect.fn("ExodusCommandAdmission.admit")(function* <E extends CommandEnvelope>(
    envelope: E,
    write: CommandWrite<E["command"]>,
    eventSink?: AdmissionSink,
    prepare?: Prepare<CommandReceipt<E["command"]>>,
  ): Effect.fn.Return<CommandReceipt<E["command"]>, CommandError> {
    return yield* transact<CommandResultFor<E["command"]>, CommandReceipt<E["command"]>>(
      envelope,
      write,
      {
        read: readReceipt(sql, envelope.requestId).pipe(
          Effect.map((stored) =>
            stored === undefined
              ? undefined
              : {
                  ...stored,
                  command: stored.receipt.command,
                  receipt: stored.receipt as CommandReceipt<E["command"]>,
                },
          ),
        ),
        encode: (draft) =>
          Effect.succeed({ ...draft, command: envelope.command } as CommandReceipt<E["command"]>),
        insert: (fingerprint, receipt, metadata) =>
          insertReceipt(sql, fingerprint, receipt, metadata),
      },
      eventSink,
      prepare,
    );
  });

  const admitInternal = Effect.fn("ExodusCommandAdmission.admitInternal")(function* <Value>(
    request: InternalAdmissionRequest<Value>,
    write: Write<Value>,
    authorize?: Effect.Effect<void, PreconditionError | SqlError, SqlClient.SqlClient>,
    prepare?: Prepare<InternalCommandReceipt>,
  ): Effect.fn.Return<InternalCommandReceipt, CommandError> {
    return yield* transact<Value, InternalCommandReceipt>(
      request,
      write,
      {
        read: readInternalReceipt(sql, request.requestId),
        encode: (draft) =>
          draft.outcome.kind === "error"
            ? Effect.succeed({ ...draft, outcome: draft.outcome })
            : request.encodeValue(draft.outcome.value).pipe(
                Effect.map((value) => ({
                  ...draft,
                  outcome: { kind: "success" as const, value },
                })),
              ),
        insert: (fingerprint, receipt, metadata) =>
          insertInternalReceipt(sql, request.command, fingerprint, receipt, metadata),
      },
      undefined,
      prepare,
      authorize,
    );
  });

  const admitWithNativeControl = yield* makeReservedCommandAdmission(sql, events);
  return CommandAdmission.of({ admit, admitInternal, admitWithNativeControl });
});

export const layer = Layer.effect(CommandAdmission, make);
