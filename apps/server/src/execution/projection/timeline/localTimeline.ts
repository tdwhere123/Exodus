import {
  NodeId,
  RunId,
  type ProjectId,
  type ThreadId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionProjectedTurnItem,
  ExecutionRun,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import { createExecutionTurnItemVisibility } from "@exodus/shared/executionTimeline";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";

import { decodeTurnItemPayload, encodeIdList, encodeTimelineSources } from "../codecs.ts";
import {
  isProjectionStoreReadError,
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  type ProjectionStoreV2Error,
} from "../errors.ts";
import {
  conversationIndexExcludedTypes,
  localTimelineRow,
  type TimelineIndex,
  type TimelineIndexItem,
  type TimelineIndexReader,
  type TimelineIndexRow,
} from "./timelineIndex.ts";
import { inheritedRunFork } from "./timelineVisibility.ts";

/**
 * A page holds the oldest matches after `afterPosition`, or with `beforePosition`,
 * the newest matches before it. `itemId` ignores both bounds.
 */
export interface ProjectionTimelinePageOptions {
  readonly afterPosition?: number;
  readonly beforePosition?: number;
  readonly itemId?: TurnItemId;
  readonly attachmentId?: string;
  readonly view?: "messages" | "activity";
  readonly sourceProjects?: ReadonlyMap<ThreadId, ProjectId | null>;
  readonly limit: number;
}

export interface ProjectionTimelinePage {
  readonly items: ReadonlyArray<ExecutionProjectedTurnItem>;
  readonly totalItems: number;
  /** Matches exist after the page. */
  readonly hasMore: boolean;
  /** Matches exist before the page. */
  readonly hasEarlier: boolean;
}

export type HiddenTimelineCandidate = {
  readonly turn_item_id: string;
  readonly run_id: string;
  readonly node_id: string | null;
  readonly type: ExecutionTurnItem["type"];
  readonly ordinal: number;
  readonly input_intent: NonNullable<TimelineIndexItem["inputIntent"]> | null;
};

export interface LocalTimeline {
  readonly records: Pick<ExecutionThreadProjection, "thread">;
  readonly isVisible: ReturnType<typeof createExecutionTurnItemVisibility>;
  readonly hidden: ReadonlyArray<HiddenTimelineCandidate>;
  readonly visibleBefore: (
    ordinal: number,
    itemId?: string,
  ) => Effect.Effect<number, SqlError.SqlError>;
  readonly read: (
    where: Statement.Fragment,
    limit?: Statement.Fragment,
  ) => Effect.Effect<Array<TimelineIndexItem>, SqlError.SqlError>;
}

export interface LocalTimelineDeps {
  readonly sql: SqlClient.SqlClient;
  readonly timelineIndex: TimelineIndexReader;
  readonly readThreadRecords: (
    threadId: ThreadId,
    fields: ReadonlyArray<never>,
  ) => Effect.Effect<Pick<ExecutionThreadProjection, "thread">, ProjectionStoreV2Error>;
}

function classifyHiddenRuns(input: {
  readonly hidingRuns: ReadonlyArray<{
    readonly id: RunId;
    readonly status: ExecutionRun["status"];
  }>;
  readonly superseded: ReadonlyArray<{
    readonly runId: RunId;
    readonly rootNodeId: NodeId;
    readonly status: "superseded";
  }>;
  readonly stopRequests: ReadonlyArray<{ readonly run_id: string | null }>;
}) {
  const isVisible = createExecutionTurnItemVisibility({
    runs: input.hidingRuns,
    attempts: input.superseded,
    items: input.stopRequests.map((row) => ({
      type: "run_interrupt_request" as const,
      runId: row.run_id === null ? null : RunId.make(row.run_id),
      nodeId: null,
    })),
  });
  const stoppedRuns = new Set(input.stopRequests.map((row) => row.run_id));
  const runsWithStatus = (...statuses: ReadonlyArray<ExecutionRun["status"]>) =>
    input.hidingRuns.flatMap((run) => (statuses.includes(run.status) ? [String(run.id)] : []));
  const rolledBack = runsWithStatus("rolled_back");
  const heldInput = runsWithStatus("queued", "cancelled");
  const steered = [...new Set(input.superseded.map((attempt) => String(attempt.runId)))].filter(
    (runId) => !stoppedRuns.has(runId) && !rolledBack.includes(runId),
  );
  return { isVisible, rolledBack, heldInput, steered };
}

function selectWholeTimelinePage(
  visible: ReadonlyArray<TimelineIndexRow>,
  options: ProjectionTimelinePageOptions,
  attachmentOwners: ReadonlySet<string> | undefined,
) {
  const inView = visible
    .map((row, position) => ({ ...row, position }))
    .filter((row) =>
      options.itemId === undefined
        ? options.view === "activity" ||
          ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type)
        : row.sourceItemId === options.itemId,
    )
    .filter((row) => attachmentOwners?.has(`${row.sourceThreadId}:${row.sourceItemId}`) ?? true);
  const before = options.beforePosition ?? Number.POSITIVE_INFINITY;
  const matching =
    options.itemId === undefined
      ? inView.filter(
          (row) => row.position > (options.afterPosition ?? -1) && row.position < before,
        )
      : inView;
  const page =
    options.beforePosition === undefined
      ? matching.slice(0, options.limit)
      : matching.slice(Math.max(0, matching.length - options.limit));
  const pageStart = page[0]?.position ?? (options.afterPosition ?? -1) + 1;
  return {
    page,
    totalItems: visible.length,
    hasMore:
      options.beforePosition === undefined
        ? matching.length > page.length
        : (inView.at(-1)?.position ?? -1) >= before,
    hasEarlier: (inView[0]?.position ?? Number.POSITIVE_INFINITY) < pageStart,
  };
}

