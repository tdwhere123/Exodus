import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { THIN_OBSERVATION_WAKE_MAX_REFS } from "@exodus/contracts/observation";
import type {
  BotId,
  ObservationDeliveryId,
  ProjectId,
  RoomId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// New resources can outlive the Room delivery binding that originally made them visible.
export const requiresRoomMembership = (source: SourceRef) =>
  source.locator.kind === "environment_event" || source.metadata !== undefined;

export const hasLiveRoomSourceMembershipInTx = Effect.fn(
  "SourceAuthorization.hasLiveRoomSourceMembership",
)(function* (roomId: RoomId, botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const [member] = yield* sql`
    SELECT 1 FROM exodus_rooms AS room
    JOIN exodus_room_members AS member ON member.room_id = room.room_id
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    WHERE room.room_id = ${roomId} AND member.bot_id = ${botId}
      AND member.status = 'active'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
  `;
  return member !== undefined;
});

export const hasLiveRoomWorkMembershipInTx = Effect.fn(
  "SourceAuthorization.hasLiveRoomWorkMembership",
)(function* (roomId: RoomId, botId: BotId, projectId: ProjectId | null) {
  const sql = yield* SqlClient.SqlClient;
  const [liveRoom] = yield* sql`
    SELECT 1 FROM exodus_rooms AS room
    JOIN exodus_room_members AS member ON member.room_id = room.room_id
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    WHERE room.room_id = ${roomId} AND room.project_id IS ${projectId}
      AND member.bot_id = ${botId} AND member.status = 'active'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
  `;
  return liveRoom !== undefined;
});

export const hasRoomConversationSourceReadInTx = Effect.fn(
  "SourceAuthorization.hasRoomConversationSourceRead",
)(function* (caller: ExecutionCallerContext, roomId: RoomId, requireMembership: boolean) {
  const sql = yield* SqlClient.SqlClient;
  const [conversation] = yield* sql`
    SELECT 1 FROM exodus_conversations
    WHERE conversation_id = ${caller.conversationId} AND room_id = ${roomId}
  `;
  return (
    conversation !== undefined &&
    (!requireMembership || (yield* hasLiveRoomSourceMembershipInTx(roomId, caller.botId)))
  );
});

export interface RoomAutomationWorkerAdmission {
  readonly deliveryId: ObservationDeliveryId;
  readonly attemptId: WorkAttemptId;
}

const readWorkerClaimInTx = Effect.fn("SourceAuthorization.readRoomAutomationWorkerClaim")(
  function* (caller: ExecutionCallerContext, source: SourceRef) {
    const sql = yield* SqlClient.SqlClient;
    const [claim] = yield* sql<RoomAutomationWorkerAdmission>`
      SELECT work.origin_delivery_id AS deliveryId, attempt.attempt_id AS attemptId
      FROM exodus_work_attempts AS attempt
      JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
      JOIN exodus_execution_snapshots AS snapshot ON snapshot.snapshot_id = attempt.execution_snapshot_id
      JOIN json_each(snapshot.snapshot_json, '$.sourceDependencies') AS dependency
      WHERE attempt.child_thread_id = ${caller.threadId} AND attempt.binding_id = ${caller.bindingId}
        AND attempt.launch_mode = 'idle_standalone' AND work.current_attempt_id = attempt.attempt_id
        AND work.origin_initiator_kind = 'automation' AND work.origin_conversation_id IS NULL
        AND work.responsible_bot_id = ${caller.botId} AND work.project_id IS ${caller.projectId}
        AND snapshot.binding_id = ${caller.bindingId}
        AND snapshot.binding_generation = ${caller.generation}
        AND json_extract(dependency.value, '$.sourceId') = ${source.sourceId}
        AND json_extract(dependency.value, '$.revision') = ${source.revision}
      LIMIT 1
    `;
    return claim;
  },
);

export const hasRoomAutomationSourceReadInTx = Effect.fn(
  "SourceAuthorization.hasRoomAutomationSourceRead",
)(function* (
  caller: ExecutionCallerContext,
  source: SourceRef,
  admission?: RoomAutomationWorkerAdmission,
) {
  const { owner, locator } = source;
  if (owner.kind !== "room" || locator.kind !== "environment_event") return false;
  // Admission has claimed the delivery in this transaction, before writing the attempt and snapshot.
  const claim = admission ?? (yield* readWorkerClaimInTx(caller, source));
  if (claim === undefined) return false;
  const sql = yield* SqlClient.SqlClient;
  const [authorized] = yield* sql`
    SELECT 1 FROM exodus_observation_deliveries AS delivery
    JOIN exodus_automation_grants AS grant_row ON grant_row.grant_id = delivery.grant_id
      AND grant_row.revision = delivery.grant_revision
    JOIN exodus_observation_subscriptions AS subscription USING (subscription_id)
    JOIN exodus_observation_events AS fact USING (subscription_id, collection_generation)
    JOIN exodus_source_refs AS ref ON ref.source_id = fact.source_id
    JOIN json_each(delivery.sealed_action_json, '$.members') AS member
    WHERE delivery.delivery_id = ${claim.deliveryId} AND delivery.execution_ref = ${claim.attemptId}
      AND delivery.status = 'admitted' AND delivery.channel = 'worker_execution'
      AND grant_row.bot_id = ${caller.botId} AND grant_row.project_id IS ${caller.projectId}
      AND grant_row.revoked_at IS NULL
      AND json_extract(delivery.sealed_action_json, '$.target.botId') = ${caller.botId}
      AND json_extract(delivery.sealed_action_json, '$.target.projectId') IS ${caller.projectId}
      AND subscription.subscription_id = ${locator.subscriptionId}
      AND subscription.owner_kind = 'room' AND subscription.owner_id = ${owner.roomId}
      AND subscription.status NOT IN ('revoked', 'deleted')
      AND (subscription.exclusive_bot_id IS NULL OR subscription.exclusive_bot_id = ${caller.botId})
      AND fact.event_id = ${locator.eventId} AND fact.source_id = ${source.sourceId}
      AND fact.source_revision = ${source.revision} AND ref.revision = fact.source_revision
      AND ref.deleted_at IS NULL AND ref.owner_kind = 'room' AND ref.owner_id = ${owner.roomId}
      AND ref.native_kind = 'environment_event' AND ref.native_scope_id = subscription.subscription_id
      AND ref.native_id = fact.event_id AND ref.publication_status = 'committed'
      AND member.key < ${THIN_OBSERVATION_WAKE_MAX_REFS}
      AND json_extract(member.value, '$.eventId') = fact.event_id
      AND json_extract(member.value, '$.sourceRef.sourceId') = fact.source_id
      AND json_extract(member.value, '$.sourceRef.revision') = fact.source_revision
    LIMIT 1
  `;
  return (
    authorized !== undefined && (yield* hasLiveRoomSourceMembershipInTx(owner.roomId, caller.botId))
  );
});
