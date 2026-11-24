import {
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type RunId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { threadPullRequestsOf } from "../../../sourceControl/threadPullRequests.ts";
import {
  isThreadHistoryUserTurn,
  THREAD_HISTORY_PAGE_POLICY,
} from "../../history/threadHistoryPaging.ts";
import {
  decodePullRequestThread,
  decodeRows,
  decodeTurnItemPayload,
  type PayloadRow,
  type PullRequestThread,
} from "../codecs.ts";
import {
  isProjectionStoreReadError,
  isProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
  type ProjectionStoreV2Error,
} from "../errors.ts";
import type { makeRetainedHistory, RetainedWindowOptions } from "../retainedHistory.ts";
import { shellSnapshotReadError } from "../shell/shellQueries.ts";
import {
  activeLocalTurnItems,
  buildVisibleTurnItems,
  inheritedRunFork,
  withLocalVisibleTurnItems,
} from "../timelineVisibility.ts";
import type { makeCanonicalProjection, ProjectionWindow } from "./canonicalProjection.ts";
import { controlReadError } from "./controlQueries.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ThreadRecordLookup,
} from "./delegatedQueries.ts";

export function makeThreadSnapshotQueries(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly schemaVersion: number;
  readonly retainedWindowRows: ReturnType<typeof makeRetainedHistory>["retainedWindowRows"];
  readonly readCanonicalProjection: ReturnType<
    typeof makeCanonicalProjection
  >["readCanonicalProjection"];
}) {
  const { sql, schemaVersion, retainedWindowRows, readCanonicalProjection } = deps;

  const resolveForkSourceWindow = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly forkedFrom: { readonly threadId: ThreadId; readonly runId: RunId };
    readonly window: ProjectionWindow;
  }) {
    const { threadId, projection, forkedFrom, window } = input;
    const historyAnchor = window.historyAnchor;
    const anchorBelongsToSource = historyAnchor?.threadId === forkedFrom.threadId;
    const rows = yield* sql<{ readonly turn_item_id: string }>`
      WITH fork_run AS (
        SELECT ordinal
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ${forkedFrom.threadId}
          AND run_id = ${forkedFrom.runId}
        LIMIT 1
      ), fork_boundary AS (
        SELECT (
          SELECT item.ordinal
          FROM orchestration_v2_projection_turn_items AS item
          WHERE item.run_id = run.run_id
          ORDER BY item.ordinal DESC
          LIMIT 1
        ) AS ordinal
        FROM orchestration_v2_projection_runs AS run
        WHERE run.thread_id = ${forkedFrom.threadId}
          AND run.ordinal <= (SELECT ordinal FROM fork_run)
          AND EXISTS (
            SELECT 1
            FROM orchestration_v2_projection_turn_items AS item
            WHERE item.run_id = run.run_id
            LIMIT 1
          )
        ORDER BY run.ordinal DESC
        LIMIT 1
      ), effective_boundary AS (
        SELECT COALESCE(
          (SELECT ordinal FROM fork_boundary),
          (
            SELECT ordinal
            FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${forkedFrom.threadId}
              AND run_id IS NULL
              AND json_extract(payload_json, '$.historyOrigin') = 'v1_import'
            ORDER BY ordinal DESC, turn_item_id DESC
            LIMIT 1
          ),
          -1
        ) AS ordinal
      )
      SELECT turn_item_id
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${forkedFrom.threadId}
        AND ordinal <= COALESCE(
          (SELECT ordinal FROM effective_boundary),
          -1
        )
        AND (
          ${anchorBelongsToSource ? 1 : 0} = 0
          OR ordinal <= COALESCE(
            (SELECT ordinal FROM orchestration_v2_projection_turn_items
             WHERE thread_id = ${forkedFrom.threadId}
               AND turn_item_id = ${historyAnchor?.itemId ?? null}
             LIMIT 1),
            (SELECT ordinal FROM effective_boundary),
            -1
          )
        )
      ORDER BY ordinal DESC, turn_item_id DESC
      LIMIT 1
    `;
    const anchor = rows[0]?.turn_item_id;
    const anchorIsInDescendant =
      historyAnchor !== undefined &&
      historyAnchor.threadId !== threadId &&
      historyAnchor.threadId !== forkedFrom.threadId;
    return {
      rowLimit: window.rowLimit,
      userTurnLimit: window.userTurnLimit,
      deferWork: window.deferWork,
      requiredRunId: forkedFrom.runId,
      forkCreatedAt: projection.thread.createdAt,
      suppressLocal: anchor === undefined || anchorIsInDescendant,
      ...(anchor === undefined || anchorIsInDescendant
        ? {}
        : { anchorItemId: TurnItemId.make(anchor) }),
      ...(historyAnchor === undefined || historyAnchor.threadId === threadId
        ? {}
        : { historyAnchor }),
    } satisfies ProjectionWindow;
  });

  const readProjection: (
    threadId: ThreadId,
    seenThreadIds: ReadonlySet<ThreadId>,
    window?: ProjectionWindow,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error> = Effect.fn(
    "ProjectionStore.readProjection",
  )(
    function* (
      threadId: ThreadId,
      seenThreadIds: ReadonlySet<ThreadId>,
      window?: ProjectionWindow,
    ) {
      const localWindow =
        window?.suppressLocal === true ||
        (window?.historyAnchor !== undefined && window.historyAnchor.threadId !== threadId)
          ? { ...window, rowLimit: 0, anchorItemId: undefined }
          : window;
      const projection = yield* readCanonicalProjection(
        threadId,
        localWindow,
        window !== undefined && seenThreadIds.size > 0
          ? ["runs", "attempts", "turnItems"]
          : undefined,
      );
      const forkedFrom = inheritedRunFork(projection.thread);
      if (forkedFrom === null || seenThreadIds.has(forkedFrom.threadId)) {
        return withLocalVisibleTurnItems(projection);
      }

      // Page unanchored local segments fully before inherited turns affect the boundary.
      if (
        window?.userTurnLimit !== undefined &&
        localWindow !== undefined &&
        localWindow.rowLimit > 0 &&
        projection.turnItems.length >= localWindow.rowLimit &&
        !projection.turnItems.some(isThreadHistoryUserTurn)
      ) {
        return withLocalVisibleTurnItems(projection);
      }

      const sourceWindow =
        window === undefined
          ? undefined
          : yield* resolveForkSourceWindow({ threadId, projection, forkedFrom, window });

      // Filled local pages need only the inherited count for cursor positions.
      // Run-forked parents still need the recursive read to include their ancestry.
      if (
        window?.userTurnLimit !== undefined &&
        window.historyAnchor === undefined &&
        seenThreadIds.size === 0 &&
        sourceWindow !== undefined &&
        activeLocalTurnItems(projection).filter((row) => isThreadHistoryUserTurn(row.item))
          .length >= Math.max(window.userTurnLimit, THREAD_HISTORY_PAGE_POLICY.maxUserTurns)
      ) {
        const counted = yield* sql<{ readonly inherited_rows: number | null }>`
          ${yield* retainedWindowRows(forkedFrom.threadId, {
            ...sourceWindow,
            rowLimit: sourceWindow.suppressLocal ? 0 : sourceWindow.rowLimit,
          })}
          SELECT CASE
            WHEN json_extract(source.payload_json, '$.forkedFrom.type') = 'run' THEN NULL
            WHEN NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs
              WHERE thread_id = source.thread_id AND run_id = ${forkedFrom.runId}
            ) THEN 0
            ELSE (SELECT COUNT(*) FROM retained)
          END AS inherited_rows
          FROM orchestration_v2_projection_threads AS source
          WHERE source.thread_id = ${forkedFrom.threadId}
        `;
        const inheritedRowCount = counted[0]?.inherited_rows ?? null;
        if (inheritedRowCount !== null) {
          return {
            ...projection,
            visibleTurnItems: buildVisibleTurnItems({
              projection,
              sourceProjection: null,
              inheritedRowCount,
            }),
          };
        }
      }

      const sourceProjection = yield* readProjection(
        forkedFrom.threadId,
        new Set([...seenThreadIds, threadId]),
        sourceWindow,
      );
      return {
        ...projection,
        visibleTurnItems: buildVisibleTurnItems({
          projection,
          sourceProjection,
        }),
      };
    },
    (effect, threadId, _seenThreadIds, _window?) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      ),
  );

  const getThreadProjection = (threadId: ThreadId) =>
    sql
      .withTransaction(readProjection(threadId, new Set()))
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getThreadRecords: ThreadRecordLookup = <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    sql.withTransaction(readCanonicalProjection(threadId, undefined, fields, filter)).pipe(
      Effect.map(
        (projection) =>
          Object.fromEntries([
            ["thread", projection.thread],
            ...fields.map((field) => [field, projection[field]]),
          ]) as ProjectionRecords<K>,
      ),
      Effect.mapError(controlReadError(threadId)),
    );

  const getThreadSnapshot = (threadId: ThreadId) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const projection = yield* getThreadProjection(threadId);
          const rows = yield* sql<{ readonly snapshot_sequence: number | null }>`
            SELECT MAX(sequence) AS snapshot_sequence
            FROM orchestration_events
            WHERE application_event_version = 2
              AND aggregate_kind = 'thread'
              AND stream_id = ${threadId}
          `;
          return {
            schemaVersion,
            snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
            projection,
          };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getThreadSnapshotWindow = (
    threadId: ThreadId,
    options: RetainedWindowOptions & { readonly anchorThreadId?: ThreadId | undefined },
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const historyAnchor =
            options.anchorItemId === undefined
              ? undefined
              : {
                  itemId: options.anchorItemId,
                  threadId:
                    options.anchorThreadId ??
                    (yield* sql<{ readonly thread_id: string }>`
                      SELECT thread_id
                      FROM orchestration_v2_projection_turn_items
                      WHERE turn_item_id = ${options.anchorItemId}
                      LIMIT 1
                    `).map((row) => ThreadId.make(row.thread_id))[0] ??
                    threadId,
                };
          const projection = yield* readProjection(threadId, new Set(), {
            rowLimit: options.rowLimit,
            userTurnLimit: options.userTurnLimit,
            deferWork: options.deferWork,
            ...(historyAnchor?.threadId === threadId ? { anchorItemId: historyAnchor.itemId } : {}),
            ...(historyAnchor === undefined ? {} : { historyAnchor }),
          });
          // Pending requests outlive their turn's window; clients read their prompt from the card.
          const retainedIds = new Set(projection.turnItems.map((item) => item.id));
          const pendingCards = (yield* decodeRows(
            decodeTurnItemPayload,
            threadId,
          )(
            yield* sql<PayloadRow>`
              SELECT item.payload_json
              FROM orchestration_v2_projection_runtime_requests AS request
              CROSS JOIN orchestration_v2_projection_turn_items AS item
                ON item.node_id = request.node_id
                AND item.type IN ('approval_request', 'user_input_request')
                AND json_extract(item.payload_json, '$.requestId') = request.runtime_request_id
              WHERE request.thread_id = ${threadId} AND request.status = 'pending'
                AND item.thread_id = ${threadId}
            `,
          )).filter((item) => !retainedIds.has(item.id));
          const windowProjection =
            pendingCards.length === 0
              ? projection
              : {
                  ...projection,
                  turnItems: [...projection.turnItems, ...pendingCards].toSorted(
                    (left, right) =>
                      left.ordinal - right.ordinal || left.id.localeCompare(right.id),
                  ),
                };
          const rows = yield* sql<{ readonly snapshot_sequence: number | null }>`
            SELECT MAX(sequence) AS snapshot_sequence
            FROM orchestration_events
            WHERE application_event_version = 2
              AND aggregate_kind = 'thread'
              AND stream_id = ${threadId}
          `;
          return {
            schemaVersion,
            snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
            projection: windowProjection,
          };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

  const getPullRequestSnapshot = Effect.fn("ProjectionStore.getPullRequestSnapshot")(function* ({
    threadId,
    unsettledOnly = false,
  }: {
    readonly threadId?: ThreadId;
    readonly unsettledOnly?: boolean;
  }) {
    const { rows, sequenceRows } = yield* sql.withTransaction(
      Effect.gen(function* () {
        const rows = yield* sql<PayloadRow>`
          SELECT t.payload_json FROM orchestration_v2_projection_threads t
          WHERE t.deleted_at IS NULL${
            threadId === undefined
              ? sql` AND t.archived_at IS NULL`
              : sql` AND t.thread_id = ${threadId}`
          }${
            unsettledOnly
              ? sql` AND json_extract(t.payload_json, '$.settledAt') IS NULL
                AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'`
              : sql``
          }
          ORDER BY t.updated_at ASC, t.thread_id ASC
        `;
        const sequenceRows = yield* sql<{ readonly snapshot_sequence: number | null }>`
          SELECT MAX(sequence) AS snapshot_sequence FROM orchestration_events
          WHERE application_event_version = 2 AND aggregate_kind = 'thread'
        `;
        return { rows, sequenceRows };
      }),
    );
    // Decode after releasing the reader, keeping rows and sequence from the same transaction.
    const threads: ReadonlyArray<PullRequestThread> = yield* Effect.forEach(rows, (row) =>
      decodePullRequestThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, pullRequests: threadPullRequestsOf(thread) })),
      ),
    );
    return { snapshotSequence: sequenceRows[0]?.snapshot_sequence ?? 0, threads };
  }, Effect.mapError(shellSnapshotReadError));

  return {
    getThreadProjection,
    getThreadRecords,
    getThreadSnapshot,
    getThreadSnapshotWindow,
    getPullRequestSnapshot,
  } as const;
}