function makeOpenLocalTimeline(
  deps: LocalTimelineDeps,
  CONVERSATION_INDEX_EXCLUDED_TYPES: ReturnType<typeof conversationIndexExcludedTypes>,
) {
  const { sql, timelineIndex, readThreadRecords } = deps;
  /**
   * Reads parts of a thread's own timeline without indexing all of it. Null when callers read
   * the full index instead: the thread shows fork ancestry, so its rows come from other threads,
   * or a full index of this snapshot is cached already.
   */
  const openLocalTimeline = Effect.fn("ProjectionStore.openLocalTimeline")(function* (
    threadId: ThreadId,
    includePersistentOutput = false,
  ): Effect.fn.Return<LocalTimeline | null, ProjectionStoreV2Error | SqlError.SqlError> {
    // A read that only the full index can answer left it cached, and it answers faster than
    // a window. The key is the one `readSnapshotTimelineIndex` uses.
    if (yield* timelineIndex.hasCachedSnapshot(threadId, includePersistentOutput)) return null;
    // Checked in SQL, so a fork loads no runs and no thread here before the full index does.
    const ownRowsOnly = yield* sql`
      SELECT 1 FROM exodus_threads
      WHERE thread_id = ${threadId}
        AND NOT (json_extract(payload_json, '$.forkedFrom.type') IS 'run'
          AND json_extract(payload_json, '$.lineage.sideChat') IS NOT 1)`;
    if (ownRowsOnly.length === 0) return null;
    const records = yield* readThreadRecords(threadId, []);
    if (inheritedRunFork(records.thread) !== null) return null;
    // Only these runs and attempts can hide rows, and their columns are all visibility reads.
    const [hidingRuns, superseded] = yield* Effect.all([
      sql<{ id: RunId; status: ExecutionRun["status"] }>`
        SELECT run_id AS id, status FROM exodus_runs
        WHERE thread_id = ${threadId} AND status IN ('rolled_back', 'queued', 'cancelled')`,
      sql<{ runId: RunId; rootNodeId: NodeId; status: "superseded" }>`
        SELECT run_id AS runId, root_node_id AS rootNodeId, status
        FROM exodus_run_attempts
        WHERE thread_id = ${threadId} AND status = 'superseded'`,
    ]);
    const stopRequests =
      superseded.length === 0
        ? []
        : yield* sql<{ run_id: string | null }>`
            SELECT DISTINCT run_id FROM exodus_timeline_items
            WHERE thread_id = ${threadId} AND type = 'run_interrupt_request'`;
    // Only these runs can hide rows: every row of a rolled-back run, the queued turn of a
    // queued or cancelled run, and the stop result of a replaced attempt. So the hidden rows
    // are found without reading the thread.
    const { isVisible, rolledBack, heldInput, steered } = classifyHiddenRuns({
      hidingRuns,
      superseded,
      stopRequests,
    });
    const candidateColumns = sql`item.turn_item_id, item.run_id, item.node_id, item.type,
      item.ordinal, CASE WHEN item.type = 'user_message'
        THEN json_extract(item.payload_json, '$.inputIntent') END AS input_intent`;
    const [rolledBackRows, conversationRows] = yield* Effect.all([
      rolledBack.length === 0
        ? Effect.succeed([])
        : sql<HiddenTimelineCandidate>`
            SELECT ${candidateColumns}
            FROM json_each(${encodeIdList(rolledBack)}) AS wanted
            CROSS JOIN exodus_timeline_items AS item
              INDEXED BY exodus_timeline_items_thread_run_idx
              ON item.thread_id = ${threadId} AND item.run_id = wanted.value`,
      // The conversation index holds the type and run of these rows, so only the matches are
      // fetched. Through the run index, every row of each such run would be.
      heldInput.length + steered.length === 0
        ? Effect.succeed([])
        : sql<HiddenTimelineCandidate>`
            SELECT ${candidateColumns}
            FROM exodus_timeline_items AS item
              INDEXED BY exodus_timeline_items_conversation_idx
            WHERE item.thread_id = ${threadId}
              AND item.type NOT IN ${CONVERSATION_INDEX_EXCLUDED_TYPES}
              AND ((item.type = 'user_message'
                  AND item.run_id IN (SELECT value FROM json_each(${encodeIdList(heldInput)})))
                OR (item.type = 'run_interrupt_result'
                  AND item.run_id IN (SELECT value FROM json_each(${encodeIdList(steered)}))))`,
    ]);
    const hidden = [...rolledBackRows, ...conversationRows].filter(
      (row) =>
        !isVisible({
          type: row.type,
          runId: RunId.make(row.run_id),
          nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
          ...(row.input_intent === null ? {} : { inputIntent: row.input_intent }),
        }),
    );
    /** Counts the visible rows that sort before the given ordinal and item id. */
    const visibleBefore = Effect.fn("ProjectionStore.countVisibleTimelineRows")(function* (
      ordinal: number,
      itemId = "",
    ) {
      const rows = yield* sql<{ count: number }>`
        SELECT COUNT(*) AS count FROM exodus_timeline_items
        WHERE thread_id = ${threadId} AND (ordinal, turn_item_id) < (${ordinal}, ${itemId})`;
      const hiddenBefore = hidden.filter(
        (row) =>
          row.ordinal < ordinal ||
          (row.ordinal === ordinal &&
            Buffer.compare(Buffer.from(row.turn_item_id), Buffer.from(itemId)) < 0),
      );
      return (rows[0]?.count ?? 0) - hiddenBefore.length;
    });
    return {
      records,
      isVisible,
      hidden,
      visibleBefore,
      read: (where: Statement.Fragment, limit?: Statement.Fragment) =>
        timelineIndex.readTimelineWindow(threadId, includePersistentOutput, where, limit),
    };
  });
  return openLocalTimeline;
}

