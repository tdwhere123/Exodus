import type { ExecutionRun, ExecutionTurnItem } from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { runRanAfter } from "@exodus/shared/executionThreadError";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { DELEGATED_TASK_MESSAGE_CONDITION } from "../../policy/messages/delegatedTaskMessage.ts";
import {
  anchorsModelSwitch,
  isModelSwitchCandidate,
  isShownUserMessageItem,
} from "../../policy/modelSwitch.ts";
import { decodeRows, decodeTurnItemPayload, encodeIdList, type PayloadRow } from "../codecs.ts";
import { conversationIndexExcludedTypes } from "../timeline/timelineIndex.ts";
import type { ProjectionRecordField, ProjectionRecordFilter } from "./delegatedQueries.ts";

export const PROMPT_NARROWING_BLOCKING_FILTERS = [
  "runIds",
  "runStatuses",
  "latestRunLimit",
  "turnItemRunId",
  "turnItemRunIds",
  "turnItemNodeIds",
  "turnItemRequestIds",
  "turnItemStatuses",
] as const satisfies ReadonlyArray<keyof ProjectionRecordFilter>;

// Empty filters still scan SQLite rows; short-circuit them, including turnItemTypes: [].
const matchesNothing = (...filters: ReadonlyArray<ReadonlyArray<unknown> | undefined>) =>
  filters.some((values) => values?.length === 0);

export function makeProjectionSqlFragments(sql: SqlClient.SqlClient) {
  // Other node indexes also start with thread_id. Without this hint SQLite reads a thread's live
  // nodes through one of them and fetches every node of the thread to check its status. The
  // query must filter on the same status list as the index of migration 060.
  const liveNodesIndex = sql.literal("INDEXED BY exodus_execution_nodes_live_idx");

  // An ended task whose completion was acknowledged, delivered or disposed, outside an active run.
  const settledSubagent = (row: Statement.Fragment) => sql`(
    ${row}.status IN ('completed', 'failed', 'cancelled', 'interrupted')
    AND COALESCE(${row}.completion_delivery_state, '') IN ('acknowledged', 'delivered', 'disposed')
    AND NOT EXISTS (
      SELECT 1 FROM exodus_runs AS run
        INDEXED BY exodus_runs_run_status_idx
      WHERE run.run_id = ${row}.run_id
        AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
    )
  )`;

  // The settled index holds every column the check reads, so the settled tasks are dropped
  // there and their rows, each with a full prompt, stay unread.
  const unsettledSubagentRowids = (threadId: ThreadId) => sql`
    SELECT candidate.rowid
    FROM exodus_runtime_subagents AS candidate
      INDEXED BY exodus_runtime_subagents_settled_idx
    WHERE candidate.thread_id = ${threadId}
      AND NOT ${settledSubagent(sql`candidate`)}
  `;

  // A todo list is never closed when its run ends, so a long thread holds an active one per
  // old run. Counting those as live work drags each run's nodes and subagents into every window.
  const todoListOfSettledRun = (row: Statement.Fragment) => sql`(
    ${row}.kind = 'todo_list' AND ${row}.run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM exodus_runs AS todo_run
        INDEXED BY exodus_runs_run_status_idx
      WHERE todo_run.run_id = ${row}.run_id
        AND todo_run.status IN ('queued','preparing','starting','running','waiting')
    ))`;

  // Start from the few owned provider threads; a thread can have a large settled node history.
  const nodesOwningProviderThreads = (threadId: ThreadId) => sql`
    SELECT owner.node_id
    FROM exodus_runtime_threads AS owned
      INDEXED BY exodus_runtime_threads_owner_idx
    CROSS JOIN exodus_execution_nodes AS owner
      ON owner.node_id = owned.owner_node_id
    WHERE owned.owner_node_id IS NOT NULL AND owner.thread_id = ${threadId}
  `;

  return {
    liveNodesIndex,
    settledSubagent,
    unsettledSubagentRowids,
    todoListOfSettledRun,
    nodesOwningProviderThreads,
  } as const;
}

export type ProjectionSqlFragments = ReturnType<typeof makeProjectionSqlFragments>;

