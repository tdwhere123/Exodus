import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { compactionPromptCondition } from "../../policy/messages/deferredCommandMessage.ts";
import { encodeIdList, type PayloadRow } from "../codecs.ts";
import type { ShellSnapshotOptions } from "./shellState.ts";

export type ShellPendingTurnItemRow = PayloadRow & {
  readonly thread_id: string;
  readonly owning_provider_instance_id: string | null;
};

export type WaitingCardRow = Pick<
  ShellThreadRow,
  | "pending_secret_request_payload_json"
  | "pending_link_request_payload_json"
  | "latest_user_authored_message_at"
>;

export type ShellThreadRow = {
  readonly thread_id: string;
  readonly payload_json: string;
  readonly forked_from_run_source_thread_id: string | null;
  readonly worktree_path: string | null;
  readonly paused_queued_count: number | null;
  readonly latest_run_id: string | null;
  readonly latest_run_status: string | null;
  readonly latest_run_requested_at: string | null;
  readonly latest_run_started_at: string | null;
  readonly latest_run_completed_at: string | null;
  readonly latest_run_stop_requested: number;
  readonly latest_run_background_wake: number;
  readonly active_run_id: string | null;
  readonly active_run_status: string | null;
  readonly activity_run_status: string | null;
  readonly activity_run_started_at: string | null;
  readonly last_error: string | null;
  readonly terminal_failure_payload_json: string | null;
  readonly blocking_run_id: string | null;
  readonly blocking_run_requested_at: string | null;
  readonly blocking_run_started_at: string | null;
  readonly blocking_run_completed_at: string | null;
  readonly blocking_run_stop_requested: number;
  readonly blocking_run_background_wake: number;
  readonly blocking_failure_payload_json: string | null;
  readonly pending_request_payload_json: string | null;
  readonly pending_secret_request_payload_json: string | null;
  readonly pending_link_request_payload_json: string | null;
  readonly latest_user_message_at: string | null;
  readonly latest_user_authored_message_at: string | null;
};

export type ShellRunRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly ordinal: number;
  readonly rolled_back_at: string | null;
};

export type ShellRunItemCountRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly item_count: number;
};

export type ShellItemCountRow = {
  readonly thread_id: string;
  readonly item_count: number;
  readonly runless_item_count: number;
};

const pausedQueueCount = (sql: SqlClient.SqlClient, include = true) =>
  include
    ? sql`
  CASE WHEN json_type(t.payload_json, '$.queuePause.hold') = 'object' THEN (
                SELECT COUNT(*) FROM exodus_runs queued
                WHERE queued.thread_id = t.thread_id AND queued.status = 'queued'
              ) END`
    : sql`NULL`;

const queryShellRunItemCounts = (sql: SqlClient.SqlClient, threadIds: ReadonlyArray<ThreadId>) =>
  sql<ShellRunItemCountRow>`
        SELECT per_run.thread_id, per_run.run_id,
          per_run.item_count - CASE
            WHEN EXISTS (
              SELECT 1
              FROM exodus_runs AS run
                INDEXED BY exodus_runs_run_status_idx
              WHERE run.run_id = per_run.run_id
                AND (
                  run.status IN ('queued', 'cancelled')
                  OR (
                    run.status = 'rolled_back'
                    AND EXISTS (
                      SELECT 1
                      FROM exodus_run_attempts AS attempt
                      WHERE attempt.run_id = run.run_id
                        AND attempt.status = 'cancelled'
                    )
                  )
                )
            ) THEN (
              SELECT COUNT(*)
              FROM exodus_timeline_items AS held
                INDEXED BY exodus_timeline_items_queued_input_idx
              WHERE held.run_id = per_run.run_id
                AND held.type = 'user_message'
                AND json_valid(held.payload_json)
                AND json_extract(held.payload_json, '$.inputIntent') = 'queued_turn'
            )
            ELSE 0
          END AS item_count
        FROM (
          SELECT item.thread_id, item.run_id, COUNT(*) AS item_count
          FROM exodus_timeline_items AS item
            INDEXED BY exodus_timeline_items_thread_run_idx
          WHERE item.thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
            AND item.run_id IS NOT NULL
            AND item.run_id <> ''
          GROUP BY item.thread_id, item.run_id
        ) AS per_run
      `;

