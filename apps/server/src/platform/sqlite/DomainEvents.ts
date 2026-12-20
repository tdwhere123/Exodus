import {
  PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS,
} from "@exodus/contracts/host";
import { NonNegativeInt } from "@exodus/contracts/protocol/identity";
import { DomainEvent, DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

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

const EXODUS_AGGREGATE_KIND = "exodus" as const;
const EXODUS_STREAM_ID = "exodus" as const;
export const OBSERVATION_AGGREGATE_KIND = "exodus_observation" as const;
export const OBSERVATION_STREAM_ID = "exodus_observation" as const;
export const OBSERVATION_EVENT_TYPE = "exodus.observation.changed" as const;
const HOST_RESOURCE_AGGREGATE_KIND = "host_resource" as const;
const HOST_RESOURCE_EVENT_TYPE = "host.resource.notice" as const;

const HOST_RESOURCE_NOTICE_RETENTION_DAYS =
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS / (24 * 60 * 60 * 1000);

interface JournalEvent {
  readonly eventId: string;
  readonly aggregateKind: string;
  readonly streamId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly actorKind: string;
  readonly payloadJson: string | Fragment;
  readonly metadataJson?: string;
  readonly commandId?: string | null;
  readonly causationEventId?: string | null;
  readonly correlationId?: string | null;
  readonly applicationEventVersion?: number;
  /** When set, skip MAX(stream_version)+1 (host resource notices reuse their in-memory sequence). */
  readonly streamVersion?: number;
}

interface JournalInsertedRow {
  readonly sequence: number;
  readonly eventId: string;
  readonly aggregateKind: string;
  readonly streamId: string;
  readonly streamVersion: number;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly commandId: string | null;
  readonly causationEventId: string | null;
  readonly correlationId: string | null;
  readonly actorKind: string;
  readonly payloadJson: string;
  readonly metadataJson: string;
  readonly applicationEventVersion: number;
}

const nextStreamVersion = (sql: SqlClient.SqlClient, event: JournalEvent): Fragment =>
  event.streamVersion === undefined
    ? sql`COALESCE(
        (
          SELECT MAX(stream_version) + 1 FROM exodus_domain_events
          WHERE aggregate_kind = ${event.aggregateKind} AND stream_id = ${event.streamId}
        ),
        0
      )`
    : sql`${event.streamVersion}`;

export const insert = Effect.fn("EventJournal.insert")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<JournalEvent>,
  options?: { readonly ifAbsent?: boolean },
) {
  const rows: Array<JournalInsertedRow> = [];
  for (const event of events) {
    const inserted = yield* sql<JournalInsertedRow>`
      ${sql.unsafe(options?.ifAbsent ? "INSERT OR IGNORE" : "INSERT")} INTO exodus_domain_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, causation_event_id, correlation_id, actor_kind,
        payload_json, metadata_json, application_event_version
      )
      VALUES (
        ${event.eventId},
        ${event.aggregateKind},
        ${event.streamId},
        ${nextStreamVersion(sql, event)},
        ${event.eventType},
        ${event.occurredAt},
        ${event.commandId ?? null},
        ${event.causationEventId ?? null},
        ${event.correlationId ?? null},
        ${event.actorKind},
        ${event.payloadJson},
        ${event.metadataJson ?? "{}"},
        ${event.applicationEventVersion ?? 2}
      )
      RETURNING
        sequence,
        event_id AS "eventId",
        aggregate_kind AS "aggregateKind",
        stream_id AS "streamId",
        stream_version AS "streamVersion",
        event_type AS "eventType",
        occurred_at AS "occurredAt",
        command_id AS "commandId",
        causation_event_id AS "causationEventId",
        correlation_id AS "correlationId",
        actor_kind AS "actorKind",
        payload_json AS "payloadJson",
        metadata_json AS "metadataJson",
        application_event_version AS "applicationEventVersion"
    `;
    const row = inserted[0];
    if (row !== undefined) rows.push(row);
  }
  return rows;
});