const readContextHandoffRows = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  fields: ReadonlyArray<ProjectionRecordField> | undefined,
  handoffIds: ProjectionRecordFilter["contextHandoffIds"],
) =>
  (fields !== undefined && !fields.includes("contextHandoffs")) || matchesNothing(handoffIds)
    ? Effect.succeed([])
    : sql<PayloadRow>`
        SELECT payload_json FROM exodus_handoff_evidence
        WHERE thread_id = ${threadId}
          ${
            handoffIds === undefined
              ? sql``
              : sql`AND context_handoff_id IN (SELECT value FROM json_each(${encodeIdList(handoffIds)}))`
          }
        ORDER BY rowid ASC
      `;

// Wall-clock corrections must not let a prior Run's usage displace the current root.
const latestRunRow = (sql: SqlClient.SqlClient, threadId: ThreadId) => sql`
  SELECT run_id, payload_json FROM exodus_runs
  WHERE thread_id = ${threadId}
    AND (status <> 'cancelled' OR json_extract(payload_json, '$.startedAt') IS NOT NULL)
  ORDER BY ordinal DESC
  LIMIT 1
`;

type RecordDeps = {
  readonly sql: SqlClient.SqlClient;
  readonly sqlFragments: ProjectionSqlFragments;
};

function makePromptQueries(sql: SqlClient.SqlClient) {
  const CONVERSATION_INDEX_EXCLUDED_TYPES = conversationIndexExcludedTypes(sql);

  /** The ids of the runs whose records a new message reads. Null when nothing was compacted. */
  const runIdsSinceLastCompaction = Effect.fn("ProjectionStore.runIdsSinceLastCompaction")(
    function* (
      threadId: ThreadId,
      keep: NonNullable<ProjectionRecordFilter["sinceLastCompaction"]>,
    ) {
      // A held queue can run out of ordinal order, so a run that ended after the compaction's
      // run was requested is recent too. Every run row is read anyway, so this scan reads no
      // extra pages.
      const recent = yield* sql<{ readonly run_id: RunId }>`
        WITH compaction AS (
          SELECT run.ordinal, run.requested_at
          FROM exodus_timeline_items AS item
            INDEXED BY exodus_timeline_items_conversation_idx
          INNER JOIN exodus_runs AS run ON run.run_id = item.run_id
          WHERE item.thread_id = ${threadId}
            AND item.type = 'compaction' AND item.status = 'completed'
            AND item.type NOT IN ${CONVERSATION_INDEX_EXCLUDED_TYPES}
            AND run.status <> 'rolled_back'
          ORDER BY item.ordinal DESC
          LIMIT 1
        )
        SELECT run.run_id
        FROM compaction
        INNER JOIN exodus_runs AS run ON run.thread_id = ${threadId}
        WHERE run.ordinal >= compaction.ordinal
          OR run.completed_at IS NULL
          OR run.completed_at >= compaction.requested_at
          OR run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        UNION
        SELECT message.run_id
        FROM compaction
        INNER JOIN exodus_messages AS message
          ON message.message_id = ${keep.keepMessageId}
        WHERE message.thread_id = ${threadId} AND message.run_id IS NOT NULL
      `;
      // The compaction's own run is always recent, so no rows means no compaction.
      return recent.length === 0 ? null : [...recent.map((row) => row.run_id), ...keep.keepRunIds];
    },
  );

  /**
   * What a command reads of a compacted thread's prompts and errors: the failed errors of every
   * run, and the prompts of the recent runs, of fresh-context runs, and of the newest runs back
   * to the one `modelSwitchSince` measures from. That one can be older than the compaction.
   */
  const commandTurnItems = Effect.fn("ProjectionStore.commandTurnItems")(function* (
    threadId: ThreadId,
    runs: ReadonlyArray<ExecutionRun>,
    recentRunIds: ReadonlyArray<RunId>,
  ) {
    const errors = yield* sql<PayloadRow>`
      SELECT payload_json
      FROM exodus_timeline_items
        INDEXED BY exodus_timeline_items_failed_error_idx
      WHERE thread_id = ${threadId} AND type = 'error' AND status = 'failed'
    `.pipe(Effect.flatMap(decodeRows(decodeTurnItemPayload, threadId)));
    const readPrompts = (runIds: ReadonlyArray<string>) =>
      sql<PayloadRow>`
        SELECT payload_json
        FROM exodus_timeline_items
          INDEXED BY exodus_timeline_items_thread_run_idx
        WHERE thread_id = ${threadId} AND type = 'user_message'
          AND run_id IN (SELECT value FROM json_each(${encodeIdList(runIds)}))
      `.pipe(Effect.flatMap(decodeRows(decodeTurnItemPayload, threadId)));
    const read = new Set<string>(recentRunIds);
    for (const run of runs) if (run.freshContext === true) read.add(run.id);
    const prompts = yield* readPrompts([...read]);
    const shownMessageIds = new Set<string>();
    const showPrompts = (items: ReadonlyArray<ExecutionTurnItem>) => {
      for (const item of items) {
        if (item.type === "user_message" && isShownUserMessageItem(item)) {
          shownMessageIds.add(item.messageId);
        }
      }
    };
    showPrompts(prompts);
    const newestFirst = runs
      .filter(isModelSwitchCandidate)
      .toSorted((left, right) => (runRanAfter(left, right) ? -1 : 1));
    // The batches double, so a thread with no such run takes few queries.
    for (let start = 0, size = 1; start < newestFirst.length; start += size, size *= 2) {
      const batch = newestFirst.slice(start, start + size);
      const unread = batch.filter((run) => !read.has(run.id));
      if (unread.length > 0) {
        for (const run of unread) read.add(run.id);
        const more = yield* readPrompts(unread.map((run) => run.id));
        showPrompts(more);
        prompts.push(...more);
      }
      if (batch.some((run) => anchorsModelSwitch(run, shownMessageIds))) break;
    }
    return [...errors, ...prompts].toSorted(
      (left, right) =>
        left.ordinal - right.ordinal || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
  });

  return { runIdsSinceLastCompaction, commandTurnItems };
}

function makeRecordFilters(sql: SqlClient.SqlClient) {
  // An id filter reads by primary key. `+` keeps SQLite off the thread index, which walks
  // every row of the thread to find the few ids.
  const threadColumn = (ids: ReadonlyArray<unknown> | undefined, column = "thread_id") =>
    sql.literal(ids === undefined ? column : `+${column}`);

  const turnItemMatch = (threadId: ThreadId, filter: ProjectionRecordFilter | undefined) => sql`
    ${threadColumn(filter?.turnItemNodeIds)} = ${threadId}
      ${filter?.turnItemRequestIds === undefined ? sql`` : sql`AND json_extract(payload_json, '$.requestId') IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemRequestIds)}))`}
      ${filter?.turnItemTypes === undefined ? sql`` : sql`AND type IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemTypes)}))`}
      ${filter?.turnItemStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemStatuses)}))`}
      ${filter?.turnItemRunId === undefined ? sql`` : sql`AND run_id = ${filter.turnItemRunId}`}
      ${filter?.turnItemNodeIds === undefined ? sql`` : sql`AND node_id IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemNodeIds)}))`}
      ${filter?.turnItemRunIds === undefined ? sql`` : sql`AND (run_id IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemRunIds.filter((id): id is RunId => id !== null))})) OR (${filter.turnItemRunIds.includes(null) ? 1 : 0} = 1 AND run_id IS NULL))`}
  `;

  const queryFilteredTurnItemRows = (
    threadId: ThreadId,
    fields: ReadonlyArray<ProjectionRecordField> | undefined,
    filter: ProjectionRecordFilter | undefined,
    promptRuns: ReadonlyArray<RunId> | null,
  ) => {
    if (
      (fields !== undefined && !fields.includes("turnItems")) ||
      // A compacted thread reads its items once its runs are known.
      promptRuns !== null ||
      matchesNothing(
        filter?.turnItemRequestIds,
        filter?.turnItemTypes,
        filter?.turnItemStatuses,
        filter?.turnItemRunIds,
        filter?.turnItemNodeIds,
      )
    ) {
      return Effect.succeed<ReadonlyArray<PayloadRow>>([]);
    }
    return sql<PayloadRow>`
      SELECT payload_json
      FROM exodus_timeline_items
      ${
        filter?.turnItemTypes === undefined
          ? sql`WHERE ${turnItemMatch(threadId, filter)}`
          : // Seeks the type index. Sorted, SQLite would walk the thread by ordinal instead.
            sql`WHERE rowid IN (
          SELECT rowid FROM exodus_timeline_items
          WHERE ${turnItemMatch(threadId, filter)}
        )`
      }
      ORDER BY ordinal ASC, turn_item_id ASC
    `;
  };

  return { threadColumn, queryFilteredTurnItemRows };
}

type FilteredInput = {
  readonly threadId: ThreadId;
  readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
  readonly filter: ProjectionRecordFilter | undefined;
  readonly recentRunIds: string | null;
};

function filteredContext(
  { sql, sqlFragments }: RecordDeps,
  threadColumn: ReturnType<typeof makeRecordFilters>["threadColumn"],
  input: FilteredInput,
) {
  const { recentRunIds } = input;
  const inRecentRuns = (column: string) =>
    recentRunIds === null
      ? sql``
      : sql`AND ${sql.literal(column)} IN (SELECT value FROM json_each(${recentRunIds}))`;
  // Without the hint SQLite reads every row of the thread to find the recent runs' rows.
  const recentRunIndex = (index: string) =>
    recentRunIds === null ? sql`` : sql`INDEXED BY ${sql.literal(index)}`;
  return { ...input, sql, sqlFragments, threadColumn, inRecentRuns, recentRunIndex };
}

type FilteredContext = ReturnType<typeof filteredContext>;

function filteredRunRows({
  sql,
  threadId,
  fields,
  filter,
  threadColumn,
  inRecentRuns,
}: FilteredContext) {
  return [
    (fields !== undefined && !fields.includes("runs")) ||
    matchesNothing(filter?.runIds) ||
    (matchesNothing(filter?.runStatuses) &&
      filter?.includeLatestRun !== true &&
      filter?.includeLatestExecutedRun !== true &&
      filter?.latestRunLimit === undefined)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_runs
            WHERE ${threadColumn(
              filter?.latestRunLimit === undefined && filter?.includeLatestExecutedRun !== true
                ? filter?.runIds
                : [],
            )} = ${threadId}
              ${filter?.runIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.runIds)}))`}
              ${
                filter?.latestRunLimit !== undefined
                  ? sql`AND run_id IN (
                      SELECT run_id FROM (
                        SELECT run_id FROM exodus_runs
                        WHERE thread_id = ${threadId}
                        ORDER BY ordinal DESC
                        LIMIT ${filter.latestRunLimit}
                      )
                      ${
                        filter.runStatuses === undefined
                          ? sql``
                          : sql`UNION
                      SELECT run_id FROM exodus_runs
                      WHERE thread_id = ${threadId}
                        AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))`
                      }
                    )
                    ORDER BY ordinal ASC`
                  : filter?.runStatuses === undefined
                    ? sql`ORDER BY ordinal ASC`
                    : filter.includeLatestRun !== true && filter.includeLatestExecutedRun !== true
                      ? // `+ordinal` stops SQLite from walking every run in the (thread_id, ordinal)
                        // index to skip a sort; a status index reads only matching runs.
                        sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))
                    ORDER BY +ordinal ASC`
                      : filter.includeLatestExecutedRun === true
                        ? sql`AND run_id IN (
                      SELECT run_id FROM exodus_runs
                      WHERE thread_id = ${threadId}
                        AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))
                      UNION
                      SELECT run_id FROM (
                        SELECT run_id FROM exodus_runs
                        WHERE thread_id = ${threadId}
                          AND status <> 'queued'
                          AND NOT (
                            status = 'cancelled'
                            AND json_extract(payload_json, '$.startedAt') IS NULL
                          )
                        -- latestExecutedRun: the run that ended last (runRanAfter).
                        ORDER BY completed_at IS NULL DESC, completed_at DESC, ordinal DESC,
                          run_id DESC
                        LIMIT 1
                      )
                    )
                    ORDER BY ordinal ASC`
                        : sql`AND (status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))
                    OR run_id = (SELECT run_id FROM (${latestRunRow(sql, threadId)})))
                    ORDER BY ordinal ASC`
              }
          `,
    (fields !== undefined && !fields.includes("attempts")) || matchesNothing(filter?.attemptIds)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_run_attempts
            WHERE ${threadColumn(filter?.attemptIds)} = ${threadId}
              ${filter?.attemptIds === undefined ? sql`` : sql`AND attempt_id IN (SELECT value FROM json_each(${encodeIdList(filter.attemptIds)}))`}
              ${inRecentRuns("run_id")}
            ORDER BY run_id ASC, attempt_ordinal ASC
          `,
  ] as const;
}

function filteredNodeRows({
  sql,
  threadId,
  fields,
  filter,
  threadColumn,
  inRecentRuns,
  recentRunIndex,
  sqlFragments: { settledSubagent, unsettledSubagentRowids },
}: FilteredContext) {
  return [
    (fields !== undefined && !fields.includes("nodes")) || matchesNothing(filter?.nodeIds)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_execution_nodes AS node
            WHERE ${
              filter?.omitSettledLeafNodes === true
                ? // Seeks the kept nodes. One filter over the thread reads every settled leaf to
                  // drop it. The first predicate must match migration 083's index expression. A
                  // node's run is always a run of its own thread, and an active run is recent.
                  sql`node.rowid IN (
                    SELECT rowid FROM exodus_execution_nodes
                      ${recentRunIndex("exodus_execution_nodes_thread_run_idx")}
                    WHERE thread_id = ${threadId}
                      AND (kind IN ('tool_call', 'assistant_message', 'reasoning')
                        AND status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                        AND run_id IS NOT NULL) = 0
                      ${inRecentRuns("run_id")}
                    ${
                      filter.omitSettledSubagentRecords === true
                        ? // A subagent's node shares its id. Both indexes hold every column
                          // read here, so no settled subagent or node row is fetched.
                          sql`EXCEPT
                    SELECT settled_node.rowid
                    FROM exodus_runtime_subagents AS settled
                      INDEXED BY exodus_runtime_subagents_thread_idx
                    CROSS JOIN exodus_execution_nodes AS settled_node
                      ON settled_node.node_id = settled.subagent_id
                    WHERE settled.thread_id = ${threadId}
                      AND settled.rowid NOT IN (${unsettledSubagentRowids(threadId)})`
                        : sql``
                    }
                    UNION ALL
                    SELECT rowid FROM exodus_execution_nodes
                    WHERE thread_id = ${threadId}
                      AND run_id IN (
                        SELECT run_id FROM exodus_runs
                        WHERE thread_id = ${threadId}
                          AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
                      )
                      AND kind IN ('tool_call', 'assistant_message', 'reasoning')
                      AND status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                  )`
                : sql`${threadColumn(filter?.nodeIds, "node.thread_id")} = ${threadId}
                    ${inRecentRuns("node.run_id")}`
            }
              ${filter?.nodeIds === undefined ? sql`` : sql`AND node.node_id IN (SELECT value FROM json_each(${encodeIdList(filter.nodeIds)}))`}
            ORDER BY COALESCE(node.started_at, ''), node.node_id ASC
          `,
    (fields !== undefined && !fields.includes("subagents")) ||
    matchesNothing(filter?.subagentIds, filter?.subagentRunIds, filter?.subagentChildThreadIds)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_runtime_subagents AS subagent
            WHERE ${threadColumn(filter?.subagentIds ?? filter?.subagentChildThreadIds)} = ${threadId}
              ${filter?.subagentIds === undefined ? sql`` : sql`AND subagent_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentIds)}))`}
              ${filter?.subagentChildThreadIds === undefined ? sql`` : sql`AND child_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentChildThreadIds)}))`}
              ${filter?.subagentRunIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentRunIds)}))`}
              ${
                filter?.omitSettledSubagents === true
                  ? sql`AND subagent.rowid IN (${unsettledSubagentRowids(threadId)})`
                  : filter?.omitSettledSubagents !== undefined
                    ? sql`AND (
                      subagent_id IN (SELECT value FROM json_each(${encodeIdList(filter.omitSettledSubagents.except)}))
                      OR NOT ${settledSubagent(sql`subagent`)}
                    )`
                    : sql``
              }
            ORDER BY COALESCE(started_at, ''), subagent_id ASC
          `,
  ] as const;
}

