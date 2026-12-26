import { EventId, type CommandId, type RoomId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { isRoomInvitationDeliveryLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import {
  ExecutionOutbox,
  settleRecoveredDispatchInTx,
  type ExecutionEffectStatus,
} from "../../../execution/outbox/EffectOutbox.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { admissionEffectCommandId } from "../../../execution/binding/DispatchEffect.ts";
import {
  readInternalReceipt,
  readReceipt,
} from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { roomNativeMessageId } from "../admission/roomAdmission.ts";
import {
  projectRoomDelivery,
  readRoomDelivery,
  reconcileRoomNativeDelivery,
  type StoredRoomDelivery,
  updateRoomDeliveryStatus,
} from "../delivery/roomDeliveryControl.ts";

type RoomEffect = {
  readonly id: string;
  readonly status: ExecutionEffectStatus;
  readonly held: number;
};

const readRoomEffect = Effect.fn("RoomDeliveryReconciler.readEffect")(function* (
  delivery: StoredRoomDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const origin = delivery.frozenInput.invitationOrigin;
  const lookup =
    delivery.retryCount === 0 &&
    (origin?.autonomousGrantId !== undefined || origin?.parentDeliveryId !== undefined)
      ? readInternalReceipt
      : readReceipt;
  const stored = yield* lookup(sql, delivery.frozenInput.dispatchRequestId);
  if (stored?.receipt.outcome.kind !== "success") return undefined;
  const [effect] = yield* sql<RoomEffect>`
    SELECT effect_id AS id, status, (outcome_code IS 'unknown_native_effect') AS held FROM exodus_effect_outbox
    WHERE command_id = ${admissionEffectCommandId(stored.receipt.receiptId)}
      AND thread_id = ${delivery.threadId} AND effect_type = 'exodus.native.dispatch'
      AND json_valid(payload_json) = 1
      AND json_extract(payload_json, '$.message.messageId') = ${roomNativeMessageId(delivery.commandId)}
      AND json_extract(payload_json, '$.snapshotId') = ${delivery.frozenInput.executionSnapshotId}
  `;
  return effect;
});

const settledDelivery = { status: "succeeded", outcomeCode: "succeeded", lastError: null } as const;

const reconcileDeliveryInTx = Effect.fn("RoomDeliveryReconciler.reconcileDelivery")(function* (
  delivery: StoredRoomDelivery,
  processLost: boolean,
) {
  const effect = yield* readRoomEffect(delivery);
  // A live lease still owns both dispatch and settlement.
  if (effect?.status === "running" && !processLost) return {};
  if (delivery.status === "native_accepted") {
    const outcome = yield* reconcileRoomNativeDelivery(delivery);
    if (
      outcome.kind === "failed" &&
      (delivery.nativeThreadId === null || delivery.nativeThreadId === delivery.threadId) &&
      (delivery.nativeRunId === null || delivery.nativeRunId === outcome.runId)
    ) {
      const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
        runId: outcome.runId,
        errorCode: "native_rejected",
        ...(outcome.error === null ? {} : { errorMessage: outcome.error }),
      });
      return { updated, settled: yield* settleRecoveredDispatchInTx(effect, settledDelivery) };
    }
    return { settled: yield* settleRecoveredDispatchInTx(effect, settledDelivery) };
  }

  const outcome = yield* reconcileRoomNativeDelivery(delivery);
  if (outcome.kind === "accepted") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "native_accepted", {
      runId: outcome.runId,
    });
    return { updated, settled: yield* settleRecoveredDispatchInTx(effect, settledDelivery) };
  }
  if (outcome.kind === "failed") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
      runId: outcome.runId,
      errorCode: "native_rejected",
      ...(outcome.error === null ? {} : { errorMessage: outcome.error }),
    });
    return { updated, settled: yield* settleRecoveredDispatchInTx(effect, settledDelivery) };
  }
  if (outcome.kind === "rejected") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
      errorCode: "native_rejected",
      ...(outcome.error === null ? {} : { errorMessage: outcome.error }),
    });
    return { updated, settled: yield* settleRecoveredDispatchInTx(effect, settledDelivery) };
  }

  if (delivery.status === "accepted" && outcome.kind === "absent") {
    if (
      delivery.frozenInput.invitationOrigin !== undefined &&
      !(yield* isRoomInvitationDeliveryLiveInTx(delivery.commandId))
    ) {
      const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
        errorCode: "target_invalidated",
      });
      return {
        updated,
        settled: yield* settleRecoveredDispatchInTx(effect, {
          status: "cancelled",
          outcomeCode: "cancelled",
          lastError: "Room invitation is no longer authorized.",
        }),
      };
    }
    const sql = yield* SqlClient.SqlClient;
    const [active] = yield* sql`
      SELECT 1 FROM exodus_room_members AS member
      JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id AND bot.lifecycle = 'active'
      WHERE member.room_id = ${delivery.roomId} AND member.bot_id = ${delivery.recipientBotId}
        AND member.status = 'active'
    `;
    if (active === undefined) {
      const updated = yield* updateRoomDeliveryStatus(delivery, "cancelled", {
        errorCode: "target_invalidated",
      });
      return {
        updated,
        settled: yield* settleRecoveredDispatchInTx(effect, {
          status: "cancelled",
          outcomeCode: "cancelled",
          lastError: "Room recipient is no longer active.",
        }),
      };
    }
    if (effect?.status === "pending") return {};
    if (effect?.status === "running" || (effect?.status === "cancelled" && effect.held)) {
      // The outbox claimed the effect, but the Room dispatch fence was never crossed.
      return { requeued: (yield* settleRecoveredDispatchInTx(effect, "retry")) !== undefined };
    }
  }

  const updated =
    delivery.status === "unknown"
      ? undefined
      : yield* updateRoomDeliveryStatus(delivery, "unknown", {
          errorCode: "native_outcome_unknown",
        });
  return {
    updated,
    settled: yield* settleRecoveredDispatchInTx(effect, {
      status: "cancelled",
      outcomeCode: "unknown_native_effect",
      lastError: "Room delivery requires reconciliation.",
    }),
  };
});

