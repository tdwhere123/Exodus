import { AutomationGrantCeiling } from "@exodus/contracts/automation";
import type {
  ExecutionAutomationGrantRef,
  ExecutionSnapshotId,
  SkillId,
  ToolId,
} from "@exodus/contracts/execution";
import {
  AutomationGrantId,
  NonNegativeInt,
  PositiveInt,
  Revision,
  type BotId,
  type ProjectId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { StartWorkerPayload, WorkItem, WorkOrigin } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
  readContinuationFanOut,
  readReservedWorkerCausality,
  readWorkerFanOut,
} from "../workerCausality.ts";
import { enforceUsageBudgetsInTx } from "../../usage/usageBudget.ts";
import { canonicalJsonDigest } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { edgePattern, edgePrefix, edgeSuffix, makeWorkflowAuthority } from "./workflowAuthority.ts";

const denied = { _tag: "permission_denied" } as const;
const invalidated = { _tag: "target_invalidated" } as const;
const budgetBlocked = (message: string) => ({
  _tag: "configuration_unavailable" as const,
  message,
});

const decodeGrantCeiling = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AutomationGrantCeiling),
);

type CausalRoot = { readonly rootId: string; readonly depth: number };
type WorkflowAuthorityResult = NonNullable<
  Effect.Success<ReturnType<Effect.Success<ReturnType<typeof makeWorkflowAuthority>>>>
>;
type AutomationAuthority = Extract<WorkflowAuthorityResult, { readonly kind: "automation" }>;

function directParentRunIds(
  lineage: ReadonlyArray<{ readonly runId: string; readonly parentRunId: string | null }>,
): ReadonlyArray<string> {
  const parents: string[] = [];
  for (let index = lineage.length - 1; index >= 1; index--) {
    if (lineage[index]!.parentRunId !== lineage[index - 1]!.runId) break;
    parents.push(lineage[index - 1]!.runId);
  }
  return parents;
}

export const assertWorkflowStepActiveInTx = Effect.fn("WorkflowStepCausality.assertStepActive")(
  function* (runId: string, stepName: string) {
    const sql = yield* SqlClient.SqlClient;
    const [step] = yield* sql`
      SELECT 1 FROM workflow_steps AS step
      JOIN workflow_runs AS run ON run.run_id = step.run_id
      WHERE step.run_id = ${runId} AND step.name = ${stepName}
        AND step.status = 'running' AND run.ended_at IS NULL
        AND run.status IN ('running', 'waiting') AND run.held = 0
    `;
    if (step === undefined) return yield* Effect.fail(invalidated);
    const authority = yield* (yield* makeWorkflowAuthority(sql))(runId);
    if (authority === undefined) return yield* Effect.fail(invalidated);
    const parentIds = directParentRunIds(authority.lineage);
    if (parentIds.length > 0) {
      const [blockedParent] = yield* sql`
        SELECT 1 FROM workflow_runs
        WHERE run_id IN ${sql.in(parentIds)}
          AND (status IN ('paused', 'cancelled') OR held <> 0)
        LIMIT 1
      `;
      if (blockedParent !== undefined) return yield* Effect.fail(invalidated);
    }
    return authority;
  },
);

const readDeliveryCausalRootInTx = Effect.fn("WorkflowStepCausality.readDeliveryRoot")(function* (
  deliveryId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [delivery] = yield* sql<{
    readonly rootId: string | null;
    readonly depth: number | null;
  }>`
    SELECT json_extract(sealed_action_json, '$.causalRootId') AS rootId,
           json_extract(sealed_action_json, '$.causalDepth') AS depth
    FROM exodus_observation_deliveries
    WHERE delivery_id = ${deliveryId} AND claim_generation IS NOT NULL
    LIMIT 1
  `;
  return delivery?.rootId != null && typeof delivery.depth === "number"
    ? ({ rootId: delivery.rootId, depth: delivery.depth } satisfies CausalRoot)
    : undefined;
});

