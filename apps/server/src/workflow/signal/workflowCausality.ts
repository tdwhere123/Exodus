import { ProjectId, BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { TriggerRunScope } from "./runScope.ts";
import type { WorkflowDefinition, Woke } from "../definition/workflow.ts";
import type { WorkflowStore, WaitRow } from "../run/WorkflowStore.ts";
import { WorkflowInputError } from "../run/Workflows.ts";

import {
  edgePrefix,
  edgeSuffix,
  edgePattern,
  makeWorkflowAuthority,
} from "../../execution/binding/continuation/workflowAuthority.ts";
import {
  readReviewedRemoteScopeInTx,
  reviewedRemoteScopeIsCurrentInTx,
} from "../../work/remote/reviewedRemoteScope.ts";
import { acceptsMatterWorkInTx } from "../../work/matter/matterWork.ts";

const approvedRemoteWorker = Effect.fn("WorkflowCausality.approvedRemoteWorker")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  projectId: ProjectId | null,
  assignment: TriggerRunScope["agent"],
  delivery: {
    readonly deliveryId: string;
    readonly grantId: string;
    readonly grantRevision: number;
    readonly workflowPlanDigest: string | null;
  },
) {
  const reviewedRemote =
    assignment?.remoteReadTarget === undefined
      ? undefined
      : yield* readReviewedRemoteScopeInTx(runId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
  return (
    reviewedRemote?.kind === "automation_remote_read" &&
    projectId === null &&
    reviewedRemote.deliveryId === delivery.deliveryId &&
    reviewedRemote.grantId === delivery.grantId &&
    reviewedRemote.grantRevision === delivery.grantRevision &&
    reviewedRemote.planDigest === delivery.workflowPlanDigest &&
    assignment?.remoteReadTarget?.environmentId === reviewedRemote.environmentId &&
    assignment.remoteReadTarget.remoteProjectId === reviewedRemote.remoteProjectId &&
    (yield* reviewedRemoteScopeIsCurrentInTx(reviewedRemote).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    ))
  );
});

function matchesReviewedAssignment(input: {
  readonly plan: WorkflowDefinition["plan"];
  readonly assignment: TriggerRunScope["agent"];
  readonly lineageLength: number;
  readonly planDigest: string | null;
  readonly projectId: ProjectId | null;
  readonly botId: string;
  readonly allowedProjectIds: TriggerRunScope["allowedProjectIds"];
}) {
  const { plan, assignment, lineageLength, planDigest, projectId, botId, allowedProjectIds } =
    input;
  return (
    lineageLength === 1 &&
    planDigest !== null &&
    plan !== undefined &&
    canonicalJsonDigest(plan) === planDigest &&
    assignment?.target.kind === "worker" &&
    assignment.target.environment === undefined &&
    assignment.projectId === projectId &&
    (plan.projectId ?? null) === projectId &&
    (projectId === null || (allowedProjectIds?.includes(projectId) ?? false)) &&
    plan.botId === assignment.botId &&
    assignment.botId === botId
  );
}

export const makeWorkflowCausality = Effect.fn("WorkflowCausality.make")(function* (
  sql: SqlClient.SqlClient,
  store: WorkflowStore["Service"],
  definitions?: ReadonlyMap<string, WorkflowDefinition>,
) {
  const readAuthority = yield* makeWorkflowAuthority(sql);
  const authorityFor = Effect.fn("WorkflowCausality.activeAuthority")(function* (runId: string) {
    const authority = yield* readAuthority(runId);
    if (authority?.kind === "automation" && authority.delivery.matterId !== null) {
      const active = yield* acceptsMatterWorkInTx(authority.delivery.matterId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      if (!active) return;
    }
    return authority;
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
      // Only the reviewed plan permits automation-assigned local agent steps.
      // Descendants and arbitrary code never inherit this scope.
      // WorkService independently verifies project, revision, grant and causal limits.
      const row =
        authority.lineage.length === 1 && authority.delivery.workflowPlanDigest !== null
          ? yield* store.run(runId)
          : undefined;
      const plan = row === undefined ? undefined : definitions?.get(row.engine_tag)?.plan;
      const assignment = scope.agent;
      const reviewedAgent = matchesReviewedAssignment({
        plan,
        assignment,
        lineageLength: authority.lineage.length,
        planDigest: authority.delivery.workflowPlanDigest,
        projectId,
        botId: live.botId,
        allowedProjectIds: scope.allowedProjectIds,
      });
      const approvedWorker =
        reviewedAgent &&
        assignment !== undefined &&
        (assignment.remoteReadTarget === undefined ||
          (yield* approvedRemoteWorker(sql, runId, projectId, assignment, authority.delivery)));
      return {
        requiresBot: true,
        responsibleBotId: BotId.make(live.botId),
        ...(approvedWorker ? { agent: assignment } : {}),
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
