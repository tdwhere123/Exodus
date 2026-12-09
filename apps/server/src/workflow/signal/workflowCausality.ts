import { ProjectId, BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { TriggerRunScope } from "./runScope.ts";
import type { WorkflowDefinition, Woke } from "../definition/workflow.ts";
import type { WorkflowStore, WaitRow } from "../run/WorkflowStore.ts";
import { WorkflowInputError } from "../run/Workflows.ts";

const edgePrefix = "automation/broadcast/";
const edgeSuffix = "/parent";
const edgePattern = edgePrefix + "*" + edgeSuffix;
const maxLineage = 32;

export const makeWorkflowCausality = Effect.fn("WorkflowCausality.make")(function* (
  sql: SqlClient.SqlClient,
  store: WorkflowStore["Service"],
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
    const observationKey = lineage.some((row) => row.idempotencyKey.startsWith("observation:"));
    const deliveries =
      observationTable === undefined
        ? []
        : yield* sql<{
            deliveryId: string;
            grantId: string | null;
            rootId: string | null;
          }>`
      SELECT delivery_id AS deliveryId, grant_id AS grantId,
        json_extract(sealed_action_json, '$.causalRootId') AS rootId
      FROM exodus_observation_deliveries
      WHERE channel = 'deterministic_execution' AND execution_ref = ${root.runId}
    `;
    if (deliveries.length === 0 && !observationKey) {
      return { kind: "native", lineage } as const;
    }
    const delivery = deliveries[0];
    if (deliveries.length !== 1 || delivery?.grantId == null || delivery.rootId == null) return;
    return { kind: "automation", lineage, delivery } as const;
  });

  const allows = Effect.fn("WorkflowCausality.allows")(function* (
    authority: NonNullable<Effect.Success<ReturnType<typeof authorityFor>>> & {
      kind: "automation";
    },
    definition: WorkflowDefinition | undefined,
  ) {
    if (definition === undefined || definition.agent !== undefined) return false;
    const { delivery, lineage } = authority;
    const [allowed] = yield* sql`
      WITH RECURSIVE roots(execution_ref) AS (
        SELECT CASE WHEN channel = 'deterministic_execution' THEN execution_ref END
        FROM exodus_observation_deliveries
        WHERE claim_generation IS NOT NULL
          AND json_extract(sealed_action_json, '$.causalRootId') = ${delivery.rootId}
      ), edges(child_id, parent_id) AS (
        SELECT run_id, parent_run_id FROM workflow_runs WHERE parent_run_id IS NOT NULL
        UNION ALL
        SELECT run_id, substr(name, ${edgePrefix.length + 1}, length(name) - ${edgePrefix.length + edgeSuffix.length})
        FROM workflow_marks WHERE name GLOB ${edgePattern}
      ), descendants(run_id) AS (
        SELECT execution_ref FROM roots WHERE execution_ref IS NOT NULL
        UNION
        SELECT edges.child_id FROM edges JOIN descendants ON edges.parent_id = descendants.run_id
      )
      SELECT 1 FROM exodus_observation_deliveries AS delivery
      JOIN exodus_automation_grants AS grant ON grant.grant_id = delivery.grant_id
      WHERE delivery.delivery_id = ${delivery.deliveryId}
        AND grant.revoked_at IS NULL AND grant.revision = delivery.grant_revision
        AND json_extract(delivery.sealed_action_json, '$.causalDepth') + ${lineage.length}
          <= json_extract(grant.ceiling_json, '$.maxDepth')
        AND ((SELECT count(*) FROM roots) +
             (SELECT count(*) FROM descendants WHERE run_id NOT IN (
               SELECT execution_ref FROM roots WHERE execution_ref IS NOT NULL
             ))) < json_extract(grant.ceiling_json, '$.maxFanOut')
        AND EXISTS (SELECT 1 FROM json_each(grant.ceiling_json, '$.allowedActions') AS action
          WHERE json_extract(action.value, '$.executorKind') = 'deterministic_workflow'
            AND json_extract(action.value, '$.workflowName') = ${definition.name}
            AND json_extract(action.value, '$.workflowVersion') = ${definition.version}
            AND json_extract(action.value, '$.audience') = json_extract(delivery.sealed_action_json, '$.action.audience'))
    `;
    return allowed !== undefined;
  });

  const checkChildStartInTx = Effect.fn("WorkflowCausality.checkChildStart")(function* (
    parent: string,
    definition: WorkflowDefinition,
  ) {
    const authority = yield* authorityFor(parent);
    if (
      authority === undefined ||
      authority.lineage.some((row) => row.workflow === definition.name) ||
      (authority.kind === "automation" && !(yield* allows(authority, definition)))
    ) {
      return yield* new WorkflowInputError({
        problem: "The workflow child exceeds its causal authority.",
      });
    }
  });

  const claimBroadcast = Effect.fn("WorkflowCausality.claimBroadcast")(function* (
    senderRunId: string,
    wait: WaitRow,
    woke: typeof Woke.Type,
    definitions: ReadonlyMap<string, WorkflowDefinition>,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const authority = yield* authorityFor(senderRunId);
          if (authority === undefined) return false;
          const [target] = yield* sql<{ engineTag: string }>`
        SELECT run.engine_tag AS engineTag FROM workflow_runs AS run
        JOIN workflow_waits AS wait ON wait.run_id = run.run_id
        WHERE run.run_id = ${wait.run_id} AND run.ended_at IS NULL
          AND wait.name = ${wait.name} AND wait.token = ${wait.token} AND wait.signalled_at IS NULL
      `;
          if (target === undefined) return false;
          if (authority.kind === "automation") {
            const recipient = yield* authorityFor(wait.run_id);
            // Only a fresh lineage can inherit the sender. Refuse to relabel an existing branch.
            if (
              recipient?.kind !== "native" ||
              recipient.lineage.length !== 1 ||
              authority.lineage.some((row) => row.runId === wait.run_id) ||
              !(yield* allows(authority, definitions.get(target.engineTag)))
            )
              return false;
            const [child] = yield* sql`
          SELECT 1 FROM workflow_runs WHERE parent_run_id = ${wait.run_id} LIMIT 1
        `;
            if (child !== undefined) return false;
          }
          if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) return false;
          if (authority.kind === "automation") {
            yield* sql`
          INSERT INTO workflow_marks (run_id, name, count)
          VALUES (${wait.run_id}, ${edgePrefix + senderRunId + edgeSuffix}, 1)
        `;
          }
          return true;
        }),
      )
      .pipe(Effect.orElseSucceed(() => false));
  });

  const restrictRunScope = Effect.fn("WorkflowCausality.runScope")(
    function* (runId: string, scope: TriggerRunScope): Effect.fn.Return<TriggerRunScope, unknown> {
      const authority = yield* authorityFor(runId);
      if (authority?.kind === "native") return scope;
      const denied = { requiresBot: true, allowedProjectIds: [] };
      if (authority === undefined) return denied;
      const [live] = yield* sql<{ botId: string; projectId: string | null }>`
      SELECT grant.bot_id AS botId, grant.project_id AS projectId
      FROM exodus_observation_deliveries AS delivery
      JOIN exodus_automation_grants AS grant ON grant.grant_id = delivery.grant_id
      JOIN exodus_bots AS bot ON bot.bot_id = grant.bot_id
      WHERE delivery.delivery_id = ${authority.delivery.deliveryId}
        AND grant.revoked_at IS NULL AND grant.revision = delivery.grant_revision
        AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
    `;
      if (live === undefined) return denied;
      const projectId = live.projectId === null ? null : ProjectId.make(live.projectId);
      return {
        requiresBot: true,
        responsibleBotId: BotId.make(live.botId),
        allowedProjectIds:
          projectId !== null && (scope.allowedProjectIds?.includes(projectId) ?? true)
            ? [projectId]
            : [],
      };
    },
    Effect.orElseSucceed(() => ({ requiresBot: true, allowedProjectIds: [] })),
  );

  return { checkChildStartInTx, claimBroadcast, restrictRunScope };
});