export const append = Effect.fn("OrchestrationEventStore.appendExodusEvents")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<DomainEvent>,
) {
  if (events.length === 0) return;
  const rows = yield* Effect.forEach(events, (event) =>
    encodeChange(event.change).pipe(
      Effect.map((payloadJson): JournalEvent => ({
        eventId: event.eventId,
        aggregateKind: EXODUS_AGGREGATE_KIND,
        streamId: EXODUS_STREAM_ID,
        eventType: EVENT_TYPE,
        occurredAt: event.occurredAt,
        commandId: event.requestId,
        actorKind: "server",
        payloadJson,
        metadataJson: "{}",
        applicationEventVersion: 2,
      })),
    ),
  );
  yield* insert(sql, rows);
});

export const appendObservation = Effect.fn("EventJournal.appendObservation")(function* (
  sql: SqlClient.SqlClient,
  events: ReadonlyArray<{
    readonly eventId: string;
    readonly requestId: string | null;
    readonly occurredAt: string;
    readonly payloadJson: string;
  }>,
) {
  if (events.length === 0) return;
  yield* insert(
    sql,
    events.map((event): JournalEvent => ({
      eventId: event.eventId,
      aggregateKind: OBSERVATION_AGGREGATE_KIND,
      streamId: OBSERVATION_STREAM_ID,
      eventType: OBSERVATION_EVENT_TYPE,
      occurredAt: event.occurredAt,
      commandId: event.requestId,
      actorKind: "server",
      payloadJson: event.payloadJson,
      metadataJson: "{}",
      applicationEventVersion: 2,
    })),
  );
});

export const appendHostResourceNotices = Effect.fn("EventJournal.appendHostResourceNotices")(
  function* (
    sql: SqlClient.SqlClient,
    notices: ReadonlyArray<{
      readonly eventId: string;
      readonly streamId: string;
      readonly streamVersion: number;
      readonly occurredAt: string;
      readonly payloadJson: string;
    }>,
  ) {
    if (notices.length === 0) return;
    yield* insert(
      sql,
      notices.map((notice): JournalEvent => ({
        eventId: notice.eventId,
        aggregateKind: HOST_RESOURCE_AGGREGATE_KIND,
        streamId: notice.streamId,
        streamVersion: notice.streamVersion,
        eventType: HOST_RESOURCE_EVENT_TYPE,
        occurredAt: notice.occurredAt,
        actorKind: "server",
        payloadJson: notice.payloadJson,
        metadataJson: "{}",
        applicationEventVersion: 2,
      })),
      { ifAbsent: true },
    );
  },
);

export const pruneHostResourceNotices = Effect.fn("EventJournal.pruneHostResourceNotices")(
  function* (sql: SqlClient.SqlClient, occurredAt: string) {
    yield* sql`
      DELETE FROM exodus_domain_events WHERE aggregate_kind = ${HOST_RESOURCE_AGGREGATE_KIND}
        AND (
          julianday(occurred_at) < julianday(${occurredAt}) - ${HOST_RESOURCE_NOTICE_RETENTION_DAYS}
          OR sequence IN (
            SELECT sequence FROM exodus_domain_events
            WHERE aggregate_kind = ${HOST_RESOURCE_AGGREGATE_KIND}
            ORDER BY sequence DESC LIMIT -1 OFFSET ${PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT}
          )
        )
    `;
  },
);

export const rewriteExodusAutomationReportUpsertsToRemoves = Effect.fn(
  "EventJournal.rewriteExodusAutomationReportUpsertsToRemoves",
)(function* (
  sql: SqlClient.SqlClient,
  reports: ReadonlyArray<{ readonly reportId: string; readonly version: number }>,
) {
  for (const report of reports) {
    yield* sql`
      UPDATE exodus_domain_events
      SET payload_json = json_object(
        'kind', 'remove',
        'key', json_object('entity', 'automation_report', 'reportId', ${report.reportId}),
        'version', ${report.version + 1}
      )
      WHERE aggregate_kind = ${EXODUS_AGGREGATE_KIND}
        AND json_extract(payload_json, '$.kind') = 'upsert'
        AND json_extract(payload_json, '$.entity.entity') = 'automation_report'
        AND json_extract(payload_json, '$.entity.value.reportId') = ${report.reportId}
    `;
  }
});

