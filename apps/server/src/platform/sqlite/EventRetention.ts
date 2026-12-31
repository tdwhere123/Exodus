import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as DomainEvents from "./DomainEvents.ts";

export class EventRetentionError extends Schema.TaggedError<EventRetentionError>()(
  "EventRetentionError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface EventRetentionShape {
  /** Deletes events the projections already cover once they are older than the retained history. */
  readonly pruneEventStore: (betweenPages?: Effect.Effect<void>) => Effect.Effect<
    {
      readonly deletedEventCount: number;
      readonly reclaimableBytes: number;
    },
    EventRetentionError
  >;
}

export class EventRetention extends Context.Service<EventRetention, EventRetentionShape>()(
  "@exodus/server/platform/sqlite/EventRetention",
) {}

// Reconnect replay and command-id retries read this tail; older cursors resync from a snapshot.
const RETAINED_EVENT_HISTORY = Duration.days(1);
// Small pages bound work on the reader worker and synchronous fallback.
const PAGE_SIZE = 50;
const REFERENCE_SCAN_WINDOW = 1000;

type EventProgress = {
  readonly projected_through: number;
  readonly prune_mark: number | null;
  readonly marked_at: string | null;
  readonly pruned_through: number | null;
};

export const layer: Layer.Layer<EventRetention, never, SqlClient.SqlClient> = Layer.effect(
  EventRetention,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    // Collects anchors whose bodies later rows borrow through a journal-only sequence reference.
    const readBodyReferences = Effect.fnUntraced(function* (
      afterSequence: number,
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = new Set<number>();
      for (let cursor = afterSequence; cursor < throughSequence;) {
        const windowEnd = Math.min(cursor + REFERENCE_SCAN_WINDOW, throughSequence);
        const rows = yield* sql<{ readonly body_sequence: number }>`
          SELECT COALESCE(json_extract(payload_json, '$.promptSequence'),
                          json_extract(payload_json, '$.messageTextSequence')) AS body_sequence
          FROM exodus_domain_events
          WHERE sequence > ${cursor}
            AND sequence <= ${windowEnd}
            AND event_type IN ('subagent.updated', 'turn-item.updated')
            AND (json_type(payload_json, '$.promptSequence') = 'integer'
              OR json_type(payload_json, '$.messageTextSequence') = 'integer')
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) referenced.add(row.body_sequence);
        cursor = windowEnd;
        yield* betweenPages;
      }
      return referenced;
    });

    const pruneEvents = Effect.fnUntraced(function* (
      throughSequence: number,
      head: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = yield* readBodyReferences(throughSequence, head, betweenPages);
      // Stream heads at or below the boundary are kept, so the anchors they borrow must stay too.
      const keptHeadReferences = yield* sql<{ readonly body_sequence: number }>`
        SELECT COALESCE(json_extract(event.payload_json, '$.promptSequence'),
                        json_extract(event.payload_json, '$.messageTextSequence')) AS body_sequence
        FROM (
          SELECT MAX(sequence) AS sequence FROM exodus_domain_events
          GROUP BY aggregate_kind, stream_id
        ) AS heads
        JOIN exodus_domain_events AS event ON event.sequence = heads.sequence
        WHERE heads.sequence <= ${throughSequence}
          AND event.event_type IN ('subagent.updated', 'turn-item.updated')
          AND (json_type(event.payload_json, '$.promptSequence') = 'integer'
            OR json_type(event.payload_json, '$.messageTextSequence') = 'integer')
      `.pipe(NodeSqliteClient.readOnly);
      for (const row of keptHeadReferences) referenced.add(row.body_sequence);
      yield* betweenPages;
      let referencesThrough = head;
      let deleted = 0;
      let cursor = 0;
      while (cursor < throughSequence) {
        const rows = yield* sql<{ readonly sequence: number; readonly prunable: number }>`
          SELECT
            event.sequence,
            CASE
              WHEN event.application_event_version = 1 THEN 0
              -- Replaying a thread's retained history starts from its creation event.
              WHEN event.event_type = 'thread.created' THEN 0
              -- Codex usage history reads the selection a run attempt started with.
              WHEN event.event_type = 'run.updated'
                AND json_extract(event.payload_json, '$.status') = 'running' THEN 0
              -- The newest row keeps each stream's high water, stream_version, and snapshot sequence.
              WHEN event.sequence = (
                SELECT MAX(newer.sequence) FROM exodus_domain_events AS newer
                WHERE newer.aggregate_kind = event.aggregate_kind
                  AND newer.stream_id = event.stream_id
              ) THEN 0
              ELSE 1
            END AS prunable
          FROM exodus_domain_events AS event
          WHERE event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const candidates = rows.filter((row) => row.prunable === 1).map((row) => row.sequence);
        // Never hold a transaction or the reader lock across a yield or a rest.
        yield* Effect.yieldNow;
        if (candidates.length > 0) {
          deleted += yield* sql.withTransaction(
            Effect.gen(function* () {
              // Rows appended since the reference scan may borrow a body from a candidate.
              const appended = yield* sql<{
                readonly sequence: number;
                readonly body_sequence: number | null;
              }>`
                SELECT
                  sequence,
                  CASE
                    WHEN event_type IN ('subagent.updated', 'turn-item.updated')
                      AND (json_type(payload_json, '$.promptSequence') = 'integer'
                        OR json_type(payload_json, '$.messageTextSequence') = 'integer')
                    THEN COALESCE(json_extract(payload_json, '$.promptSequence'),
                                  json_extract(payload_json, '$.messageTextSequence'))
                  END AS body_sequence
                FROM exodus_domain_events
                WHERE sequence > ${referencesThrough}
              `;
              for (const row of appended) {
                if (row.body_sequence !== null) referenced.add(row.body_sequence);
                referencesThrough = Math.max(referencesThrough, row.sequence);
              }
              const obsolete = candidates.filter((sequence) => !referenced.has(sequence));
              if (obsolete.length === 0) return 0;
              yield* DomainEvents.deleteBySequences(sql, obsolete);
              return obsolete.length;
            }),
          );
          yield* Effect.yieldNow;
        }
        // Rest after every page, including the last, so the next loop starts a fresh slice.
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? throughSequence;
      }
      return deleted;
    });

    // A pass prunes through the mark the previous pass left once that mark is a day old, so
    // at least RETAINED_EVENT_HISTORY of events always remains. Receipts stay for idempotency.
    const pruneEventStore = Effect.fn("EventRetention.pruneEventStore")(
      function* (betweenPages: Effect.Effect<void> = Effect.void) {
        const now = yield* DateTime.now;
        const [progress] = yield* sql<EventProgress>`
          SELECT projected_through, prune_mark, marked_at, pruned_through FROM exodus_event_progress WHERE singleton = 1
        `.pipe(NodeSqliteClient.readOnly);
        if (!progress) return yield* Effect.fail("Missing event log progress");
        const { projected_through: projected, prune_mark: mark, marked_at: markedAt } = progress;
        const prunedThrough = progress.pruned_through ?? 0;
        // Foreground commits during the pass wait for the next one.
        const bounds = yield* sql<{ readonly sequence: number | null }>`
          SELECT MAX(sequence) AS sequence FROM exodus_domain_events
        `.pipe(NodeSqliteClient.readOnly);
        const head = bounds[0]?.sequence ?? 0;

        let deletedEventCount = 0;
        const markIsDue =
          markedAt !== null &&
          DateTime.toEpochMillis(now) - Date.parse(markedAt) >=
            Duration.toMillis(RETAINED_EVENT_HISTORY);
        if (mark !== null && markIsDue) {
          const throughSequence = Math.max(Math.min(mark, projected), prunedThrough);
          if (throughSequence > prunedThrough) {
            // Publish the boundary first so resuming clients take a snapshot, never a partial replay.
            yield* sql`UPDATE exodus_event_progress SET pruned_through = ${throughSequence} WHERE singleton = 1 AND (pruned_through IS NULL OR pruned_through < ${throughSequence})`;
          }
          deletedEventCount += yield* pruneEvents(throughSequence, head, betweenPages);
        }
        if (mark === null || markIsDue)
          yield* sql`UPDATE exodus_event_progress SET prune_mark = ${head}, marked_at = ${DateTime.formatIso(now)} WHERE singleton = 1`;

        const freelistRows = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const pageSizeRows = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
        const reclaimableBytes =
          (freelistRows[0]?.freelist_count ?? 0) * (pageSizeRows[0]?.page_size ?? 0);

        return {
          deletedEventCount,
          reclaimableBytes,
        };
      },
      Effect.mapError(
        (cause) => new EventRetentionError({ operation: "prune event store", cause }),
      ),
    );

    return EventRetention.of({ pruneEventStore });
  }),
);
