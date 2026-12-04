import {
  MessageId,
  NodeId,
  RunId,
  ThreadId as ThreadIdSchema,
  TurnItemId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  OrchestrationV2UserMessageInputIntent,
} from "@exodus/contracts/execution";
import { createOrchestrationV2TurnItemVisibility } from "@exodus/shared/orchestrationV2Timeline";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { DEFERRED_WORK_ITEM_TYPES } from "../../history/threadHistoryPaging.ts";
import { encodeIdList } from "../codecs.ts";
import {
  isProjectionStoreReadError,
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
  type ProjectionStoreV2Error,
} from "../errors.ts";
import {
  createInheritedTurnItemVisibility,
  forkInheritedRunOrdinals,
  inheritedRunFork,
  isTurnItemAtOrBeforeRun,
  makeForkMarkerTurnItem,
} from "./timelineVisibility.ts";

// Least recently used first; a few cover clients scrolling side by side without pinning every thread.
export const TIMELINE_INDEX_CACHE_LIMIT = 8;

// SQLite uses the partial conversation index of migration 082 only for this exact predicate.
export const conversationIndexExcludedTypes = (sql: SqlClient.SqlClient) =>
  sql.literal(`(${DEFERRED_WORK_ITEM_TYPES.map((type) => `'${type}'`).join(", ")})`);

export type TimelineIndexItem = Pick<
  OrchestrationV2TurnItem,
  "id" | "threadId" | "runId" | "nodeId" | "parentItemId" | "type" | "status" | "ordinal"
> & {
  readonly inputIntent?: Extract<OrchestrationV2TurnItem, { type: "user_message" }>["inputIntent"];
  readonly createdBy?: "user" | "agent" | "system";
  readonly messageId?: MessageId;
  readonly runStatus?: string | undefined;
  readonly attemptId?: string | null;
  readonly attemptStatus?: string | null;
  readonly persistentOutput?: boolean;
  readonly deferredWork?: OrchestrationV2TurnItem["deferredWork"];
};

export type TimelineIndexRow = {
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly item: TimelineIndexItem;
  readonly synthetic?: OrchestrationV2TurnItem;
};

export type TimelineIndex = {
  readonly records: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts"> | null;
  /** The thread and every fork source the index read. */
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly local: ReadonlyArray<TimelineIndexRow>;
  readonly visible: ReadonlyArray<TimelineIndexRow>;
};

export interface TimelineIndexDeps {
  readonly sql: SqlClient.SqlClient;
  readonly readThreadRecords: <K extends "runs" | "attempts">(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
  ) => Effect.Effect<Pick<OrchestrationV2ThreadProjection, "thread" | K>, ProjectionStoreV2Error>;
  readonly findThreadLineage: (threadId: ThreadId) => Effect.Effect<
    {
      readonly id: ThreadId;
      readonly projectId: ProjectId;
      readonly createdAt: DateTime.Utc;
      readonly parentThreadId: ThreadId | null;
      readonly fork: { readonly threadId: ThreadId; readonly runId: RunId } | null;
    } | null,
    ProjectionStoreV2Error
  >;
}

export const localTimelineRow = (item: TimelineIndexItem): TimelineIndexRow => ({
  sourceThreadId: item.threadId,
  sourceItemId: item.id,
  visibility: "local",
  item,
});

type TimelineIndexQueryRow = {
  readonly turn_item_id: string;
  readonly run_id: string | null;
  readonly node_id: string | null;
  readonly parent_item_id: string | null;
  readonly type: OrchestrationV2TurnItem["type"];
  readonly input_intent: NonNullable<TimelineIndexItem["inputIntent"]> | null;
  readonly created_by: "user" | "agent" | "system" | null;
  readonly message_id: string | null;
  readonly status: OrchestrationV2TurnItem["status"];
  readonly ordinal: number;
  readonly attempt_id: string | null;
  readonly attempt_status: string | null;
};

function toTimelineIndexItem(
  threadId: ThreadId,
  row: TimelineIndexQueryRow,
  extra: {
    readonly runStatus: string | undefined;
    readonly persistentOutput?: boolean;
  },
): TimelineIndexItem {
  return {
    id: TurnItemId.make(row.turn_item_id),
    threadId,
    runId: row.run_id === null ? null : RunId.make(row.run_id),
    nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
    parentItemId: row.parent_item_id === null ? null : TurnItemId.make(row.parent_item_id),
    type: row.type,
    status: row.status,
    ordinal: row.ordinal,
    runStatus: extra.runStatus,
    attemptId: row.attempt_id,
    attemptStatus: row.attempt_status,
    ...(extra.persistentOutput === undefined ? {} : { persistentOutput: extra.persistentOutput }),
    ...(row.input_intent === null ? {} : { inputIntent: row.input_intent }),
    ...(row.created_by === null ? {} : { createdBy: row.created_by }),
    ...(row.message_id === null ? {} : { messageId: MessageId.make(row.message_id) }),
  };
}