function makeTurnReaders(
  sql: LocalTimelineDeps["sql"],
  CONVERSATION_INDEX_EXCLUDED_TYPES: ReturnType<typeof conversationIndexExcludedTypes>,
) {
  /** True when a visible user turn starts before the ordinal. Reads the nearest user messages. */
  const olderUserTurn = (local: LocalTimeline, ordinal: number) =>
    sql<{
      run_id: string | null;
      node_id: string | null;
      input_intent: NonNullable<TimelineIndexItem["inputIntent"]>;
    }>`
      SELECT item.run_id, item.node_id,
        json_extract(item.payload_json, '$.inputIntent') AS input_intent
      FROM exodus_timeline_items AS item
        INDEXED BY exodus_timeline_items_user_message_idx
      WHERE item.thread_id = ${local.records.thread.id} AND item.type = 'user_message'
        AND item.ordinal < ${ordinal}
        AND json_extract(item.payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
        AND json_extract(item.payload_json, '$.createdBy') = 'user'
      ORDER BY item.ordinal DESC, item.turn_item_id DESC
      LIMIT ${local.hidden.length + 1}`.pipe(
      Effect.map((rows) =>
        rows.some((row) =>
          local.isVisible({
            type: "user_message",
            runId: row.run_id === null ? null : RunId.make(row.run_id),
            nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
            inputIntent: row.input_intent,
          }),
        ),
      ),
    );

  /**
   * A notification starts a turn only as its run's first input. For each run whose first input
   * in `rows` is a notification, this finds whether an input row sits before the ordinal.
   */
  const runsStartedBefore = Effect.fn("ProjectionStore.runsStartedBefore")(function* (
    local: LocalTimeline,
    ordinal: number,
    rows: ReadonlyArray<TimelineIndexRow>,
  ) {
    const seen = new Set<string>();
    const unknown = new Set<string>();
    for (const { item } of rows) {
      if (item.runId === null) continue;
      if (item.type !== "user_message" && item.type !== "notification") continue;
      if (item.type === "notification" && !seen.has(item.runId)) unknown.add(item.runId);
      seen.add(item.runId);
    }
    if (unknown.size === 0) return new Set<string>();
    const counts = yield* sql<{ run_id: string; inputs: number }>`
      SELECT wanted.value AS run_id, (
        SELECT COUNT(*) FROM exodus_timeline_items AS input
          INDEXED BY exodus_timeline_items_conversation_idx
        WHERE input.thread_id = ${local.records.thread.id}
          AND input.ordinal >= (
            SELECT MIN(ordinal) FROM exodus_timeline_items
            WHERE run_id = wanted.value
          )
          AND input.ordinal < ${ordinal}
          AND input.type NOT IN ${CONVERSATION_INDEX_EXCLUDED_TYPES}
          AND input.type IN ('user_message', 'notification')
          AND input.run_id = wanted.value
      ) AS inputs
      FROM json_each(${encodeIdList([...unknown])}) AS wanted`;
    const isHiddenInput = (row: LocalTimeline["hidden"][number], runId: string) =>
      row.run_id === runId &&
      row.ordinal < ordinal &&
      (row.type === "user_message" || row.type === "notification");
    return new Set(
      counts.flatMap((row) =>
        row.inputs > local.hidden.filter((hidden) => isHiddenInput(hidden, row.run_id)).length
          ? [row.run_id]
          : [],
      ),
    );
  });
  return { olderUserTurn, runsStartedBefore };
}

