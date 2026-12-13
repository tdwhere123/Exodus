import {
  ThreadId,
  type ContextHandoffId,
  type MessageId,
  type NodeId,
  type PlanId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunAttemptId,
  type RunId,
  type RuntimeRequestId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { IDLE_COMPACTION_TEXT } from "@exodus/contracts/execution";
import type {
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { unsentManualContinuationSource } from "@exodus/shared/orchestrationV2ManualContinuation";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  DEFERRED_COMMAND_MESSAGE_CONDITION,
  JAVASCRIPT_TRIM_WHITESPACE,
} from "../../policy/messages/deferredCommandMessage.ts";
import {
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
  decodeTurnItemPayload,
  encodeIdList,
  encodeNodePayload,
  type PayloadRow,
} from "../codecs.ts";
import {
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  type ProjectionStoreV2Error,
} from "../errors.ts";
import { inheritsForkConversation } from "../timeline/timelineVisibility.ts";
import { controlReadError, type makeControlQueries } from "./controlQueries.ts";

export interface ProjectionRecordFilter {
  readonly providerThreadIds?: ReadonlyArray<ProviderThreadId>;
  readonly providerTurnIds?: ReadonlyArray<ProviderTurnId>;
  readonly providerTurnAttemptIds?: ReadonlyArray<RunAttemptId>;
  readonly attemptIds?: ReadonlyArray<RunAttemptId>;
  readonly messageRoles?: ReadonlyArray<OrchestrationV2ConversationMessage["role"]>;
  readonly monitorNotificationsOnly?: boolean;
  /** User messages that are monitor notifications or delegated-completion wakes, through their partial index. */
  readonly delegatedTaskMessagesOnly?: true;
  readonly turnItemRunId?: RunId;
  readonly messageIds?: ReadonlyArray<MessageId>;
  readonly messageRunIds?: ReadonlyArray<RunId>;
  readonly turnItemRunIds?: ReadonlyArray<RunId | null>;
  readonly turnItemNodeIds?: ReadonlyArray<NodeId>;
  readonly runIds?: ReadonlyArray<RunId>;
  /** Without `includeLatestRun`, reads through a status index and sorts the matches, so keep it to statuses few runs hold. */
  readonly runStatuses?: ReadonlyArray<OrchestrationV2Run["status"]>;
  /** Keeps the thread's highest-ordinal run even when `runStatuses` excludes it. */
  readonly includeLatestRun?: true;
  /** The thread's N highest-ordinal runs, plus any run `runStatuses` matches. Ignores `includeLatestRun`. */
  readonly latestRunLimit?: number;
  /** Keeps the run `latestExecutedRun` picks even when `runStatuses` excludes it. Ignores `includeLatestRun`. */
  readonly includeLatestExecutedRun?: true;
  readonly providerTurnThreadIds?: ReadonlyArray<ProviderThreadId>;
  /** Only the provider turn whose token usage was updated last. */
  readonly latestProviderTurnUsageOnly?: true;
  readonly runtimeRequestStatuses?: ReadonlyArray<OrchestrationV2RuntimeRequest["status"]>;
  readonly contextHandoffIds?: ReadonlyArray<ContextHandoffId>;
  readonly contextTransferStatuses?: ReadonlyArray<OrchestrationV2ContextTransfer["status"]>;
  readonly subagentIds?: ReadonlyArray<NodeId>;
  readonly subagentRunIds?: ReadonlyArray<RunId>;
  readonly subagentChildThreadIds?: ReadonlyArray<ThreadId>;
  readonly nodeIds?: ReadonlyArray<NodeId>;
  readonly turnItemRequestIds?: ReadonlyArray<RuntimeRequestId>;
  readonly turnItemTypes?: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
  readonly turnItemStatuses?: ReadonlyArray<OrchestrationV2TurnItem["status"]>;
  readonly omitSettledLeafNodes?: boolean;
  /**
   * Skips ended subagents whose completion was acknowledged, delivered or disposed, unless their
   * run is active or `except` names them.
   */
  readonly omitSettledSubagents?: true | { readonly except: ReadonlyArray<NodeId> };
  /**
   * Also skips the provider thread of each subagent that `omitSettledSubagents: true` skips, and
   * with `omitSettledLeafNodes` its node. A provider thread that shares a provider session with
   * the thread stays.
   */
  readonly omitSettledSubagentRecords?: boolean;
  /**
   * For a compacted thread, reads attempts, nodes, messages and provider turns of the recent runs
   * and the runs named here. Turn items are the failed errors of every run and the prompts of the
   * recent, fresh-context and model-switch runs. `turnItemTypes` does not apply. A read without `runs`, or with a run or turn-item
   * filter, keeps its filtered items. Runs stay whole.
   */
  readonly sinceLastCompaction?: {
    readonly keepRunIds: ReadonlyArray<RunId>;
    /** Keeps the run that already holds this message, for a message that is sent again. */
    readonly keepMessageId: MessageId;
  };
}

export type ProjectionRecordField = Exclude<
  keyof OrchestrationV2ThreadProjection,
  "thread" | "updatedAt" | "visibleTurnItems"
>;
export type ProjectionRecords<K extends ProjectionRecordField> = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | K
>;

export type ThreadRecordLookup = <K extends ProjectionRecordField>(
  threadId: ThreadId,
  fields: ReadonlyArray<K>,
  filter?: ProjectionRecordFilter,
) => Effect.Effect<ProjectionRecords<K>, ProjectionStoreV2Error>;

export function makeDelegatedQueries(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly getThread: ReturnType<typeof makeControlQueries>["getThread"];
  readonly requireThread: ReturnType<typeof makeControlQueries>["requireThread"];
  readonly getThreadRecords: ThreadRecordLookup;
  readonly providerBatchState: Effect.Effect<
    { readonly nodeReads: Map<NodeId, string | undefined> } | undefined
  >;
}) {
  const { sql, getThread, requireThread, getThreadRecords, providerBatchState } = deps;

  const getTurnStartContext = (threadId: ThreadId, runId: RunId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const thread = yield* getThread(threadId);
          const runs = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} ORDER BY ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeRunPayload, threadId)));
          const attempts = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_run_attempts
              WHERE thread_id = ${threadId} ORDER BY run_id ASC, attempt_ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeRunAttemptPayload, threadId)));
          const nodes = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_nodes
              -- Look up the root node by key, not every node in the thread.
              INDEXED BY sqlite_autoindex_orchestration_v2_projection_nodes_1
              WHERE thread_id = ${threadId} AND node_id IN (SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} AND run_id = ${runId}) ORDER BY node_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeNodePayload, threadId)));
          // Only the completed provider-native ones are routed. A long thread holds thousands of delegated ones.
          const subagents = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_subagents
              WHERE thread_id = ${threadId} AND origin = 'provider_native' AND status = 'completed' ORDER BY subagent_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeSubagentPayload, threadId)));
          const providerThreads = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_provider_threads
              WHERE thread_id = ${threadId} ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderThreadPayload, threadId)));
          const providerTurns = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_provider_turns
              WHERE thread_id = ${threadId} ORDER BY provider_thread_id ASC, ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderTurnPayload, threadId)));
          const checkpointScopes = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
              WHERE thread_id = ${threadId} AND scope_id IN ${sql.in(nodes.flatMap((node) => (node.checkpointScopeId === null ? [] : [node.checkpointScopeId])))} ORDER BY ordinal_within_parent ASC, scope_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeCheckpointScopePayload, threadId)));
          const contextHandoffs = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_handoffs
              WHERE thread_id = ${threadId} ORDER BY rowid ASC
            `.pipe(Effect.flatMap(decodeRows(decodeContextHandoffPayload, threadId)));
          // The fork into this thread and the transfers its handoffs came from, not the thousands of delegated results.
          const contextTransfers = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_transfers
              WHERE (target_thread_id = ${threadId} AND type = 'fork')
                OR context_transfer_id IN (
                  SELECT json_extract(payload_json, '$.transferId')
                  FROM orchestration_v2_projection_context_handoffs WHERE thread_id = ${threadId}
                )
              ORDER BY rowid ASC
            `.pipe(Effect.flatMap(decodeRows(decodeContextTransferPayload, threadId)));
          const turnItems = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_turn_items
              -- Look up one run's items by key, not by walking the thread's whole history in ordinal order.
              INDEXED BY orchestration_v2_projection_turn_items_run_ordinal_idx
              WHERE thread_id = ${threadId} AND run_id = ${runId} ORDER BY ordinal ASC, turn_item_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeTurnItemPayload, threadId)));
          const providerSessions = yield* sql<PayloadRow>`
              SELECT sessions.payload_json FROM orchestration_v2_projection_provider_sessions AS sessions
              INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
                ON bindings.provider_session_id = sessions.provider_session_id
              WHERE bindings.thread_id = ${threadId}
              ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderSessionPayload, threadId)));
          const run = runs.find((source) => source.id === runId);
          const unsentSource = unsentManualContinuationSource(run, {
            runs,
            attempts,
            providerTurns,
          });
          const messageIds = [run, unsentSource].flatMap((source) =>
            source === undefined ? [] : [source.userMessageId],
          );
          // Earlier slash command turns defer context too; isSlashCommandMessage narrows the match.
          const messages = yield* sql<PayloadRow>`
              SELECT payload_json FROM (
                SELECT payload_json, created_at, message_id FROM orchestration_v2_projection_messages
                WHERE thread_id = ${threadId} AND message_id IN ${sql.in(messageIds)}
                UNION
                SELECT payload_json, created_at, message_id FROM orchestration_v2_projection_messages
                WHERE thread_id = ${threadId} AND ${sql.literal(DEFERRED_COMMAND_MESSAGE_CONDITION)}
              ) ORDER BY created_at ASC, message_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeMessagePayload, threadId)));
          // Match isCompactionCommandMessage: inspect one delimiter beyond the command,
          // so "/compact notes" is maintenance but "/compacted" remains a conversation.
          const conversation = yield* sql<{ present: number }>`
              SELECT EXISTS(
                SELECT 1 FROM orchestration_v2_projection_messages
                WHERE thread_id = ${threadId} AND role = 'user'
                    AND (lower(rtrim(substr(ltrim(json_extract(payload_json, '$.text'),
                      ${JAVASCRIPT_TRIM_WHITESPACE}), 1, ${IDLE_COMPACTION_TEXT.length + 1}),
                      ${JAVASCRIPT_TRIM_WHITESPACE})) <> ${IDLE_COMPACTION_TEXT}
                      OR json_array_length(payload_json, '$.attachments') > 0)
              ) AS present
            `;
          return {
            hasConversation:
              conversation[0]?.present === 1 ||
              inheritsForkConversation({ thread, contextTransfers, contextHandoffs }),
            thread,
            runs,
            attempts,
            nodes,
            subagents,
            providerSessions,
            providerThreads,
            providerTurns,
            messages,
            checkpointScopes,
            contextHandoffs,
            contextTransfers,
            turnItems,
          };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getTurnStartHistory = Effect.fn("ProjectionStore.getTurnStartHistory")(
    function* (threadId: ThreadId, runIds?: ReadonlyArray<RunId>) {
      const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId}
            AND type IN ('user_message','assistant_message','command_execution','error',
              'run_interrupt_result','file_change','proposed_plan')
            AND ${runIds === undefined ? sql`1` : sql`run_id IN ${sql.in(runIds)}`}
          ORDER BY ordinal ASC, turn_item_id ASC
        `;
      return yield* decodeRows(decodeTurnItemPayload, threadId)(rows);
    },
    (effect, threadId, _runIds) =>
      effect.pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause }))),
  );

  const getPendingNativeUserInputs = (threadId: ThreadId, providerTurnId: ProviderTurnId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${threadId} AND provider_turn_id = ${providerTurnId}
            AND kind = 'user_input' AND status = 'pending'
        `;
          const runtimeRequests = (yield* decodeRows(
            decodeRuntimeRequestPayload,
            threadId,
          )(rows)).filter((request) => request.responseCapability.type !== "message");
          if (runtimeRequests.length === 0) return { runtimeRequests, nodes: [], turnItems: [] };
          const nodeRows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_nodes
          WHERE thread_id = ${threadId} AND ${sql.in(
            "node_id",
            runtimeRequests.map((request) => request.nodeId),
          )}
        `;
          const itemRows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND provider_turn_id = ${providerTurnId}
            AND type = 'user_input_request'
        `;
          const requestIds = new Set(runtimeRequests.map((request) => request.id));
          return {
            runtimeRequests,
            nodes: yield* decodeRows(decodeNodePayload, threadId)(nodeRows),
            turnItems: (yield* decodeRows(decodeTurnItemPayload, threadId)(itemRows)).filter(
              (item) => item.type === "user_input_request" && requestIds.has(item.requestId),
            ),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getPlan = (threadId: ThreadId, planId: PlanId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_plans
          WHERE thread_id = ${threadId} AND plan_id = ${planId}`;
          return rows[0] === undefined ? undefined : yield* decodePlanJson(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const isNodeStored = Effect.fn("ProjectionStore.isNodeStored")(
    function* (node: OrchestrationV2ExecutionNode) {
      const payloadJson = yield* encodeNodePayload(node);
      const cache = (yield* providerBatchState)?.nodeReads;
      if (cache?.has(node.id)) return cache.get(node.id) === payloadJson;
      const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_nodes WHERE node_id = ${node.id}
        `;
      cache?.set(node.id, rows[0]?.payload_json);
      return rows[0]?.payload_json === payloadJson;
    },
    (effect, node) => effect.pipe(Effect.mapError(controlReadError(node.threadId))),
  );

  const getRuntimeRequest = (threadId: ThreadId, requestId: RuntimeRequestId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${threadId} AND runtime_request_id = ${requestId}
        `;
          return rows[0] === undefined
            ? undefined
            : yield* decodeRuntimeRequestPayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRuntimeResponseContext = (threadId: ThreadId, requestId: RuntimeRequestId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const request = yield* getRuntimeRequest(threadId, requestId);
          if (request === undefined)
            return { request, node: undefined, item: undefined, session: undefined };
          const nodeRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
          WHERE thread_id = ${threadId} AND node_id = ${request.nodeId}`;
          const itemRows =
            yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND node_id = ${request.nodeId} AND type IN ('approval_request', 'user_input_request')
            AND json_extract(payload_json, '$.requestId') = ${requestId}
          ORDER BY ordinal ASC LIMIT 1`;
          const sessionRows =
            request.responseCapability.type !== "live"
              ? []
              : yield* sql<PayloadRow>`
          SELECT session.payload_json FROM orchestration_v2_projection_provider_sessions AS session
          JOIN orchestration_v2_projection_provider_session_bindings AS binding
            ON binding.provider_session_id = session.provider_session_id
          WHERE binding.thread_id = ${threadId} AND session.provider_session_id = ${request.responseCapability.providerSessionId}`;
          return {
            request,
            node:
              nodeRows[0] === undefined
                ? undefined
                : yield* decodeNodePayload(nodeRows[0].payload_json),
            item:
              itemRows[0] === undefined
                ? undefined
                : yield* decodeTurnItemPayload(itemRows[0].payload_json),
            session:
              sessionRows[0] === undefined
                ? undefined
                : yield* decodeProviderSessionPayload(sessionRows[0].payload_json),
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRunMessage = (threadId: ThreadId, runId: RunId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`
          SELECT message.payload_json FROM orchestration_v2_projection_messages AS message
          JOIN orchestration_v2_projection_runs AS run
            ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
          WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
            AND message.thread_id = ${threadId}`;
          return rows[0] === undefined
            ? undefined
            : yield* decodeMessagePayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getDelegatedChildControls = (
    threadId: ThreadId,
    {
      taskIds,
      windowSize,
    }: { readonly taskIds: ReadonlyArray<NodeId>; readonly windowSize: number },
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const records = yield* getThreadRecords(
            threadId,
            ["messages", "subagents", "providerThreads"],
            { messageRoles: ["user"], delegatedTaskMessagesOnly: true },
          );
          // Spells migration 84's order and predicate so the window walks that index.
          const windowRows = yield* sql<PayloadRow & { readonly completed_at: string | null }>`
              SELECT payload_json, completed_at FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}
                AND status <> 'queued'
                AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL)
              ORDER BY (completed_at IS NULL) DESC, completed_at DESC, ordinal DESC, run_id DESC
              LIMIT ${windowSize}
            `;
          const window = yield* decodeRows(decodeRunPayload, threadId)(windowRows);
          const last = window.length < windowSize ? undefined : window.at(-1);
          const floorCompletedAt = windowRows.at(-1)?.completed_at ?? null;
          // A window ending in unfinished runs bounds nothing, so read the whole thread.
          const floor = floorCompletedAt === null ? undefined : last;
          const rest = yield* (
            last !== undefined && floor === undefined
              ? sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}`
              : sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}
                AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
              UNION
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} AND json_valid(payload_json)
                AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
                AND json_extract(payload_json, '$.delegatedTaskId')
                  IN (SELECT value FROM json_each(${encodeIdList(taskIds)}))
              UNION
              -- Unstarted cancelled runs are outside the window's index.
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} AND status = 'cancelled'
                ${floor === undefined ? sql`` : sql`AND (completed_at IS NULL OR completed_at >= ${floorCompletedAt})`}`
          ).pipe(Effect.flatMap(decodeRows(decodeRunPayload, threadId)));
          const runs = new Map([...window, ...rest].map((run) => [run.id, run]));
          const requested = new Set<RunId>();
          for (;;) {
            const wakeRunIds = [
              ...new Set(
                records.messages.flatMap((message) =>
                  message.runId !== null &&
                  message.delegatedCompletion !== undefined &&
                  runs.has(message.delegatedCompletion.parentRunId) &&
                  !runs.has(message.runId) &&
                  !requested.has(message.runId)
                    ? [message.runId]
                    : [],
                ),
              ),
            ];
            if (wakeRunIds.length === 0) break;
            for (const id of wakeRunIds) requested.add(id);
            const wakes = yield* getThreadRecords(threadId, ["runs"], { runIds: wakeRunIds });
            for (const run of wakes.runs) runs.set(run.id, run);
          }
          return {
            ...records,
            runs: [...runs.values()].toSorted((a, b) => a.ordinal - b.ordinal),
            runsFloor: floor,
          };
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getRun = (threadId: ThreadId, runId: RunId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireThread(threadId);
          const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runs
          WHERE run_id = ${runId} AND thread_id = ${threadId}`;
          return rows[0] === undefined ? undefined : yield* decodeRunPayload(rows[0].payload_json);
        }),
      )
      .pipe(Effect.mapError(controlReadError(threadId)));

  const getMessageCount = (threadId: ThreadId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  // Tool output reaches the export unchanged, so the bytes of its text, also inside a structured
  // result, are a floor for the export. Other stored bytes are not: decoding drops fields. A
  // rolled back run is the only way the export hides a tool row, and rows a fork inherits only
  // add to it. The output sum parses payloads, so it runs only when the tool rows exceed `limit`.
  const getTranscriptByteFloor = (threadId: ThreadId, limit: number) =>
    sql<{ bytes: number }>`
        WITH tool_rows AS (
          SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId}
            AND type IN ('command_execution', 'dynamic_tool')
            AND (run_id IS NULL OR run_id NOT IN (
              SELECT run_id FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} AND status = 'rolled_back'
            ))
        )
        SELECT CASE
          WHEN (SELECT COALESCE(SUM(octet_length(payload_json)), 0) FROM tool_rows) <= ${limit}
            THEN 0
          ELSE (
            -- json_valid is false past SQLite's nesting limit, where json_tree would fail.
            SELECT COALESCE(SUM(CASE WHEN json_valid(payload_json) THEN (
              SELECT COALESCE(SUM(octet_length(leaf.value)), 0)
              FROM json_tree(tool_rows.payload_json, '$.output') AS leaf
              WHERE leaf.type = 'text'
            ) ELSE 0 END), 0)
            FROM tool_rows
          )
        END AS bytes
      `.pipe(
      Effect.map((rows) => rows[0]?.bytes ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  const getRunCount = (threadId: ThreadId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  const getSubagentCount = (threadId: ThreadId) =>
    sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
      Effect.mapError(controlReadError(threadId)),
    );
  const listAppOwnedChildThreadIds = (threadId: ThreadId) =>
    sql<{ readonly child_thread_id: string }>`SELECT child_thread_id
        FROM orchestration_v2_projection_subagents
        WHERE thread_id = ${threadId} AND origin = 'app_owned' AND child_thread_id IS NOT NULL
        ORDER BY COALESCE(started_at, ''), subagent_id ASC`.pipe(
      Effect.map((rows) => [...new Set(rows.map((row) => ThreadId.make(row.child_thread_id)))]),
      Effect.mapError(controlReadError(threadId)),
    );
  const hasPendingDelegatedCompletion = Effect.fn("ProjectionStore.hasPendingDelegatedCompletion")(
    (childThreadId: ThreadId) =>
      sql`SELECT 1 FROM orchestration_v2_projection_subagents AS task
        LEFT JOIN orchestration_v2_projection_runs AS owner ON owner.run_id = task.run_id
        WHERE task.child_thread_id = ${childThreadId} AND task.origin = 'app_owned'
          AND (json_extract(task.payload_json, '$.result') IS NULL
            OR (task.completion_delivery_state = 'claimed'
              AND json_extract(owner.payload_json, '$.delegatedCompletion.disposition') = 'open'
              AND json_type(owner.payload_json, '$.delegatedCompletion.delivery') = 'object'))
        LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(controlReadError(childThreadId)),
      ),
  );
  const getNextTurnItemOrdinal = (threadId: ThreadId) =>
    sql<{ ordinal: number | null }>`SELECT MAX(ordinal) AS ordinal
        FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => (rows[0]?.ordinal ?? 0) + 1),
      Effect.mapError(controlReadError(threadId)),
    );

  const getTurnItem = ({
    threadId,
    itemId,
  }: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) =>
    sql<{ payload_json: string }>`SELECT payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${itemId} AND thread_id = ${threadId}`.pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.succeed(null) : decodeTurnItemPayload(rows[0].payload_json),
      ),
      Effect.mapError(controlReadError(threadId)),
    );

  const getRunProviderRecords = Effect.fn("ProjectionStore.getRunProviderRecords")(
    function* (threadId: ThreadId, runId: RunId, nodeId: NodeId) {
      const controls = yield* getThreadRecords(threadId, ["runs", "nodes"], {
        runIds: [runId],
        nodeIds: [nodeId],
      });
      const run = controls.runs[0];
      const attemptIds = run?.activeAttemptId == null ? [] : [run.activeAttemptId];
      const records = yield* getThreadRecords(
        threadId,
        ["providerThreads", "providerTurns", "attempts"],
        {
          providerThreadIds: run?.providerThreadId == null ? [] : [run.providerThreadId],
          providerTurnAttemptIds: attemptIds,
          attemptIds,
        },
      );
      const attemptTurnId = records.attempts[0]?.providerTurnId;
      if (records.providerTurns.length > 0 || attemptTurnId == null)
        return { ...controls, ...records };
      // A steered run's attempt can point at a provider turn that another attempt started.
      const { providerTurns } = yield* getThreadRecords(threadId, ["providerTurns"], {
        providerTurnIds: [attemptTurnId],
      });
      return { ...controls, ...records, providerTurns };
    },
    (effect, threadId, _runId, _nodeId) =>
      sql.withTransaction(effect).pipe(Effect.mapError(controlReadError(threadId))),
  );

  const getRunCardRecords = Effect.fn("ProjectionStore.getRunCardRecords")(
    function* (
      threadId: ThreadId,
      runId: RunId,
      nodeId: NodeId,
      cardType: "secret_request" | "link_request",
    ) {
      const records = yield* getRunProviderRecords(threadId, runId, nodeId);
      const { turnItems } = yield* getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: [cardType],
      });
      return { ...records, turnItems };
    },
    (effect, threadId) =>
      sql.withTransaction(effect).pipe(Effect.mapError(controlReadError(threadId))),
  );

  return {
    getTurnStartContext,
    getTurnStartHistory,
    getPendingNativeUserInputs,
    getPlan,
    isNodeStored,
    getRuntimeRequest,
    getRuntimeResponseContext,
    getRunMessage,
    getDelegatedChildControls,
    getRun,
    getMessageCount,
    getTranscriptByteFloor,
    getRunCount,
    getSubagentCount,
    listAppOwnedChildThreadIds,
    hasPendingDelegatedCompletion,
    getNextTurnItemOrdinal,
    getTurnItem,
    getRunProviderRecords,
    getRunCardRecords,
  };
}
