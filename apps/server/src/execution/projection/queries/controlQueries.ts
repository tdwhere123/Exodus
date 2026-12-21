import {
  ThreadId,
  type MessageId,
  type ProjectId,
  type ProviderInstanceId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunAttemptId,
  type RunId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionRun, ExecutionThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { hasUserStopHold } from "../../kernel/queue/queuePolicy.ts";

import {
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
  type PayloadRow,
} from "../codecs.ts";
import {
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
} from "../errors.ts";

export interface ProjectionProviderControlTarget {
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId?: RunAttemptId;
  readonly messageId?: MessageId;
}

export type ProjectionRuntimeRecoveryState = Pick<
  ExecutionThreadProjection,
  | "thread"
  | "runs"
  | "attempts"
  | "nodes"
  | "subagents"
  | "providerSessions"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "messages"
  | "turnItems"
>;

export const controlReadError = (threadId: ThreadId) => (cause: unknown) =>
  isProjectionStoreThreadNotFoundError(cause)
    ? cause
    : new ProjectionStoreReadError({ threadId, cause });

const selectThread = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
      SELECT payload_json FROM exodus_threads
      WHERE thread_id = ${threadId}
    `.pipe(
    Effect.flatMap((rows) =>
      rows[0] === undefined ? Effect.succeed(null) : decodeThreadPayload(rows[0].payload_json),
    ),
    Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
  );

const makeRuntimeRecoveryRunsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT payload_json FROM exodus_runs AS run
              WHERE run.thread_id = ${threadId}
                AND (
                  run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  OR run.run_id = (
                    SELECT latest.run_id FROM exodus_runs AS latest
                    WHERE latest.thread_id = ${threadId}
                    ORDER BY latest.ordinal DESC LIMIT 1
                  )
                  -- Retain the latest ended run for each provider thread with lost
                  -- background work, including owners used before a handoff. An
                  -- unfinished run is read above and may prove never started.
                  OR run.run_id IN (
                    SELECT (
                      SELECT ended.run_id FROM exodus_runs AS ended
                      WHERE ended.thread_id = ${threadId}
                        AND ended.provider_thread_id = roster.provider_thread_id
                        AND ended.status NOT IN (
                          'queued', 'preparing', 'starting', 'running', 'waiting', 'rolled_back'
                        )
                        -- A run that never started (see neverStarted) owns no work.
                        AND NOT (
                          json_type(ended.payload_json, '$.startedAt') = 'null'
                          AND json_type(ended.payload_json, '$.restartContinuationOfRunId') IS NULL
                        )
                      ORDER BY ended.completed_at IS NULL DESC, ended.completed_at DESC,
                        ended.ordinal DESC
                      LIMIT 1
                    )
                    FROM exodus_runtime_threads AS roster
                    WHERE roster.thread_id = ${threadId}
                      AND CASE WHEN json_valid(roster.payload_json)
                        THEN json_array_length(roster.payload_json, '$.pendingBackgroundTasks') > 0
                        ELSE 0 END
                  )
                  OR run.run_id IN (
                    SELECT item.run_id FROM exodus_timeline_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                      AND item.status IN ('pending', 'running', 'waiting')
                      AND item.run_id IS NOT NULL
                  )
                )
              ORDER BY run.ordinal ASC
            `;

const makeRuntimeRecoveryAttemptsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT attempt.payload_json
              FROM exodus_run_attempts AS attempt
              WHERE attempt.thread_id = ${threadId}
                AND attempt.run_id IN (
                  SELECT run_id FROM exodus_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
              ORDER BY attempt.run_id ASC, attempt.attempt_ordinal ASC
            `;

const makeRuntimeRecoveryNodesQuery = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  liveNodesIndex: Statement.Fragment,
) =>
  sql<PayloadRow>`
              SELECT node.payload_json FROM exodus_execution_nodes AS node
                ${liveNodesIndex}
              WHERE node.thread_id = ${threadId}
                AND node.status IN ('pending', 'starting', 'running', 'waiting')
                AND (
                  (node.run_id IS NULL AND node.kind = 'root_turn')
                  OR node.node_id IN (
                    SELECT node_id FROM exodus_runtime_interactions
                    WHERE thread_id = ${threadId} AND status = 'pending' AND kind = 'user_input'
                  )
                  OR node.run_id IN (
                    SELECT run_id FROM exodus_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR node.node_id IN (
                    SELECT item.node_id FROM exodus_timeline_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                  OR node.node_id IN (
                    SELECT json_extract(item.payload_json, '$.subagentId')
                    FROM exodus_timeline_items AS item
                    WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(node.started_at, ''), node.node_id ASC
            `;

const makeRuntimeRecoverySubagentsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT subagent.payload_json FROM exodus_runtime_subagents AS subagent
              WHERE subagent.thread_id = ${threadId}
                AND subagent.status IN ('pending', 'starting', 'running', 'waiting')
                AND (
                  subagent.run_id IN (
                    SELECT run_id FROM exodus_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR subagent.subagent_id IN (
                    SELECT json_extract(item.payload_json, '$.subagentId')
                    FROM exodus_timeline_items AS item
                    WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(subagent.started_at, ''), subagent.subagent_id ASC
            `;

const makeRuntimeRecoveryProviderSessionsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT session.payload_json
              FROM exodus_runtime_sessions AS session
              WHERE (
                  session.provider_session_id IN (
                    SELECT binding.provider_session_id
                    FROM exodus_runtime_session_bindings AS binding
                    WHERE binding.thread_id = ${threadId}
                  )
                  AND (
                    session.status NOT IN ('stopped', 'error')
                    OR (session.status = 'error' AND CASE WHEN json_valid(session.payload_json)
                      THEN json_array_length(session.payload_json, '$.extensionStatuses') > 0
                      ELSE 0 END)
                    OR session.provider_session_id IN (
                      SELECT provider_thread.provider_session_id
                      FROM exodus_runtime_threads AS provider_thread
                      WHERE provider_thread.provider_thread_id IN (
                        SELECT run.provider_thread_id
                        FROM exodus_runs AS run
                        WHERE run.thread_id = ${threadId}
                          AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                      )
                    )
                  )
                )
                -- This thread detached it, which keeps its status. Its process
                -- did not outlive the server either, so recovery stops it.
                OR (
                  session.thread_id = ${threadId}
                  AND session.status NOT IN ('stopped', 'error')
                  AND NOT EXISTS (
                    SELECT 1 FROM exodus_runtime_session_bindings AS binding
                    WHERE binding.provider_session_id = session.provider_session_id
                  )
                )
              ORDER BY session.updated_at ASC, session.provider_session_id ASC
            `;

const makeRuntimeRecoveryProviderThreadsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT provider_thread.payload_json
              FROM exodus_runtime_threads AS provider_thread
              WHERE provider_thread.provider_thread_id IN (
                  SELECT provider_thread_id FROM exodus_runtime_threads
                  WHERE thread_id = ${threadId}
                  UNION
                  -- Start with non-null owners; a thread can have a large settled node history.
                  SELECT owned.provider_thread_id
                  FROM exodus_runtime_threads AS owned
                    INDEXED BY exodus_runtime_threads_owner_idx
                  CROSS JOIN exodus_execution_nodes AS owner
                    ON owner.node_id = owned.owner_node_id
                  WHERE owned.owner_node_id IS NOT NULL AND owner.thread_id = ${threadId}
                )
                AND (
                  provider_thread.status = 'active'
                  OR CASE WHEN json_valid(provider_thread.payload_json)
                    THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
                    ELSE 0 END
                  OR provider_thread.provider_thread_id IN (
                    SELECT run.provider_thread_id FROM exodus_runs AS run
                    WHERE run.thread_id = ${threadId}
                      AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR provider_thread.provider_thread_id IN (
                    SELECT item.provider_thread_id
                    FROM exodus_timeline_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                  -- A timeline item without a provider identity falls back to its run.
                  OR provider_thread.provider_thread_id IN (
                    SELECT run.provider_thread_id
                    FROM exodus_timeline_items AS item
                    JOIN exodus_runs AS run ON run.run_id = item.run_id
                    WHERE item.thread_id = ${threadId}
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(provider_thread.first_run_ordinal, 0), provider_thread.provider_thread_id ASC
            `;

const makeRuntimeRecoveryProviderTurnsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT provider_turn.payload_json
              FROM exodus_runtime_turns AS provider_turn
              WHERE provider_turn.thread_id = ${threadId}
                AND provider_turn.status IN ('pending', 'starting', 'running', 'waiting')
                AND (
                  provider_turn.run_attempt_id IN (
                    SELECT attempt_id FROM exodus_run_attempts
                    WHERE thread_id = ${threadId}
                      AND run_id IN (
                        SELECT run_id FROM exodus_runs
                        WHERE thread_id = ${threadId}
                          AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                      )
                  )
                  OR (
                    provider_turn.run_attempt_id IS NULL
                    AND provider_turn.node_id IN (
                      SELECT node_id FROM exodus_execution_nodes
                      WHERE thread_id = ${threadId}
                        AND run_id IS NULL
                        AND kind = 'root_turn'
                        AND status IN ('pending', 'running', 'waiting')
                    )
                  )
                )
              ORDER BY provider_turn.provider_thread_id ASC, provider_turn.ordinal ASC
            `;

const makeRuntimeRecoveryRuntimeRequestsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT payload_json FROM exodus_runtime_interactions
              WHERE thread_id = ${threadId} AND status = 'pending'
              ORDER BY created_at ASC, runtime_request_id ASC
            `;

const makeRuntimeRecoveryMessagesQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  // CROSS JOIN keeps empty run cohorts out of message history; the run index bounds each lookup.
  sql<PayloadRow>`
              SELECT message.payload_json FROM exodus_runs AS message_run
              CROSS JOIN exodus_messages AS message
                INDEXED BY exodus_messages_run_idx ON message.run_id = message_run.run_id
              WHERE message_run.thread_id = ${threadId}
                AND message_run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                AND message.thread_id = ${threadId} AND message.streaming = 1
              ORDER BY message.created_at ASC, message.message_id ASC
            `;

const makeRuntimeRecoveryTurnItemsQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<PayloadRow>`
              SELECT item.payload_json FROM exodus_timeline_items AS item
              WHERE item.thread_id = ${threadId}
                AND item.status IN ('pending', 'running', 'waiting')
                AND (
                  item.run_id IN (
                    SELECT run_id FROM exodus_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                  OR (
                    item.type = 'user_input_request'
                    AND json_extract(item.payload_json, '$.requestId') IN (
                      SELECT runtime_request_id FROM exodus_runtime_interactions
                      WHERE thread_id = ${threadId} AND status = 'pending' AND kind = 'user_input'
                    )
                  )
                  OR (
                    item.run_id IS NULL
                    AND item.node_id IN (
                      SELECT node_id FROM exodus_execution_nodes
                      WHERE thread_id = ${threadId}
                        AND run_id IS NULL
                        AND kind = 'root_turn'
                        AND status IN ('pending', 'running', 'waiting')
                    )
                  )
                )
              ORDER BY item.ordinal ASC, item.turn_item_id ASC
            `;

const makeRuntimeRecoveryQueryMap = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  liveNodesIndex: Statement.Fragment,
) => ({
  runs: makeRuntimeRecoveryRunsQuery(sql, threadId),
  attempts: makeRuntimeRecoveryAttemptsQuery(sql, threadId),
  nodes: makeRuntimeRecoveryNodesQuery(sql, threadId, liveNodesIndex),
  subagents: makeRuntimeRecoverySubagentsQuery(sql, threadId),
  providerSessions: makeRuntimeRecoveryProviderSessionsQuery(sql, threadId),
  providerThreads: makeRuntimeRecoveryProviderThreadsQuery(sql, threadId),
  providerTurns: makeRuntimeRecoveryProviderTurnsQuery(sql, threadId),
  runtimeRequests: makeRuntimeRecoveryRuntimeRequestsQuery(sql, threadId),
  messages: makeRuntimeRecoveryMessagesQuery(sql, threadId),
  turnItems: makeRuntimeRecoveryTurnItemsQuery(sql, threadId),
});

type RuntimeRecoveryQueryMap = ReturnType<typeof makeRuntimeRecoveryQueryMap>;

type RuntimeRecoveryRow = PayloadRow & { readonly section: string };

const readRuntimeRecoveryRows = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  queries: RuntimeRecoveryQueryMap,
) => {
  const sections = Object.entries(queries).map(
    ([section, query]) => sql`
      SELECT ${section} AS section, payload_json, row_number() OVER () AS position
      FROM (${query})
    `,
  );
  return sql<RuntimeRecoveryRow>`
    ${sql.join(" UNION ALL ", false)(sections)}
    ORDER BY section, position
  `;
};

const decodeRuntimeRecoveryRows = (
  rows: ReadonlyArray<RuntimeRecoveryRow>,
  threadId: ThreadId,
  queries: RuntimeRecoveryQueryMap,
) => {
  const readRows = (section: keyof typeof queries) => rows.filter((row) => row.section === section);
  return Effect.all([
    decodeRows(decodeRunPayload, threadId)(readRows("runs")),
    decodeRows(decodeRunAttemptPayload, threadId)(readRows("attempts")),
    decodeRows(decodeNodePayload, threadId)(readRows("nodes")),
    decodeRows(decodeSubagentPayload, threadId)(readRows("subagents")),
    decodeRows(decodeProviderSessionPayload, threadId)(readRows("providerSessions")),
    decodeRows(decodeProviderThreadPayload, threadId)(readRows("providerThreads")),
    decodeRows(decodeProviderTurnPayload, threadId)(readRows("providerTurns")),
    decodeRows(decodeRuntimeRequestPayload, threadId)(readRows("runtimeRequests")),
    decodeRows(decodeMessagePayload, threadId)(readRows("messages")),
    decodeRows(decodeTurnItemPayload, threadId)(readRows("turnItems")),
  ]);
};

function makeRuntimeRecoveryQueries(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly liveNodesIndex: Statement.Fragment;
}) {
  const { sql, liveNodesIndex: LIVE_NODES_INDEX } = deps;
  const getRuntimeRecoveryProjection = Effect.fn("ProjectionStore.getRuntimeRecoveryProjection")(
    function* (threadId: ThreadId) {
      const threadRows = yield* sql<PayloadRow>`
            SELECT payload_json FROM exodus_threads
            WHERE thread_id = ${threadId}
          `;
      if (threadRows[0] === undefined) {
        return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      }
      const thread = yield* decodeThreadPayload(threadRows[0].payload_json);
      // One worker round trip and one SQLite snapshot; decisions still read after the prior commit.
      const queries = makeRuntimeRecoveryQueryMap(sql, threadId, LIVE_NODES_INDEX);
      const rows = yield* readRuntimeRecoveryRows(sql, threadId, queries);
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
        turnItems,
      ] = yield* decodeRuntimeRecoveryRows(rows, threadId, queries);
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
        messages,
        turnItems,
      } satisfies ProjectionRuntimeRecoveryState;
    },
    (effect, threadId) => effect.pipe(Effect.mapError(controlReadError(threadId))),
  );
  return { getRuntimeRecoveryProjection };
}

type ControlDeps = {
  readonly sql: SqlClient.SqlClient;
  readonly liveNodesIndex: Statement.Fragment;
  readonly forkSourceThreadId: Statement.Fragment;
  readonly nodesOwningProviderThreads: (threadId: ThreadId) => Statement.Fragment;
};

function makeThreadLookups({ sql, forkSourceThreadId }: ControlDeps) {
  const getThread = Effect.fn("ProjectionStore.getThread")(function* (threadId: ThreadId) {
    const thread = yield* selectThread(sql, threadId);
    if (thread === null) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
    return thread;
  });

  const findThread = Effect.fn("ProjectionStore.findThread")((threadId: ThreadId) =>
    selectThread(sql, threadId),
  );

  const findThreadLineage = Effect.fn("ProjectionStore.findThreadLineage")(
    function* (threadId: ThreadId) {
      const [row] = yield* sql<{
        thread_id: ThreadId;
        project_id: ProjectId;
        created_at: string;
        parent_thread_id: ThreadId | null;
        fork_source_thread_id: ThreadId | null;
        fork_source_run_id: RunId | null;
      }>`
        SELECT t.thread_id, t.project_id, t.created_at,
          json_extract(t.payload_json, '$.lineage.parentThreadId') AS parent_thread_id,
          ${forkSourceThreadId} AS fork_source_thread_id,
          json_extract(t.payload_json, '$.forkedFrom.runId') AS fork_source_run_id
        FROM exodus_threads t
        WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL
      `;
      if (row === undefined) return null;
      return {
        id: row.thread_id,
        projectId: row.project_id,
        createdAt: yield* Effect.fromOption(DateTime.make(row.created_at)),
        parentThreadId: row.parent_thread_id,
        fork:
          row.fork_source_thread_id === null || row.fork_source_run_id === null
            ? null
            : { threadId: row.fork_source_thread_id, runId: row.fork_source_run_id },
      };
    },
    Effect.mapError(
      (cause) =>
        new ProjectionStoreReadError({
          threadId: ThreadId.make("thread:lineage"),
          cause,
        }),
    ),
  );

  const requireThread = Effect.fn("ProjectionStore.requireThread")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM exodus_threads WHERE thread_id = ${threadId} LIMIT 1
      `;
    if (rows.length === 0) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
  });

  return { getThread, findThread, findThreadLineage, requireThread };
}

type ThreadLookups = ReturnType<typeof makeThreadLookups>;

function makeInterruptQueries(sql: SqlClient.SqlClient, { requireThread }: ThreadLookups) {
  const hasUnpairedRunInterruptRequest = Effect.fn(
    "ProjectionStore.hasUnpairedRunInterruptRequest",
  )(
    function* (threadId: ThreadId, requestId: TurnItemId, resultId: TurnItemId) {
      const rows = yield* sql<{ pending: number }>`
        SELECT EXISTS (
          SELECT 1 FROM exodus_timeline_items
          WHERE thread_id = ${threadId} AND turn_item_id = ${requestId}
        ) AND NOT EXISTS (
          SELECT 1 FROM exodus_timeline_items
          WHERE thread_id = ${threadId} AND turn_item_id = ${resultId}
        ) AS pending
      `;
      return rows[0]?.pending === 1;
    },
    (effect, threadId, _requestId, _resultId) =>
      effect.pipe(Effect.mapError(controlReadError(threadId))),
  );

  const hasRunInterruptRequest = Effect.fn("ProjectionStore.hasRunInterruptRequest")(
    function* (threadId: ThreadId, runId: RunId) {
      yield* requireThread(threadId);
      // The literal type lets SQLite use the partial stop-request index.
      const rows = yield* sql<{ readonly found: number }>`
          SELECT 1 AS found FROM exodus_timeline_items
          WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'run_interrupt_request'
          LIMIT 1`;
      return rows.length > 0;
    },
    (effect, threadId, _runId) =>
      sql.withTransaction(effect).pipe(Effect.mapError(controlReadError(threadId))),
  );

  return { hasUnpairedRunInterruptRequest, hasRunInterruptRequest };
}

function makeActiveTurnQueries(
  { sql, nodesOwningProviderThreads }: ControlDeps,
  { requireThread }: ThreadLookups,
) {
  const getProviderControlContext = (threadId: ThreadId, target: ProjectionProviderControlTarget) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const [threadRows, turnRows, attemptRows, messageRows] = yield* Effect.all([
            sql<PayloadRow>`SELECT payload_json FROM exodus_runtime_threads
            WHERE provider_thread_id = ${target.providerThreadId} AND (
              thread_id = ${threadId}
              OR owner_node_id IN (${nodesOwningProviderThreads(threadId)})
              OR provider_thread_id IN (SELECT provider_thread_id FROM exodus_runtime_subagents WHERE thread_id = ${threadId})
            )`,
            sql<PayloadRow>`SELECT payload_json FROM exodus_runtime_turns
            WHERE thread_id = ${threadId} AND provider_turn_id = ${target.providerTurnId}`,
            target.attemptId === undefined
              ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
              : sql<PayloadRow>`SELECT payload_json FROM exodus_run_attempts
              WHERE thread_id = ${threadId} AND attempt_id = ${target.attemptId}`,
            target.messageId === undefined
              ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
              : sql<PayloadRow>`SELECT payload_json FROM exodus_messages
              WHERE thread_id = ${threadId} AND message_id = ${target.messageId}`,
          ]);
          const providerThread =
            threadRows[0] === undefined
              ? undefined
              : yield* decodeProviderThreadPayload(threadRows[0].payload_json);
          const providerTurn =
            turnRows[0] === undefined
              ? undefined
              : yield* decodeProviderTurnPayload(turnRows[0].payload_json);
          const attempt =
            attemptRows[0] === undefined
              ? undefined
              : yield* decodeRunAttemptPayload(attemptRows[0].payload_json);
          const message =
            messageRows[0] === undefined
              ? undefined
              : yield* decodeMessagePayload(messageRows[0].payload_json);
          let run: ExecutionRun | undefined;
          if (target.messageId !== undefined && providerTurn !== undefined) {
            const rows = yield* sql<PayloadRow>`SELECT payload_json FROM exodus_runs
            WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.activeAttemptId') IS ${providerTurn.runAttemptId}
            ORDER BY ordinal ASC LIMIT 1`;
            if (rows[0] !== undefined) run = yield* decodeRunPayload(rows[0].payload_json);
          }
          return { providerThread, providerTurn, attempt, message, run };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRunningTurnContext = (threadId: ThreadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`SELECT payload_json FROM exodus_runs
          WHERE thread_id = ${threadId} AND status = 'running' ORDER BY ordinal ASC LIMIT 1`;
          const run =
            rows[0] === undefined ? undefined : yield* decodeRunPayload(rows[0].payload_json);
          if (run === undefined) return { run, providerThread: undefined, providerTurn: undefined };
          const threadRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM exodus_runtime_threads WHERE provider_thread_id = ${run.providerThreadId}`;
          const turnRows = yield* sql<PayloadRow>`SELECT payload_json FROM exodus_runtime_turns
          WHERE provider_thread_id = ${run.providerThreadId}
            AND run_attempt_id = ${run.activeAttemptId}
            AND node_id = ${run.rootNodeId}
            AND status = 'running'`;
          return {
            run,
            providerThread:
              threadRows[0] === undefined
                ? undefined
                : yield* decodeProviderThreadPayload(threadRows[0].payload_json),
            providerTurn:
              turnRows[0] === undefined
                ? undefined
                : yield* decodeProviderTurnPayload(turnRows[0].payload_json),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  return { getProviderControlContext, getRunningTurnContext };
}

function makeThreadSchedulingQueries(sql: SqlClient.SqlClient, { getThread }: ThreadLookups) {
  const getThreadProviderContext = (threadId: ThreadId, targetInstanceId?: ProviderInstanceId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          const sessionRows = yield* sql<PayloadRow>`
          SELECT session.payload_json FROM exodus_runtime_sessions AS session
          JOIN exodus_runtime_session_bindings AS binding
            ON binding.provider_session_id = session.provider_session_id
          WHERE binding.thread_id = ${threadId}
          ORDER BY session.updated_at ASC, session.provider_session_id ASC
        `;
          const threadRows =
            targetInstanceId === undefined
              ? []
              : yield* sql<PayloadRow>`
          SELECT payload_json FROM exodus_runtime_threads
          WHERE provider_thread_id = ${thread.activeProviderThreadId}
             OR provider_thread_id = (
               SELECT provider_thread_id FROM exodus_runtime_threads
               WHERE thread_id = ${threadId} AND owner_node_id IS NULL
                 AND provider_instance_id = ${targetInstanceId}
               ORDER BY updated_at DESC, provider_thread_id ASC LIMIT 1
             )
          ORDER BY updated_at ASC, provider_thread_id ASC
        `;
          return {
            thread,
            providerSessions: yield* decodeRows(
              decodeProviderSessionPayload,
              threadId,
            )(sessionRows),
            providerThreads: yield* decodeRows(decodeProviderThreadPayload, threadId)(threadRows),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const canStartQueuedRun = (threadId: ThreadId, releasedPauseVersion?: number) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          if (
            hasUserStopHold(thread) ||
            thread.archivedAt !== null ||
            thread.deletedAt !== null ||
            (releasedPauseVersion !== undefined &&
              thread.queuePause?.version !== releasedPauseVersion)
          )
            return false;
          const rows = yield* sql<{ readonly ready: number }>`
          SELECT 1 AS ready
          WHERE EXISTS (SELECT 1 FROM exodus_runs
              WHERE thread_id = ${threadId} AND status = 'queued'
                AND json_extract(payload_json, '$.queueHeld') IS NOT 1)
            AND NOT EXISTS (SELECT 1 FROM exodus_runs
              WHERE thread_id = ${threadId}
                AND status IN ('preparing', 'starting', 'running', 'waiting'))`;
          return rows.length > 0;
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));
  const getHeldQueuedRuns = (threadId: ThreadId) =>
    sql<PayloadRow>`
        SELECT payload_json FROM exodus_runs
        WHERE thread_id = ${threadId} AND status = 'queued'
          AND json_extract(payload_json, '$.queueHeld') IS 1
        ORDER BY ordinal ASC
      `.pipe(
      Effect.flatMap(decodeRows(decodeRunPayload, threadId)),
      Effect.mapError(controlReadError(threadId)),
    );

  return { getThreadProviderContext, canStartQueuedRun, getHeldQueuedRuns };
}

export function makeControlQueries(deps: ControlDeps) {
  const threads = makeThreadLookups(deps);
  return {
    ...makeRuntimeRecoveryQueries(deps),
    ...threads,
    ...makeInterruptQueries(deps.sql, threads),
    ...makeActiveTurnQueries(deps, threads),
    ...makeThreadSchedulingQueries(deps.sql, threads),
  };
}