function makeMatchLocalTimelineRows(sql: LocalTimelineDeps["sql"]) {
  /**
   * The rows `getTimelinePage` matches, cut after the first `limit + 1`, with their positions
   * in the full visible index. Reads only the rows from the start position to the page end.
   */
  const matchLocalTimelineRows = Effect.fn("ProjectionStore.matchLocalTimelineRows")(function* (
    local: LocalTimeline,
    options: ProjectionTimelinePageOptions,
    totalItems: number,
  ) {
    const threadId = local.records.thread.id;
    if (options.itemId !== undefined) {
      const found = (yield* local.read(sql`AND item.turn_item_id = ${options.itemId}`)).filter(
        local.isVisible,
      );
      const matching = yield* Effect.forEach(found, (item) =>
        local
          .visibleBefore(item.ordinal, item.id)
          .pipe(Effect.map((position) => ({ ...localTimelineRow(item), position }))),
      );
      return { matching, totalItems, hasEarlier: false };
    }
    const afterPosition = options.afterPosition ?? -1;
    const firstPosition = Math.max(afterPosition + 1, 0);
    // The row at this raw offset sorts at or before the first wanted row: hidden rows only
    // push visible rows to later offsets.
    const starts = yield* sql<{ ordinal: number }>`
      SELECT ordinal FROM exodus_timeline_items
      WHERE thread_id = ${threadId}
      ORDER BY ordinal ASC, turn_item_id ASC LIMIT 1 OFFSET ${firstPosition}`;
    const start = starts[0]?.ordinal;
    if (start === undefined) return { matching: [], totalItems, hasEarlier: false };
    const base = yield* local.visibleBefore(start);
    const hiddenAfter = local.hidden.filter((row) => row.ordinal >= start).length;
    const messagesOnly = options.view !== "activity";
    const candidates = (yield* local.read(
      messagesOnly
        ? sql`AND item.ordinal >= ${start}
            AND item.type IN ('user_message', 'assistant_message', 'proposed_plan')`
        : sql`AND item.ordinal >= ${start}`,
      sql`LIMIT ${firstPosition - base + Math.min(options.limit, totalItems) + 1 + hiddenAfter}`,
    )).filter(local.isVisible);
    const positions = new Map<string, number>();
    const last = candidates.at(-1);
    if (messagesOnly && last !== undefined) {
      const hiddenIds = new Set(local.hidden.map((row) => row.turn_item_id));
      const span = yield* sql<{ turn_item_id: string }>`
        SELECT turn_item_id FROM exodus_timeline_items
        WHERE thread_id = ${threadId} AND ordinal >= ${start} AND ordinal <= ${last.ordinal}
        ORDER BY ordinal ASC, turn_item_id ASC`;
      for (const row of span) {
        if (!hiddenIds.has(row.turn_item_id))
          positions.set(row.turn_item_id, base + positions.size);
      }
    }
    const rows = candidates.map((item, offset) => ({
      ...localTimelineRow(item),
      position: messagesOnly ? (positions.get(item.id) ?? -1) : base + offset,
    }));
    const matching = rows.filter((row) => row.position > afterPosition);
    // At most `hidden.length` of the first matches before the start are hidden.
    const hasEarlier =
      matching.length < rows.length ||
      (base > 0 &&
        (!messagesOnly ||
          (yield* local.read(
            sql`AND item.ordinal < ${start}
              AND item.type IN ('user_message', 'assistant_message', 'proposed_plan')`,
            sql`LIMIT ${local.hidden.length + 1}`,
          )).some(local.isVisible)));
    return { matching, totalItems, hasEarlier };
  });
  return matchLocalTimelineRows;
}