const queryShellItemCounts = (sql: SqlClient.SqlClient, threadIds: ReadonlyArray<ThreadId>) =>
  sql<ShellItemCountRow>`
        -- Group directly on the (thread_id, run_id) covering index and touch payloads only for sparse held inputs.
        WITH counted_groups AS (
          SELECT item.thread_id, item.run_id, COUNT(*) AS raw_count
          FROM exodus_timeline_items AS item
            INDEXED BY exodus_timeline_items_thread_run_idx
          WHERE item.thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
          GROUP BY item.thread_id, item.run_id
        ),
        resolved_groups AS (
          SELECT cg.thread_id, cg.run_id, cg.raw_count, run.status AS run_status
          FROM counted_groups AS cg
          LEFT JOIN exodus_runs AS run
            INDEXED BY exodus_runs_run_status_idx
            ON run.run_id = cg.run_id
          WHERE COALESCE(cg.run_id, '') = ''
            OR run.run_id IS NOT NULL
        )
        SELECT rg.thread_id,
          SUM(
            CASE
              WHEN COALESCE(rg.run_id, '') = '' THEN rg.raw_count
              WHEN rg.run_status = 'rolled_back' THEN 0
              WHEN rg.run_status IN ('queued', 'cancelled') THEN rg.raw_count - (
                SELECT COUNT(*)
                FROM exodus_timeline_items AS held
                  INDEXED BY exodus_timeline_items_queued_input_idx
                WHERE held.run_id = rg.run_id
                  AND held.type = 'user_message'
                  AND json_valid(held.payload_json)
                  AND json_extract(held.payload_json, '$.inputIntent') = 'queued_turn'
              )
              ELSE rg.raw_count
            END
          ) AS item_count,
          SUM(CASE WHEN COALESCE(rg.run_id, '') = '' THEN rg.raw_count ELSE 0 END) AS runless_item_count
        FROM resolved_groups AS rg
        GROUP BY rg.thread_id
      `;

function shellRunFragments(sql: SqlClient.SqlClient) {
  const forkSourceThreadId = sql`CASE
      WHEN json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
        AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
      THEN json_extract(t.payload_json, '$.forkedFrom.threadId')
    END`;

  // Mirror idleCompactionOf, including JavaScript trim whitespace.
  const isIdleCompactionMessage = (alias: "message" | "prompt") => {
    const payload = sql.literal(`${alias}.payload_json`);
    return sql`(
        ${sql.literal(`${alias}.role`)} = 'user'
        AND ${sql.literal(compactionPromptCondition(alias))}
        AND (
          json_extract(${payload}, '$.idleCompaction') IS NOT NULL
          OR (
            json_extract(${payload}, '$.createdBy') = 'agent'
            AND json_extract(${payload}, '$.creationSource') = 'server'
          )
        )
      )`;
  };

  // Mirrors isSilentRunForShell.
  const isSilentShellRun = (alias: string) => {
    const run = sql.literal(alias);
    return sql`(
        ${run}.status <> 'failed'
        AND EXISTS (
          SELECT 1 FROM exodus_messages prompt
          WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
            AND ${isIdleCompactionMessage("prompt")}
        ) AND NOT EXISTS (
          SELECT 1 FROM exodus_timeline_items compaction
          WHERE compaction.thread_id = ${run}.thread_id AND compaction.run_id = ${run}.run_id
            AND compaction.type = 'compaction'
            AND compaction.status = 'failed'
        )
      )`;
  };

  // The newest run not held or outlived before it started, matching latestUnheldRun.
  const presentedShellRunId = (threadId: Statement.Fragment) => sql`(
      SELECT candidate.run_id
      FROM exodus_runs candidate
      WHERE candidate.thread_id = ${threadId}
        AND NOT (
          candidate.status = 'queued'
          AND json_extract(candidate.payload_json, '$.queueHeld') IS 1
        )
        AND NOT (
          candidate.status = 'cancelled'
          AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
          AND candidate.completed_at IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM exodus_runs earlier
            WHERE earlier.thread_id = candidate.thread_id
              AND earlier.ordinal < candidate.ordinal
              AND earlier.status <> 'queued'
              AND NOT ${isSilentShellRun("earlier")}
              AND (
                earlier.completed_at IS NULL
                OR julianday(earlier.completed_at) >= julianday(candidate.completed_at)
              )
          )
        )
        AND NOT ${isSilentShellRun("candidate")}
      ORDER BY candidate.ordinal DESC, candidate.run_id DESC
      LIMIT 1
    )`;

  // Mirrors isBackgroundWakeRunForShell. Stored sources keep the legacy encoding, where a
  // command is background_command and a subagent is background_task with work "subagent".
  const isBackgroundWakeShellRun = (alias: string) => {
    const run = sql.literal(alias);
    return sql`EXISTS (
        SELECT 1 FROM exodus_messages wake
        WHERE wake.message_id = json_extract(${run}.payload_json, '$.userMessageId')
          AND json_extract(wake.payload_json, '$.notification.source.kind')
            IN ('background_task', 'background_command', 'command', 'monitor')
          AND json_extract(wake.payload_json, '$.notification.source.work') IS NULL
          AND json_extract(wake.payload_json, '$.notification.outcome') = 'updated'
          AND json_extract(wake.payload_json, '$.delegatedCompletion') IS NULL
      ) AND NOT EXISTS (
        SELECT 1 FROM exodus_messages steer
        WHERE steer.run_id = ${run}.run_id
          AND json_extract(steer.payload_json, '$.createdBy') = 'user'
      )`;
  };

  return {
    forkSourceThreadId,
    isIdleCompactionMessage,
    isSilentShellRun,
    presentedShellRunId,
    isBackgroundWakeShellRun,
  };
}