const readWorkItemCausalRootsInTx = Effect.fn("WorkflowStepCausality.readWorkItemRoots")(function* (
  workItemId: WorkItemId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [work] = yield* sql<{
    readonly workItemId: WorkItemId;
    readonly initiatorKind: string;
    readonly deliveryId: string | null;
    readonly workflowRunId: string | null;
    readonly causalRootId: string | null;
    readonly causalDepth: number;
  }>`
    SELECT work_item_id AS workItemId, origin_initiator_kind AS initiatorKind,
           origin_delivery_id AS deliveryId, workflow_run_id AS workflowRunId,
           causal_root_id AS causalRootId, causal_depth AS causalDepth
    FROM exodus_work_items WHERE work_item_id = ${workItemId} LIMIT 1
  `;
  if (work === undefined) return [] as ReadonlyArray<CausalRoot>;
  const depths = new Map<string, number>();
  const merge = (rootId: string, depth: number) => {
    depths.set(rootId, Math.max(depth, depths.get(rootId) ?? 0));
  };
  if (work.causalRootId !== null) merge(work.causalRootId, work.causalDepth);
  for (const reserved of yield* readReservedWorkerCausality(workItemId)) {
    merge(reserved.rootId, reserved.depth);
  }
  const snapshotAutomation = yield* sql<CausalRoot>`
    SELECT json_extract(snapshot.snapshot_json, '$.automationGrant.causalRootId') AS rootId,
           MAX(json_extract(snapshot.snapshot_json, '$.automationGrant.causalDepth')) AS depth
    FROM exodus_work_attempts AS attempt
    JOIN exodus_execution_snapshots AS snapshot ON snapshot.snapshot_id = attempt.execution_snapshot_id
    WHERE attempt.work_item_id = ${workItemId}
      AND json_extract(snapshot.snapshot_json, '$.automationGrant.causalRootId') IS NOT NULL
      AND json_type(snapshot.snapshot_json, '$.automationGrant.causalDepth') = 'integer'
    GROUP BY rootId
  `;
  for (const row of snapshotAutomation) merge(row.rootId, row.depth);
  if (work.initiatorKind === "automation" && work.deliveryId !== null) {
    const deliveryRoot = yield* readDeliveryCausalRootInTx(work.deliveryId);
    if (deliveryRoot !== undefined) merge(deliveryRoot.rootId, deliveryRoot.depth);
  }
  if (depths.size === 0) {
    if (work.initiatorKind === "workflow_step" && work.workflowRunId !== null) {
      const authority = yield* (yield* makeWorkflowAuthority(sql))(work.workflowRunId);
      if (authority?.kind === "automation") {
        merge(
          authority.delivery.rootId,
          Math.max(authority.delivery.causalDepth + authority.lineage.length, work.causalDepth),
        );
      } else if (authority?.kind === "native") {
        merge(
          `workflow:${authority.lineage[0]!.runId}`,
          Math.max(authority.lineage.length, work.causalDepth),
        );
      }
    } else {
      merge(work.workItemId, Math.max(1, work.causalDepth));
    }
  }
  return [...depths].map(([rootId, depth]) => ({ rootId, depth })) as ReadonlyArray<CausalRoot>;
});

const readExplicitSourceRootsInTx = Effect.fn("WorkflowStepCausality.readExplicitSourceRoots")(
  function* (explicitSources: ReadonlyArray<SourceRevisionRef> | undefined) {
    if (explicitSources === undefined || explicitSources.length === 0) {
      return [] as ReadonlyArray<CausalRoot>;
    }
    const sql = yield* SqlClient.SqlClient;
    const roots: CausalRoot[] = [];
    for (const ref of explicitSources) {
      const [source] = yield* sql<{
        readonly ownerKind: string;
        readonly ownerId: string;
        readonly nativeKind: string;
        readonly nativeScopeId: string;
      }>`
        SELECT owner_kind AS ownerKind, owner_id AS ownerId,
               native_kind AS nativeKind, native_scope_id AS nativeScopeId
        FROM exodus_source_refs
        WHERE source_id = ${ref.sourceId} AND revision = ${ref.revision} AND deleted_at IS NULL
        LIMIT 1
      `;
      if (source === undefined) continue;
      if (source.ownerKind === "restricted_work") {
        roots.push(...(yield* readWorkItemCausalRootsInTx(source.ownerId as WorkItemId)));
        continue;
      }
      if (source.nativeKind === "automation_report") {
        const [report] = yield* sql<{
          readonly workItemId: WorkItemId | null;
          readonly deliveryId: string;
        }>`
          SELECT work_item_id AS workItemId, delivery_id AS deliveryId
          FROM exodus_automation_reports WHERE source_id = ${ref.sourceId} LIMIT 1
        `;
        if (report?.workItemId != null) {
          roots.push(...(yield* readWorkItemCausalRootsInTx(report.workItemId)));
        }
        if (report !== undefined) {
          const deliveryRoot = yield* readDeliveryCausalRootInTx(report.deliveryId);
          if (deliveryRoot !== undefined) roots.push(deliveryRoot);
        }
        continue;
      }
      if (source.nativeKind === "thread_message") {
        const [attempt] = yield* sql<{ readonly workItemId: WorkItemId }>`
          SELECT work_item_id AS workItemId FROM exodus_work_attempts
          WHERE child_thread_id = ${source.nativeScopeId} LIMIT 1
        `;
        if (attempt !== undefined) {
          roots.push(...(yield* readWorkItemCausalRootsInTx(attempt.workItemId)));
        }
      }
    }
    return roots as ReadonlyArray<CausalRoot>;
  },
);

