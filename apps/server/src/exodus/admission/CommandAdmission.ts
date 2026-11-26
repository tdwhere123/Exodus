import { EventId, type OrchestrationV2DomainEvent } from "@exodus/contracts";
import {
  ReceiptId,
  type CommandEnvelope,
  type CommandError,
  type CommandOutcome,
  type CommandReceipt,
  type DomainProjectionChange,
  type WorkAttemptId,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as EffectOutbox from "../../orchestration-v2/journal/EffectOutbox.ts";
import type { EventSinkV2Shape } from "../../orchestration-v2/commit/EventSink.ts";
import * as EventStore from "../../persistence/OrchestrationEventStore.ts";
import { fingerprintRequest, insertReceipt, readReceipt } from "../persistence/CommandReceipts.ts";
import {
  admissionEffectCommandId,
  nativeCommandReferences,
  type ExodusDispatchEffect,
  type ExodusWorkerAnswerEffect,
  type NativeCommandReference,
} from "../effects/DispatchEffect.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import {
  freezeExecutionSnapshot,
  type ExecutionSnapshotAdmission,
} from "../runtime/executionSnapshots.ts";
import { executionDispatchSelection } from "../runtime/executionStart.ts";
import { makeReservedCommandAdmission } from "./requestReservation.ts";

type AdmissionWrite = {
  readonly value: Schema.Json;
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

type PreconditionError = Extract<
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

const freezeAdmissionEffects = Effect.fn("ExodusCommandAdmission.freezeEffects")(function* (
  write: AdmissionWrite,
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
    readonly admit: (
      envelope: CommandEnvelope,
      write: Effect.Effect<AdmissionWrite, PreconditionError | SqlError, SqlClient.SqlClient>,
      eventSink?: Pick<EventSinkV2Shape, "withProviderBatch" | "write">,
      prepare?: (commit: Effect.Effect<CommandReceipt, CommandError>) =>
        Effect.Effect<CommandReceipt, CommandError, SqlClient.SqlClient>,
    ) => Effect.Effect<CommandReceipt, CommandError>;
    readonly admitWithNativeControl?: Effect.Success<
      ReturnType<typeof makeReservedCommandAdmission>
    >;
  }
>()("@exodus/server/exodus/admission/CommandAdmission") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.OrchestrationEventStore;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const documents = yield* Effect.serviceOption(PersonaDocuments);

  const admit: CommandAdmission["Service"]["admit"] = Effect.fn("ExodusCommandAdmission.admit")(
    function* (envelope, write, eventSink, prepare) {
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
          const { requestDigest, payloadHash: storedPayloadHash, ...receipt } = stored;
          if (
            requestDigest !== fingerprint.requestDigest ||
            storedPayloadHash !== fingerprint.payloadHash
          ) {
            return yield* Effect.fail({ _tag: "request_conflict", requestId } as const);
          }
          return { receipt, changed: false, effectCount: 0 };
        }

        // Roll back any writes preceding a business rejection, while recording that rejection.
        const freeze = write.pipe(Effect.flatMap(freezeAdmissionEffects));
        const result = yield* Effect.result(
          sql.withTransaction(
            Option.isSome(documents)
              ? freeze.pipe(Effect.provideService(PersonaDocuments, documents.value))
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
          const agentEvents = result.success.agentEvents ?? [];
          if (agentEvents.length > 0) {
            if (eventSink === undefined)
              return yield* Effect.fail({ _tag: "internal_fault" } as const);
            yield* eventSink.write({
              commandId: admissionEffectCommandId(receiptId),
              events: agentEvents,
            });
          }
          yield* events.appendExodusEvents(
            result.success.changes.map((change) => ({
              eventId: EventId.make(uuidV4Unsafe()),
              requestId,
              occurredAt: createdAt,
              change,
            })),
          );
          const effects = result.success.effects.map((effect, index) => ({
            ...effect,
            id: `${receiptId}:${index}`,
            commandId: admissionEffectCommandId(receiptId),
          }));
          yield* outbox.enqueue(effects);
          nativeCommands = effects.flatMap(nativeCommandReferences);
        }
        const receipt = { requestId, receiptId, createdAt, outcome };
        yield* insertReceipt(sql, command, fingerprint, receipt, {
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
  const admitWithNativeControl = yield* makeReservedCommandAdmission(sql, events);
  return CommandAdmission.of({ admit, admitWithNativeControl });
});

export const layer = Layer.effect(CommandAdmission, make);
