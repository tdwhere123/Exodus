import { EntityVersion } from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { WorkAttempt, WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
  readParentWorkerCausality,
  readWorkerFanOut,
} from "../../execution/binding/workerCausality.ts";
import { readWorkItemInTx } from "../item/workStore.ts";

export const reserveWorkerCausalityInTx = Effect.fn("WorkerCausality.reserveDispatch")(function* (
  work: WorkItem,
  attempt: WorkAttempt,
  now: string,
) {
  const changes: DomainProjectionChange[] = [];
  if (work.origin.initiator.kind !== "bot") return { value: undefined, changes };
  // A retry can run independently after its original parent settled.
  if (attempt.parentRunId === null) {
    return { value: undefined, changes };
  }
  const sql = yield* SqlClient.SqlClient;
  const current = yield* readWorkItemInTx(work.workItemId);
  if (
    current === undefined ||
    current.currentAttemptId !== attempt.attemptId ||
    current.status === "cancelled"
  ) {
    return { value: "Worker attempt is no longer current.", changes };
  }
  const parent = yield* readParentWorkerCausality(attempt.parentRunId);
  const causalRootId = current.causalRootId ?? parent.rootId;
  const causalDepth = parent.depth + 1;
  if (current.causalRootId != null && current.causalRootId !== parent.rootId &&
    attempt.attemptOrdinal === 1) {
    return { value: "Worker dispatch has inconsistent causal lineage.", changes };
  }
  if (causalDepth > MAX_WORKER_CAUSAL_DEPTH) {
    return { value: "Worker dispatch exceeded its causal depth.", changes };
  }
  const alreadyReserved = current.causalRootId === causalRootId;
  const count = yield* readWorkerFanOut(causalRootId);
  if (count + (alreadyReserved ? 0 : 1) > MAX_WORKER_CAUSAL_FAN_OUT) {
    return { value: "Worker dispatch exceeded its causal fan-out.", changes };
  }
  // WorkItem depth is immutable once admitted. Freeze the verified depth on the execution
  // snapshot before native dispatch, so follow-up wakes can inherit it from the actual attempt.
  yield* sql`
    UPDATE exodus_execution_snapshots
    SET snapshot_json = json_set(snapshot_json, '$.workerCausality',
      json_object('rootId', ${causalRootId}, 'depth', ${causalDepth}))
    WHERE snapshot_id = ${attempt.executionSnapshotId} AND run_id IS NULL
      AND json_extract(snapshot_json, '$.workerCausality') IS NULL
  `;
  if (alreadyReserved) return { value: undefined, changes };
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