const readLineagePredecessorWorkItemsInTx = Effect.fn(
  "WorkflowStepCausality.readLineagePredecessors",
)(function* (input: {
  readonly lineageRunIds: ReadonlyArray<string>;
  readonly currentRunId: string;
  readonly excludeWorkItemId?: WorkItemId | undefined;
}) {
  const sql = yield* SqlClient.SqlClient;
  const exclude =
    input.excludeWorkItemId === undefined
      ? sql``
      : sql`AND work.work_item_id <> ${input.excludeWorkItemId}`;
  const rows = yield* sql<{
    readonly workItemId: WorkItemId;
    readonly stepRunId: string;
    readonly stepStatus: string | null;
    readonly stepEndedAt: string | null;
    readonly workStatus: string;
    readonly hasCommittedAttempt: 0 | 1;
  }>`
    SELECT work.work_item_id AS workItemId, work.workflow_run_id AS stepRunId,
           step.status AS stepStatus, step.ended_at AS stepEndedAt, work.status AS workStatus,
           EXISTS (
             SELECT 1 FROM exodus_work_attempts AS a
             WHERE a.work_item_id = work.work_item_id AND a.phase = 'result_committed'
           ) AS hasCommittedAttempt
    FROM exodus_work_items AS work
    LEFT JOIN workflow_steps AS step
      ON step.run_id = work.workflow_run_id AND step.name = work.workflow_step_name
    WHERE work.origin_initiator_kind = 'workflow_step'
      AND work.workflow_run_id IN ${sql.in(input.lineageRunIds)}
      ${exclude}
    UNION
    SELECT work.work_item_id AS workItemId, step.run_id AS stepRunId,
           step.status AS stepStatus, step.ended_at AS stepEndedAt, work.status AS workStatus,
           EXISTS (
             SELECT 1 FROM exodus_work_attempts AS a
             WHERE a.work_item_id = work.work_item_id AND a.phase = 'result_committed'
           ) AS hasCommittedAttempt
    FROM workflow_steps AS step
    JOIN exodus_work_attempts AS attempt ON attempt.child_thread_id = step.thread_id
    JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
    WHERE step.run_id IN ${sql.in(input.lineageRunIds)}
      AND step.thread_id IS NOT NULL
      ${exclude}
  `;
  const predecessorIds = new Set<WorkItemId>();
  for (const row of rows) {
    if (row.stepRunId !== input.currentRunId) {
      predecessorIds.add(row.workItemId);
      continue;
    }
    if (
      row.stepStatus !== "running" ||
      row.stepEndedAt !== null ||
      row.hasCommittedAttempt === 1 ||
      row.workStatus === "completed" ||
      row.workStatus === "cancelled" ||
      row.workStatus === "rejected"
    ) {
      predecessorIds.add(row.workItemId);
    }
  }
  return [...predecessorIds];
});

