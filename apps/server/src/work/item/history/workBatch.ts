import type {
  ProjectWorkBatchRequest,
  WorkBatchRequest,
  WorkBatchResponse,
} from "@exodus/contracts/work";
import type { ThreadId, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { readWorkDetailForVisibleItemInTx } from "./workDetail.ts";
import { readHumanWorkRowsByIdsInTx } from "../workReads.ts";
import { humanVisibleWorkPredicate } from "./workHotProjection.ts";
import { readWorkHistoryBoundaryInTx } from "./workHistoryRevision.ts";

/** Worktree metadata is tied to exact local, present-project thread records.
 *  An omitted thread is unknown, not affirmative evidence of a non-Worker.
 */
const readProjectWorktreeRowsInTx = Effect.fn("WorkHistory.projectWorktreeRows")(function* (
  sql: SqlClient.SqlClient,
  input: ProjectWorkBatchRequest,
  head: number,
) {
  const rows = yield* sql<{
    readonly threadId: ThreadId;
    readonly workItemId: WorkItemId | null;
    readonly nonWorker: number;
  }>`
    SELECT t.thread_id AS threadId,
      CASE WHEN a.attempt_id=w.current_attempt_id AND b.kind='ephemeral_worker'
        AND b.thread_id=t.thread_id AND b.bot_id=w.responsible_bot_id
        AND b.environment_id='local' AND a.target_environment_id='local'
        AND w.target_environment_id='local' AND w.remote_project_id IS NULL AND a.remote_project_id IS NULL
        AND (w.project_id=t.project_id OR b.project_id=t.project_id)
        AND ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)} THEN w.work_item_id END AS workItemId,
      CASE WHEN a.attempt_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM exodus_execution_bindings x WHERE x.thread_id=t.thread_id
          AND (x.kind='ephemeral_worker' OR x.environment_id<>'local'))
        AND NOT EXISTS(SELECT 1 FROM exodus_runs r WHERE r.thread_id=t.thread_id
          AND r.status IN ('queued','preparing','starting','running','waiting'))
        THEN 1 ELSE 0 END AS nonWorker
      FROM exodus_threads t JOIN exodus_projects p ON p.project_id=t.project_id
      LEFT JOIN exodus_work_attempts a ON a.child_thread_id=t.thread_id
      LEFT JOIN exodus_work_items w ON w.work_item_id=a.work_item_id
      LEFT JOIN exodus_execution_bindings b ON b.binding_id=a.binding_id
      WHERE t.thread_id IN ${sql.in(input.childThreadIds)} AND t.project_id=${input.projectId}
        AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.project_id NOT LIKE 'exodus-isolated-worker:%'
        AND json_type(t.payload_json,'$.worktreePath')='text'
        AND length(trim(json_extract(t.payload_json,'$.worktreePath')))>0`;
  const byThread = new Map(rows.map((row) => [row.threadId, row] as const));
  const ordered = input.childThreadIds.flatMap((id) => {
    const row = byThread.get(id);
    return row === undefined ? [] : [row];
  });
  const workRows = yield* readHumanWorkRowsByIdsInTx(sql, [
    ...new Set(ordered.flatMap((row) => (row.workItemId === null ? [] : [row.workItemId]))),
  ]);
  const items = yield* Effect.forEach(workRows, (row) =>
    readWorkDetailForVisibleItemInTx(sql, row),
  );
  return {
    kind: "worktree_rows",
    items,
    nonWorkerThreadIds: ordered.filter((row) => row.nonWorker === 1).map((row) => row.threadId),
    asOfSequence: head,
  } satisfies WorkBatchResponse;
});

/** Exact metadata associated with visible timeline anchors, not a new origin or source authority. */
export const readWorkBatch = Effect.fn("WorkHistory.readBatch")(function* (
  input: WorkBatchRequest,
  principal: VerifiedHumanPrincipal | undefined,
) {
  if (!isVerifiedHumanPrincipal(principal)) return { kind: "denied" } as const;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const { head, stale } = yield* readWorkHistoryBoundaryInTx(sql, input.asOfSequence);
        if (stale) return { kind: "stale" } as const;
        if ("childThreadIds" in input) return yield* readProjectWorktreeRowsInTx(sql, input, head);
        const rows = yield* readHumanWorkRowsByIdsInTx(sql, input.workItemIds, input);
        const items = yield* Effect.forEach(rows, (row) =>
          readWorkDetailForVisibleItemInTx(sql, row),
        );
        return {
          kind: "rows",
          items,
          asOfSequence: head,
        } satisfies WorkBatchResponse;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});
