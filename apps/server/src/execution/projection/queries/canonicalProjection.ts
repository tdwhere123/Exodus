import { TurnItemId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionConversationMessage,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { encodeThreadHistoryCursor } from "../../history/threadHistoryPaging.ts";
import {
  decodeCheckpointPayload,
  decodeCheckpointScopePayload,
  decodeContextHandoffPayload,
  decodeContextTransferPayload,
  decodeMessagePayload,
  decodeNodePayload,
  decodeProviderSessionPayload,
  decodeProviderThreadPayload,
  decodeProviderTurnPayload,
  decodeRows,
  decodeRunAttemptPayload,
  decodeRunPayload,
  decodeRuntimeRequestPayload,
  decodeSubagentPayload,
  decodeThreadPayload,
  decodeTurnItemPayload,
  encodeIdList,
  nullableStringField,
  type PayloadRow,
} from "../codecs.ts";
import {
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
} from "../errors.ts";
import type { makeRetainedHistory, RetainedWindowOptions } from "../timeline/retainedHistory.ts";
import { sortMessagesByTurnItemOrder } from "../timeline/timelineVisibility.ts";
import {
  makeCanonicalRecordQueries,
  PROMPT_NARROWING_BLOCKING_FILTERS,
  type ProjectionSqlFragments,
} from "./canonicalRecordQueries.ts";
import type { ProjectionRecordField, ProjectionRecordFilter } from "./delegatedQueries.ts";

export type ProjectionWindow = RetainedWindowOptions & {
  readonly suppressLocal?: boolean | undefined;
  readonly forkCreatedAt?: DateTime.Utc | undefined;
  readonly historyAnchor?: { readonly threadId: ThreadId; readonly itemId: TurnItemId } | undefined;
};

type WindowPayloadRow = PayloadRow & {
  readonly work_last_id?: string | null;
  readonly work_last_ordinal?: number | null;
  readonly work_item_count?: number | null;
};

interface WindowedCohorts {
  readonly runIds: string;
  readonly nodeIds: string;
  readonly providerThreadIds: string;
  readonly providerTurnIds: string;
  readonly messageIds: string;
  readonly checkpointIds: string;
  readonly handoffIds: string;
}

type CanonicalDeps = {
  readonly sql: SqlClient.SqlClient;
  readonly sqlFragments: ProjectionSqlFragments;
  readonly retainedWindowRows: ReturnType<typeof makeRetainedHistory>["retainedWindowRows"];
  readonly presentedShellRunId: (threadId: Statement.Fragment) => Statement.Fragment;
};

// Internal reads share the enclosing ProjectionStore.readCanonicalProjection span.
function makeWindowedTurnItemReader({ sql, retainedWindowRows }: CanonicalDeps) {
  return Effect.fnUntraced(function* (
    threadId: ThreadId,
    window: ProjectionWindow,
    fields: ReadonlyArray<ProjectionRecordField> | undefined,
  ) {
    if (fields !== undefined && !fields.includes("turnItems")) {
      return [] as ReadonlyArray<WindowPayloadRow>;
    }
    return yield* sql<WindowPayloadRow>`
      ${yield* retainedWindowRows(threadId, window)}
      -- CROSS JOIN keeps the sorted IDs as the outer loop, so SQLite
      -- skips sorting again once the payloads are attached. Carry the
      -- rowid through selection to avoid a second string-key index lookup.
      SELECT item.payload_json, tail.turn_item_id AS work_last_id,
        deferred.last_ordinal AS work_last_ordinal, deferred.item_count AS work_item_count
      FROM retained
      CROSS JOIN exodus_timeline_items AS item
        ON item.rowid = retained.item_rowid
      LEFT JOIN deferred_work deferred ON deferred.run_id = item.run_id
        AND deferred.first_ordinal = item.ordinal
      LEFT JOIN exodus_timeline_items tail
        ON tail.turn_item_id = (
          SELECT turn_item_id FROM exodus_timeline_items
          WHERE thread_id = item.thread_id AND ordinal = deferred.last_ordinal
          ORDER BY turn_item_id DESC LIMIT 1
        )
      ORDER BY retained.ordinal ASC, retained.turn_item_id ASC
    `;
  });
}

function makeCohortReader({ sql, sqlFragments }: CanonicalDeps) {
  const { liveNodesIndex: LIVE_NODES_INDEX, todoListOfSettledRun } = sqlFragments;
  return Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly window: ProjectionWindow;
    readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
    readonly storedTurnItems: ReadonlyArray<ExecutionTurnItem>;
  }) {
    const { threadId, window, fields, storedTurnItems } = input;
    const cohortJson = (field: string) =>
      JSON.stringify(
        storedTurnItems.flatMap((payload) => {
          const value = nullableStringField(payload, field);
          return value === null ? [] : [value];
        }),
      );
    const cohortRunIds = cohortJson("runId");
    const cohortNodeIds =
      fields !== undefined &&
      fields.every((field) => field === "runs" || field === "attempts" || field === "turnItems")
        ? cohortJson("nodeId")
        : encodeIdList(
            (yield* sql<{ readonly node_id: string }>`
              WITH RECURSIVE retained(node_id) AS (
                SELECT value FROM json_each(${cohortJson("nodeId")})
                UNION
                SELECT node_id FROM exodus_execution_nodes AS live
                  ${LIVE_NODES_INDEX}
                WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
                  AND NOT ${todoListOfSettledRun(sql`live`)}
                UNION
                SELECT root_node_id FROM exodus_run_attempts
                WHERE thread_id = ${threadId} AND (
                  status IN ('pending','starting','running','waiting')
                  OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                  OR run_id = ${window.requiredRunId ?? null})
                UNION
                SELECT json_extract(payload_json, '$.rootNodeId') FROM exodus_runs
                WHERE thread_id = ${threadId} AND (
                  status IN ('queued','preparing','starting','running','waiting')
                  OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                  OR run_id = ${window.requiredRunId ?? null})
                UNION
                SELECT node_id FROM exodus_runtime_interactions
                WHERE thread_id = ${threadId} AND status IN ('pending','waiting')
                UNION
                SELECT parent_node_id FROM exodus_runtime_subagents
                WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
                UNION
                SELECT node_id FROM exodus_runtime_turns
                WHERE thread_id = ${threadId} AND status IN ('starting','running','waiting')
                UNION
                SELECT parent.parent_node_id FROM exodus_execution_nodes AS parent
                INNER JOIN retained ON parent.node_id = retained.node_id
                WHERE parent.thread_id = ${threadId} AND parent.parent_node_id IS NOT NULL
              )
              -- Sort IDs before fetching bodies, so large payloads never enter
              -- SQLite's temporary sort. The node read restores this order by key.
              SELECT retained.node_id
              FROM retained
              LEFT JOIN exodus_execution_nodes AS node
                ON node.node_id = retained.node_id AND node.thread_id = ${threadId}
              WHERE retained.node_id IS NOT NULL
              ORDER BY COALESCE(node.started_at, ''), retained.node_id ASC
            `).map((row) => row.node_id),
          );

    return {
      cohorts: {
        runIds: cohortRunIds,
        nodeIds: cohortNodeIds,
        providerThreadIds: cohortJson("providerThreadId"),
        providerTurnIds: cohortJson("providerTurnId"),
        messageIds: cohortJson("messageId"),
        checkpointIds: cohortJson("checkpointId"),
        handoffIds: cohortJson("contextHandoffId"),
      } satisfies WindowedCohorts,
    };
  });
}