const deriveWorkflowStepRootsInTx = Effect.fn("WorkflowStepCausality.deriveRoots")(
  function* (input: {
    readonly authority: WorkflowAuthorityResult;
    readonly runId: string;
    readonly frozenRoots?: ReadonlyArray<CausalRoot> | undefined;
    readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
    readonly excludeWorkItemId?: WorkItemId | undefined;
    readonly frozenCausalRootId?: string | undefined;
    readonly frozenCausalDepth?: number | undefined;
  }) {
    const { authority } = input;
    const baseRoot: CausalRoot =
      authority.kind === "automation"
        ? {
            rootId: authority.delivery.rootId,
            depth: authority.delivery.causalDepth + authority.lineage.length,
          }
        : { rootId: `workflow:${authority.lineage[0]!.runId}`, depth: authority.lineage.length };
    const depths = new Map<string, number>([[baseRoot.rootId, baseRoot.depth]]);
    const mergeIncremented = (root: CausalRoot) => {
      depths.set(root.rootId, Math.max(root.depth + 1, depths.get(root.rootId) ?? 0));
    };
    // A sibling settling after admission does not become a predecessor of queued work.
    if (input.frozenRoots !== undefined) {
      if (!input.frozenRoots.some((root) => root.rootId === baseRoot.rootId)) {
        return yield* Effect.fail(denied);
      }
      for (const root of input.frozenRoots) {
        depths.set(root.rootId, Math.max(root.depth, depths.get(root.rootId) ?? 0));
      }
    } else {
      const predecessorIds = yield* readLineagePredecessorWorkItemsInTx({
        lineageRunIds: authority.lineage.map((row) => row.runId),
        currentRunId: input.runId,
        excludeWorkItemId: input.excludeWorkItemId,
      });
      for (const workItemId of predecessorIds) {
        for (const root of yield* readWorkItemCausalRootsInTx(workItemId)) mergeIncremented(root);
      }
      const sql = yield* SqlClient.SqlClient;
      const priorTurns = yield* sql<CausalRoot>`
      SELECT json_extract(root.value, '$.rootId') AS rootId,
             MAX(json_extract(root.value, '$.depth')) AS depth
      FROM exodus_execution_snapshots s
      JOIN json_each(s.snapshot_json, '$.workerCausality.roots') root
      WHERE json_type(s.snapshot_json, '$.workflowContinuation') = 'object'
        AND json_extract(s.snapshot_json, '$.origin.runId') IN ${sql.in(authority.lineage.map((row) => row.runId))}
        AND s.run_id IS NOT NULL
      GROUP BY rootId
    `;
      for (const root of priorTurns) mergeIncremented(root);
    }
    for (const root of yield* readExplicitSourceRootsInTx(input.explicitSources)) {
      mergeIncremented(root);
    }
    if (input.frozenCausalRootId !== undefined && !depths.has(input.frozenCausalRootId)) {
      return yield* Effect.fail(denied);
    }
    if (input.frozenCausalRootId !== undefined && input.frozenCausalDepth !== undefined) {
      depths.set(
        input.frozenCausalRootId,
        Math.max(input.frozenCausalDepth, depths.get(input.frozenCausalRootId) ?? 0),
      );
    }
    const roots = [...depths]
      .map(([rootId, depth]) => ({ rootId, depth }))
      .sort(
        (left, right) =>
          right.depth - left.depth ||
          (left.rootId === baseRoot.rootId ? -1 : right.rootId === baseRoot.rootId ? 1 : 0) ||
          left.rootId.localeCompare(right.rootId),
      );
    return { primary: roots[0]!, roots } as const;
  },
);