export const deleteBySequences = Effect.fn("EventJournal.deleteBySequences")(function* (
  sql: SqlClient.SqlClient,
  sequences: ReadonlyArray<number>,
) {
  if (sequences.length === 0) return;
  yield* sql`DELETE FROM exodus_domain_events WHERE sequence IN ${sql.in(sequences)}`;
});

export const latestSequence = Effect.fn("OrchestrationEventStore.latestExodusSequence")(function* (
  sql: SqlClient.SqlClient,
) {
  // One committed journal cursor. Unrelated events are skipped by readPage, never replayed elsewhere.
  const [row] = yield* sql<{ readonly sequence: number | null }>`
    SELECT MAX(sequence) AS sequence
    FROM exodus_domain_events
  `.pipe(NodeSqliteClient.readOnly);
  return row?.sequence ?? 0;
});

// Match RoomMemberQueueControl's effective project scope. An ungranted member
// can use only its separate projectless binding, never the project queue.
export const queueBindingVisible = (sql: SqlClient.SqlClient) => sql`
  binding.status = 'valid' AND (
    binding.kind IN ('bot_main', 'bot_fork') OR (
      binding.kind = 'room_member' AND EXISTS (
        SELECT 1 FROM exodus_rooms AS room
        JOIN exodus_room_members AS member ON member.room_id = room.room_id
        JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
        LEFT JOIN exodus_bot_project_grants AS permission
          ON permission.bot_id = member.bot_id AND permission.project_id = room.project_id
          AND permission.status = 'active'
        WHERE room.conversation_id = binding.conversation_id AND member.bot_id = binding.bot_id
          AND member.status = 'active' AND bot.lifecycle = 'active'
          AND binding.project_id IS permission.project_id
      )
    )
  )`;

// Both readers expose only the presence of a result constraint. A schema can
// contain user text and must never be forwarded to a queue subscriber.
export const queueRunPayload = (sql: SqlClient.SqlClient) => sql`
  CASE WHEN json_type(payload_json, '$.outputSchema') IS NULL THEN payload_json
       ELSE json_set(payload_json, '$.outputSchema', json('true')) END`;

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
    SELECT sequence, CASE WHEN aggregate_kind = 'exodus' THEN event_type ELSE ${EVENT_TYPE} END AS eventType,
           event_id AS eventId, command_id AS requestId,
           occurred_at AS occurredAt,
           CASE WHEN aggregate_kind = 'exodus' THEN payload_json
             WHEN json_extract(payload_json, '$.status') IN ('queued', 'preparing', 'starting', 'running', 'waiting')
             THEN json_object('kind', 'upsert', 'entity', json_object(
               'entity', 'execution_run', 'value', json_object('run', json(${queueRunPayload(sql)}), 'version', sequence)))
             ELSE json_object('kind', 'remove', 'key', json_object(
               'entity', 'execution_run', 'runId', json_extract(payload_json, '$.id')), 'version', sequence)
           END AS change
    FROM exodus_domain_events
    WHERE (aggregate_kind = 'exodus'
      OR (aggregate_kind = 'thread' AND application_event_version = 2
          AND event_type IN ('run.created', 'run.updated')
          AND EXISTS (SELECT 1 FROM exodus_execution_bindings AS binding
                      JOIN exodus_current_bindings AS current ON current.binding_id = binding.binding_id
                      WHERE binding.thread_id = exodus_domain_events.stream_id
                        AND ${queueBindingVisible(sql)})))
      AND sequence > ${input.afterSequence} AND sequence <= ${input.throughSequence}
    ORDER BY sequence LIMIT ${input.limit}
  `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(rows, ({ sequence, eventType, ...event }) =>
    decodeRow({ sequence, eventType, event }).pipe(
      Effect.map((decoded) => ({ sequence: decoded.sequence, event: decoded.event })),
    ),
  );
});

// The caller commits the projection and this cursor in the same write transaction.
export const recordProjectedSequence =
  (sql: SqlClient.SqlClient, schemaVersion: number) => (sequence: number) =>
    sql`
    UPDATE exodus_event_progress SET schema_version = ${schemaVersion}, projected_through = ${sequence}
    WHERE singleton = 1
  `.pipe(Effect.asVoid);