type RunFragments = ReturnType<typeof shellRunFragments>;

function waitingColumns(sql: SqlClient.SqlClient, { isIdleCompactionMessage }: RunFragments) {
  return sql`
              (
                SELECT secret.payload_json
                -- Keep runs outermost so completed history is never scanned for a pending secret.
                FROM exodus_runs r
                  INDEXED BY exodus_runs_thread_status_idx
                CROSS JOIN exodus_timeline_items secret
                  INDEXED BY exodus_timeline_items_thread_run_idx
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND secret.thread_id = t.thread_id AND secret.run_id = r.run_id
                  AND secret.type = 'secret_request' AND secret.status = 'waiting'
                ORDER BY secret.updated_at DESC, secret.turn_item_id DESC
                LIMIT 1
              ) AS pending_secret_request_payload_json,
              (
                SELECT link.payload_json
                FROM exodus_timeline_items link
                  INDEXED BY exodus_timeline_items_waiting_link_idx
                WHERE link.thread_id = t.thread_id
                  AND link.type = 'link_request' AND link.status = 'waiting'
                ORDER BY link.updated_at DESC, link.turn_item_id DESC
                LIMIT 1
              ) AS pending_link_request_payload_json,
              (
                SELECT message.updated_at
                FROM exodus_messages message
                WHERE message.thread_id = t.thread_id
                  AND message.role = 'user'
                  AND json_extract(message.payload_json, '$.createdBy') = 'user'
                  AND NOT ${isIdleCompactionMessage("message")}
                ORDER BY message.updated_at DESC, message.message_id DESC
                LIMIT 1
              ) AS latest_user_authored_message_at
  `;
}