const readAutomationCausalFanOutInTx = Effect.fn("WorkflowStepCausality.readAutomationFanOut")(
  function* (rootId: string, excludeWorkItemId?: WorkItemId) {
    const sql = yield* SqlClient.SqlClient;
    const [count] = yield* sql<{ readonly total: number }>`
      WITH RECURSIVE roots(delivery_id, execution_ref) AS (
        SELECT delivery_id,
               CASE WHEN channel = 'deterministic_execution' THEN execution_ref END
        FROM exodus_observation_deliveries
        WHERE claim_generation IS NOT NULL
          AND json_extract(sealed_action_json, '$.causalRootId') = ${rootId}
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
      SELECT (
        (SELECT count(*) FROM roots) +
        (SELECT count(*) FROM descendants WHERE run_id NOT IN (
          SELECT execution_ref FROM roots WHERE execution_ref IS NOT NULL
        )) +
        (SELECT count(*) FROM exodus_work_items AS work
         WHERE (${excludeWorkItemId === undefined ? sql`1 = 1` : sql`work.work_item_id <> ${excludeWorkItemId}`})
           AND NOT (
             work.origin_initiator_kind = 'automation'
             AND work.origin_delivery_id IN (SELECT delivery_id FROM roots)
           )
           AND (
             work.causal_root_id = ${rootId}
             OR EXISTS (
               SELECT 1 FROM exodus_work_attempts AS attempt
               JOIN exodus_execution_snapshots AS snapshot
                 ON snapshot.snapshot_id = attempt.execution_snapshot_id
               WHERE attempt.work_item_id = work.work_item_id
                 AND (
                   json_extract(snapshot.snapshot_json, '$.automationGrant.causalRootId') = ${rootId}
                   OR EXISTS (
                     SELECT 1 FROM json_each(snapshot.snapshot_json, '$.workerCausality.roots') AS root
                     WHERE json_extract(root.value, '$.rootId') = ${rootId}
                   )
                 )
             )
           ))
      ) AS total
    `;
    return count?.total ?? 0;
  },
);

const readAutomationGrantConcurrencyInTx = Effect.fn(
  "WorkflowStepCausality.readAutomationConcurrency",
)(function* (
  grantId: string,
  currentDeliveryId: string,
  excludeWorkItemId?: WorkItemId,
  dispatchSnapshotId?: ExecutionSnapshotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [count] = yield* sql<{ readonly total: number }>`
    WITH RECURSIVE grant_deliveries(delivery_id, execution_ref, status) AS (
      SELECT delivery_id,
             CASE WHEN channel = 'deterministic_execution' THEN execution_ref END,
             status
      FROM exodus_observation_deliveries
      WHERE grant_id = ${grantId} AND claim_generation IS NOT NULL
    ), edges(child_id, parent_id) AS (
      SELECT run_id, parent_run_id FROM workflow_runs WHERE parent_run_id IS NOT NULL
      UNION ALL
      SELECT run_id, substr(name, ${edgePrefix.length + 1}, length(name) - ${edgePrefix.length + edgeSuffix.length})
      FROM workflow_marks WHERE name GLOB ${edgePattern}
    ), grant_runs(run_id) AS (
      SELECT execution_ref FROM grant_deliveries WHERE execution_ref IS NOT NULL
      UNION
      SELECT edges.child_id FROM edges JOIN grant_runs ON edges.parent_id = grant_runs.run_id
    )
    SELECT (
      (SELECT count(*) FROM exodus_work_items AS work
       WHERE (${excludeWorkItemId === undefined ? sql`1 = 1` : sql`work.work_item_id <> ${excludeWorkItemId}`})
         AND (
           work.status IN ('open', 'running')
           OR (work.status = 'waiting' AND work.waiting_reason <> 'failed')
         )
         AND (
           (work.origin_initiator_kind = 'automation'
             AND work.origin_delivery_id IN (SELECT delivery_id FROM grant_deliveries))
           OR (work.origin_initiator_kind = 'workflow_step'
             AND work.workflow_run_id IN (SELECT run_id FROM grant_runs))
           OR EXISTS (
             SELECT 1 FROM exodus_work_attempts AS attempt
             JOIN exodus_execution_snapshots AS snapshot
               ON snapshot.snapshot_id = attempt.execution_snapshot_id
             WHERE attempt.work_item_id = work.work_item_id
               AND json_extract(snapshot.snapshot_json, '$.automationGrant.grantId') = ${grantId}
           )
         )) +
      (SELECT count(*) FROM exodus_execution_snapshots s
       JOIN workflow_steps step ON step.run_id = json_extract(s.snapshot_json, '$.origin.runId')
         AND step.name = json_extract(s.snapshot_json, '$.origin.stepName')
       LEFT JOIN exodus_runs run ON run.run_id = s.run_id
       WHERE s.snapshot_id IS NOT ${dispatchSnapshotId ?? null}
         AND json_type(s.snapshot_json, '$.workflowContinuation') = 'object'
         AND json_extract(s.snapshot_json, '$.automationGrant.grantId') = ${grantId}
         AND ((s.run_id IS NULL AND step.status = 'running')
              OR run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting'))) +
      (SELECT count(*) FROM grant_deliveries AS del
       WHERE del.status = 'unknown'
         AND del.delivery_id <> ${currentDeliveryId}
         AND NOT EXISTS (
           SELECT 1 FROM exodus_work_items AS work
           WHERE work.origin_initiator_kind = 'automation'
             AND work.origin_delivery_id = del.delivery_id
             AND (
               work.status IN ('open', 'running')
               OR (work.status = 'waiting' AND work.waiting_reason <> 'failed')
             )
         ))
    ) AS total
  `;
  return count?.total ?? 0;
});

