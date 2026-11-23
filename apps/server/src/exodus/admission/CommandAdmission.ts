// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical fingerprinting uses a synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import { CommandId, EventId } from "@t3tools/contracts";
import {
  ReceiptId,
  type CommandEnvelope,
  type CommandError,
  type CommandOutcome,
  type CommandReceipt,
  type DomainProjectionChange,
} from "@t3tools/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventStore from "../../persistence/OrchestrationEventStore.ts";
import { insertReceipt, readReceipt } from "../persistence/CommandReceipts.ts";
import type { ExodusDispatchEffect } from "../effects/DispatchEffect.ts";

type AdmissionWrite = {
  readonly value: Schema.Json;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
  readonly effects: ReadonlyArray<{
    readonly threadId: EffectOutbox.PendingOrchestrationEffectV2["threadId"];
    readonly request: ExodusDispatchEffect;
  }>;
};

type PreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied";
  }
>;

export class CommandAdmission extends Context.Service<
  CommandAdmission,
  {
    // The supplied program may only perform domain writes and checks on the transaction's SqlClient.
    readonly admit: (
      envelope: CommandEnvelope,
      write: Effect.Effect<AdmissionWrite, PreconditionError | SqlError, SqlClient.SqlClient>,
    ) => Effect.Effect<CommandReceipt, CommandError>;
  }
>()("t3/exodus/admission/CommandAdmission") {}

function canonicalJson(value: Schema.Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Readonly<Record<string, Schema.Json>>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key]!)}`)
    .join(",")}}`;
}

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

function fingerprintRequest({ command, expectedVersion, payload }: CommandEnvelope) {
  const payloadHash = sha256(canonicalJson(payload));
  return {
    requestDigest: sha256(canonicalJson([command, expectedVersion, payloadHash])),
    payloadHash,
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.OrchestrationEventStore;
  const outbox = yield* EffectOutbox.EffectOutboxV2;

  const admit: CommandAdmission["Service"]["admit"] = Effect.fn("ExodusCommandAdmission.admit")(
    function* (envelope, write) {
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
        const result = yield* Effect.result(sql.withTransaction(write));
        const receiptId = ReceiptId.make(uuidV4Unsafe());
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        let outcome: CommandOutcome;
        if (Result.isFailure(result)) {
          if (result.failure._tag === "SqlError") return yield* result.failure;
          outcome = { kind: "error", error: result.failure };
        } else {
          outcome = { kind: "success", value: result.success.value };
          yield* events.appendExodusEvents(
            result.success.changes.map((change) => ({
              eventId: EventId.make(uuidV4Unsafe()),
              requestId,
              occurredAt: createdAt,
              change,
            })),
          );
          yield* outbox.enqueue(
            result.success.effects.map((effect, index) => ({
              ...effect,
              id: `${receiptId}:${index}`,
              commandId: CommandId.make(`server:exodus:receipt:${receiptId}`),
            })),
          );
        }
        const receipt = { requestId, receiptId, createdAt, outcome };
        yield* insertReceipt(sql, command, fingerprint, receipt);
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
        Effect.mapError((cause) =>
          cause._tag === "request_conflict" ? cause : ({ _tag: "internal_fault" } as const),
        ),
      );
    },
  );
  return CommandAdmission.of({ admit });
});

export const layer = Layer.effect(CommandAdmission, make);
