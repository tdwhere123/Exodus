import { NonNegativeInt } from "@exodus/contracts/protocol/identity";
import { DomainEvent, DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const EVENT_TYPE = "exodus.projection.changed";
const ChangeJson = Schema.fromJsonString(DomainProjectionChange);
const encodeChange = Schema.encodeEffect(ChangeJson);
const decodeRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    sequence: NonNegativeInt,
    eventType: Schema.Literal(EVENT_TYPE),
    event: Schema.Struct({ ...DomainEvent.fields, change: ChangeJson }),
  }),
);

export const append = Effect.fn("OrchestrationEventStore.appendExodusEvents")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<DomainEvent>,
) {
  for (const event of events) {
    const payload = yield* encodeChange(event.change);
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, actor_kind, payload_json, metadata_json, application_event_version
      )
      VALUES (
        ${event.eventId}, 'exodus', 'exodus',
        COALESCE((SELECT MAX(stream_version) + 1 FROM orchestration_events
                  WHERE aggregate_kind = 'exodus' AND stream_id = 'exodus'), 0),
        ${EVENT_TYPE}, ${event.occurredAt}, ${event.requestId}, 'server', ${payload}, '{}', 2
      )
    `;
  }
});

export const latestSequence = Effect.fn("OrchestrationEventStore.latestExodusSequence")(function* (
  sql: SqlClient.SqlClient,
) {
  const [row] = yield* sql<{ readonly sequence: number | null }>`
    SELECT MAX(sequence) AS sequence
    FROM orchestration_events INDEXED BY idx_orchestration_events_exodus_sequence
    WHERE aggregate_kind = 'exodus'
  `.pipe(NodeSqliteClient.readOnly);
  return row?.sequence ?? 0;
});

export const readPage = Effect.fn("OrchestrationEventStore.readExodusEventsPage")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly afterSequence: number;
    readonly throughSequence: number;
    readonly limit: number;
  },
) {
  const rows = yield* sql<{
    readonly sequence: number;
    readonly eventType: string;
    readonly eventId: string;
    readonly requestId: string | null;
    readonly occurredAt: string;
    readonly change: string;
  }>`
    SELECT sequence, event_type AS eventType, event_id AS eventId, command_id AS requestId,
           occurred_at AS occurredAt, payload_json AS change
    FROM orchestration_events INDEXED BY idx_orchestration_events_exodus_sequence
    WHERE aggregate_kind = 'exodus'
      AND sequence > ${input.afterSequence} AND sequence <= ${input.throughSequence}
    ORDER BY sequence LIMIT ${input.limit}
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, ({ sequence, eventType, ...event }) =>
    decodeRow({ sequence, eventType, event }).pipe(
      Effect.map((decoded) => ({ sequence: decoded.sequence, event: decoded.event })),
    ),
  );
});