function makeReadLocalTimelinePage(sql: LocalTimelineDeps["sql"]) {
  const matchLocalTimelineRows = makeMatchLocalTimelineRows(sql);
  /**
   * A `getTimelinePage` page from `matchLocalTimelineRows`. A backward page reads forward from
   * ever earlier starts until it holds `limit` matches or reaches `afterPosition`.
   */
  const readLocalTimelinePage = Effect.fn("ProjectionStore.readLocalTimelinePage")(function* (
    local: LocalTimeline,
    options: ProjectionTimelinePageOptions,
  ) {
    const totals = yield* sql<{ count: number }>`
      SELECT COUNT(*) AS count FROM exodus_timeline_items
      WHERE thread_id = ${local.records.thread.id}`;
    const totalItems = (totals[0]?.count ?? 0) - local.hidden.length;
    if (options.beforePosition === undefined || options.itemId !== undefined) {
      const { matching, hasEarlier } = yield* matchLocalTimelineRows(local, options, totalItems);
      return {
        page: matching.slice(0, options.limit),
        totalItems,
        hasMore: matching.length > options.limit,
        hasEarlier,
      };
    }
    const afterPosition = options.afterPosition ?? -1;
    const end = Math.min(options.beforePosition, totalItems);
    let span = Math.max(options.limit, 1);
    while (true) {
      // The `span` positions before `end` hold at most `span` matches, so a forward read of
      // `span + 1` from the start holds all of them and shows whether any follow.
      const from = Math.max(afterPosition, end - span - 1);
      const read = yield* matchLocalTimelineRows(
        local,
        { ...options, afterPosition: from, limit: span },
        totalItems,
      );
      const before = read.matching.filter((row) => row.position < end);
      if (before.length >= options.limit || from === afterPosition) {
        const page = before.slice(Math.max(0, before.length - options.limit));
        return {
          page,
          totalItems,
          hasMore: read.matching.length > before.length,
          hasEarlier: read.hasEarlier || before.length > page.length,
        };
      }
      span *= 2;
    }
  });
  return readLocalTimelinePage;
}

