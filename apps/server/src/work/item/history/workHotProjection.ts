import type { BotId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

/** The same user-visible metadata scope for a direct Work read and a history list. */
export const humanVisibleWorkPredicate = (sql: SqlClient.SqlClient, botId: Fragment) => sql`
  EXISTS (SELECT 1 FROM exodus_bots AS responsible
          WHERE responsible.bot_id = ${botId} AND responsible.lifecycle <> 'deleted'
            AND responsible.deletion_barrier_at IS NULL)`;

// History remains canonical in SQLite. Only a whole, fully settled and already
// viewed group without outstanding obligations may be omitted from a global page.
// A missing or unresolved receipt is not evidence that a Work has been settled.
export function hotWorkGroup(sql: SqlClient.SqlClient, workId: Fragment) {
  return sql`EXISTS (
    SELECT 1 FROM exodus_work_items AS w WHERE w.work_item_id = ${workId}
      AND ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)}
      AND (
        w.status NOT IN ('completed', 'cancelled')
        OR w.current_attempt_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM exodus_work_deliveries AS d
          WHERE d.work_item_id = w.work_item_id AND d.attempt_id = w.current_attempt_id
            AND d.kind IN ('result_published', 'cancelled_notice') AND d.user_viewed_at IS NOT NULL
        )
        OR EXISTS (
          SELECT 1 FROM exodus_work_deliveries AS d
          WHERE d.work_item_id = w.work_item_id AND d.user_viewed_at IS NULL
            AND d.kind IN ('result_published', 'cancelled_notice')
        )
        OR EXISTS (
          SELECT 1 FROM exodus_work_attempts AS a
          WHERE a.work_item_id = w.work_item_id AND (
            a.phase <> 'result_committed'
            OR a.terminal_outcome = 'unknown'
            OR EXISTS (
              SELECT 1 FROM exodus_runs AS run WHERE run.thread_id = a.child_thread_id
                AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            )
            OR EXISTS (
              SELECT 1 FROM exodus_work_origin_confirmations AS c WHERE c.attempt_id = a.attempt_id
            )
            OR EXISTS (
              SELECT 1 FROM exodus_remote_worker_notices AS n
              WHERE n.attempt_id = a.attempt_id AND n.delivered_at IS NULL
            )
          )
        )
        OR EXISTS (
          SELECT 1 FROM exodus_project_grant_requests AS g
          WHERE g.work_item_id = w.work_item_id AND g.status = 'pending'
        )
        OR EXISTS (
          SELECT 1 FROM exodus_host_grant_requests AS g
          WHERE g.work_item_id = w.work_item_id AND g.status = 'pending'
        )
      )
  )`;
}

// Current state is only used to decide whether a fresh snapshot is required,
// never substituted for a historical journal event.
export function isHotWorkGroupInTx(sql: SqlClient.SqlClient, workId: WorkItemId) {
  return sql<{
    readonly hot: number;
  }>`SELECT CASE WHEN ${hotWorkGroup(sql, sql`${workId}`)} THEN 1 ELSE 0 END AS hot`;
}

export function isWorkVisibleInTx(sql: SqlClient.SqlClient, workId: WorkItemId) {
  return sql<{ readonly visible: number }>`
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM exodus_work_items AS w WHERE w.work_item_id = ${workId}
        AND ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)}
    ) THEN 1 ELSE 0 END AS visible`;
}

export function hasWorkForBotInTx(sql: SqlClient.SqlClient, botId: BotId) {
  return sql<{ readonly present: number }>`
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM exodus_work_items WHERE responsible_bot_id = ${botId}
    ) THEN 1 ELSE 0 END AS present`;
}