function runColumns(
  sql: SqlClient.SqlClient,
  { isSilentShellRun, isBackgroundWakeShellRun }: RunFragments,
) {
  return sql`presented.run_id AS latest_run_id,
              presented.status AS latest_run_status,
              presented.requested_at AS latest_run_requested_at,
              json_extract(presented.payload_json, '$.startedAt') AS latest_run_started_at,
              presented.completed_at AS latest_run_completed_at,
              EXISTS (
                SELECT 1 FROM exodus_timeline_items stop_request INDEXED BY exodus_timeline_items_stop_request_idx
                WHERE stop_request.thread_id = t.thread_id AND stop_request.run_id = presented.run_id
                  AND stop_request.type = 'run_interrupt_request'
              ) AS latest_run_stop_requested,
              ${isBackgroundWakeShellRun("presented")} AS latest_run_background_wake,
              active.run_id AS active_run_id,
              active.status AS active_run_status,
              (
                SELECT r.status
                -- Read active runs by status. Walking the ordinal index to skip this sort
                -- reads every run of a thread with none active.
                FROM exodus_runs r
                  INDEXED BY exodus_runs_thread_status_idx
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND NOT ${isSilentShellRun("r")}
                ORDER BY r.ordinal DESC, r.run_id DESC
                LIMIT 1
              ) AS activity_run_status,
              (
                SELECT COALESCE(
                  json_extract(r.payload_json, '$.workStartedAt'),
                  json_extract(r.payload_json, '$.startedAt'),
                  r.requested_at
                )
                FROM exodus_runs r
                  INDEXED BY exodus_runs_thread_status_idx
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND NOT ${isSilentShellRun("r")}
                ORDER BY r.ordinal DESC, r.run_id DESC
                LIMIT 1
              ) AS activity_run_started_at,`;
}

function failureAndMessageColumns(
  sql: SqlClient.SqlClient,
  { isIdleCompactionMessage, isBackgroundWakeShellRun }: RunFragments,
) {
  return sql`(
                SELECT json_extract(session.payload_json, '$.lastError')
                -- Keep bindings outermost: one provider instance can hold every session.
                FROM exodus_runtime_session_bindings binding
                CROSS JOIN exodus_runtime_sessions session
                  ON session.provider_session_id = binding.provider_session_id
                WHERE binding.thread_id = t.thread_id
                  AND session.provider_instance_id = t.provider_instance_id
                ORDER BY session.updated_at DESC, session.provider_session_id DESC
                LIMIT 1
              ) AS last_error,
              (
                SELECT item.payload_json
                FROM exodus_timeline_items item
                WHERE presented.status = 'failed'
                  AND item.thread_id = t.thread_id
                  AND item.run_id = presented.run_id
                  AND item.type = 'error' AND item.status = 'failed'
                  AND item.node_id IS json_extract(presented.payload_json, '$.rootNodeId')
                ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
                LIMIT 1
              ) AS terminal_failure_payload_json,
              blocked.run_id AS blocking_run_id,
              blocked.requested_at AS blocking_run_requested_at,
              json_extract(blocked.payload_json, '$.startedAt') AS blocking_run_started_at,
              blocked.completed_at AS blocking_run_completed_at,
              EXISTS (
                SELECT 1 FROM exodus_timeline_items stop_request INDEXED BY exodus_timeline_items_stop_request_idx
                WHERE stop_request.thread_id = t.thread_id AND stop_request.run_id = blocked.run_id
                  AND stop_request.type = 'run_interrupt_request'
              ) AS blocking_run_stop_requested,
              ${isBackgroundWakeShellRun("blocked")} AS blocking_run_background_wake,
              (
                SELECT item.payload_json
                FROM exodus_timeline_items item
                WHERE item.thread_id = t.thread_id
                  AND item.run_id = blocked.run_id
                  AND item.type = 'error' AND item.status = 'failed'
                  AND item.node_id IS json_extract(blocked.payload_json, '$.rootNodeId')
                ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
                LIMIT 1
              ) AS blocking_failure_payload_json,
              (
                SELECT request.payload_json
                FROM exodus_runtime_interactions request
                WHERE request.thread_id = t.thread_id
                  AND request.status = 'pending'
                ORDER BY (request.kind = 'user_input') ASC,
                  request.created_at DESC, request.runtime_request_id DESC
                LIMIT 1
              ) AS pending_request_payload_json,
              (
                SELECT message.updated_at
                FROM exodus_messages message
                WHERE message.thread_id = t.thread_id
                  AND message.role = 'user'
                  AND NOT ${isIdleCompactionMessage("message")}
                ORDER BY message.updated_at DESC, message.message_id DESC
                LIMIT 1
              ) AS latest_user_message_at,`;
}

