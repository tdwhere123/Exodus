import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
export const edgePrefix = "automation/broadcast/";
export const edgeSuffix = "/parent";
export const edgePattern = edgePrefix + "*" + edgeSuffix;
const maxLineage = 32;
export const makeWorkflowAuthority = Effect.fn("WorkflowCausality.makeAuthority")(function* (
  sql: SqlClient.SqlClient,
) {
  const [observationTable] = yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_observation_deliveries'
  `.pipe(Effect.orDie);
  // Broadcast edges live alongside durable run marks. Authored step marks always end in /pause/<n>.
  const ancestry = Effect.fn("WorkflowCausality.ancestry")(function* (runId: string) {
    return yield* sql<{
      runId: string;
      workflow: string;
      parentRunId: string | null;
      idempotencyKey: string;
    }>`
      WITH RECURSIVE lineage(run_id, workflow, parent_run_id, idempotency_key, depth) AS (
        SELECT run_id, workflow, parent_run_id, idempotency_key, 1
        FROM workflow_runs WHERE run_id = ${runId}
        UNION ALL
        SELECT parent.run_id, parent.workflow, parent.parent_run_id, parent.idempotency_key, depth + 1
        FROM lineage JOIN workflow_runs AS parent ON parent.run_id = COALESCE(
          lineage.parent_run_id,
          (SELECT substr(mark.name, ${edgePrefix.length + 1}, length(mark.name) - ${edgePrefix.length + edgeSuffix.length})
           FROM workflow_marks AS mark WHERE mark.run_id = lineage.run_id AND mark.name GLOB ${edgePattern})
        )
        WHERE depth < ${maxLineage}
      )
      SELECT run_id AS runId, workflow, parent_run_id AS parentRunId, idempotency_key AS idempotencyKey
      FROM lineage ORDER BY depth DESC
    `;
  });

  const authorityFor = Effect.fn("WorkflowCausality.authority")(function* (runId: string) {
    const lineage = yield* ancestry(runId);
    const root = lineage[0];
    if (root === undefined || root.parentRunId !== null || lineage.length >= maxLineage) return;
    // A root run carrying an unresolved broadcast parent mark has broken ancestry.
    const [danglingBroadcast] = yield* sql`
      SELECT 1 FROM workflow_marks
      WHERE run_id = ${root.runId} AND name GLOB ${edgePattern}
      LIMIT 1
    `;
    if (danglingBroadcast !== undefined) return;
    const observationKey = lineage.some((row) => row.idempotencyKey.startsWith("observation:"));
    const deliveries =
      observationTable === undefined
        ? []
        : yield* sql<{
            deliveryId: string;
            subscriptionId: string;
            ruleId: string | null;
            ruleVersion: number | null;
            grantId: string | null;
            grantRevision: number | null;
            claimGeneration: string | null;
            rootId: string | null;
            causalDepth: number | null;
            matterId: string | null;
            sealedAudienceJson: string | null;
            workflowPlanDigest: string | null;
          }>`
      SELECT delivery_id AS deliveryId,
        subscription_id AS subscriptionId,
        rule_id AS ruleId,
        rule_version AS ruleVersion,
        grant_id AS grantId,
        grant_revision AS grantRevision,
        claim_generation AS claimGeneration,
        json_extract(sealed_action_json, '$.causalRootId') AS rootId,
        json_extract(sealed_action_json, '$.causalDepth') AS causalDepth,
        json_extract(sealed_action_json, '$.action.matterId') AS matterId,
        json_extract(sealed_action_json, '$.action.audience') AS sealedAudienceJson,
        json_extract(sealed_action_json, '$.action.workflowPlanDigest') AS workflowPlanDigest
      FROM exodus_observation_deliveries
      WHERE channel = 'deterministic_execution' AND execution_ref = ${root.runId}
    `;
    if (deliveries.length === 0 && !observationKey) {
      return { kind: "native", lineage } as const;
    }
    const delivery = deliveries[0];
    if (
      deliveries.length !== 1 ||
      delivery?.claimGeneration == null ||
      delivery.grantId == null ||
      delivery.grantRevision == null ||
      delivery.ruleId == null ||
      delivery.ruleVersion == null ||
      delivery.rootId == null ||
      typeof delivery.causalDepth !== "number" ||
      !Number.isInteger(delivery.causalDepth) ||
      delivery.causalDepth < 0
    ) {
      return;
    }
    const { claimGeneration: _claimed, ...sealed } = delivery;
    return {
      kind: "automation",
      lineage,
      delivery: {
        ...sealed,
        ruleId: delivery.ruleId,
        ruleVersion: delivery.ruleVersion,
        grantId: delivery.grantId,
        grantRevision: delivery.grantRevision,
        rootId: delivery.rootId,
        causalDepth: delivery.causalDepth,
      },
    } as const;
  });
  return authorityFor;
});
