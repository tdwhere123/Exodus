import type { BotId, RunId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpTask } from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type Sql = SqlClient.SqlClient;
export type WorkerMcpAdmission = {
  readonly mode: "delegated" | "automation";
  readonly task: ExternalMcpTask;
};

// Only the host associates a Run with a frozen attempt. The transport supplies no task or origin.
const workerGrants = (sql: Sql, runId: RunId) => sql`
  JOIN exodus_execution_snapshots frozen ON frozen.run_id=${runId}
    AND s.server_id=json_extract(frozen.snapshot_json,'$.externalMcp.serverId')
    AND s.version=json_extract(frozen.snapshot_json,'$.externalMcp.version')
    AND g.tool_name=json_extract(frozen.snapshot_json,'$.externalMcp.tool')
  JOIN exodus_work_attempts attempt ON attempt.execution_snapshot_id=frozen.snapshot_id
    AND attempt.binding_id=frozen.binding_id AND attempt.terminal_outcome IS NULL
  JOIN exodus_work_items work ON work.current_attempt_id=attempt.attempt_id
    AND work.responsible_bot_id=g.bot_id AND work.status IN ('open','running')
    AND ((work.origin_initiator_kind='bot' AND work.origin_initiator_bot_id=g.bot_id AND g.delegated_workers=1
      AND EXISTS (
        SELECT 1 FROM exodus_execution_bindings parent
        WHERE parent.binding_id=work.origin_binding_id AND parent.status='valid'
          AND parent.bot_id=g.bot_id AND (parent.project_id IS NULL OR EXISTS (
            SELECT 1 FROM exodus_bot_project_grants pg
            WHERE pg.bot_id=g.bot_id AND pg.project_id=parent.project_id AND pg.status='active'
          ))
      ))
      OR (work.origin_initiator_kind='automation' AND g.automation=1 AND EXISTS (
        SELECT 1 FROM exodus_observation_deliveries d
        JOIN exodus_observation_rules r ON r.rule_id=d.rule_id
        JOIN exodus_observation_subscriptions sub ON sub.subscription_id=r.subscription_id
        JOIN exodus_automation_grants a ON a.grant_id=r.grant_id AND a.revision=r.grant_revision
        WHERE d.delivery_id=work.origin_delivery_id AND d.status='admitted'
          AND sub.status='active' AND r.status='active' AND a.revoked_at IS NULL AND a.bot_id=g.bot_id
          AND a.grant_id=json_extract(frozen.snapshot_json,'$.automationGrant.grantId')
          AND a.revision=json_extract(frozen.snapshot_json,'$.automationGrant.grantRevision')
          AND r.version=json_extract(frozen.snapshot_json,'$.automationGrant.actionVersion')
      )))
`;

/** Used by admission, discovery and dispatch; no credentials leave the Host. */
export const activeGrants = (sql: Sql, botId: BotId, now: string, workerRunId?: RunId) => sql`
  FROM exodus_external_mcp_grants g
  JOIN exodus_external_mcp_servers s ON s.server_id=g.server_id
  JOIN exodus_bots b ON b.bot_id=g.bot_id
  ${workerRunId === undefined ? sql`` : workerGrants(sql, workerRunId)}
  WHERE g.bot_id=${botId} AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
    AND s.state='available' AND s.valid_until>${now}
`;
export const hasExternalMcpGrant = Effect.fn("ExternalMcp.hasGrant")(
  function* (sql: Sql, botId: BotId, worker?: WorkerMcpAdmission) {
    const boundary =
      worker === undefined
        ? sql``
        : sql`
      AND s.server_id=${worker.task.serverId} AND s.version=${worker.task.version}
      AND g.tool_name=${worker.task.tool}
      AND ${worker.mode === "delegated" ? sql`g.delegated_workers` : sql`g.automation`}=1`;
    const [grant] =
      yield* sql`SELECT 1 ${activeGrants(sql, botId, DateTime.formatIso(yield* DateTime.now))} ${boundary} LIMIT 1`;
    return grant !== undefined;
  },
  Effect.orElseSucceed(() => false),
);
