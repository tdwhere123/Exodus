import { EventId, type CommandId, type RoomId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { isRoomInvitationDeliveryLiveInTx } from "../../../access/disclosure/roomInvitationAuthority.ts";
import {
  EffectOutboxV2,
  type OrchestrationEffectStatusV2,
} from "../../../execution/engine/journal/EffectOutbox.ts";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { admissionEffectCommandId } from "../../../execution/binding/DispatchEffect.ts";
import { readInternalReceipt, readReceipt } from "../../../protocol/command/CommandReceipts.ts";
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
  readonly status: OrchestrationEffectStatusV2;
};

const readRoomEffect = Effect.fn("RoomDeliveryReconciler.readEffect")(function* (
  delivery: StoredRoomDelivery,
) {
  const sql = yield* SqlClient.SqlClient;
  const lookup =
    delivery.retryCount === 0 && delivery.frozenInput.invitationOrigin !== undefined
      ? readInternalReceipt
      : readReceipt;
  const stored = yield* lookup(sql, delivery.frozenInput.dispatchRequestId);
  if (stored?.receipt.outcome.kind !== "success") return undefined;
  const [effect] = yield* sql<RoomEffect>`
    SELECT effect_id AS id, status FROM orchestration_v2_effect_outbox
    WHERE command_id = ${admissionEffectCommandId(stored.receipt.receiptId)}
      AND thread_id = ${delivery.threadId} AND effect_type = 'exodus.native.dispatch'
      AND json_valid(payload_json) = 1
      AND json_extract(payload_json, '$.message.messageId') = ${roomNativeMessageId(delivery.commandId)}
      AND json_extract(payload_json, '$.snapshotId') = ${delivery.frozenInput.executionSnapshotId}
  `;
  return effect;
});

const settleRoomEffect = Effect.fn("RoomDeliveryReconciler.settleEffect")(function* (
  effect: RoomEffect | undefined,
  status: "succeeded" | "cancelled",
  lastError: string | null = null,
  outcomeCode: "succeeded" | "cancelled" | "unknown_native_effect" = status === "succeeded"
    ? "succeeded"
    : "cancelled",
) {
  if (
    effect === undefined ||
    effect.status === "succeeded" ||
    (status === "cancelled" && effect.status !== "pending" && effect.status !== "running")
  ) {
    return undefined;
  }
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [settled] = yield* sql<{ id: string }>`
    UPDATE orchestration_v2_effect_outbox
    SET status = ${status}, outcome_code = ${outcomeCode}, lease_owner = NULL, completed_at = ${now},
        updated_at = ${now}, last_error = ${lastError}
    WHERE effect_id = ${effect.id} AND status = ${effect.status}
    RETURNING effect_id AS id
  `;
  return settled?.id;
});

const reconcileDeliveryInTx = Effect.fn("RoomDeliveryReconciler.reconcileDelivery")(function* (
  delivery: StoredRoomDelivery,
  processLost: boolean,
) {
  const effect = yield* readRoomEffect(delivery);
  // A live lease still owns both dispatch and settlement.
  if (effect?.status === "running" && !processLost) return {};
  if (delivery.status === "native_accepted") {
    return { settled: yield* settleRoomEffect(effect, "succeeded") };
  }

  const outcome = yield* reconcileRoomNativeDelivery(delivery);
  if (outcome.kind === "accepted") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "native_accepted", {
      runId: outcome.runId,
    });
    return { updated, settled: yield* settleRoomEffect(effect, "succeeded") };
  }
  if (outcome.kind === "rejected") {
    const updated = yield* updateRoomDeliveryStatus(delivery, "rejected", {
      errorCode: "native_rejected",
      ...(outcome.error === null ? {} : { errorMessage: outcome.error }),
    });
    return { updated, settled: yield* settleRoomEffect(effect, "succeeded") };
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
        settled: yield* settleRoomEffect(
          effect,
          "cancelled",
          "Room invitation is no longer authorized.",
        ),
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
        settled: yield* settleRoomEffect(
          effect,
          "cancelled",
          "Room recipient is no longer active.",
        ),
      };
    }
    if (effect?.status === "pending") return {};
    if (effect?.status === "running") {
      // The outbox claimed the effect, but the Room dispatch fence was never crossed.
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE orchestration_v2_effect_outbox
        SET status = 'pending', outcome_code = NULL, lease_owner = NULL, available_at = ${now},
            updated_at = ${now}
        WHERE effect_id = ${effect.id} AND status = 'running'
      `;
      return { requeued: true };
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
    settled: yield* settleRoomEffect(
      effect,
      "cancelled",
      "Room delivery requires reconciliation.",
      "unknown_native_effect",
    ),
  };
});

const reconcileOne = Effect.fn("RoomDeliveryReconciler.reconcileOne")(function* (
  commandId: CommandId,
  processLost: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const outbox = yield* EffectOutboxV2;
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

export const reconcileRoomDeliveries = Effect.fn("RoomDeliveryReconciler.reconcile")(
  function* (input: { readonly roomId?: RoomId; readonly processLost?: boolean }) {
    const sql = yield* SqlClient.SqlClient;
    const roomFilter = input.roomId === undefined ? sql`` : sql`AND room_id = ${input.roomId}`;
    const candidates = yield* sql<{ commandId: CommandId }>`
      SELECT command_id AS commandId FROM exodus_recipient_deliveries
      WHERE status IN ('accepted', 'dispatching', 'unknown') ${roomFilter}
      UNION
      SELECT delivery.command_id AS commandId
      FROM orchestration_v2_effect_outbox AS effect
      JOIN exodus_recipient_deliveries AS delivery
        ON delivery.command_id = CASE
          WHEN json_valid(effect.payload_json)
          THEN json_extract(effect.payload_json, '$.message.messageId')
        END
      WHERE effect.effect_type = 'exodus.native.dispatch' AND effect.status IN ('pending', 'running')
        AND delivery.status = 'native_accepted' ${roomFilter}
    `;
    let deliveriesChanged = 0;
    let effectsSettled = 0;
    let effectsRequeued = 0;
    for (const { commandId } of candidates) {
      const result = yield* reconcileOne(commandId, input.processLost === true);
      if (result.updated !== undefined) deliveriesChanged++;
      if (result.settled !== undefined) effectsSettled++;
      if (result.requeued) effectsRequeued++;
    }
    return { deliveriesChanged, effectsSettled, effectsRequeued };
  },
);