function audienceAllowedByAutomationGrant(
  audience: WorkOrigin["audience"],
  grantBotId: string,
  sealedAudienceJson: string | null,
  allowedAudiences: ReadonlyArray<unknown>,
): boolean {
  if (audience.kind === "user_private" || audience.kind === "restricted_work") return false;
  if (audience.kind === "bot_private" && audience.botId === grantBotId) return true;
  if (sealedAudienceJson === null) return false;
  let sealedAudience: unknown;
  try {
    sealedAudience = JSON.parse(sealedAudienceJson);
  } catch {
    return false;
  }
  const targetDigest = canonicalJsonDigest(audience);
  return (
    canonicalJsonDigest(sealedAudience) === targetDigest &&
    allowedAudiences.some((allowed) => canonicalJsonDigest(allowed) === targetDigest)
  );
}

const loadLiveAutomationGrantInTx = Effect.fn("WorkflowStepCausality.loadLiveAutomationGrant")(
  function* (
    delivery: AutomationAuthority["delivery"],
    responsibleBotId: BotId,
    projectId: ProjectId | null,
    audience: WorkOrigin["audience"],
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [grant] = yield* sql<{
      readonly grantId: string;
      readonly botId: string;
      readonly projectId: string | null;
      readonly ceilingJson: string;
      readonly revision: number;
      readonly revokedAt: string | null;
    }>`
      SELECT grant_id AS grantId, bot_id AS botId, project_id AS projectId,
             ceiling_json AS ceilingJson, revision, revoked_at AS revokedAt
      FROM exodus_automation_grants WHERE grant_id = ${delivery.grantId} LIMIT 1
    `;
    if (
      grant === undefined ||
      grant.revokedAt !== null ||
      grant.revision !== delivery.grantRevision ||
      grant.botId !== responsibleBotId ||
      grant.projectId !== projectId
    ) {
      return yield* Effect.fail(denied);
    }
    const ceiling = yield* decodeGrantCeiling(grant.ceilingJson).pipe(
      Effect.mapError(() => denied),
    );
    const { runtimeCeiling } = ceiling;
    if (
      runtimeCeiling.maxExecutionMs !== undefined ||
      runtimeCeiling.maxMemoryBytes !== undefined ||
      runtimeCeiling.allowNetwork === false ||
      !audienceAllowedByAutomationGrant(
        audience,
        grant.botId,
        delivery.sealedAudienceJson,
        ceiling.allowedAudiences,
      )
    ) {
      return yield* Effect.fail(denied);
    }
    const [liveRule] = yield* sql<{ readonly ruleStatus: string; readonly subStatus: string }>`
      SELECT rule.status AS ruleStatus, sub.status AS subStatus
      FROM exodus_observation_rules AS rule
      JOIN exodus_observation_subscriptions AS sub ON sub.subscription_id = rule.subscription_id
      WHERE rule.rule_id = ${delivery.ruleId} AND rule.subscription_id = ${delivery.subscriptionId}
        AND rule.grant_id = ${delivery.grantId}
        AND rule.grant_revision = ${delivery.grantRevision}
        AND rule.responsible_bot_id = ${responsibleBotId} AND rule.target_project_id IS ${projectId}
      LIMIT 1
    `;
    if (liveRule?.ruleStatus !== "active" || liveRule.subStatus !== "active") {
      return yield* Effect.fail(denied);
    }
    return ceiling;
  },
);

