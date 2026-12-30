import { verifyWorkerWorkLocationInTx } from "../../workspace/location/workLocationPolicy.ts";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { WorkAttempt, WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
  readParentWorkerCausality,
  readReservedWorkerCausality,
  readWorkerFanOut,
} from "../../execution/binding/workerCausality.ts";
import { readWorkItemInTx } from "../item/workStore.ts";
import { authorizeWorkflowStepWorkerInTx } from "./workflowStepCausality.ts";

const Root = Schema.Struct({ rootId: Schema.String, depth: Schema.Number });
const encodeCausality = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      rootId: Schema.String,
      depth: Schema.Number,
      roots: Schema.Array(Root),
    }),
  ),
);

const reserveWorkflowStepCausalityInTx = Effect.fn("WorkerCausality.reserveWorkflowStep")(
  function* (work: WorkItem, attempt: WorkAttempt, now: string) {
    const changes: DomainProjectionChange[] = [];
    if (work.origin.initiator.kind !== "workflow_step") return { value: undefined, changes };
    const sql = yield* SqlClient.SqlClient;
    const current = yield* readWorkItemInTx(work.workItemId);
    if (
      current === undefined ||
      current.currentAttemptId !== attempt.attemptId ||
      current.status === "cancelled"
    ) {
      return { value: "Worker attempt is no longer current.", changes };
    }
    const snapshot =
      attempt.executionSnapshotId === null
        ? undefined
        : yield* readExecutionSnapshot({ snapshotId: attempt.executionSnapshotId }).pipe(
            Effect.catchTags({ SchemaError: () => Effect.undefined }),
          );
    if (attempt.executionSnapshotId !== null && snapshot === undefined) {
      return { value: "Worker execution snapshot is unavailable.", changes };
    }
    const authorized = yield* authorizeWorkflowStepWorkerInTx({
      runId: work.origin.initiator.runId,
      stepName: work.origin.initiator.stepName,
      responsibleBotId: current.responsibleBotId,
      projectId: current.projectId,
      audience: current.origin.audience,
      ...(snapshot?.explicitSources === undefined
        ? {}
        : { explicitSources: snapshot.explicitSources }),
      excludeWorkItemId: current.workItemId,
      ...(current.causalRootId == null ? {} : { frozenCausalRootId: current.causalRootId }),
      ...(current.causalDepth === undefined ? {} : { frozenCausalDepth: current.causalDepth }),
      includeSameRunSettled: false,
    }).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catchTags({
        target_invalidated: () =>
          Effect.succeed({
            ok: false as const,
            reason: "The workflow step is no longer active for Worker dispatch.",
          }),
        permission_denied: () =>
          Effect.succeed({
            ok: false as const,
            reason: "Worker dispatch exceeded its workflow causal authority or grant limits.",
          }),
        configuration_unavailable: (error) =>
          Effect.succeed({
            ok: false as const,
            reason: error.message ?? "Usage budget settings could not be confirmed.",
          }),
      }),
    );
    if (!authorized.ok) return { value: authorized.reason, changes };
    const frozenGrant = snapshot?.automationGrant ?? null;
    const liveGrant = authorized.value.automation?.automationGrant ?? null;
    if (
      frozenGrant !== null &&
      (liveGrant === null ||
        frozenGrant.grantId !== liveGrant.grantId ||
        frozenGrant.grantRevision !== liveGrant.grantRevision)
    ) {
      return { value: "Worker execution permission changed before dispatch.", changes };
    }
    const { primary, roots } = authorized.value;
    if (attempt.executionSnapshotId !== null) {
      const causality = yield* encodeCausality({ ...primary, roots });
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET snapshot_json = json_set(snapshot_json, '$.workerCausality', json(${causality}))
        WHERE snapshot_id = ${attempt.executionSnapshotId} AND run_id IS NULL
          AND json_extract(snapshot_json, '$.workerCausality') IS NULL
      `;
    }
    if (current.causalRootId != null) return { value: undefined, changes };
    const next: WorkItem = {
      ...current,
      causalRootId: primary.rootId,
      version: EntityVersion.make(current.version + 1),
      updatedAt: now,
    };
    yield* sql`
      UPDATE exodus_work_items
      SET causal_root_id = ${primary.rootId}, version = ${next.version}, updated_at = ${now}
      WHERE work_item_id = ${work.workItemId}
    `;
    changes.push({ kind: "upsert", entity: { entity: "work_item", value: next } });
    return { value: undefined, changes };
  },
);

export const reserveWorkerCausalityInTx = Effect.fn("WorkerCausality.reserveDispatch")(function* (
  work: WorkItem,
  attempt: WorkAttempt,
  now: string,
) {
  const changes: DomainProjectionChange[] = [];
  if (
    !(yield* verifyWorkerWorkLocationInTx(work, attempt).pipe(
      Effect.as(true),
      Effect.catchTags({
        permission_denied: () => Effect.succeed(false),
        configuration_unavailable: () => Effect.succeed(false),
      }),
    ))
  ) {
    return { value: "The conversation no longer allows autonomous Worker dispatch.", changes };
  }
  if (work.origin.initiator.kind === "workflow_step") {
    return yield* reserveWorkflowStepCausalityInTx(work, attempt, now);
  }
  if (work.origin.initiator.kind !== "bot") return { value: undefined, changes };
  const sql = yield* SqlClient.SqlClient;
  const current = yield* readWorkItemInTx(work.workItemId);
  if (
    current === undefined ||
    current.currentAttemptId !== attempt.attemptId ||
    current.status === "cancelled"
  ) {
    return { value: "Worker attempt is no longer current.", changes };
  }
  const parentRoots =
    attempt.parentRunId === null
      ? [
          {
            rootId: current.causalRootId ?? work.workItemId,
            depth: Math.max(1, current.causalDepth ?? 0),
          },
        ]
      : (yield* readParentWorkerCausality(attempt.parentRunId)).map(({ rootId, depth }) => ({
          rootId,
          depth: depth + 1,
        }));
  if (
    current.causalRootId != null &&
    attempt.attemptOrdinal === 1 &&
    !parentRoots.some(({ rootId }) => rootId === current.causalRootId)
  ) {
    return { value: "Worker dispatch has inconsistent causal lineage.", changes };
  }
  const priorRoots = yield* readReservedWorkerCausality(work.workItemId);
  const reservedIds = new Set(priorRoots.map(({ rootId }) => rootId));
  const depths = new Map(priorRoots.map(({ rootId, depth }) => [rootId, depth]));
  if (current.causalRootId != null) {
    reservedIds.add(current.causalRootId);
    depths.set(
      current.causalRootId,
      Math.max(current.causalDepth ?? 0, depths.get(current.causalRootId) ?? 0),
    );
  }
  for (const { rootId, depth } of parentRoots) {
    depths.set(rootId, Math.max(depth, depths.get(rootId) ?? 0));
  }
  const roots = [...depths]
    .map(([rootId, depth]) => ({ rootId, depth }))
    .sort((left, right) => right.depth - left.depth || left.rootId.localeCompare(right.rootId));
  for (const { rootId, depth } of roots) {
    if (depth > MAX_WORKER_CAUSAL_DEPTH) {
      return { value: "Worker dispatch exceeded its causal depth.", changes };
    }
    const count = yield* readWorkerFanOut(rootId);
    if (count + (reservedIds.has(rootId) ? 0 : 1) > MAX_WORKER_CAUSAL_FAN_OUT) {
      return { value: "Worker dispatch exceeded its causal fan-out.", changes };
    }
  }
  const primary = roots[0]!;
  const causality = yield* encodeCausality({ ...primary, roots });
  // WorkItem depth is immutable once admitted. Freeze the verified depth on the execution
  // snapshot before native dispatch, so follow-up wakes can inherit it from the actual attempt.
  yield* sql`
    UPDATE exodus_execution_snapshots
    SET snapshot_json = json_set(snapshot_json, '$.workerCausality', json(${causality}))
    WHERE snapshot_id = ${attempt.executionSnapshotId} AND run_id IS NULL
      AND json_extract(snapshot_json, '$.workerCausality') IS NULL
  `;
  if (current.causalRootId != null) return { value: undefined, changes };
  const causalRootId = primary.rootId;
  const next: WorkItem = {
    ...current,
    causalRootId,
    version: EntityVersion.make(current.version + 1),
    updatedAt: now,
  };
  yield* sql`
    UPDATE exodus_work_items
    SET causal_root_id = ${causalRootId}, version = ${next.version}, updated_at = ${now}
    WHERE work_item_id = ${work.workItemId}
  `;
  changes.push({ kind: "upsert", entity: { entity: "work_item", value: next } });
  return { value: undefined, changes };
});