function makePageMaterializers({ sql, timelineIndex }: LocalTimelineDeps) {
  /* Sub-steps of `getTimelinePage`'s transaction; inner operations own their own spans. */
  const resolveWholeTimelineIndex = Effect.fnUntraced(function* (
    threadId: ThreadId,
    sourceProjects: ReadonlyMap<ThreadId, ProjectId | null> | undefined,
  ): Effect.fn.Return<TimelineIndex, ProjectionStoreV2Error | SqlError.SqlError> {
    if (sourceProjects === undefined) {
      return yield* timelineIndex.readSnapshotTimelineIndex(threadId, false);
    }
    const projects = yield* sql<{ thread_id: ThreadId; project_id: ProjectId }>`
      SELECT thread_id, project_id FROM exodus_threads
      WHERE thread_id IN ${sql.in([...sourceProjects.keys()])} AND deleted_at IS NULL
    `;
    const permitted = new Set(
      projects
        .filter(({ thread_id, project_id }) => sourceProjects.get(thread_id) === project_id)
        .map(({ thread_id }) => thread_id),
    );
    if (!permitted.has(threadId)) {
      return yield* new ProjectionStoreReadError({
        threadId,
        cause: "Timeline target project changed.",
      });
    }
    return yield* timelineIndex.readTimelineIndex(threadId, new Set(), false, permitted);
  });

  /* Sub-step of `getTimelinePage`'s transaction to decode selected page rows. */
  const materializeTimelinePageItems = Effect.fnUntraced(function* (
    threadId: ThreadId,
    page: ReadonlyArray<TimelineIndexRow & { readonly position: number }>,
  ) {
    const sources = yield* encodeTimelineSources(
      page
        .filter((row) => row.synthetic === undefined)
        .map((row) => ({ threadId: row.sourceThreadId, id: row.sourceItemId })),
    );
    const payloads = yield* sql<{
      thread_id: string;
      turn_item_id: string;
      payload_json: string;
    }>`
      SELECT item.thread_id, item.turn_item_id, item.payload_json
      FROM exodus_timeline_items item JOIN json_each(${sources}) wanted
      ON item.thread_id = json_extract(wanted.value, '$.threadId')
        AND item.turn_item_id = json_extract(wanted.value, '$.id')`;
    const byIdentity = new Map(
      payloads.map((row) => [`${row.thread_id}:${row.turn_item_id}`, row.payload_json]),
    );
    return yield* Effect.forEach(page, (row) =>
      Effect.gen(function* () {
        if (row.synthetic !== undefined)
          return {
            position: row.position,
            sourceThreadId: row.sourceThreadId,
            sourceItemId: row.sourceItemId,
            visibility: row.visibility,
            item: row.synthetic,
          };
        const payload = byIdentity.get(`${row.sourceThreadId}:${row.sourceItemId}`);
        if (payload === undefined)
          return yield* new ProjectionStoreReadError({
            threadId,
            cause: "Timeline item disappeared during snapshot",
          });
        const item = yield* decodeTurnItemPayload(payload).pipe(
          Effect.mapError(
            (cause) => new ProjectionStoreReadError({ threadId: row.sourceThreadId, cause }),
          ),
        );
        return {
          position: row.position,
          sourceThreadId: row.sourceThreadId,
          sourceItemId: row.sourceItemId,
          visibility: row.visibility,
          item,
        };
      }),
    );
  });

  return { resolveWholeTimelineIndex, materializeTimelinePageItems };
}