function filteredProviderBindingRows({
  sql,
  threadId,
  fields,
  filter,
  sqlFragments: { unsettledSubagentRowids, nodesOwningProviderThreads },
}: FilteredContext) {
  return [
    fields !== undefined && !fields.includes("providerSessions")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT sessions.payload_json
            FROM exodus_runtime_sessions AS sessions
            INNER JOIN exodus_runtime_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `,
    (fields !== undefined && !fields.includes("providerThreads")) ||
    matchesNothing(filter?.providerThreadIds)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_runtime_threads
            WHERE ${
              filter?.omitSettledSubagentRecords === true
                ? // A dispatcher's settled tasks' provider threads belong to the child threads;
                  // only a session this thread also uses is probed when it detaches. Most rows
                  // lack an owner or session, so ANALYZE rates those indexes as matching every
                  // row and SQLite scans for an OR of them; each union branch seeks instead.
                  sql`rowid IN (
              SELECT rowid FROM exodus_runtime_threads
              WHERE thread_id = ${threadId}
              UNION
              SELECT rowid FROM exodus_runtime_threads
                INDEXED BY exodus_runtime_threads_owner_idx
              WHERE owner_node_id IN (${nodesOwningProviderThreads(threadId)})
              UNION
              SELECT rowid FROM exodus_runtime_threads
              WHERE provider_thread_id IN (
                SELECT provider_thread_id
                FROM exodus_runtime_subagents
                WHERE rowid IN (${unsettledSubagentRowids(threadId)})
                  AND provider_thread_id IS NOT NULL
              )
              UNION
              SELECT rowid FROM exodus_runtime_threads AS shared
                INDEXED BY exodus_runtime_threads_session_idx
              WHERE provider_session_id IN (
                  SELECT provider_session_id
                  FROM exodus_runtime_session_bindings
                  WHERE thread_id = ${threadId}
                )
                AND EXISTS (
                  SELECT 1 FROM exodus_runtime_subagents AS owner
                  WHERE owner.provider_thread_id = shared.provider_thread_id
                    AND owner.thread_id = ${threadId}
                )
            )`
                : sql`(thread_id = ${threadId}
               OR owner_node_id IN (${nodesOwningProviderThreads(threadId)})
               OR provider_thread_id IN (
                 SELECT provider_thread_id
                 FROM exodus_runtime_subagents
                 WHERE thread_id = ${threadId}
                   AND provider_thread_id IS NOT NULL
               ))`
            }
              ${filter?.providerThreadIds === undefined ? sql`` : sql`AND provider_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerThreadIds)}))`}
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `,
  ] as const;
}

