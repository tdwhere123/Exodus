import { TurnItemId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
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
  decodePlanJson,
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

type LatestTodoListRow = {
  readonly plan_id: string;
  readonly run_id: string;
  readonly provider_thread_id: string | null;
  readonly last_plan_id: string;
};

interface WindowedCohorts {
  readonly runIds: string;
  readonly nodeIds: string;
  readonly providerThreadIds: string;
  readonly providerTurnIds: string;
  readonly messageIds: string;
  readonly planIds: string;
  readonly checkpointIds: string;
  readonly handoffIds: string;
}

export function makeCanonicalProjection(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly sqlFragments: ProjectionSqlFragments;
  readonly retainedWindowRows: ReturnType<typeof makeRetainedHistory>["retainedWindowRows"];
  readonly presentedShellRunId: (threadId: Statement.Fragment) => Statement.Fragment;
}) {
  const { sql, sqlFragments, retainedWindowRows, presentedShellRunId } = deps;
  const { liveNodesIndex: LIVE_NODES_INDEX, todoListOfSettledRun } = sqlFragments;
  const {
    runIdsSinceLastCompaction,
    commandTurnItems,
    queryFilteredTurnItemRows,
    queryFilteredTableRows,
  } = makeCanonicalRecordQueries({ sql, sqlFragments });

  const readWindowedTurnItems = Effect.fnUntraced(function* (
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
      CROSS JOIN orchestration_v2_projection_turn_items AS item
        ON item.rowid = retained.item_rowid
      LEFT JOIN deferred_work deferred ON deferred.run_id = item.run_id
        AND deferred.first_ordinal = item.ordinal
      LEFT JOIN orchestration_v2_projection_turn_items tail
        ON tail.turn_item_id = (
          SELECT turn_item_id FROM orchestration_v2_projection_turn_items
          WHERE thread_id = item.thread_id AND ordinal = deferred.last_ordinal
          ORDER BY turn_item_id DESC LIMIT 1
        )
      ORDER BY retained.ordinal ASC, retained.turn_item_id ASC
    `;
  });

  const readWindowedCohorts = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly window: ProjectionWindow;
    readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
    readonly storedTurnItems: ReadonlyArray<OrchestrationV2TurnItem>;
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
                SELECT node_id FROM orchestration_v2_projection_nodes AS live
                  ${LIVE_NODES_INDEX}
                WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
                  AND NOT ${todoListOfSettledRun(sql`live`)}
                UNION
                SELECT root_node_id FROM orchestration_v2_projection_run_attempts
                WHERE thread_id = ${threadId} AND (
                  status IN ('pending','starting','running','waiting')
                  OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                  OR run_id = ${window.requiredRunId ?? null})
                UNION
                SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId} AND (
                  status IN ('queued','preparing','starting','running','waiting')
                  OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                  OR run_id = ${window.requiredRunId ?? null})
                UNION
                SELECT node_id FROM orchestration_v2_projection_runtime_requests
                WHERE thread_id = ${threadId} AND status IN ('pending','waiting')
                UNION
                SELECT parent_node_id FROM orchestration_v2_projection_subagents
                WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
                UNION
                SELECT node_id FROM orchestration_v2_projection_provider_turns
                WHERE thread_id = ${threadId} AND status IN ('starting','running','waiting')
                UNION
                SELECT parent.parent_node_id FROM orchestration_v2_projection_nodes AS parent
                INNER JOIN retained ON parent.node_id = retained.node_id
                WHERE parent.thread_id = ${threadId} AND parent.parent_node_id IS NOT NULL
              )
              -- Sort IDs before fetching bodies, so large payloads never enter
              -- SQLite's temporary sort. The node read restores this order by key.
              SELECT retained.node_id
              FROM retained
              LEFT JOIN orchestration_v2_projection_nodes AS node
                ON node.node_id = retained.node_id AND node.thread_id = ${threadId}
              WHERE retained.node_id IS NOT NULL
              ORDER BY COALESCE(node.started_at, ''), retained.node_id ASC
            `).map((row) => row.node_id),
          );

    // A newer completion must keep an older active list from resurfacing after paging.
    const [latestTodoList] =
      fields !== undefined &&
      !fields.some((field) => field === "plans" || field === "runs" || field === "providerThreads")
        ? []
        : yield* sql<LatestTodoListRow>`
            WITH latest_owner AS MATERIALIZED (
              SELECT plan.plan_id, owner.run_id, owner.provider_thread_id
              FROM orchestration_v2_projection_plans AS plan
              INNER JOIN orchestration_v2_projection_runs AS owner
                ON owner.thread_id = plan.thread_id AND owner.run_id = plan.run_id
              WHERE plan.thread_id = ${threadId}
                AND plan.kind = 'todo_list' AND plan.status <> 'superseded'
              ORDER BY owner.ordinal DESC, plan.plan_id DESC
              LIMIT 1
            )
            SELECT COALESCE(CASE WHEN EXISTS (
              SELECT 1 FROM orchestration_v2_projection_plans
              WHERE thread_id = ${threadId} AND run_id = owner.run_id
                AND kind = 'todo_list' AND status <> 'superseded'
                AND plan_id <> owner.plan_id
            ) THEN (
              -- Plan UUIDs cannot order replacements within a run.
              SELECT plan.plan_id
              FROM orchestration_v2_projection_turn_items AS item
              CROSS JOIN orchestration_v2_projection_plans AS plan
                ON plan.plan_id = json_extract(item.payload_json, '$.planId')
              WHERE item.run_id = owner.run_id AND item.thread_id = ${threadId}
                AND item.type = 'todo_list'
                AND plan.run_id = owner.run_id AND plan.thread_id = ${threadId}
                AND plan.kind = 'todo_list' AND plan.status <> 'superseded'
              ORDER BY item.ordinal DESC
              LIMIT 1
            ) END, owner.plan_id) AS plan_id, owner.run_id, owner.provider_thread_id,
            (
              SELECT MAX(plan_id) FROM orchestration_v2_projection_plans
              WHERE thread_id = ${threadId} AND run_id = owner.run_id
            ) AS last_plan_id
            FROM latest_owner AS owner
          `;

    return {
      cohorts: {
        runIds: cohortRunIds,
        nodeIds: cohortNodeIds,
        providerThreadIds: cohortJson("providerThreadId"),
        providerTurnIds: cohortJson("providerTurnId"),
        messageIds: cohortJson("messageId"),
        planIds: cohortJson("planId"),
        checkpointIds: cohortJson("checkpointId"),
        handoffIds: cohortJson("contextHandoffId"),
      } satisfies WindowedCohorts,
      latestTodoList,
    };
  });

  const queryWindowedTableRows = (input: {
    readonly threadId: ThreadId;
    readonly window: ProjectionWindow;
    readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
    readonly cohorts: WindowedCohorts;
    readonly latestTodoList: LatestTodoListRow | undefined;
  }) => {
    const { threadId, window, fields, cohorts, latestTodoList } = input;
    return Effect.all([
      fields !== undefined && !fields.includes("runs")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runs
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
                -- Queued or cancelled turns must not hide the latest actual session.
                OR run_id = ${latestTodoList?.run_id ?? null}
                OR run_id = (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND provider_thread_id IS NOT NULL
                    AND json_extract(payload_json, '$.startedAt') IS NOT NULL
                    AND ${latestTodoList?.plan_id ?? null} IS NOT NULL
                  ORDER BY ordinal DESC
                  LIMIT 1
                ))
            ORDER BY ordinal ASC
          `,
      fields !== undefined && !fields.includes("attempts")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_run_attempts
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
            CROSS JOIN orchestration_v2_projection_nodes AS node
              ON node.node_id = retained.value
            WHERE node.thread_id = ${threadId}
          `.pipe(
            Effect.map((rows) => rows.toSorted((left, right) => left.position - right.position)),
          ),
      fields !== undefined && !fields.includes("subagents")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_subagents
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR parent_node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY COALESCE(started_at, ''), subagent_id ASC
          `,
      fields !== undefined && !fields.includes("providerSessions")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT DISTINCT sessions.payload_json
            FROM orchestration_v2_projection_provider_sessions AS sessions
            INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            LEFT JOIN orchestration_v2_projection_provider_threads AS threads
              ON threads.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
              AND (sessions.status IN ('starting','running','waiting')
                OR threads.provider_thread_id IN (SELECT value FROM json_each(${cohorts.providerThreadIds})))
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `,
      fields !== undefined && !fields.includes("providerThreads")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE (thread_id = ${threadId} AND status = 'active')
              OR provider_thread_id IN (SELECT value FROM json_each(${cohorts.providerThreadIds}))
              OR owner_node_id IN (SELECT value FROM json_each(${cohorts.nodeIds}))
              OR (thread_id = ${threadId}
                AND provider_thread_id = ${latestTodoList?.provider_thread_id ?? null})
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `,
      fields !== undefined && !fields.includes("providerTurns")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId}
              AND (status IN ('starting','running','waiting')
                OR provider_turn_id IN (SELECT value FROM json_each(${cohorts.providerTurnIds}))
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY provider_thread_id ASC, ordinal ASC
          `,
      fields !== undefined && !fields.includes("runtimeRequests")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runtime_requests
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','waiting')
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds}))
                OR provider_turn_id IN (SELECT value FROM json_each(${cohorts.providerTurnIds})))
            ORDER BY created_at ASC, runtime_request_id ASC
          `,
      fields !== undefined && !fields.includes("messages")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            -- Look the window's messages up by key and the live runs' by run. One filter
            -- over the thread reads every message the thread ever had.
            SELECT payload_json FROM (
              SELECT message.payload_json, message.created_at, message.message_id
              FROM json_each(${cohorts.messageIds}) AS wanted
              CROSS JOIN orchestration_v2_projection_messages AS message
                ON message.message_id = wanted.value
              WHERE message.thread_id = ${threadId}
              UNION
              SELECT message.payload_json, message.created_at, message.message_id
              FROM orchestration_v2_projection_runs AS run
              CROSS JOIN orchestration_v2_projection_messages AS message
                ON message.run_id = run.run_id
              WHERE run.thread_id = ${threadId}
                AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                AND message.thread_id = ${threadId}
            )
            ORDER BY created_at ASC, message_id ASC
          `,
      fields !== undefined && !fields.includes("plans")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_plans AS plan
            WHERE plan.thread_id = ${threadId}
              AND (
                (plan.status = 'active' AND NOT ${todoListOfSettledRun(sql`plan`)})
                OR plan.plan_id = ${latestTodoList?.plan_id ?? null}
                OR plan.plan_id IN (
                  SELECT value FROM json_each(${cohorts.planIds})
                )
              )
            -- Keep the selected artifact last within its run for equal-run consumers.
            ORDER BY CASE WHEN plan_id = ${latestTodoList?.plan_id ?? null}
              THEN ${latestTodoList?.last_plan_id ?? null} ELSE plan_id END ASC,
              plan_id = ${latestTodoList?.plan_id ?? null} ASC
          `,
      fields !== undefined && !fields.includes("checkpointScopes")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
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
            SELECT payload_json FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','capturing')
                OR (run_id IS NULL AND ordinal_within_scope = 0 AND status = 'ready')
                -- The diff of the last finished turn stays in reach while a long run is at work.
                OR checkpoint_id = (
                  SELECT checkpoint_id FROM orchestration_v2_projection_checkpoints
                  WHERE thread_id = ${threadId} AND status = 'ready'
                    AND app_run_ordinal IS NOT NULL
                  ORDER BY app_run_ordinal DESC LIMIT 1
                )
                OR checkpoint_id IN (SELECT value FROM json_each(${cohorts.checkpointIds}))
                OR run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR node_id IN (SELECT value FROM json_each(${cohorts.nodeIds})))
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `,
      fields !== undefined && !fields.includes("contextHandoffs")
        ? Effect.succeed([])
        : sql<PayloadRow>`
            -- Megabytes on a long thread, and projectContextHandoffForWire drops both.
            SELECT json_remove(payload_json, '$.history', '$.delivery') AS payload_json
            FROM orchestration_v2_projection_context_handoffs AS handoff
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
            SELECT payload_json FROM orchestration_v2_projection_context_transfers
            WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
              AND (status IN ('pending','running','waiting')
                OR target_run_id IN (SELECT value FROM json_each(${cohorts.runIds}))
                OR json_extract(payload_json, '$.contextHandoffId') IN
                  (SELECT value FROM json_each(${cohorts.handoffIds})))
            ORDER BY rowid ASC
          `,
    ]);
  };

  const readMessageOrdinals = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly window: ProjectionWindow | undefined;
    readonly fields: ReadonlyArray<ProjectionRecordField> | undefined;
    readonly filter: ProjectionRecordFilter | undefined;
    readonly promptRuns: ReadonlyArray<RunId> | null;
    readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  }) {
    const { threadId, window, fields, filter, promptRuns, messages } = input;
    const messageOrdinals = new Map<string, number>();
    // Only user items can name a user message, so a user-only read needs no assistant items.
    const userOnly = messages.every((message) => message.role === "user");
    // The loaded items already order the messages when they hold every item the lookup reads.
    const loadsEveryItemOf = (type: OrchestrationV2TurnItem["type"]) =>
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
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type IN ('user_message', 'assistant_message')
          AND json_valid(payload_json)
          ${loadedMessageIds === undefined ? sql`` : sql`AND json_extract(payload_json, '$.messageId') IN (SELECT value FROM json_each(${encodeIdList(loadedMessageIds)}))`}
        GROUP BY json_extract(payload_json, '$.messageId')
      `;
      for (const row of rows) messageOrdinals.set(row.message_id, row.ordinal);
    }
    return messageOrdinals;
  });

  const readCanonicalProjection = Effect.fn("ProjectionStore.readCanonicalProjection")(
    function* (
      threadId: ThreadId,
      window?: ProjectionWindow,
      fields?: ReadonlyArray<ProjectionRecordField>,
      filter?: ProjectionRecordFilter,
    ) {
      const threadRows = yield* sql<PayloadRow>`
        SELECT payload_json
        FROM orchestration_v2_projection_threads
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

      const [
        thread,
        [
          runRows,
          attemptRows,
          nodeRows,
          subagentRows,
          providerSessionRows,
          providerThreadRows,
          providerTurnRows,
          runtimeRequestRows,
          messageRows,
          planRows,
          checkpointScopeRows,
          checkpointRows,
          contextHandoffRows,
          contextTransferRows,
        ],
      ] = yield* Effect.all([
        decodeThreadPayload(threadRow.payload_json),
        windowed === undefined
          ? queryFilteredTableRows({ threadId, fields, filter, recentRunIds })
          : queryWindowedTableRows({
              threadId,
              window: windowed.window,
              fields,
              cohorts: windowed.cohorts,
              latestTodoList: windowed.latestTodoList,
            }),
      ]);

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
        plans,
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
        decodeRows(decodePlanJson, threadId)(planRows),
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
        plans,
        turnItems,
        checkpointScopes,
        checkpoints,
        contextHandoffs,
        contextTransfers,
        visibleTurnItems: [],
        updatedAt: thread.updatedAt,
      } satisfies OrchestrationV2ThreadProjection;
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
