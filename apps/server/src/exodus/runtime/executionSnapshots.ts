import type { RunId, ThreadId } from "@t3tools/contracts";
import type { BindingId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ExecutionSnapshot, type ExecutionSnapshotId } from "@t3tools/contracts/exodus";

const SnapshotJson = Schema.fromJsonString(ExecutionSnapshot);
const encodeSnapshot = Schema.encodeEffect(SnapshotJson);
const decodeSnapshot = Schema.decodeUnknownEffect(SnapshotJson);

// Only in-process admission can attach a frozen snapshot to a T3 dispatch.
export class DispatchExecutionSnapshot extends Context.Reference<ExecutionSnapshotId | undefined>(
  "t3/exodus/runtime/DispatchExecutionSnapshot",
  { defaultValue: () => undefined },
) {}

// Let admission's transaction commit the snapshot, receipt and outbox together.
export const freezeExecutionSnapshot = Effect.fn("ExodusExecutionSnapshots.freeze")(function* (
  snapshot: ExecutionSnapshot,
) {
  const sql = yield* SqlClient.SqlClient;
  const json = yield* encodeSnapshot(snapshot);
  const rows = yield* sql`
    INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
    SELECT ${snapshot.snapshotId}, ${json}
    FROM exodus_execution_bindings
    WHERE binding_id = ${snapshot.bindingId}
      AND generation = ${snapshot.bindingGeneration}
      AND conversation_id = ${snapshot.conversationId}
      AND project_id IS ${snapshot.projectId}
      AND thread_id = ${snapshot.t3ThreadId}
      AND status = 'valid'
    RETURNING snapshot_id
  `;
  return rows.length === 1;
});

type SnapshotKey = { readonly snapshotId: ExecutionSnapshotId } | { readonly runId: RunId };

export const readExecutionSnapshot = Effect.fn("ExodusExecutionSnapshots.read")(function* (
  key: SnapshotKey,
) {
  const sql = yield* SqlClient.SqlClient;
  const match =
    "snapshotId" in key ? sql`snapshot_id = ${key.snapshotId}` : sql`run_id = ${key.runId}`;
  const [row] = yield* sql<{ snapshot_json: string }>`
    SELECT snapshot_json FROM exodus_execution_snapshots WHERE ${match}
  `;
  return row === undefined ? undefined : yield* decodeSnapshot(row.snapshot_json);
});

type SnapshotScope =
  | { readonly bindingId: BindingId; readonly bindingGeneration: number }
  | { readonly threadId: ThreadId };

export const listExecutionSnapshots = Effect.fn("ExodusExecutionSnapshots.list")(function* (
  scope: SnapshotScope,
) {
  const sql = yield* SqlClient.SqlClient;
  const match =
    "bindingId" in scope
      ? sql`binding_id = ${scope.bindingId} AND binding_generation = ${scope.bindingGeneration}`
      : sql`thread_id = ${scope.threadId}`;
  const rows = yield* sql<{ snapshot_json: string }>`
    SELECT snapshot_json FROM exodus_execution_snapshots WHERE ${match} ORDER BY snapshot_id
  `;
  return yield* Effect.forEach(rows, (row) => decodeSnapshot(row.snapshot_json));
});

export const associateExecutionRun = Effect.fn("ExodusExecutionSnapshots.associateRun")(
  function* (input: {
    readonly snapshotId: ExecutionSnapshotId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
    UPDATE exodus_execution_snapshots SET run_id = ${input.runId}
    WHERE snapshot_id = ${input.snapshotId} AND thread_id = ${input.threadId}
      AND (run_id IS NULL OR run_id = ${input.runId})
      AND EXISTS (
        SELECT 1 FROM exodus_execution_bindings AS binding
        WHERE binding.binding_id = exodus_execution_snapshots.binding_id
          AND binding.generation = exodus_execution_snapshots.binding_generation
          AND binding.thread_id = exodus_execution_snapshots.thread_id AND binding.status = 'valid'
      )
    RETURNING snapshot_id
  `;
    return rows.length === 1;
  },
);