function filteredProviderTurnRows({
  sql,
  threadId,
  fields,
  filter,
  recentRunIds,
  threadColumn,
  inRecentRuns,
}: FilteredContext) {
  return [
    (fields !== undefined && !fields.includes("providerTurns")) ||
    matchesNothing(
      filter?.providerTurnIds,
      filter?.providerTurnAttemptIds,
      filter?.providerTurnThreadIds,
    )
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_runtime_turns
            WHERE ${threadColumn(filter?.providerTurnIds ?? filter?.providerTurnAttemptIds)} = ${threadId}
              ${filter?.providerTurnIds === undefined ? sql`` : sql`AND provider_turn_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnIds)}))`}
              ${
                recentRunIds === null
                  ? sql``
                  : sql`AND run_attempt_id IN (
                      SELECT attempt_id FROM exodus_run_attempts
                      WHERE thread_id = ${threadId} ${inRecentRuns("run_id")})`
              }
              ${filter?.providerTurnAttemptIds === undefined ? sql`` : sql`AND run_attempt_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnAttemptIds)}))`}
              ${filter?.providerTurnThreadIds === undefined ? sql`` : sql`AND provider_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnThreadIds)}))`}
              ${
                filter?.latestRunUsageOnly === true
                  ? sql`AND node_id = (SELECT json_extract(payload_json, '$.rootNodeId') FROM (${latestRunRow(sql, threadId)}))
            AND status = 'completed'
            AND json_extract(payload_json, '$.tokenUsage') IS NOT NULL
            ORDER BY julianday(json_extract(payload_json, '$.tokenUsage.updatedAt')) DESC,
              provider_thread_id ASC, ordinal ASC
            LIMIT 1`
                  : sql`ORDER BY provider_thread_id ASC, ordinal ASC`
              }
          `,
    (fields !== undefined && !fields.includes("runtimeRequests")) ||
    matchesNothing(filter?.runtimeRequestStatuses)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_runtime_interactions
            WHERE thread_id = ${threadId}
              ${filter?.runtimeRequestStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runtimeRequestStatuses)}))`}
            ORDER BY created_at ASC, runtime_request_id ASC
          `,
  ] as const;
}

function filteredConversationRows({
  sql,
  threadId,
  fields,
  filter,
  recentRunIds,
  threadColumn,
  inRecentRuns,
  recentRunIndex,
}: FilteredContext) {
  return [
    (fields !== undefined && !fields.includes("messages")) ||
    matchesNothing(filter?.messageIds, filter?.messageRoles, filter?.messageRunIds)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_messages
            ${recentRunIndex("exodus_messages_run_idx")}
            WHERE ${recentRunIds === null ? threadColumn(filter?.messageIds) : sql.literal("thread_id")} = ${threadId}
              ${inRecentRuns("run_id")}
              ${filter?.messageIds === undefined ? sql`` : sql`AND message_id IN (SELECT value FROM json_each(${encodeIdList(filter.messageIds)}))`}
              ${filter?.messageRoles === undefined ? sql`` : sql`AND role IN (SELECT value FROM json_each(${encodeIdList(filter.messageRoles)}))`}
              ${filter?.monitorNotificationsOnly === true ? sql`AND json_extract(payload_json, '$.notification.source.kind') = 'monitor'` : sql``}
              ${filter?.delegatedTaskMessagesOnly === true ? sql`AND ${sql.literal(DELEGATED_TASK_MESSAGE_CONDITION)}` : sql``}
              ${filter?.messageRunIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.messageRunIds)}))`}
            ORDER BY created_at ASC, message_id ASC
          `,
    fields !== undefined && !fields.includes("checkpointScopes")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_checkpoint_scopes
            WHERE thread_id = ${threadId}
            ORDER BY ordinal_within_parent ASC, scope_id ASC
          `,
    fields !== undefined && !fields.includes("checkpoints")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_checkpoints
            WHERE thread_id = ${threadId}
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `,
    readContextHandoffRows(sql, threadId, fields, filter?.contextHandoffIds),
    (fields !== undefined && !fields.includes("contextTransfers")) ||
    matchesNothing(filter?.contextTransferStatuses)
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json
            FROM exodus_handoff_evidence
            WHERE ${
              filter?.contextTransferStatuses === undefined
                ? sql`(source_thread_id = ${threadId} OR target_thread_id = ${threadId})`
                : // Each side seeks its (thread, status) index. One OR over both sides checks the
                  // status on every row the thread ever sent or received.
                  sql`rowid IN (
                    SELECT rowid FROM exodus_handoff_evidence
                    WHERE source_thread_id = ${threadId}
                      AND status IN (SELECT value FROM json_each(${encodeIdList(filter.contextTransferStatuses)}))
                    UNION
                    SELECT rowid FROM exodus_handoff_evidence
                    WHERE target_thread_id = ${threadId}
                      AND status IN (SELECT value FROM json_each(${encodeIdList(filter.contextTransferStatuses)}))
                  )`
            }
            ORDER BY rowid ASC
          `,
  ] as const;
}

export function makeCanonicalRecordQueries(deps: RecordDeps) {
  const { threadColumn, queryFilteredTurnItemRows } = makeRecordFilters(deps.sql);
  const queryFilteredTableRows = (input: FilteredInput) => {
    const context = filteredContext(deps, threadColumn, input);
    return Effect.all([
      ...filteredRunRows(context),
      ...filteredNodeRows(context),
      ...filteredProviderBindingRows(context),
      ...filteredProviderTurnRows(context),
      ...filteredConversationRows(context),
    ]);
  };
  return {
    ...makePromptQueries(deps.sql),
    queryFilteredTurnItemRows,
    queryFilteredTableRows,
  } as const;
}