const reconcileOne = Effect.fn("RoomDeliveryReconciler.reconcileOne")(function* (
  commandId: CommandId,
  processLost: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const outbox = yield* ExecutionOutbox;
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const delivery = yield* readRoomDelivery({ commandId });
      if (
        delivery === undefined ||
        delivery.status === "cancelled" ||
        delivery.status === "rejected"
      ) {
        return {};
      }
      const result = yield* reconcileDeliveryInTx(delivery, processLost);
      if (result.updated !== undefined) {
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make(uuidV4Unsafe()),
            occurredAt: result.updated.updatedAt,
            requestId: delivery.frozenInput.dispatchRequestId,
            change: {
              kind: "upsert",
              entity: { entity: "recipient_delivery", value: projectRoomDelivery(result.updated) },
            },
          },
        ]);
      }
      return result;
    }),
  );
  if (result.updated !== undefined) yield* events.notifyExodusCommitted;
  // Wake outbox waiters only after the matching delivery and effect are durable.
  if (result.settled !== undefined) yield* outbox.signalCancellations([result.settled]);
  if (result.requeued) yield* outbox.notifyAvailable();
  return result;
}, Effect.uninterruptible);

const RECOVERY_PAGE_SIZE = 64;

export const reconcileRoomDeliveries = Effect.fn("RoomDeliveryReconciler.reconcile")(
  function* (input: { readonly roomId?: RoomId; readonly processLost?: boolean }) {
    const sql = yield* SqlClient.SqlClient;
    const roomFilter = input.roomId === undefined ? sql`` : sql`AND room_id = ${input.roomId}`;
    // Freeze exact membership on the writer connection. Each delivery still reconciles
    // in its own transaction, and overlapping room reconciliations own separate tables.
    const cohort = sql(`room_delivery_recovery_${uuidV4Unsafe()}`);
    yield* Effect.acquireRelease(
      sql`
      CREATE TEMP TABLE ${cohort} AS
      SELECT command_id AS commandId FROM exodus_recipient_deliveries
      WHERE status IN ('accepted', 'dispatching', 'unknown') ${roomFilter}
      UNION
      SELECT delivery.command_id AS commandId
      FROM exodus_effect_outbox AS effect
      JOIN exodus_recipient_deliveries AS delivery
        ON delivery.command_id = CASE
          WHEN json_valid(effect.payload_json)
          THEN json_extract(effect.payload_json, '$.message.messageId')
        END
      WHERE effect.effect_type = 'exodus.native.dispatch' AND (
        effect.status IN ('pending', 'running') OR
        (effect.status = 'cancelled' AND effect.outcome_code = 'unknown_native_effect'))
        AND delivery.status = 'native_accepted' ${roomFilter}
      UNION
      SELECT delivery.command_id AS commandId
      FROM exodus_recipient_deliveries AS delivery
      JOIN exodus_execution_bindings AS binding
        ON binding.binding_id = delivery.binding_id
        AND binding.generation = delivery.binding_generation
      JOIN exodus_runs AS run
        ON run.thread_id = binding.thread_id
        AND run.status = 'failed'
        AND (
          (delivery.native_run_id IS NOT NULL AND run.run_id = delivery.native_run_id)
          OR (
            delivery.native_run_id IS NULL
            AND json_valid(run.payload_json) = 1
            AND json_extract(run.payload_json, '$.userMessageId') = delivery.command_id
          )
        )
      WHERE delivery.status = 'native_accepted'
        ${input.roomId === undefined ? sql`` : sql`AND delivery.room_id = ${input.roomId}`}
    `,
      () => sql`DROP TABLE temp.${cohort}`.pipe(Effect.orDie),
    );
    let deliveriesChanged = 0;
    let effectsSettled = 0;
    let effectsRequeued = 0;
    let after = 0;
    while (true) {
      const page = yield* sql<{ position: number; commandId: CommandId }>`
        SELECT rowid AS position, commandId FROM temp.${cohort}
        WHERE rowid > ${after} ORDER BY rowid LIMIT ${RECOVERY_PAGE_SIZE}
      `;
      for (const { commandId, position } of page) {
        const result = yield* reconcileOne(commandId, input.processLost === true);
        if (result.updated !== undefined) deliveriesChanged++;
        if (result.settled !== undefined) effectsSettled++;
        if (result.requeued) effectsRequeued++;
        after = position;
      }
      if (page.length < RECOVERY_PAGE_SIZE) break;
    }
    return { deliveriesChanged, effectsSettled, effectsRequeued };
  },
  Effect.scoped,
);