const authorizeAutomationWorkflowStepInTx = Effect.fn(
  "WorkflowStepCausality.authorizeAutomationStep",
)(function* (input: {
  readonly authority: AutomationAuthority;
  readonly dispatchSnapshotId?: ExecutionSnapshotId | undefined;
  readonly runId: string;
  readonly responsibleBotId: BotId;
  readonly projectId: ProjectId | null;
  readonly audience: WorkOrigin["audience"];
  readonly excludeWorkItemId?: WorkItemId | undefined;
  readonly primary: CausalRoot;
  readonly roots: ReadonlyArray<CausalRoot>;
}) {
  const { delivery } = input.authority;
  const ceiling = yield* loadLiveAutomationGrantInTx(
    delivery,
    input.responsibleBotId,
    input.projectId,
    input.audience,
  );
  for (const { rootId, depth } of input.roots) {
    if (depth > ceiling.maxDepth) return yield* Effect.fail(denied);
    if (rootId !== delivery.rootId && depth > MAX_WORKER_CAUSAL_DEPTH) {
      return yield* Effect.fail(denied);
    }
  }
  const automationFanOut = yield* readAutomationCausalFanOutInTx(
    delivery.rootId,
    input.excludeWorkItemId,
  );
  const continued = yield* readContinuationFanOut(delivery.rootId, input.dispatchSnapshotId);
  if (automationFanOut + continued + 1 > ceiling.maxFanOut) return yield* Effect.fail(denied);
  for (const { rootId } of input.roots) {
    if (rootId === delivery.rootId) continue;
    const count = yield* readWorkerFanOut(
      rootId,
      input.excludeWorkItemId,
      input.dispatchSnapshotId,
    );
    if (count + 1 > MAX_WORKER_CAUSAL_FAN_OUT) return yield* Effect.fail(denied);
  }
  const inFlight = yield* readAutomationGrantConcurrencyInTx(
    delivery.grantId,
    delivery.deliveryId,
    input.excludeWorkItemId,
    input.dispatchSnapshotId,
  );
  if (inFlight + 1 > ceiling.maxConcurrency) return yield* Effect.fail(denied);
  const block = yield* enforceUsageBudgetsInTx({
    botId: input.responsibleBotId,
    maxCostUnitsPerWindow: ceiling.maxCostUnitsPerWindow,
    quotaWindowMs: ceiling.quotaWindowMs,
  });
  if (block !== undefined) return yield* Effect.fail(budgetBlocked(block.reason));
  const automationRootDepth =
    input.roots.find((entry) => entry.rootId === delivery.rootId)?.depth ?? input.primary.depth;
  const automationGrant: ExecutionAutomationGrantRef = {
    grantId: AutomationGrantId.make(delivery.grantId),
    grantRevision: Revision.make(delivery.grantRevision),
    actionVersion: PositiveInt.make(delivery.ruleVersion),
    causalRootId: delivery.rootId,
    causalParentId: input.runId,
    causalDepth: NonNegativeInt.make(automationRootDepth),
    runtimeCeiling: ceiling.runtimeCeiling,
  };
  return {
    primary: input.primary,
    roots: input.roots,
    automationToolIds: delivery.workflowPlanDigest === null ? undefined : ceiling.allowedToolIds,
    automation: {
      automationGrant,
      runtimeCeiling: ceiling.runtimeCeiling,
    },
  } as const;
});