function makeThreadRows(
  sql: SqlClient.SqlClient,
  fragments: RunFragments,
  waitingCardColumns: Statement.Fragment,
) {
  const { forkSourceThreadId, isSilentShellRun, presentedShellRunId } = fragments;
  const selectShellThreadRows = (
    threadId?: ThreadId,
    {
      location,
      projectId,
      unsettledOnly = false,
      familyOf,
      worktreePath,
      threadIds,
      listedOnly = false,
      includeDeleted = false,
    }: ShellSnapshotOptions & {
      readonly listedOnly?: boolean;
      // A retained fork still shows the history of a deleted source run.
      readonly includeDeleted?: boolean;
    } = {},
    includePausedQueuedCount = true,
  ) =>
    sql<ShellThreadRow>`
            SELECT
              t.thread_id, t.payload_json,
              ${pausedQueueCount(sql, includePausedQueuedCount)} AS paused_queued_count,
              ${forkSourceThreadId} AS forked_from_run_source_thread_id,
              json_extract(t.payload_json, '$.worktreePath') AS worktree_path,
              ${runColumns(sql, fragments)}
              ${failureAndMessageColumns(sql, fragments)}
              ${waitingCardColumns}
            FROM exodus_threads t
            LEFT JOIN exodus_runs active ON active.run_id = (
              SELECT r.run_id
              FROM exodus_runs r
                INDEXED BY exodus_runs_thread_status_idx
              WHERE r.thread_id = t.thread_id
                AND r.status IN ('preparing', 'starting', 'running')
                AND NOT ${isSilentShellRun("r")}
              ORDER BY r.ordinal DESC, r.run_id DESC
              LIMIT 1
            )
            LEFT JOIN exodus_runs presented
              ON presented.run_id = ${presentedShellRunId(sql.literal("t.thread_id"))}
            LEFT JOIN exodus_runs blocked ON blocked.run_id = (
              SELECT candidate.run_id
              FROM exodus_runs candidate
              WHERE candidate.thread_id = t.thread_id
                AND candidate.status <> 'queued'
                AND NOT (
                  candidate.status = 'cancelled'
                  AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
                )
              -- latestExecutedRun: the run that ended last (runRanAfter).
              ORDER BY candidate.completed_at IS NULL DESC, candidate.completed_at DESC,
                candidate.ordinal DESC, candidate.run_id DESC
              LIMIT 1
            ) AND blocked.status = 'failed'
            WHERE ${includeDeleted ? sql`1 = 1` : sql`t.deleted_at IS NULL`}${
              listedOnly
                ? sql` AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
                    AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1`
                : sql``
            }${threadId === undefined ? sql`` : sql` AND t.thread_id = ${threadId}`}${
              projectId === undefined ? sql`` : sql` AND t.project_id = ${projectId}`
            }${
              location === "active"
                ? sql` AND t.archived_at IS NULL`
                : location === "archive"
                  ? sql` AND t.archived_at IS NOT NULL`
                  : sql``
            }${
              unsettledOnly
                ? sql` AND json_extract(t.payload_json, '$.settledAt') IS NULL AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'`
                : sql``
            }${
              familyOf === undefined
                ? sql``
                : sql` AND CASE WHEN json_valid(t.payload_json)
                    THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END = (
                    SELECT json_extract(member.payload_json, '$.lineage.rootThreadId')
                    FROM exodus_threads member
                    WHERE member.thread_id = ${familyOf}
                  )`
            }${
              worktreePath === undefined
                ? sql``
                : // Matches exodus_threads_worktree_path_key_idx, so this never
                  // scans. SQLite lower() folds only ASCII: Windows paths differing only in the case
                  // of another letter are not found. readShellSnapshotRows keeps the exact comparison.
                  sql` AND CASE WHEN json_valid(t.payload_json)
                    THEN lower(rtrim(replace(trim(json_extract(t.payload_json, '$.worktreePath')), '\\', '/'), '/'))
                  END = lower(rtrim(replace(trim(${worktreePath}), '\\', '/'), '/'))`
            }${threadIds === undefined ? sql`` : sql` AND t.thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))`}
            ORDER BY t.updated_at ASC, t.thread_id ASC
          `;
  return selectShellThreadRows;
}

export function makeShellRowQueries(sql: SqlClient.SqlClient) {
  const fragments = shellRunFragments(sql);
  const { forkSourceThreadId, isIdleCompactionMessage, isSilentShellRun, presentedShellRunId } =
    fragments;
  const waitingCardColumns = waitingColumns(sql, fragments);
  const selectWaitingCards = (threadId: ThreadId) => sql<WaitingCardRow>`
    SELECT ${waitingCardColumns} FROM exodus_threads t WHERE t.thread_id = ${threadId}
  `;

  const selectShellThreadRows = makeThreadRows(sql, fragments, waitingCardColumns);
  const selectShellRunRows = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<ShellRunRow>`
            SELECT thread_id, run_id, ordinal,
              CASE WHEN status = 'rolled_back' THEN completed_at END AS rolled_back_at
            FROM exodus_runs
          `
      : sql<ShellRunRow>`
            SELECT thread_id, run_id, ordinal,
              CASE WHEN status = 'rolled_back' THEN completed_at END AS rolled_back_at
            FROM exodus_runs
            WHERE thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
          `;

  // Forks do not inherit undelivered queued input, including from cancelled runs
  // rolled back later. Checking the run first limits sparse-index seeks to those few runs.
  const selectShellRunItemCounts = (threadIds: ReadonlyArray<ThreadId>) =>
    queryShellRunItemCounts(sql, threadIds);

  const selectShellItemCounts = (threadIds: ReadonlyArray<ThreadId>) =>
    queryShellItemCounts(sql, threadIds);

  const selectShellProviderThreadRows = (threadIds?: ReadonlyArray<ThreadId>) =>
    threadIds === undefined
      ? sql<PayloadRow & { readonly thread_id: string }>`
            SELECT thread_id, payload_json
            FROM exodus_runtime_threads
            WHERE thread_id IS NOT NULL
          `
      : sql<PayloadRow & { readonly thread_id: string }>`
            SELECT thread_id, payload_json
            FROM exodus_runtime_threads
            WHERE thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
          `;

  const selectShellPendingTurnItemRows = (
    threadIds?: ReadonlyArray<ThreadId>,
    activeRunIds: ReadonlyArray<string> = [],
  ) => sql<ShellPendingTurnItemRow>`
      SELECT i.thread_id, i.payload_json, p.provider_instance_id AS owning_provider_instance_id
      FROM exodus_timeline_items i
        INDEXED BY exodus_timeline_items_shell_pending_idx
      LEFT JOIN exodus_runtime_threads p
        ON p.provider_thread_id = i.provider_thread_id
      LEFT JOIN exodus_runs r
        ON r.run_id = i.run_id
      WHERE i.type IN ('command_execution', 'dynamic_tool', 'subagent')
        AND i.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
        AND (i.run_id IS NULL OR r.status <> 'rolled_back')
        ${threadIds === undefined ? sql`` : sql`AND i.thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))`}
      ${
        activeRunIds.length === 0
          ? sql``
          : sql`
        -- Preserve the pending-item partial index; read other work only from running runs.
        UNION ALL
        SELECT i.thread_id, i.payload_json, NULL AS owning_provider_instance_id
        FROM exodus_timeline_items i
        WHERE i.run_id IN (SELECT value FROM json_each(${encodeIdList(activeRunIds)}))
          AND i.type IN ('file_change', 'file_search', 'web_search', 'compaction')
          AND i.status IN ('running', 'waiting')
      `
      }
    `;

  return {
    forkSourceThreadId,
    isIdleCompactionMessage,
    isSilentShellRun,
    presentedShellRunId,
    selectWaitingCards,
    selectShellThreadRows,
    selectShellRunRows,
    selectShellRunItemCounts,
    selectShellItemCounts,
    selectShellProviderThreadRows,
    selectShellPendingTurnItemRows,
  };
}
