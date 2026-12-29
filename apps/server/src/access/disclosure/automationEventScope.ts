import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type {
  ObservationDeliveryId,
  ObservationRuleId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { authorizeProjectScopeReadOnlyInTx } from "./historySourceAuthorization.ts";

export interface AutomationEventScope {
  readonly deliveryId: ObservationDeliveryId;
  readonly attemptId: WorkAttemptId;
  readonly ruleId: ObservationRuleId;
  readonly memberCount: number;
}

// Reassigned rules keep older claims bound to the matter frozen inside sealed_action_json.
export const frozenDeliveryMatterActiveClause = (sql: SqlClient.SqlClient) => sql`
  (
    json_type(delivery.sealed_action_json, '$.action.matterId') IS NULL
    OR json_type(delivery.sealed_action_json, '$.action.matterId') = 'null'
    OR (
      json_type(delivery.sealed_action_json, '$.action.matterId') = 'text'
      AND EXISTS (
        SELECT 1 FROM exodus_matters AS matter
        WHERE matter.matter_id = json_extract(delivery.sealed_action_json, '$.action.matterId')
          AND matter.status IN ('active', 'ongoing')
      )
    )
  )
`;

const matterWorkRequestConsistentClause = (sql: SqlClient.SqlClient) => sql`
  (
    (
      (
        json_type(delivery.sealed_action_json, '$.action.matterId') IS NULL
        OR json_type(delivery.sealed_action_json, '$.action.matterId') = 'null'
      )
      AND NOT EXISTS (
        SELECT 1 FROM exodus_matter_work_requests AS mwr
        WHERE mwr.work_item_id = work.work_item_id OR mwr.snapshot_id = snapshot.snapshot_id
      )
    )
    OR (
      json_type(delivery.sealed_action_json, '$.action.matterId') = 'text'
      AND NOT EXISTS (
        SELECT 1 FROM exodus_matter_work_requests AS mwr
        WHERE (mwr.work_item_id = work.work_item_id OR mwr.snapshot_id = snapshot.snapshot_id)
          AND (
            mwr.invalidated <> 0
            OR mwr.matter_id <> json_extract(delivery.sealed_action_json, '$.action.matterId')
          )
      )
    )
  )
`;

const frozenSnapshotScopeClause = (sql: SqlClient.SqlClient, targetProjectType: "null" | "text") =>
  sql`
    snapshot.binding_id = binding.binding_id
    AND snapshot.binding_generation = binding.generation
    AND snapshot.thread_id = binding.thread_id
    AND json_type(snapshot.snapshot_json, '$.conversationId') = 'null'
    AND json_type(snapshot.snapshot_json, '$.projectId') = ${targetProjectType}
    AND json_extract(snapshot.snapshot_json, '$.projectId') IS binding.project_id
    AND json_type(snapshot.snapshot_json, '$.inboundPeerWorker') IS NULL
    AND json_extract(snapshot.snapshot_json, '$.origin.kind') = 'automation'
    AND json_extract(snapshot.snapshot_json, '$.origin.deliveryId') = delivery.delivery_id
    AND json_extract(snapshot.snapshot_json, '$.automationGrant.grantId') = delivery.grant_id
    AND json_extract(snapshot.snapshot_json, '$.automationGrant.grantRevision') = delivery.grant_revision
    AND json_extract(snapshot.snapshot_json, '$.automationGrant.actionVersion') = delivery.rule_version
  `;

const subscriptionOwnerScopeClause = (sql: SqlClient.SqlClient) => sql`
  subscription.status NOT IN ('revoked', 'deleted')
  AND (subscription.exclusive_bot_id IS NULL OR subscription.exclusive_bot_id = binding.bot_id)
  AND (
    (subscription.owner_kind = 'user_private' AND subscription.owner_id = 'user')
    OR (subscription.owner_kind = 'bot_private' AND subscription.owner_id = binding.bot_id)
    OR (
      subscription.owner_kind = 'project'
      AND binding.project_id IS NOT NULL
      AND subscription.project_id = binding.project_id
      AND subscription.owner_id = binding.project_id
    )
    OR (
      subscription.owner_kind = 'room'
      AND EXISTS (
        SELECT 1 FROM exodus_rooms AS room
        JOIN exodus_room_members AS room_member ON room_member.room_id = room.room_id
        WHERE room.room_id = subscription.owner_id
          AND room_member.bot_id = binding.bot_id
          AND room_member.status = 'active'
      )
    )
  )
`;

const workerBindingAndWorkClause = (sql: SqlClient.SqlClient, caller: ExecutionCallerContext) =>
  sql`
    binding.binding_id = ${caller.bindingId}
    AND binding.kind = 'ephemeral_worker'
    AND binding.conversation_id IS NULL
    AND binding.bot_id = ${caller.botId}
    AND binding.project_id IS ${caller.projectId}
    AND binding.thread_id = ${caller.threadId}
    AND binding.generation = ${caller.generation}
    AND binding.status = 'valid'
    AND bot.lifecycle = 'active'
    AND bot.deletion_barrier_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM exodus_threads AS thread
      WHERE thread.thread_id = binding.thread_id
        AND (thread.deleted_at IS NOT NULL OR thread.archived_at IS NOT NULL)
    )
    AND (
      binding.project_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM exodus_projects AS project
        WHERE project.project_id = binding.project_id AND project.deleted_at IS NOT NULL
      )
    )
    AND attempt.launch_mode = 'idle_standalone'
    AND attempt.parent_run_id IS NULL
    AND attempt.is_archived_late_result = 0
    AND (attempt.terminal_outcome IS NULL OR attempt.terminal_outcome = 'completed')
    AND work.origin_initiator_kind = 'automation'
    AND work.origin_conversation_id IS NULL
    AND work.origin_binding_id IS NULL
    AND work.responsible_bot_id = binding.bot_id
    AND work.project_id IS binding.project_id
    AND work.status NOT IN ('cancelled', 'rejected')
    AND (
      work.status <> 'waiting'
      OR work.waiting_reason IS NULL
      OR work.waiting_reason NOT IN ('failed', 'unknown_outcome')
    )
  `;

const deliveryGrantAndRuleClause = (
  sql: SqlClient.SqlClient,
  targetProjectType: "null" | "text",
) => sql`
  delivery.execution_ref = attempt.attempt_id
  AND delivery.status = 'admitted'
  AND delivery.channel = 'worker_execution'
  AND delivery.claim_generation IS NOT NULL
  AND delivery.claimed_mono_ms IS NOT NULL
  AND delivery.sealed_action_json IS NOT NULL
  AND json_extract(delivery.sealed_action_json, '$.targetKind') = 'bot_worker'
  AND json_extract(delivery.sealed_action_json, '$.target.botId') = binding.bot_id
  AND json_type(delivery.sealed_action_json, '$.target.projectId') = ${targetProjectType}
  AND json_extract(delivery.sealed_action_json, '$.target.projectId') IS binding.project_id
  AND json_type(delivery.sealed_action_json, '$.members') = 'array'
  AND json_array_length(delivery.sealed_action_json, '$.members') > 0
  AND grant_row.bot_id = binding.bot_id
  AND grant_row.project_id IS binding.project_id
  AND grant_row.revoked_at IS NULL
  AND rule.executor_kind = 'bot_worker'
  AND rule.responsible_bot_id = binding.bot_id
  AND rule.target_project_id IS binding.project_id
  AND rule.grant_id = delivery.grant_id
  AND rule.grant_revision = delivery.grant_revision
  AND rule.status = 'active'
`;

export const readAutomationEventScopeInTx = Effect.fn(
  "SourceAuthorization.readAutomationEventScope",
)(function* (
  caller: ExecutionCallerContext,
): Effect.fn.Return<AutomationEventScope | undefined, SqlError, SqlClient.SqlClient> {
  if (
    caller.kind !== "ephemeral_worker" ||
    caller.conversationId !== `detached:${caller.bindingId}`
  ) {
    return undefined;
  }
  const targetProjectType = caller.projectId === null ? "null" : "text";
  const sql = yield* SqlClient.SqlClient;
  const [scope] = yield* sql<AutomationEventScope>`
    SELECT
      delivery.delivery_id AS deliveryId,
      attempt.attempt_id AS attemptId,
      rule.rule_id AS ruleId,
      json_array_length(delivery.sealed_action_json, '$.members') AS memberCount
    FROM exodus_execution_bindings AS binding
    JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
    JOIN exodus_work_attempts AS attempt
      ON attempt.child_thread_id = binding.thread_id
      AND attempt.binding_id = binding.binding_id
    JOIN exodus_work_items AS work
      ON work.work_item_id = attempt.work_item_id
      AND work.current_attempt_id = attempt.attempt_id
    JOIN exodus_execution_snapshots AS snapshot
      ON snapshot.snapshot_id = attempt.execution_snapshot_id
    JOIN exodus_observation_deliveries AS delivery
      ON delivery.delivery_id = work.origin_delivery_id
    JOIN exodus_automation_grants AS grant_row
      ON grant_row.grant_id = delivery.grant_id
      AND grant_row.revision = delivery.grant_revision
    JOIN exodus_observation_rules AS rule
      ON rule.rule_id = delivery.rule_id
      AND rule.subscription_id = delivery.subscription_id
    JOIN exodus_observation_subscriptions AS subscription
      ON subscription.subscription_id = delivery.subscription_id
    WHERE ${workerBindingAndWorkClause(sql, caller)}
      AND ${frozenSnapshotScopeClause(sql, targetProjectType)}
      AND ${deliveryGrantAndRuleClause(sql, targetProjectType)}
      AND ${subscriptionOwnerScopeClause(sql)}
      AND ${frozenDeliveryMatterActiveClause(sql)}
      AND ${matterWorkRequestConsistentClause(sql)}
    LIMIT 1
  `;
  if (scope === undefined) return undefined;
  if (caller.projectId !== null) {
    const projectAccess = yield* authorizeProjectScopeReadOnlyInTx(caller, caller.projectId);
    if (projectAccess.decision === "deny") return undefined;
  }
  return scope;
});
