import type { RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { threadHtmlRenderAttachmentIds } from "../../attachments/attachmentStore.ts";
import {
  DEFERRED_WORK_ITEM_TYPES,
  THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT,
  THREAD_HISTORY_MAX_RAW_TURNS,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT,
} from "../history/threadHistoryPaging.ts";
import { parseEncodedPayload } from "./codecs.ts";
import { ProjectionStoreReadError } from "./errors.ts";
import { conversationIndexExcludedTypes } from "./timelineIndex.ts";

export interface RetainedWindowOptions {
  readonly rowLimit: number;
  readonly userTurnLimit?: number | undefined;
  readonly deferWork?: boolean | undefined;
  readonly anchorItemId?: TurnItemId | undefined;
  readonly requiredRunId?: RunId | undefined;
}

export function makeRetainedHistory(sql: SqlClient.SqlClient) {
  const CONVERSATION_INDEX_EXCLUDED_TYPES = conversationIndexExcludedTypes(sql);

  // Share selection so counting discarded ancestry preserves payload-read positions.
  const retainedWindowRows = Effect.fn("ProjectionStore.retainedWindowRows")(function* (
    threadId: ThreadId,
    window: RetainedWindowOptions & { readonly forkCreatedAt?: DateTime.Utc | undefined },
  ) {
    const eligible = sql`
              WITH eligible AS NOT MATERIALIZED (
                SELECT item.rowid AS item_rowid, item.payload_json, item.ordinal, item.turn_item_id,
                  item.run_id, item.node_id, item.type, item.status, item.inline_work_output,
                  run.status AS run_status,
                  attempt.attempt_id, attempt.status AS attempt_status
                FROM orchestration_v2_projection_turn_items AS item
                LEFT JOIN orchestration_v2_projection_runs AS run
                  ON run.run_id = item.run_id
                LEFT JOIN orchestration_v2_projection_nodes AS node
                  ON ${window.deferWork ? 1 : 0} = 1 AND node.node_id = item.node_id
                LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
                  ON ${window.deferWork ? 1 : 0} = 1 AND attempt.attempt_id = (
                    SELECT attempt_id FROM orchestration_v2_projection_run_attempts
                    WHERE run_id = item.run_id AND root_node_id = COALESCE(node.root_node_id, item.node_id)
                    ORDER BY attempt_ordinal DESC LIMIT 1
                  )
                WHERE item.thread_id = ${threadId}
                  AND item.ordinal <= COALESCE(
                    (
                      SELECT ordinal
                      FROM orchestration_v2_projection_turn_items
                      WHERE thread_id = ${threadId}
                        AND turn_item_id = ${window.anchorItemId ?? null}
                      LIMIT 1
                    ),
                    9223372036854775807
                  )
                  -- The fork cutoff below filters rewound runs; undelivered queued input stays hidden.
                  AND (
                    ${window.requiredRunId ?? null} IS NOT NULL
                    OR run.status IS NULL
                    OR run.status <> 'rolled_back'
                  )
                  AND NOT (
                    item.type = 'user_message'
                    AND (
                      COALESCE(run.status IN ('queued', 'cancelled'), 0)
                      OR (
                        run.status = 'rolled_back'
                        AND EXISTS (
                          SELECT 1
                          FROM orchestration_v2_projection_run_attempts AS attempt
                          WHERE attempt.run_id = run.run_id
                            AND attempt.status = 'cancelled'
                        )
                      )
                    )
                    AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'
                  )
                  AND (
                    ${window.requiredRunId ?? null} IS NULL
                    OR (
                      item.run_id IS NULL
                      AND EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_threads AS source_thread
                        WHERE source_thread.thread_id = item.thread_id
                          AND json_extract(source_thread.payload_json, '$.historyOrigin') = 'v1_import'
                      )
                    )
                    OR (
                      run.ordinal <= (
                        SELECT required_run.ordinal
                        FROM orchestration_v2_projection_runs AS required_run
                        WHERE required_run.thread_id = item.thread_id
                          AND required_run.run_id = ${window.requiredRunId ?? null}
                        LIMIT 1
                      )
                      AND NOT COALESCE(
                        run.status = 'rolled_back'
                          AND julianday(run.completed_at) < julianday(${
                            window.forkCreatedAt === undefined
                              ? null
                              : DateTime.formatIso(window.forkCreatedAt)
                          }),
                        0
                      )
                    )
                  )
                  AND NOT (
                    item.type = 'run_interrupt_result'
                    AND EXISTS (
                      SELECT 1
                      FROM orchestration_v2_projection_run_attempts AS attempt
                      WHERE attempt.run_id = item.run_id
                        AND attempt.root_node_id = item.node_id
                        AND attempt.status = 'superseded'
                    )
                    AND NOT EXISTS (
                      SELECT 1
                      FROM orchestration_v2_projection_turn_items AS request
                      WHERE request.thread_id = item.thread_id
                        AND request.run_id = item.run_id
                        AND request.type = 'run_interrupt_request'
                    )
                  )
              )`;
    // Resolve anchors separately: repeated CTE expansion exceeds SQLite's subquery limit.
    const anchors = yield* sql<{ readonly ordinal: number; readonly latest: number | null }>`
              ${eligible}, run_starts AS (
                -- A wake (PR watch, task completion) starts its run with a
                -- notification instead of a user message. Read the first
                -- input of each run, newest run first, and add the
                -- notifications to the user-message turn starts. A run
                -- without an eligible first input (queued, rolled back) is
                -- skipped, so it cannot hide older turns. CROSS JOIN keeps
                -- the runs as the outer loop, and each probe reads only the
                -- first rows of a run.
                SELECT start.ordinal, start.type
                FROM orchestration_v2_projection_runs AS recent_run
                CROSS JOIN eligible AS start ON start.item_rowid = (
                  SELECT first_input.rowid
                  FROM orchestration_v2_projection_turn_items AS first_input
                  WHERE first_input.run_id = recent_run.run_id
                    AND first_input.type IN ('user_message', 'notification')
                  ORDER BY first_input.ordinal
                  LIMIT 1
                )
                WHERE recent_run.thread_id = ${threadId}
                  AND recent_run.ordinal <= COALESCE(
                    (
                      SELECT anchor_run.ordinal
                      FROM orchestration_v2_projection_turn_items AS anchor_item
                      JOIN orchestration_v2_projection_runs AS anchor_run
                        ON anchor_run.run_id = anchor_item.run_id
                      WHERE anchor_item.thread_id = ${threadId}
                        AND anchor_item.turn_item_id = ${window.anchorItemId ?? null}
                      LIMIT 1
                    ),
                    9223372036854775807
                  )
                  AND ${window.userTurnLimit ?? null} IS NOT NULL
                ORDER BY recent_run.ordinal DESC
                LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
              ), turn_anchors AS (
                SELECT ordinal, payload_json
                FROM (
                  SELECT ordinal, payload_json
                  FROM eligible
                  WHERE type = 'user_message'
                    AND json_extract(payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
                    AND ${window.userTurnLimit ?? null} IS NOT NULL
                  ORDER BY ordinal DESC
                  LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                )
                UNION ALL
                SELECT ordinal, NULL FROM run_starts WHERE type = 'notification'
                ORDER BY ordinal DESC
                LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
              ), user_anchors AS (
                SELECT ordinal
                FROM turn_anchors
                WHERE json_extract(payload_json, '$.createdBy') = 'user'
                ORDER BY ordinal DESC
                LIMIT ${(window.userTurnLimit ?? 0) + 2}
              ), boundary AS (
                SELECT CASE
                  WHEN COUNT(*) >= ${(window.userTurnLimit ?? 0) + 2} THEN MIN(ordinal)
                  WHEN (SELECT COUNT(*) FROM turn_anchors) >= ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                    THEN (SELECT MIN(ordinal) FROM turn_anchors)
                  ELSE 0
                END AS ordinal
                FROM user_anchors
              )
              SELECT ordinal, (SELECT MAX(ordinal) FROM user_anchors) AS latest FROM boundary
            `;
    const boundary = anchors[0]!;
    // Folding needs whole segments, so the window would walk every item since the boundary.
    // It stays above the newest `tailRows` rows that are sure to keep their own row. Start at
    // the latest segment start of each run that reaches that point, clamped to it so runless
    // rows below stay in the scan.
    const tailRows = Math.max(window.rowLimit, THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT);
    // The newest rows sure to keep their own row: conversation rows, and every row of the
    // running run, which folds nothing. More of them than a whole turn may hold means the
    // window pages from inside the newest turn with the row limit, so the tail shrinks to
    // that limit. A turn of thousands of rows is then not walked to return the newest few.
    const tailWorkStart = sql<{
      readonly ordinal: number | null;
      readonly long_turn: number;
    }>`
              ${eligible}, live_run AS (
                -- The oldest live run is the one at work; queued runs follow it.
                SELECT live.run_id FROM orchestration_v2_projection_runs AS live
                WHERE live.thread_id = ${threadId}
                  AND live.status IN ('queued','preparing','starting','running','waiting')
                  AND ${window.requiredRunId ?? null} IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_run_attempts
                    WHERE run_id = live.run_id AND status = 'superseded'
                  )
                ORDER BY +live.ordinal ASC LIMIT 1
              ), visible_tail AS (
                SELECT ordinal FROM (
                  SELECT ordinal FROM eligible
                  WHERE ordinal >= ${boundary.ordinal}
                    AND type NOT IN ${CONVERSATION_INDEX_EXCLUDED_TYPES}
                  ORDER BY ordinal DESC
                  LIMIT ${tailRows}
                )
                UNION
                SELECT ordinal FROM (
                  SELECT live_item.ordinal
                  FROM orchestration_v2_projection_turn_items AS live_item
                  -- The unary plus keeps this on the run index, whose ordinal order ends
                  -- the walk at the limit.
                  WHERE live_item.run_id = (SELECT run_id FROM live_run)
                    AND +live_item.thread_id = ${threadId}
                    AND live_item.ordinal >= ${boundary.ordinal}
                    AND live_item.ordinal <= COALESCE(
                      (
                        SELECT ordinal FROM orchestration_v2_projection_turn_items
                        WHERE thread_id = ${threadId}
                          AND turn_item_id = ${window.anchorItemId ?? null}
                        LIMIT 1
                      ),
                      9223372036854775807
                    )
                  ORDER BY live_item.ordinal DESC
                  LIMIT ${tailRows}
                )
                ORDER BY ordinal DESC
                LIMIT ${tailRows}
              ), turn AS (
                SELECT (
                  SELECT COUNT(*) FROM visible_tail WHERE ordinal >= ${boundary.latest}
                ) > ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems} AS long_turn
              ), tail AS (
                SELECT visible_tail.ordinal FROM visible_tail
                ORDER BY visible_tail.ordinal DESC
                LIMIT 1 OFFSET (
                  SELECT MAX(CASE WHEN long_turn THEN ${window.rowLimit} ELSE ${tailRows} END, 1) - 1
                  FROM turn
                )
              ), tail_runs AS (
                SELECT DISTINCT item.run_id
                FROM tail CROSS JOIN eligible AS item
                WHERE item.ordinal >= tail.ordinal AND item.run_id IS NOT NULL
              )
              SELECT MIN(MIN(CASE
                -- Only a completed run or a superseded attempt folds work, and folding is
                -- what needs the whole segment. Any other run keeps every row.
                WHEN (
                  SELECT status FROM orchestration_v2_projection_runs
                  WHERE run_id = tail_runs.run_id
                ) IS NOT 'completed' AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_run_attempts
                  WHERE run_id = tail_runs.run_id AND status = 'superseded'
                ) THEN tail.ordinal
                ELSE COALESCE(
                  (
                    SELECT start.ordinal FROM eligible AS start
                    WHERE start.run_id = tail_runs.run_id AND start.type = 'user_message'
                      AND start.ordinal <= tail.ordinal
                    ORDER BY start.ordinal DESC LIMIT 1
                  ),
                  (
                    SELECT MIN(first.ordinal) FROM orchestration_v2_projection_turn_items AS first
                    WHERE first.thread_id = ${threadId} AND first.run_id = tail_runs.run_id
                  ),
                  tail.ordinal
                )
              END, tail.ordinal)) AS ordinal, (SELECT long_turn FROM turn) AS long_turn
              FROM tail LEFT JOIN tail_runs
            `;
    // A negative or fractional limit makes SQLite's LIMIT disagree with `tailRows`; keep the old start.
    const tail =
      window.deferWork === true &&
      boundary.latest !== null &&
      Number.isSafeInteger(window.rowLimit) &&
      window.rowLimit >= 0
        ? (yield* tailWorkStart)[0]
        : undefined;
    const longTurn = tail?.long_turn === 1;
    const workStart = Math.max(boundary.ordinal, tail?.ordinal ?? 0);
    return sql`
              ${eligible}, blocked_runs AS MATERIALIZED (
                SELECT DISTINCT run_id FROM orchestration_v2_projection_turn_items
                WHERE thread_id = ${threadId} AND run_id IS NOT NULL
                  AND ${window.deferWork ? 1 : 0} = 1
                  -- Only a run that can fold asks whether it is blocked. A live run cannot,
                  -- and this check would read every row it ever wrote.
                  AND run_id IN (
                    SELECT run_id FROM eligible
                    WHERE ordinal >= ${workStart} AND run_id IS NOT NULL
                      AND (run_status = 'completed' OR attempt_status = 'superseded')
                  )
                  AND (type IN ('run_interrupt_request', 'run_interrupt_result')
                    OR (type = 'error' AND status = 'failed' AND parent_item_id IS NULL))
              ), work_segments AS (
                SELECT item_rowid, ordinal, turn_item_id, run_id, type, attempt_id,
                  MAX(CASE WHEN type = 'user_message' THEN ordinal ELSE 0 END)
                    OVER (PARTITION BY run_id ORDER BY ordinal) AS segment,
                  CASE WHEN status = 'completed' AND (run_status = 'completed' OR attempt_status = 'superseded')
                    AND type IN ${sql.in(DEFERRED_WORK_ITEM_TYPES)}
                    AND inline_work_output = 0
                    AND run_id NOT IN (SELECT run_id FROM blocked_runs)
                    THEN 1 ELSE 0 END AS can_defer
                FROM eligible AS item
                WHERE ${window.deferWork ? 1 : 0} = 1
                  AND ${boundary.latest === null ? 0 : 1} = 1
                  AND ordinal >= ${workStart}
              ), deferred_work AS (
                SELECT run_id, segment, attempt_id, MIN(ordinal) AS first_ordinal,
                  MAX(ordinal) AS last_ordinal, COUNT(*) AS item_count
                FROM work_segments WHERE can_defer = 1
                GROUP BY run_id, segment, attempt_id HAVING COUNT(*) > ${THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT}
              ), window_items AS NOT MATERIALIZED (
                SELECT item_rowid, ordinal, turn_item_id, run_id, type
                FROM eligible WHERE ${window.deferWork ? 1 : 0} = 0
                  OR ${boundary.latest === null ? 1 : 0} = 1
                UNION ALL
                SELECT item.item_rowid, item.ordinal, item.turn_item_id, item.run_id, item.type
                FROM work_segments item LEFT JOIN deferred_work deferred
                  ON deferred.run_id = item.run_id AND deferred.segment = item.segment
                  AND deferred.attempt_id IS item.attempt_id
                WHERE item.can_defer = 0 OR deferred.run_id IS NULL OR item.ordinal = deferred.first_ordinal
              ), latest_user_turn AS (
                -- Mirrors selectOlderTimelinePage: whole turns while the
                -- newest user turn fits the turn row budget, otherwise the
                -- window pages from inside that turn with the row limit.
                SELECT COUNT(*) AS row_count
                FROM (
                  SELECT 1
                  FROM window_items
                  WHERE ordinal >= ${boundary.latest}
                  LIMIT ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems + 1}
                )
              ), selected AS (
                -- Choose and sort rows by ID, then fetch payloads in that
                -- order. A turn window can hold megabytes of tool output, and
                -- carrying it through the union and sort cost about a second.
                SELECT item_rowid, ordinal, turn_item_id, run_id, type
                FROM window_items
                WHERE ordinal >= ${boundary.ordinal}
                ORDER BY ordinal DESC, turn_item_id DESC
                -- Every LIMIT here and in latest_user_turn must stay <= tailRows, or rows below workStart go missing.
                LIMIT CASE
                  WHEN ${window.rowLimit} = 0 THEN 0
                  WHEN ${longTurn ? 1 : 0} = 1 THEN ${window.rowLimit}
                  WHEN (SELECT row_count FROM latest_user_turn)
                    BETWEEN 1 AND ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems}
                    THEN ${THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT}
                  ELSE ${window.rowLimit}
                END
              ), retained AS MATERIALIZED (
                SELECT item_rowid, ordinal, turn_item_id FROM selected
                UNION
                SELECT request.rowid AS item_rowid, request.ordinal, request.turn_item_id
                FROM orchestration_v2_projection_turn_items AS request
                WHERE request.run_id IN (
                    SELECT run_id FROM selected
                    WHERE type = 'run_interrupt_result' AND run_id IS NOT NULL
                  )
                  AND request.type = 'run_interrupt_request'
                UNION
                SELECT latest.item_rowid, latest.ordinal, latest.turn_item_id
                FROM (
                  SELECT rowid AS item_rowid, ordinal, turn_item_id
                  FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${threadId}
                    AND ${window.anchorItemId ?? null} IS NULL
                    AND ${window.requiredRunId ?? null} IS NULL
                  ORDER BY ordinal DESC, turn_item_id DESC
                  LIMIT 1
                ) AS latest
                ORDER BY ordinal ASC, turn_item_id ASC
              )
            `;
  });

  // A run fork shows its source's history through the fork run without copying it, and every
  // run fork below it shows that history too. Returns the last source run live forks show, with
  // and without `leavingForkId`.
  const lastRunsShownByLiveForks = (threadId: ThreadId, leavingForkId: ThreadId) =>
    sql<{ with_fork: number | null; without_fork: number | null }>`
      WITH RECURSIVE showing(thread_id, deleted_at, through) AS (
        SELECT fork.thread_id, fork.deleted_at, fork_run.ordinal
        FROM orchestration_v2_projection_context_transfers AS transfer
        JOIN orchestration_v2_projection_threads AS fork
          ON fork.thread_id = transfer.target_thread_id
        JOIN orchestration_v2_projection_runs AS fork_run
          ON fork_run.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
        WHERE transfer.source_thread_id = ${threadId}
          AND transfer.type = 'fork'
          AND fork_run.thread_id = ${threadId}
          AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
          AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = ${threadId}
          AND json_extract(fork.payload_json, '$.lineage.sideChat') IS NOT 1
        UNION
        SELECT child.thread_id, child.deleted_at, showing.through
        FROM showing
        JOIN orchestration_v2_projection_context_transfers AS transfer
          ON transfer.source_thread_id = showing.thread_id AND transfer.type = 'fork'
        JOIN orchestration_v2_projection_threads AS child
          ON child.thread_id = transfer.target_thread_id
        WHERE json_extract(child.payload_json, '$.forkedFrom.type') = 'run'
          AND json_extract(child.payload_json, '$.forkedFrom.threadId') = showing.thread_id
          AND json_extract(child.payload_json, '$.lineage.sideChat') IS NOT 1
      )
      SELECT
        MAX(through) AS with_fork,
        MAX(CASE WHEN thread_id <> ${leavingForkId} THEN through END) AS without_fork
      FROM showing
      WHERE deleted_at IS NULL
    `.pipe(Effect.map((rows) => rows[0] ?? { with_fork: null, without_fork: null }));

  // A row with no run predates every run (-1), so any live fork shows it.
  const runOrdinalBetween = (runIdColumn: string, from: number, through: number) => sql`
    COALESCE((
      SELECT run.ordinal FROM orchestration_v2_projection_runs AS run
      WHERE run.run_id = ${sql.literal(runIdColumn)}
    ), -1) BETWEEN ${from} AND ${through}
  `;

  const runAttachmentIds = Effect.fn("ProjectionStore.runAttachmentIds")(function* (
    threadId: ThreadId,
    from: number,
    through: number,
  ) {
    const [messages, renders, answerFiles] = yield* Effect.all([
      sql<{ id: string }>`
    SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
    FROM orchestration_v2_projection_messages AS message,
      json_each(message.payload_json, '$.attachments') AS attachment
    WHERE message.thread_id = ${threadId}
      AND ${runOrdinalBetween("message.run_id", from, through)}
  `,
      sql<{ payload_json: string }>`
    SELECT item.payload_json
    FROM orchestration_v2_projection_turn_items AS item
    WHERE item.thread_id = ${threadId}
      AND item.type = 'dynamic_tool'
      AND (item.payload_json LIKE '%htmlRender%'
        OR item.payload_json LIKE ${`%${MCP_APP_OUTPUT_KEY}%`}
        OR item.payload_json LIKE '%preview_recording_stop%')
      AND ${runOrdinalBetween("item.run_id", from, through)}
  `,
      sql<{ id: string }>`
    SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
    FROM orchestration_v2_projection_turn_items AS item,
      json_each(item.payload_json, '$.questionAnswer.attachmentsByQuestionId') AS question,
      json_each(question.value) AS attachment
    WHERE item.thread_id = ${threadId}
      AND item.type = 'user_input_request'
      AND ${runOrdinalBetween("item.run_id", from, through)}
  `,
    ]);
    return [
      ...messages.map((row) => row.id),
      ...answerFiles.map((row) => row.id),
      ...threadHtmlRenderAttachmentIds(
        threadId,
        renders.map((row) => {
          const item = parseEncodedPayload(row.payload_json);
          return {
            toolName: typeof item.toolName === "string" ? item.toolName : null,
            output: item.output,
          };
        }),
      ),
    ];
  });

  const unshownRunAttachmentIds = Effect.fn("ProjectionStore.unshownRunAttachmentIds")(function* (
    threadId: ThreadId,
    from: number,
    through: number,
  ) {
    const candidates = yield* runAttachmentIds(threadId, from, through);
    if (from <= -1 || candidates.length === 0) return candidates;
    const retained = new Set(yield* runAttachmentIds(threadId, -1, from - 1));
    return candidates.filter((id) => !retained.has(id));
  });

  // Deleting a fork also frees what its deleted sources kept only for it.
  const getThreadAttachmentIds = Effect.fn("ProjectionStore.getThreadAttachmentIds")(
    function* (threadId: ThreadId, options?: { readonly includeShownByLiveFork?: boolean }) {
      const deletedSources = yield* sql<{ thread_id: ThreadId }>`
        WITH RECURSIVE source(thread_id) AS (
          SELECT json_extract(thread.payload_json, '$.forkedFrom.threadId')
          FROM orchestration_v2_projection_threads AS thread
          WHERE thread.thread_id = ${threadId}
            AND json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
            AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
          UNION
          SELECT json_extract(thread.payload_json, '$.forkedFrom.threadId')
          FROM orchestration_v2_projection_threads AS thread
          JOIN source USING (thread_id)
          WHERE thread.deleted_at IS NOT NULL
            AND json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
            AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
        )
        SELECT thread.thread_id
        FROM source
        JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
        WHERE thread.deleted_at IS NOT NULL
      `;
      const afterRun = (ordinal: number | null) => (ordinal === null ? -1 : ordinal + 1);
      const own = yield* lastRunsShownByLiveForks(threadId, threadId);
      const released = yield* Effect.forEach(
        options?.includeShownByLiveFork ? [] : deletedSources,
        ({ thread_id: source }) =>
          lastRunsShownByLiveForks(source, threadId).pipe(
            Effect.flatMap((shown) =>
              shown.with_fork === null
                ? Effect.succeed([])
                : unshownRunAttachmentIds(source, afterRun(shown.without_fork), shown.with_fork),
            ),
          ),
      );
      // A guest's waiting files are pending uploads that no message row holds yet.
      const guestFiles = yield* sql<{ id: string }>`
        SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
        FROM orchestration_v2_projection_threads AS thread,
          json_each(thread.payload_json, '$.guestShare.messages') AS message,
          json_each(message.value, '$.attachments') AS attachment
        WHERE thread.thread_id = ${threadId}
          AND json_extract(message.value, '$.status') = 'pending'
      `;
      return [
        ...new Set([
          ...(yield* unshownRunAttachmentIds(
            threadId,
            options?.includeShownByLiveFork ? -1 : afterRun(own.with_fork),
            Number.MAX_SAFE_INTEGER,
          )),
          ...guestFiles.map((row) => row.id),
          ...released.flat(),
        ]),
      ];
    },
    (effect, threadId) =>
      effect.pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause }))),
  );

  return { retainedWindowRows, getThreadAttachmentIds };
}
