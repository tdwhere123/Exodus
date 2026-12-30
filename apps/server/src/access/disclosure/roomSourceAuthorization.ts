import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { THIN_OBSERVATION_WAKE_MAX_REFS } from "@exodus/contracts/observation";
import type { BotId, ProjectId, RoomId, RunId } from "@exodus/contracts/protocol/identity";
import type { RoomAutomationWorkerAdmission } from "./sourceAccessPorts.ts";
import type { SourceRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

import { projectGrantAllows } from "../project-grants/ProjectGrants.ts";
import {
  frozenDeliveryMatterActiveClause,
  readAutomationEventScopeInTx,
} from "./automationEventScope.ts";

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

// A member without access to the mount keeps a projectless binding.
export const liveRoomWorkMembership = (
  sql: SqlClient.SqlClient,
  roomId: Fragment,
  botId: Fragment,
  projectId: Fragment,
) => sql`
    SELECT 1 FROM exodus_rooms AS room
    JOIN exodus_room_members AS member ON member.room_id = room.room_id
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    WHERE room.room_id = ${roomId}
      AND (CASE WHEN ${projectGrantAllows(sql, sql`member.bot_id`, sql`room.project_id`, "read")}
                THEN room.project_id END) IS ${projectId}
      AND member.bot_id = ${botId} AND member.status = 'active'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
  `;

// Restrict Worker operations without disallowing ordinary projectless Room chat.
export const staleRoomWorkOrigin = (sql: SqlClient.SqlClient, bindingId: Fragment) => sql`
  SELECT 1 FROM exodus_execution_bindings room_origin
  LEFT JOIN exodus_conversations room_conversation ON room_conversation.conversation_id = room_origin.conversation_id
  WHERE room_origin.binding_id = ${bindingId} AND room_origin.kind = 'room_member'
    AND NOT EXISTS (${liveRoomWorkMembership(sql, sql`room_conversation.room_id`, sql`room_origin.bot_id`, sql`room_origin.project_id`)})
`;

// A paused wake can outlive its mount. Check the frozen Bot origin, not a message label.
export const staleRoomWorkerWake = (sql: SqlClient.SqlClient, runId: RunId) => sql`
  SELECT 1 FROM exodus_execution_snapshots wake
  JOIN exodus_execution_bindings origin ON origin.binding_id = wake.binding_id
  JOIN exodus_conversations conversation ON conversation.conversation_id = origin.conversation_id
  WHERE wake.run_id = ${runId} AND origin.kind = 'room_member'
    AND json_extract(wake.snapshot_json, '$.origin.kind') = 'bot'
    AND NOT EXISTS (${liveRoomWorkMembership(sql, sql`conversation.room_id`, sql`origin.bot_id`, sql`json_extract(wake.snapshot_json, '$.projectId')`)})
`;

export const hasLiveRoomWorkMembershipInTx = Effect.fn(
  "SourceAuthorization.hasLiveRoomWorkMembership",
)(function* (roomId: RoomId, botId: BotId, projectId: ProjectId | null) {
  const sql = yield* SqlClient.SqlClient;
  const [liveRoom] = yield* liveRoomWorkMembership(
    sql,
    sql`${roomId}`,
    sql`${botId}`,
    sql`${projectId}`,
  );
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

const memberNotExpiredClause = (sql: SqlClient.SqlClient, nowMs: number) => sql`
  (
    json_type(member.value, '$.expiresAt') IS NULL
    OR json_type(member.value, '$.expiresAt') = 'null'
    OR (
      json_type(member.value, '$.expiresAt') IN ('integer', 'real')
      AND json_extract(member.value, '$.expiresAt') > ${nowMs}
    )
  )
`;

export const hasRoomAutomationSourceReadInTx = Effect.fn(
  "SourceAuthorization.hasRoomAutomationSourceRead",
)(function* (
  caller: ExecutionCallerContext,
  source: SourceRef,
  admission?: RoomAutomationWorkerAdmission,
) {
  const { owner, locator } = source;
  if (
    caller.kind !== "ephemeral_worker" ||
    caller.conversationId !== `detached:${caller.bindingId}` ||
    owner.kind !== "room" ||
    locator.kind !== "environment_event"
  ) {
    return false;
  }
  // Admission has claimed the delivery in this transaction, before writing the attempt and snapshot.
  const scope = admission === undefined ? yield* readAutomationEventScopeInTx(caller) : undefined;
  const claim = admission ?? scope;
  if (claim === undefined) return false;
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const targetProjectType = caller.projectId === null ? "null" : "text";
  const sql = yield* SqlClient.SqlClient;
  const [authorized] = yield* sql`
    SELECT 1 FROM exodus_observation_deliveries AS delivery
    JOIN exodus_automation_grants AS grant_row ON grant_row.grant_id = delivery.grant_id
      AND grant_row.revision = delivery.grant_revision
    JOIN exodus_observation_rules AS rule ON rule.rule_id = delivery.rule_id
      AND rule.subscription_id = delivery.subscription_id
    JOIN exodus_observation_subscriptions AS subscription
      ON subscription.subscription_id = delivery.subscription_id
    JOIN exodus_observation_events AS fact
      ON fact.subscription_id = subscription.subscription_id
      AND fact.collection_generation = subscription.collection_generation
    JOIN exodus_source_refs AS ref ON ref.source_id = fact.source_id
    JOIN json_each(delivery.sealed_action_json, '$.members') AS member
    WHERE delivery.delivery_id = ${claim.deliveryId} AND delivery.execution_ref = ${claim.attemptId}
      ${scope === undefined ? sql`` : sql`AND delivery.rule_id = ${scope.ruleId}`}
      AND delivery.status = 'admitted' AND delivery.channel = 'worker_execution'
      AND delivery.claim_generation IS NOT NULL AND delivery.claimed_mono_ms IS NOT NULL
      AND delivery.sealed_action_json IS NOT NULL
      AND json_extract(delivery.sealed_action_json, '$.targetKind') = 'bot_worker'
      AND grant_row.bot_id = ${caller.botId} AND grant_row.project_id IS ${caller.projectId}
      AND grant_row.revoked_at IS NULL
      AND rule.executor_kind = 'bot_worker'
      AND rule.responsible_bot_id = ${caller.botId} AND rule.target_project_id IS ${caller.projectId}
      AND rule.grant_id = delivery.grant_id AND rule.grant_revision = delivery.grant_revision
      AND rule.status = 'active'
      AND json_extract(delivery.sealed_action_json, '$.target.botId') = ${caller.botId}
      AND json_type(delivery.sealed_action_json, '$.target.projectId') = ${targetProjectType}
      AND json_extract(delivery.sealed_action_json, '$.target.projectId') IS ${caller.projectId}
      AND ${frozenDeliveryMatterActiveClause(sql)}
      AND subscription.subscription_id = ${locator.subscriptionId}
      AND subscription.owner_kind = 'room' AND subscription.owner_id = ${owner.roomId}
      AND subscription.status NOT IN ('revoked', 'deleted')
      AND (subscription.exclusive_bot_id IS NULL OR subscription.exclusive_bot_id = ${caller.botId})
      AND fact.event_id = ${locator.eventId} AND fact.source_id = ${source.sourceId}
      AND fact.source_revision = ${source.revision} AND ref.revision = fact.source_revision
      AND ref.deleted_at IS NULL AND ref.owner_kind = 'room' AND ref.owner_id = ${owner.roomId}
      AND ref.native_kind = 'environment_event' AND ref.native_scope_id = subscription.subscription_id
      AND ref.native_id = fact.event_id AND ref.publication_status = 'committed'
      ${admission === undefined ? sql`` : sql`AND member.key < ${THIN_OBSERVATION_WAKE_MAX_REFS}`}
      AND json_extract(member.value, '$.eventId') = fact.event_id
      AND json_extract(member.value, '$.sourceRef.sourceId') = fact.source_id
      AND json_extract(member.value, '$.sourceRef.revision') = fact.source_revision
      AND ${memberNotExpiredClause(sql, nowMs)}
    LIMIT 1
  `;
  return (
    authorized !== undefined && (yield* hasLiveRoomSourceMembershipInTx(owner.roomId, caller.botId))
  );
});