function buildInheritedForkRows(input: {
  readonly source: TimelineIndex;
  readonly fork: { readonly threadId: ThreadId; readonly runId: RunId };
  readonly createdAt: DateTime.Utc;
}): Array<TimelineIndexRow> | null {
  const sourceRecords = input.source.records;
  const sourceRun = sourceRecords?.runs.find((run) => run.id === input.fork.runId);
  if (sourceRecords === null || sourceRun === undefined) {
    return null;
  }

  const ordinals = forkInheritedRunOrdinals(sourceRecords.runs, input.createdAt);
  const isInheritedVisible = createInheritedTurnItemVisibility({
    runs: sourceRecords.runs,
    attempts: sourceRecords.attempts,
    items: input.source.local.map((row) => row.item),
  });
  return [
    ...input.source.visible.filter(
      (row) => row.item.threadId !== input.fork.threadId || row.item.type === "fork",
    ),
    ...input.source.local.filter(
      (row) =>
        isInheritedVisible(row.item) &&
        isTurnItemAtOrBeforeRun({
          itemRunId: row.item.runId,
          runOrdinalById: ordinals,
          sourceRunOrdinal: sourceRun.ordinal,
        }),
    ),
  ].map((row) => ({ ...row, visibility: "inherited" }));
}

export function makeTimelineIndex(deps: TimelineIndexDeps) {
  const { sql, readThreadRecords, findThreadLineage } = deps;
  const timelineIndexes = new Map<
    string,
    { readonly sequence: number; readonly index: TimelineIndex }
  >();

  const invalidateThread = (threadId: ThreadId) => {
    for (const [key, cached] of timelineIndexes) {
      if (cached.index.threadIds.includes(threadId)) timelineIndexes.delete(key);
    }
  };

  // Every committed projection write appends a thread event, so the newest event across the
  // index's threads identifies its snapshot; apply also drops entries for replayed writes. Call
  // inside the read transaction. Without the index hint SQLite walks every newer V2 event.
  const latestThreadEventSequence = (threadId: ThreadId, threadIds: ReadonlyArray<ThreadId>) =>
    sql<{ sequence: number }>`SELECT COALESCE(MAX(sequence), 0) AS sequence
      FROM orchestration_events INDEXED BY idx_orchestration_events_agent_stream_sequence
      WHERE application_event_version = 2
      AND aggregate_kind = 'thread' AND stream_id IN ${sql.in(threadIds)}`.pipe(
      Effect.map((rows) => rows[0]?.sequence ?? 0),
      Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
    );

  const hasCachedSnapshot = (threadId: ThreadId, includeAttempts: boolean) => {
    const cached = timelineIndexes.get(`${includeAttempts ? "work" : "plain"}:${threadId}`);
    if (cached === undefined) return Effect.succeed(false);
    return latestThreadEventSequence(threadId, cached.index.threadIds).pipe(
      Effect.map((sequence) => sequence === cached.sequence),
    );
  };

  const readTimelineIndex: (
    threadId: ThreadId,
    seen: ReadonlySet<ThreadId>,
    includeAttempts?: boolean,
    allowedSourceThreadIds?: ReadonlySet<ThreadId>,
  ) => Effect.Effect<TimelineIndex, ProjectionStoreV2Error> = Effect.fn(
    "ProjectionStore.readTimelineIndex",
  )(
    function* (
      threadId: ThreadId,
      seen: ReadonlySet<ThreadId>,
      includeAttempts = false,
      allowedSourceThreadIds?: ReadonlySet<ThreadId>,
    ) {
      const includeLocal = allowedSourceThreadIds?.has(threadId) !== false;
      const records = includeLocal
        ? yield* readThreadRecords(threadId, ["runs", "attempts"])
        : null;
      const lineage = records === null ? yield* findThreadLineage(threadId) : null;
      if (records === null && lineage === null)
        return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      const rows = includeLocal
        ? yield* sql<TimelineIndexQueryRow>`SELECT item.turn_item_id, item.run_id, item.node_id, item.parent_item_id, item.type, item.status, item.ordinal,
          ${includeAttempts ? sql`attempt.attempt_id` : sql`NULL`} AS attempt_id,
          ${includeAttempts ? sql`attempt.status` : sql`NULL`} AS attempt_status,
          CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.inputIntent') END AS input_intent,
          CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.createdBy') END AS created_by,
          CASE WHEN item.type IN ('user_message', 'assistant_message') THEN json_extract(item.payload_json, '$.messageId') END AS message_id
        FROM orchestration_v2_projection_turn_items AS item
        ${
          includeAttempts
            ? sql`LEFT JOIN orchestration_v2_projection_nodes AS node ON node.node_id = item.node_id
        LEFT JOIN orchestration_v2_projection_run_attempts AS attempt ON attempt.attempt_id = (
          SELECT attempt_id FROM orchestration_v2_projection_run_attempts
          WHERE run_id = item.run_id AND root_node_id = COALESCE(node.root_node_id, item.node_id)
          ORDER BY attempt_ordinal DESC LIMIT 1
        )`
            : sql``
        }
        WHERE item.thread_id = ${threadId}
        ORDER BY item.ordinal ASC, item.turn_item_id ASC`
        : [];
      const runs = records?.runs ?? [];
      const runStatuses = new Map(runs.map((run) => [String(run.id), run.status]));
      const items = rows.map((row) =>
        toTimelineIndexItem(threadId, row, {
          runStatus: row.run_id === null ? undefined : runStatuses.get(row.run_id),
        }),
      );
      const local = items.map(localTimelineRow);
      const isVisible = createOrchestrationV2TurnItemVisibility({
        runs,
        attempts: records?.attempts ?? [],
        items,
      });
      const visible = local.filter((row) => isVisible(row.item));
      const forkPoint =
        records === null
          ? lineage
          : { fork: inheritedRunFork(records.thread), createdAt: records.thread.createdAt };
      if (
        forkPoint?.fork == null ||
        seen.has(forkPoint.fork.threadId) ||
        allowedSourceThreadIds?.size === 1
      )
        return { records, threadIds: [threadId], local, visible };
      const { fork, createdAt } = forkPoint;
      const source = yield* readTimelineIndex(
        fork.threadId,
        new Set([...seen, threadId]),
        includeAttempts,
        allowedSourceThreadIds,
      ).pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
      if (source === null) return { records, threadIds: [threadId, fork.threadId], local, visible };
      const includeSource = allowedSourceThreadIds?.has(fork.threadId) !== false;
      const builtInherited = buildInheritedForkRows({ source, fork, createdAt });
      let inherited = builtInherited ?? [];
      if (builtInherited === null && !includeSource && source.visible.length > 0) {
        // A denied intermediate fork can connect independently authorized history. A run
        // existence check applies the fork boundary without loading the denied thread's runs.
        const [runExists] = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id = ${fork.threadId} AND run_id = ${fork.runId}`;
        if (runExists !== undefined) inherited = [...source.visible];
      }
      if (records !== null && includeSource) {
        const marker = makeForkMarkerTurnItem({
          targetProjection: records,
          sourceThreadId: fork.threadId,
          sourceRunId: fork.runId,
        });
        inherited.push({
          sourceThreadId: fork.threadId,
          sourceItemId: marker.id,
          visibility: "synthetic",
          item: marker,
          synthetic: marker,
        });
      }
      return {
        records,
        threadIds: [threadId, ...source.threadIds],
        local,
        visible: [...inherited, ...visible],
      };
    },
    (effect, threadId, _seen) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      ),
  );

  const readSnapshotTimelineIndex = Effect.fn("ProjectionStore.readSnapshotTimelineIndex")(
    function* (threadId: ThreadId, includeAttempts: boolean) {
      const key = `${includeAttempts ? "work" : "plain"}:${threadId}`;
      const cached = timelineIndexes.get(key);
      const index =
        cached !== undefined &&
        (yield* latestThreadEventSequence(threadId, cached.index.threadIds)) === cached.sequence
          ? cached.index
          : yield* readTimelineIndex(threadId, new Set(), includeAttempts);
      const sequence =
        index === cached?.index
          ? cached.sequence
          : yield* latestThreadEventSequence(threadId, index.threadIds);
      timelineIndexes.delete(key);
      timelineIndexes.set(key, { sequence, index });
      const oldest = timelineIndexes.keys().next();
      if (timelineIndexes.size > TIMELINE_INDEX_CACHE_LIMIT && oldest.done !== true)
        timelineIndexes.delete(oldest.value);
      return index;
    },
  );

  /**
   * Index columns of the thread's own turn items that `where` selects, in timeline order. The
   * same columns as `readTimelineIndex`, which reads every row and stays as it is.
   */
  const readTimelineWindow = Effect.fn("ProjectionStore.readTimelineWindow")(function* (
    threadId: ThreadId,
    includePersistentOutput: boolean,
    where: Statement.Fragment,
    limit: Statement.Fragment = sql``,
  ) {
    const rows = yield* sql<
      TimelineIndexQueryRow & {
        readonly persistent_output: number;
        readonly run_status: string | null;
      }
    >`SELECT item.turn_item_id, item.run_id, item.node_id, item.parent_item_id, item.type, item.status, item.ordinal,
        run.status AS run_status,
        ${includePersistentOutput ? sql`attempt.attempt_id` : sql`NULL`} AS attempt_id,
        ${includePersistentOutput ? sql`attempt.status` : sql`NULL`} AS attempt_status,
        ${includePersistentOutput ? sql`item.inline_work_output` : sql`0`} AS persistent_output,
        CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.inputIntent') END AS input_intent,
        CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.createdBy') END AS created_by,
        CASE WHEN item.type IN ('user_message', 'assistant_message') THEN json_extract(item.payload_json, '$.messageId') END AS message_id
      FROM orchestration_v2_projection_turn_items AS item
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
      ${
        includePersistentOutput
          ? sql`LEFT JOIN orchestration_v2_projection_nodes AS node ON node.node_id = item.node_id
      LEFT JOIN orchestration_v2_projection_run_attempts AS attempt ON attempt.attempt_id = (
        SELECT attempt_id FROM orchestration_v2_projection_run_attempts
        WHERE run_id = item.run_id AND root_node_id = COALESCE(node.root_node_id, item.node_id)
        ORDER BY attempt_ordinal DESC LIMIT 1
      )`
          : sql``
      }
      WHERE item.thread_id = ${threadId} ${where}
      ORDER BY item.ordinal ASC, item.turn_item_id ASC ${limit}`;
    return rows.map((row) =>
      toTimelineIndexItem(threadId, row, {
        runStatus: row.run_status ?? undefined,
        persistentOutput: row.persistent_output === 1,
      }),
    );
  });

  return {
    invalidateThread,
    hasCachedSnapshot,
    readTimelineIndex,
    readSnapshotTimelineIndex,
    readTimelineWindow,
  };
}

export type TimelineIndexReader = ReturnType<typeof makeTimelineIndex>;

export interface VisibleThreadTurnEntry {
  readonly threadId: ThreadId;
  readonly turnItemId: TurnItemId;
  readonly runId: RunId | null;
  readonly messageId: MessageId | null;
  readonly itemType: OrchestrationV2TurnItem["type"];
  readonly itemStatus: OrchestrationV2TurnItem["status"];
  readonly messageStreaming: boolean;
  readonly ordinal: number;
  readonly updatedAt: string;
  readonly rawTimestamp: string;
}

type MultiThreadRunRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly status: OrchestrationV2Run["status"];
};

type MultiThreadAttemptRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly root_node_id: string;
  readonly status: OrchestrationV2RunAttempt["status"];
};

type MultiThreadTurnItemRow = {
  readonly thread_id: string;
  readonly turn_item_id: string;
  readonly run_id: string | null;
  readonly node_id: string | null;
  readonly type: OrchestrationV2TurnItem["type"];
  readonly status: OrchestrationV2TurnItem["status"];
  readonly ordinal: number;
  readonly updated_at: string;
  readonly input_intent: OrchestrationV2UserMessageInputIntent | null;
  readonly message_id: string | null;
  readonly message_streaming: number | null;
  readonly raw_timestamp: string;
};

function pushGrouped<K, V>(map: Map<K, Array<V>>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
    return;
  }
  map.set(key, [value]);
}

function filterVisibleEntriesByThread(
  threadIds: ReadonlyArray<ThreadId>,
  runRows: ReadonlyArray<MultiThreadRunRow>,
  attemptRows: ReadonlyArray<MultiThreadAttemptRow>,
  itemRows: ReadonlyArray<MultiThreadTurnItemRow>,
): Array<VisibleThreadTurnEntry> {
  const runsByThread = new Map<
    string,
    Array<{ id: RunId; status: OrchestrationV2Run["status"] }>
  >();
  for (const row of runRows) {
    pushGrouped(runsByThread, row.thread_id, { id: RunId.make(row.run_id), status: row.status });
  }
  const attemptsByThread = new Map<
    string,
    Array<{ runId: RunId; rootNodeId: NodeId; status: OrchestrationV2RunAttempt["status"] }>
  >();
  for (const row of attemptRows) {
    pushGrouped(attemptsByThread, row.thread_id, {
      runId: RunId.make(row.run_id),
      rootNodeId: NodeId.make(row.root_node_id),
      status: row.status,
    });
  }
  const itemsByThread = new Map<string, Array<MultiThreadTurnItemRow>>();
  for (const row of itemRows) {
    pushGrouped(itemsByThread, row.thread_id, row);
  }

  const visible: Array<VisibleThreadTurnEntry> = [];
  for (const threadId of threadIds) {
    const key = String(threadId);
    const threadItems = itemsByThread.get(key) ?? [];
    if (threadItems.length === 0) continue;
    const visibilityItems = threadItems.map((row) => ({
      type: row.type,
      runId: row.run_id === null ? null : RunId.make(row.run_id),
      nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
      ...(row.input_intent === null ? {} : { inputIntent: row.input_intent }),
    }));
    const isVisible = createOrchestrationV2TurnItemVisibility({
      runs: runsByThread.get(key) ?? [],
      attempts: attemptsByThread.get(key) ?? [],
      items: visibilityItems,
    });
    for (let index = 0; index < threadItems.length; index++) {
      const row = threadItems[index]!;
      if (!isVisible(visibilityItems[index]!)) continue;
      visible.push({
        threadId: ThreadIdSchema.make(row.thread_id),
        turnItemId: TurnItemId.make(row.turn_item_id),
        runId: row.run_id === null ? null : RunId.make(row.run_id),
        messageId: row.message_id === null ? null : MessageId.make(row.message_id),
        itemType: row.type,
        itemStatus: row.status,
        messageStreaming: row.message_streaming === 1,
        ordinal: row.ordinal,
        updatedAt: row.updated_at,
        rawTimestamp: row.raw_timestamp,
      });
    }
  }
  return visible;
}

/**
 * Reads visible turn-item index rows across multiple threads in one SQL transaction without
 * materializing full `payload_json` blobs, applying canonical run/attempt/interrupt visibility.
 */
export const readVisibleThreadTurnItemsInTx = Effect.fn(
  "ProjectionStore.readVisibleThreadTurnItemsInTx",
)(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
  runIds?: ReadonlyArray<RunId>,
) {
  const uniqueThreadIds = [...new Set(threadIds)];
  if (uniqueThreadIds.length === 0 || runIds?.length === 0)
    return [] as ReadonlyArray<VisibleThreadTurnEntry>;
  const encodedThreadIds = encodeIdList(uniqueThreadIds);
  const encodedRuns = runIds === undefined ? null : encodeIdList(runIds);
  const runRows = yield* sql<MultiThreadRunRow>`
    SELECT thread_id, run_id, status
    FROM orchestration_v2_projection_runs
    WHERE thread_id IN (SELECT value FROM json_each(${encodedThreadIds}))
    ${encodedRuns === null ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodedRuns}))`}
  `;
  const attemptRows = yield* sql<MultiThreadAttemptRow>`
    SELECT thread_id, run_id, root_node_id, status
    FROM orchestration_v2_projection_run_attempts
    WHERE thread_id IN (SELECT value FROM json_each(${encodedThreadIds}))
    ${encodedRuns === null ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodedRuns}))`}
  `;
  const itemRows = yield* sql<MultiThreadTurnItemRow>`
    SELECT
      item.thread_id,
      item.turn_item_id,
      item.run_id,
      item.node_id,
      item.type,
      item.status,
      item.ordinal,
      item.updated_at,
      CASE WHEN item.type = 'user_message' THEN json_extract(item.payload_json, '$.inputIntent') END AS input_intent,
      CASE WHEN item.type IN ('user_message', 'assistant_message') THEN json_extract(item.payload_json, '$.messageId') END AS message_id,
      msg.streaming AS message_streaming,
      COALESCE(
        json_extract(item.payload_json, '$.startedAt'),
        msg.created_at,
        run.requested_at,
        item.updated_at
      ) AS raw_timestamp
    FROM orchestration_v2_projection_turn_items AS item
    LEFT JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = item.thread_id
    LEFT JOIN orchestration_v2_projection_messages AS msg
      ON item.type IN ('user_message', 'assistant_message')
      AND msg.message_id = json_extract(item.payload_json, '$.messageId')
    LEFT JOIN orchestration_v2_projection_runs AS run
      ON run.run_id = item.run_id
    WHERE item.thread_id IN (SELECT value FROM json_each(${encodedThreadIds}))
      AND thread.deleted_at IS NULL
      ${encodedRuns === null ? sql`` : sql`AND item.run_id IN (SELECT value FROM json_each(${encodedRuns}))`}
    ORDER BY item.thread_id ASC, item.ordinal ASC, item.turn_item_id ASC
  `;
  return filterVisibleEntriesByThread(uniqueThreadIds, runRows, attemptRows, itemRows);
});
