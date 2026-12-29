import type { MainSendPayload } from "@exodus/contracts/conversation";
import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { FrozenWorkerDispatchActor } from "../../access/project-grants/projectGrantRequestStore.ts";

const invalid = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;

// Suggestions, display names and progress do not change the instructions for this action.
// The basis is private. Neither the execution snapshot nor the Worker receives the draft.
const actionBasis = Effect.fn("MatterWork.actionBasis")(function* (matterId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ version: number; basis: string }>`
    SELECT version, json_object(
      'goal', json_extract(draft_json,'$.text.goal'),
      'decisions', json_extract(draft_json,'$.text.decisions'),
      'next', json_extract(draft_json,'$.text.next'),
      'sources', json_extract(draft_json,'$.sources')
    ) AS basis
    FROM exodus_matters WHERE matter_id=${matterId} AND status IN ('active','ongoing')
      AND json_array_length(draft_json,'$.documentIds')=0`;
  if (!row) return yield* Effect.fail(invalid);
  return row;
});

export const requestMatterWorkInTx = Effect.fn("MatterWork.request")(function* (
  snapshotId: ExecutionSnapshotId,
  { matterId, expectedVersion }: NonNullable<MainSendPayload["matterWork"]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { version, basis } = yield* actionBasis(matterId);
  if (version !== expectedVersion)
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion,
      actualVersion: version,
    } as const);
  yield* sql`INSERT INTO exodus_matter_work_requests(snapshot_id,matter_id,matter_version,basis_json)
    VALUES (${snapshotId},${matterId},${version},${basis})`;
});

export const checkAssignedWorkInTx = Effect.fn("MatterWork.checkAssigned")(function* (
  workItemId: WorkItemId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [request] = yield* sql<{ matterId: string; basis: string; invalidated: number }>`
    SELECT matter_id AS matterId, basis_json AS basis, invalidated FROM exodus_matter_work_requests
    WHERE work_item_id=${workItemId}`;
  if (
    request &&
    (request.invalidated || (yield* actionBasis(request.matterId)).basis !== request.basis)
  )
    return yield* Effect.fail(invalid);
});

// Missing work means the remote path. Never forward this message's delegation to a peer.
export const claimMatterWorkInTx = Effect.fn("MatterWork.claim")(function* (
  actor: Extract<FrozenWorkerDispatchActor, { kind: "bot" }>,
  work: WorkItem | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const [pin] = yield* sql<{
    snapshotId: string;
    messageId: string;
    bindingId: string;
    generation: number;
    threadId: string;
  }>`
    SELECT snapshot_id AS snapshotId, binding_id AS bindingId, binding_generation AS generation,
      thread_id AS threadId, json_extract(snapshot_json,'$.matterWorkMessageId') AS messageId
    FROM exodus_execution_snapshots WHERE run_id=${actor.runId}
      AND json_extract(snapshot_json,'$.matterWorkMessageId') IS NOT NULL`;
  if (!pin) return;
  const { caller } = actor;
  if (
    !work ||
    caller.kind !== "bot_main" ||
    caller.bindingId !== pin.bindingId ||
    caller.generation !== pin.generation ||
    caller.threadId !== pin.threadId ||
    work.origin.bindingId !== pin.bindingId ||
    work.origin.messageId !== pin.messageId
  )
    return yield* Effect.fail(denied);
  // A live answer can keep the original run. It cannot reuse a one-message request.
  const [claim] = yield* sql`UPDATE exodus_matter_work_requests SET work_item_id=${work.workItemId}
    WHERE snapshot_id=${pin.snapshotId} AND work_item_id IS NULL
      AND EXISTS (SELECT 1 FROM exodus_runs r WHERE r.run_id=${actor.runId}
        AND r.thread_id=${pin.threadId} AND json_extract(r.payload_json,'$.userMessageId')=${pin.messageId})
      AND NOT EXISTS (SELECT 1 FROM exodus_runtime_interactions i WHERE i.run_id=${actor.runId}
        AND i.kind='user_input')
    RETURNING snapshot_id`;
  if (!claim) return yield* Effect.fail(denied);
  yield* checkAssignedWorkInTx(work.workItemId);
});