type WindowedInput = {
  readonly threadId: ThreadId;
  readonly window: ProjectionWindow;
  readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
  readonly cohorts: WindowedCohorts;
};

function windowedExecutionRows(
  { sql, presentedShellRunId }: CanonicalDeps,
  { threadId, fields, window, cohorts }: WindowedInput,
) {
  return [
    fields !== undefined && !fields.includes("runs")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_runs
            WHERE thread_id = ${threadId}
              AND (status IN ('queued','preparing','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR run_id = ${window.requiredRunId ?? null}
                ${
                  // Keep the shell's latest run even when its items are outside the newest window.
                  window.anchorItemId === undefined && window.requiredRunId === undefined
                    ? sql`OR run_id = ${presentedShellRunId(sql`${threadId}`)}`
                    : sql``
                }
                )
            ORDER BY ordinal ASC
          `,
    fields !== undefined && !fields.includes("attempts")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_run_attempts
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds})))
            ORDER BY run_id ASC, attempt_ordinal ASC
          `,
    fields !== undefined && !fields.includes("nodes")
      ? Effect.succeed([])
      : sql<PayloadRow & { readonly position: number }>`
            -- Keep retained IDs outermost so SQLite looks up each node by its
            -- primary key instead of scanning every historical node in the thread.
            SELECT node.payload_json, retained.key AS position
            FROM json_each(${cohorts.nodeIds}) AS retained
            CROSS JOIN exodus_execution_nodes AS node
              ON node.node_id = retained.value
            WHERE node.thread_id = ${threadId}
          `.pipe(
          Effect.map((rows) => rows.toSorted((left, right) => left.position - right.position)),
        ),
    fields !== undefined && !fields.includes("subagents")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_runtime_subagents
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR parent_node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY COALESCE(started_at, ''), subagent_id ASC
          `,
  ] as const;
}

function windowedProviderRows(
  sql: SqlClient.SqlClient,
  { threadId, fields, cohorts }: WindowedInput,
) {
  return [
    fields !== undefined && !fields.includes("providerSessions")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT DISTINCT sessions.payload_json
            FROM exodus_runtime_sessions AS sessions
            INNER JOIN exodus_runtime_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            LEFT JOIN exodus_runtime_threads AS threads
              ON threads.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
              AND (sessions.status IN ('starting','running','waiting')
                OR threads.provider_thread_id IN (SELECT value FROM json_each(${cohorts.providerThreadIds})))
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `,
    fields !== undefined && !fields.includes("providerThreads")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_runtime_threads
            WHERE (thread_id = ${threadId} AND status = 'active')
              OR provider_thread_id IN (SELECT value FROM json_each(${cohorts.providerThreadIds}))
              OR owner_node_id IN (SELECT value FROM json_each(${cohorts.nodeIds}))
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `,
    fields !== undefined && !fields.includes("providerTurns")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_runtime_turns
            WHERE thread_id = ${threadId}
              AND (status IN ('starting','running','waiting')
                OR provider_turn_id IN (SELECT value FROM json_each(${cohorts.providerTurnIds}))
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY provider_thread_id ASC, ordinal ASC
          `,
    fields !== undefined && !fields.includes("runtimeRequests")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_runtime_interactions
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','waiting')
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds}))
                OR provider_turn_id IN (SELECT value FROM json_each(${cohorts.providerTurnIds})))
            ORDER BY created_at ASC, runtime_request_id ASC
          `,
  ] as const;
}

function windowedHistoryRows(
  sql: SqlClient.SqlClient,
  { threadId, fields, cohorts }: WindowedInput,
) {
  return [
    fields !== undefined && !fields.includes("messages")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            -- Look the window's messages up by key and the live runs' by run. One filter
            -- over the thread reads every message the thread ever had.
            SELECT payload_json FROM (
              SELECT message.payload_json, message.created_at, message.message_id
              FROM json_each(${cohorts.messageIds}) AS wanted
              CROSS JOIN exodus_messages AS message
                ON message.message_id = wanted.value
              WHERE message.thread_id = ${threadId}
              UNION
              SELECT message.payload_json, message.created_at, message.message_id
              FROM exodus_runs AS run
              CROSS JOIN exodus_messages AS message
                ON message.run_id = run.run_id
              WHERE run.thread_id = ${threadId}
                AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                AND message.thread_id = ${threadId}
            )
            ORDER BY created_at ASC, message_id ASC
          `,
    fields !== undefined && !fields.includes("checkpointScopes")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_checkpoint_scopes
            WHERE thread_id = ${threadId}
              AND (run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds}))
                -- A repository scope names the run that first used it; every later run's
                -- checkpoints still need its label.
                OR kind = 'manual')
            ORDER BY ordinal_within_parent ASC, scope_id ASC
          `,
    fields !== undefined && !fields.includes("checkpoints")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_checkpoints
            WHERE thread_id = ${threadId}
              AND ((run_id IS NULL AND ordinal_within_scope = 0 AND status = 'ready')
                -- The diff of the last finished turn stays in reach while a long run is at work.
                OR checkpoint_id = (
                  SELECT checkpoint_id FROM exodus_checkpoints
                  WHERE thread_id = ${threadId} AND status = 'ready'
                    AND app_run_ordinal IS NOT NULL
                  ORDER BY app_run_ordinal DESC LIMIT 1
                )
                OR checkpoint_id IN (SELECT value FROM json_each(${cohorts.checkpointIds}))
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `,
  ] as const;
}