export function makeLocalTimeline(deps: LocalTimelineDeps) {
  const { sql } = deps;
  const CONVERSATION_INDEX_EXCLUDED_TYPES = conversationIndexExcludedTypes(sql);
  const openLocalTimeline = makeOpenLocalTimeline(deps, CONVERSATION_INDEX_EXCLUDED_TYPES);
  const { olderUserTurn, runsStartedBefore } = makeTurnReaders(
    sql,
    CONVERSATION_INDEX_EXCLUDED_TYPES,
  );
  const readLocalTimelinePage = makeReadLocalTimelinePage(sql);
  const { resolveWholeTimelineIndex, materializeTimelinePageItems } = makePageMaterializers(deps);
  const getTimelinePage = (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ): Effect.Effect<ProjectionTimelinePage, ProjectionStoreV2Error> =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const local =
            options.attachmentId === undefined &&
            Number.isSafeInteger(options.limit) &&
            options.limit >= 0 &&
            Number.isSafeInteger(options.afterPosition ?? -1) &&
            (options.beforePosition === undefined ||
              options.beforePosition === Number.POSITIVE_INFINITY ||
              Number.isSafeInteger(options.beforePosition))
              ? yield* openLocalTimeline(threadId)
              : null;
          const sourceProjects = options.sourceProjects;
          if (
            local !== null &&
            sourceProjects !== undefined &&
            sourceProjects.get(threadId) !== local.records.thread.projectId
          ) {
            return yield* new ProjectionStoreReadError({
              threadId,
              cause: "Timeline target project changed.",
            });
          }
          const whole = Effect.gen(function* () {
            const index = yield* resolveWholeTimelineIndex(threadId, sourceProjects);
            const visible = index.visible;
            const attachmentOwners =
              options.attachmentId === undefined || visible.length === 0
                ? undefined
                : new Set(
                    (yield* sql<{ thread_id: string; turn_item_id: string }>`
                      SELECT item.thread_id, item.turn_item_id
                      FROM exodus_timeline_items AS item,
                        json_each(item.payload_json, '$.attachments') AS attachment
                      WHERE item.thread_id IN ${sql.in([...new Set(visible.map((row) => row.sourceThreadId))])}
                        AND item.type = 'user_message'
                        AND json_extract(attachment.value, '$.id') = ${options.attachmentId}`).map(
                      (row) => `${row.thread_id}:${row.turn_item_id}`,
                    ),
                  );
            return selectWholeTimelinePage(visible, options, attachmentOwners);
          });
          const { page, totalItems, hasMore, hasEarlier } =
            local === null ? yield* whole : yield* readLocalTimelinePage(local, options);
          const items = yield* materializeTimelinePageItems(threadId, page);
          return { items, totalItems, hasMore, hasEarlier };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  return {
    openLocalTimeline,
    olderUserTurn,
    runsStartedBefore,
    getTimelinePage,
  };
}