export const authorizeWorkflowStepWorkerInTx = Effect.fn("WorkflowStepCausality.authorizeWorker")(
  function* (input: {
    readonly dispatchSnapshotId?: ExecutionSnapshotId | undefined;
    readonly frozenRoots?: ReadonlyArray<CausalRoot> | undefined;
    readonly runId: string;
    readonly stepName: string;
    readonly responsibleBotId: BotId;
    readonly projectId: ProjectId | null;
    readonly audience: WorkOrigin["audience"];
    readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
    readonly excludeWorkItemId?: WorkItemId | undefined;
    readonly frozenCausalRootId?: string | undefined;
    readonly frozenCausalDepth?: number | undefined;
  }) {
    const authority = yield* assertWorkflowStepActiveInTx(input.runId, input.stepName);
    const { primary, roots } = yield* deriveWorkflowStepRootsInTx({
      authority,
      frozenRoots: input.frozenRoots,
      runId: input.runId,
      explicitSources: input.explicitSources,
      excludeWorkItemId: input.excludeWorkItemId,
      frozenCausalRootId: input.frozenCausalRootId,
      frozenCausalDepth: input.frozenCausalDepth,
    });
    if (authority.kind === "automation") {
      return yield* authorizeAutomationWorkflowStepInTx({
        authority,
        dispatchSnapshotId: input.dispatchSnapshotId,
        runId: input.runId,
        responsibleBotId: input.responsibleBotId,
        projectId: input.projectId,
        audience: input.audience,
        excludeWorkItemId: input.excludeWorkItemId,
        primary,
        roots,
      });
    }
    for (const { depth } of roots) {
      if (depth > MAX_WORKER_CAUSAL_DEPTH) return yield* Effect.fail(denied);
    }
    for (const { rootId } of roots) {
      const count = yield* readWorkerFanOut(
        rootId,
        input.excludeWorkItemId,
        input.dispatchSnapshotId,
      );
      if (count + 1 > MAX_WORKER_CAUSAL_FAN_OUT) return yield* Effect.fail(denied);
    }
    const block = yield* enforceUsageBudgetsInTx({
      botId: input.responsibleBotId,
      maxCostUnitsPerWindow: null,
      quotaWindowMs: 0,
    });
    if (block !== undefined) return yield* Effect.fail(budgetBlocked(block.reason));
    return { primary, roots, automation: undefined, automationToolIds: undefined } as const;
  },
);

export const resolveWorkflowStepAdmissionInTx = Effect.fn("WorkflowStepCausality.resolveAdmission")(
  function* (input: {
    readonly payload: StartWorkerPayload;
    readonly runId: string;
    readonly stepName: string;
    readonly resolvedAudience: WorkOrigin["audience"];
    readonly resumeWorkItem: WorkItem | undefined;
    readonly retry: WorkItem | undefined;
  }) {
    const { payload, runId, stepName, resolvedAudience } = input;
    const resumeWorkItem = input.resumeWorkItem ?? input.retry;
    if (payload.causalRootId !== undefined || payload.causalDepth !== undefined) {
      return yield* Effect.fail(denied);
    }
    if (resumeWorkItem === undefined) {
      const sql = yield* SqlClient.SqlClient;
      const [existing] = yield* sql`
        SELECT 1 FROM exodus_work_items
        WHERE workflow_run_id = ${runId} AND workflow_step_name = ${stepName}
        LIMIT 1
      `;
      if (existing !== undefined) return yield* Effect.fail(invalidated);
    }
    const authorized = yield* authorizeWorkflowStepWorkerInTx({
      runId,
      stepName,
      responsibleBotId: payload.responsibleBotId,
      projectId: payload.projectId,
      audience: resolvedAudience,
      ...(payload.explicitSources === undefined
        ? {}
        : { explicitSources: payload.explicitSources }),
      ...(resumeWorkItem === undefined
        ? {}
        : {
            excludeWorkItemId: resumeWorkItem.workItemId,
            frozenRoots: yield* readReservedWorkerCausality(resumeWorkItem.workItemId),
            ...(resumeWorkItem.causalRootId == null
              ? {}
              : { frozenCausalRootId: resumeWorkItem.causalRootId }),
            ...(resumeWorkItem.causalDepth === undefined
              ? {}
              : { frozenCausalDepth: resumeWorkItem.causalDepth }),
          }),
    });
    return {
      automation: authorized.automation,
      automationToolIds: authorized.automationToolIds,
      workerCausality: { ...authorized.primary, roots: authorized.roots },
      workItemCausality: {
        causalRootId: authorized.primary.rootId,
        causalDepth: NonNegativeInt.make(authorized.primary.depth),
      },
    } as const;
  },
);

/** A reviewed workflow Worker may exercise only the live grant intersected with its normal ceiling. */
export function intersectWorkflowAutomationCapabilities(
  capabilities: {
    readonly allowedToolIds: ReadonlyArray<ToolId>;
    readonly allowedSkillIds: ReadonlyArray<SkillId>;
  },
  toolIds: ReadonlyArray<ToolId> | undefined,
) {
  return toolIds === undefined
    ? capabilities
    : {
        allowedToolIds: capabilities.allowedToolIds.filter((id) => toolIds.includes(id)),
        allowedSkillIds: [],
      };
}