function windowedContextRows(
  sql: SqlClient.SqlClient,
  { threadId, fields, cohorts }: WindowedInput,
) {
  return [
    fields !== undefined && !fields.includes("contextHandoffs")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            -- Megabytes on a long thread, and projectContextHandoffForWire drops both.
            SELECT json_remove(payload_json, '$.history', '$.delivery') AS payload_json
            FROM exodus_handoff_evidence AS handoff
            WHERE handoff.thread_id = ${threadId}
              AND (
                handoff.status IN ('pending', 'ready')
                OR handoff.context_handoff_id IN (
                  SELECT value FROM json_each(${cohorts.handoffIds})
                )
              )
            ORDER BY rowid ASC
          `,
    fields !== undefined && !fields.includes("contextTransfers")
      ? Effect.succeed([])
      : sql<PayloadRow>`
            SELECT payload_json FROM exodus_handoff_evidence
            WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
              AND (status IN ('pending','running','waiting')
                OR target_run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR json_extract(payload_json, '$.contextHandoffId') IN
                  (SELECT value FROM json_each(${cohorts.handoffIds})))
            ORDER BY rowid ASC
          `,
  ] as const;
}

function queryWindowedTableRows(deps: CanonicalDeps, input: WindowedInput) {
  return Effect.all([
    ...windowedExecutionRows(deps, input),
    ...windowedProviderRows(deps.sql, input),
    ...windowedHistoryRows(deps.sql, input),
    ...windowedContextRows(deps.sql, input),
  ]);
}

function makeMessageOrdinalReader(sql: SqlClient.SqlClient) {
  return Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly window: ProjectionWindow | undefined;
    readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
    readonly filter: ProjectionRecordFilter | undefined;
    readonly promptRuns: ReadonlyArray<RunId> | null;
    readonly messages: ReadonlyArray<ExecutionConversationMessage>;
  }) {
    const { threadId, window, fields, filter, promptRuns, messages } = input;
    const messageOrdinals = new Map<string, number>();
    // Only user items can name a user message, so a user-only read needs no assistant items.
    const userOnly = messages.every((message) => message.role === "user");
    // The loaded items already order the messages when they hold every item the lookup reads.
    const loadsEveryItemOf = (type: ExecutionTurnItem["type"]) =>
      window === undefined &&
      promptRuns === null &&
      (fields === undefined || fields.includes("turnItems")) &&
      filter?.turnItemRequestIds === undefined &&
      filter?.turnItemStatuses === undefined &&
      filter?.turnItemRunId === undefined &&
      filter?.turnItemRunIds === undefined &&
      filter?.turnItemNodeIds === undefined &&
      (filter?.turnItemTypes === undefined || filter.turnItemTypes.includes(type));
    if (
      fields !== undefined &&
      fields.includes("messages") &&
      messages.length > 1 &&
      !(loadsEveryItemOf("user_message") && (userOnly || loadsEveryItemOf("assistant_message")))
    ) {
      // Broad role reads keep the original query to avoid per-ID lookup overhead.
      const loadedMessageIds =
        filter?.messageIds === undefined &&
        filter?.messageRunIds === undefined &&
        (filter?.messageRoles === undefined ||
          (filter.messageRoles.includes("user") && filter.messageRoles.includes("assistant")))
          ? undefined
          : messages.map((message) => message.id);
      // Migration 94 indexes exactly this expression, type list and json_valid term: changing
      // any, even the IN order, silently drops the index. ProjectionStore.test.ts asserts the plan.
      const rows = yield* sql<{ message_id: string; ordinal: number }>`
        SELECT json_extract(payload_json, '$.messageId') AS message_id, MIN(ordinal) AS ordinal
        FROM exodus_timeline_items
        WHERE thread_id = ${threadId} AND type IN ('user_message', 'assistant_message')
          AND json_valid(payload_json)
          ${loadedMessageIds === undefined ? sql`` : sql`AND json_extract(payload_json, '$.messageId') IN (SELECT value FROM json_each(${encodeIdList(loadedMessageIds)}))`}
        GROUP BY json_extract(payload_json, '$.messageId')
      `;
      for (const row of rows) messageOrdinals.set(row.message_id, row.ordinal);
    }
    return messageOrdinals;
  });
}

function makeCanonicalRowReader(
  deps: CanonicalDeps,
  records: ReturnType<typeof makeCanonicalRecordQueries>,
) {
  const { sql } = deps;
  const { runIdsSinceLastCompaction, queryFilteredTurnItemRows, queryFilteredTableRows } = records;
  const readWindowedTurnItems = makeWindowedTurnItemReader(deps);
  const readWindowedCohorts = makeCohortReader(deps);
  // Keep row selection and decoding under the same readCanonicalProjection span.
  return Effect.fnUntraced(function* (
    threadId: ThreadId,
    window?: ProjectionWindow,
    fields?: ReadonlyArray<ProjectionRecordField>,
    filter?: ProjectionRecordFilter,
  ) {
    const threadRows = yield* sql<PayloadRow>`
        SELECT payload_json
        FROM exodus_threads
        WHERE thread_id = ${threadId}
        LIMIT 1
      `;
    const threadRow = threadRows[0];
    if (!threadRow) {
      return yield* new ProjectionStoreThreadNotFoundError({ threadId });
    }
    const recentRuns =
      window === undefined && filter?.sinceLastCompaction !== undefined
        ? yield* runIdsSinceLastCompaction(threadId, filter.sinceLastCompaction)
        : null;
    const recentRunIds = recentRuns === null ? null : encodeIdList(recentRuns);
    const readsWholeHistory =
      (fields === undefined || fields.includes("runs")) &&
      PROMPT_NARROWING_BLOCKING_FILTERS.every((key) => filter?.[key] === undefined);
    const promptRuns = readsWholeHistory ? recentRuns : null;

    const boundedTurnItemRows: ReadonlyArray<WindowPayloadRow> =
      window === undefined
        ? yield* queryFilteredTurnItemRows(threadId, fields, filter, promptRuns)
        : yield* readWindowedTurnItems(threadId, window, fields);

    // Decode items once for cohort ids and projection; repeated parsing duplicates retained tool output.
    const decodedTurnItems = yield* decodeRows(
      decodeTurnItemPayload,
      threadId,
    )(boundedTurnItemRows);
    const storedTurnItems = decodedTurnItems.map((item, index) => {
      const row = boundedTurnItemRows[index]!;
      return row.work_last_id == null ||
        row.work_item_count == null ||
        row.work_last_ordinal == null
        ? item
        : {
            ...item,
            deferredWork: {
              cursor: encodeThreadHistoryCursor({
                snapshotSequence: 0,
                sourceThreadId: threadId,
                sourceItemId: TurnItemId.make(row.work_last_id),
                position: row.work_last_ordinal,
                inclusive: true,
              }),
              itemCount: row.work_item_count,
              lastOrdinal: row.work_last_ordinal,
            },
          };
    });

    const windowed =
      window === undefined
        ? undefined
        : {
            window,
            ...(yield* readWindowedCohorts({ threadId, window, fields, storedTurnItems })),
          };

    const [thread, rows] = yield* Effect.all([
      decodeThreadPayload(threadRow.payload_json),
      windowed === undefined
        ? queryFilteredTableRows({ threadId, fields, filter, recentRunIds })
        : queryWindowedTableRows(deps, {
            threadId,
            window: windowed.window,
            fields,
            cohorts: windowed.cohorts,
          }),
    ]);
    return { thread, rows, promptRuns, storedTurnItems };
  });
}

export function makeCanonicalProjection(deps: CanonicalDeps) {
  const records = makeCanonicalRecordQueries(deps);
  const { commandTurnItems } = records;
  const readCanonicalRows = makeCanonicalRowReader(deps, records);
  const readMessageOrdinals = makeMessageOrdinalReader(deps.sql);
  const readCanonicalProjection = Effect.fn("ProjectionStore.readCanonicalProjection")(
    function* (
      threadId: ThreadId,
      window?: ProjectionWindow,
      fields?: ReadonlyArray<ProjectionRecordField>,
      filter?: ProjectionRecordFilter,
    ) {
      const { thread, rows, promptRuns, storedTurnItems } = yield* readCanonicalRows(
        threadId,
        window,
        fields,
        filter,
      );
      const [
        runRows,
        attemptRows,
        nodeRows,
        subagentRows,
        providerSessionRows,
        providerThreadRows,
        providerTurnRows,
        runtimeRequestRows,
        messageRows,
        checkpointScopeRows,
        checkpointRows,
        contextHandoffRows,
        contextTransferRows,
      ] = rows;
      const [
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages,
        checkpointScopes,
        checkpoints,
        contextHandoffs,
        contextTransfers,
      ] = yield* Effect.all([
        decodeRows(decodeRunPayload, threadId)(runRows),
        decodeRows(decodeRunAttemptPayload, threadId)(attemptRows),
        decodeRows(decodeNodePayload, threadId)(nodeRows),
        decodeRows(decodeSubagentPayload, threadId)(subagentRows),
        decodeRows(decodeProviderSessionPayload, threadId)(providerSessionRows),
        decodeRows(decodeProviderThreadPayload, threadId)(providerThreadRows),
        decodeRows(decodeProviderTurnPayload, threadId)(providerTurnRows),
        decodeRows(decodeRuntimeRequestPayload, threadId)(runtimeRequestRows),
        decodeRows(decodeMessagePayload, threadId)(messageRows),
        decodeRows(decodeCheckpointScopePayload, threadId)(checkpointScopeRows),
        decodeRows(decodeCheckpointPayload, threadId)(checkpointRows),
        decodeRows(decodeContextHandoffPayload, threadId)(contextHandoffRows),
        decodeRows(decodeContextTransferPayload, threadId)(contextTransferRows),
      ]);
      const turnItems =
        promptRuns === null || (fields !== undefined && !fields.includes("turnItems"))
          ? storedTurnItems
          : yield* commandTurnItems(threadId, runs, promptRuns);
      const messageOrdinals = yield* readMessageOrdinals({
        threadId,
        window,
        fields,
        filter,
        promptRuns,
        messages,
      });
      const orderedMessages = sortMessagesByTurnItemOrder(messages, turnItems, messageOrdinals);
      return {
        thread,
        runs,
        attempts,
        nodes,
        subagents,
        providerSessions,
        providerThreads,
        providerTurns,
        runtimeRequests,
        messages: orderedMessages,
        turnItems,
        checkpointScopes,
        checkpoints,
        contextHandoffs,
        contextTransfers,
        visibleTurnItems: [],
        updatedAt: thread.updatedAt,
      } satisfies ExecutionThreadProjection;
    },
    (effect, threadId, _window?, _fields?, _filter?) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({
                threadId,
                cause,
              }),
        ),
      ),
  );

  return { readCanonicalProjection } as const;
}
