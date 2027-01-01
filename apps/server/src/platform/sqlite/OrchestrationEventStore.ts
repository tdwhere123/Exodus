import {
  ApplicationProjectEvent,
  type ApplicationStoredEvent,
  type DomainEvent,
} from "@exodus/contracts/protocol/projection";
import { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  isKnownExecutionEventType,
  ExecutionDomainEventJson,
  ExecutionStoredEvent,
  type ExecutionDomainEvent,
} from "@exodus/contracts/execution";
import { StoredProjectIcon } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { replayAndBufferProjectedLiveEvents } from "./BoundedLiveDelivery.ts";
import * as ExodusEvents from "./DomainEvents.ts";

import {
  toPersistenceDecodeError,
  toPersistenceSqlError,
  toPersistenceSqlOrDecodeError,
  type OrchestrationEventStoreError,
} from "./Errors.ts";

/** Projection metadata rows: events at or below the pruned-through sequence may be gone. */

export type UnsequencedProjectEvent = ApplicationProjectEvent extends infer Event
  ? Event extends ApplicationProjectEvent
    ? Omit<Event, "sequence">
    : never
  : never;

export class OrchestrationEventStore extends Context.Service<
  OrchestrationEventStore,
  {
    readonly appendProjectEvent: (
      event: UnsequencedProjectEvent,
    ) => Effect.Effect<ApplicationProjectEvent, OrchestrationEventStoreError>;

    readonly appendAgentEvents: (input: {
      readonly actorKind?: "server" | "provider";
      readonly commandId?: CommandId;
      readonly events: ReadonlyArray<ExecutionDomainEvent>;
    }) => Effect.Effect<ReadonlyArray<ExecutionStoredEvent>, OrchestrationEventStoreError>;

    /** Unknown event types fail unless skipUnknownEventTypes logs and drops them; only client replay may opt in. */
    readonly readAgentEvents: (input?: {
      readonly afterSequence?: number;
      readonly throughSequence?: number;
      readonly threadId?: ThreadId;
      readonly commandId?: CommandId;
      readonly eventType?: ExecutionDomainEvent["type"];
      readonly limit?: number;
      readonly skipUnknownEventTypes?: boolean;
    }) => Stream.Stream<ExecutionStoredEvent, OrchestrationEventStoreError>;

    readonly getAgentReplayStats: (input: {
      readonly threadId: ThreadId;
      readonly afterSequence: number;
      readonly throughSequence: number;
      readonly maxEvents: number;
    }) => Effect.Effect<
      {
        readonly eventCount: number;
        readonly rawPayloadBytes: number;
        readonly hasCreateEvent: boolean;
      },
      OrchestrationEventStoreError
    >;

    readonly getReplayStats: (input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
    }) => Effect.Effect<
      {
        readonly eventCount: number;
        readonly rawPayloadBytes: number;
      },
      OrchestrationEventStoreError
    >;

    readonly latestAgentSequence: (
      threadId?: ThreadId,
    ) => Effect.Effect<number, OrchestrationEventStoreError>;

    readonly latestApplicationSequence: Effect.Effect<number, OrchestrationEventStoreError>;

    /** Replay from a cursor below this misses pruned events; resync from a snapshot instead. */
    readonly prunedThroughSequence: Effect.Effect<number, OrchestrationEventStoreError>;

    readonly appendExodusEvents: (
      events: ReadonlyArray<DomainEvent>,
    ) => Effect.Effect<void, OrchestrationEventStoreError>;
    readonly latestExodusSequence: Effect.Effect<number, OrchestrationEventStoreError>;
    readonly readExodusEventsPage: (
      input: Parameters<typeof ExodusEvents.readPage>[1],
    ) => Effect.Effect<
      ReadonlyArray<{ readonly sequence: number; readonly event: DomainEvent }>,
      OrchestrationEventStoreError
    >;
    readonly notifyExodusCommitted: Effect.Effect<void>;
    readonly subscribeExodusCommits: Effect.Effect<
      { readonly streamId: string; readonly commits: PubSub.Subscription<void> },
      never,
      Scope.Scope
    >;

    /** Unknown event types fail unless skipUnknownEventTypes logs and drops them; only client replay may opt in. */
    readonly readApplicationEvents: (input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
      readonly skipUnknownEventTypes?: boolean;
    }) => Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError>;

    /** Publish only after the surrounding event/projection transaction commits. */
    readonly publishCommitted: (
      events: ReadonlyArray<ApplicationStoredEvent>,
    ) => Effect.Effect<void>;

    readonly streamApplicationEvents: (input?: {
      readonly afterSequence?: number;
    }) => Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError>;
    readonly streamProjectedApplicationEvents: <A extends { readonly sequence: number }>(input: {
      readonly afterSequence?: number;
      readonly project: (event: ApplicationStoredEvent) => A;
      readonly filter?: (event: ApplicationStoredEvent) => boolean;
    }) => Stream.Stream<A, OrchestrationEventStoreError>;
  }
>()("@exodus/server/platform/sqlite/OrchestrationEventStore") {}

const encodeProjectIcon = Schema.encodeSync(StoredProjectIcon);
const decodeProjectEvent = Schema.decodeUnknownEffect(ApplicationProjectEvent);
const ProjectEventType = Schema.Literals([
  "project.created",
  "project.meta-updated",
  "project.deleted",
]);
const ActorKind = Schema.Literals(["client", "server", "provider"]);

const READ_PAGE_SIZE = 500;

interface ApplicationEventRow {
  readonly sequence: number;
  readonly event_id: string;
  readonly command_id: string | null;
  readonly aggregate_kind: "project" | "thread";
  readonly stream_id: string;
  readonly event_type: string;
  readonly occurred_at: string;
  readonly payload_json: string;
  readonly metadata_json: string;
  readonly application_event_version: number;
  readonly causation_event_id: string | null;
  readonly correlation_id: string | null;
}

const decodeV2EventJson = Schema.decodeUnknownEffect(ExecutionDomainEventJson);
const encodeV2EventJson = Schema.encodeEffect(ExecutionDomainEventJson);
const decodeV2StoredEvent = Schema.decodeUnknownEffect(ExecutionStoredEvent);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function metadataForV2Event(event: ExecutionDomainEvent): Record<string, unknown> {
  return {
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.nodeId === undefined ? {} : { nodeId: event.nodeId }),
    ...(event.driver === undefined ? {} : { driver: event.driver }),
    ...(event.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: event.providerInstanceId }),
    ...(event.type === "run.updated" && event.queuedRunStartTarget === true
      ? { queuedRunStartTarget: true }
      : {}),
    ...(event.type === "thread.queue-pause-updated" && event.resumedRunIds !== undefined
      ? { resumedRunIds: event.resumedRunIds }
      : {}),
  };
}

const rowToV2StoredEvent = Effect.fn("OrchestrationEventStore.rowToV2StoredEvent")(function* (
  row: ApplicationEventRow,
) {
  const payload = yield* decodeJson(row.payload_json);
  const metadata = yield* decodeJson(row.metadata_json);
  const values =
    typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};
  const event = yield* decodeV2EventJson({
    ...values,
    id: row.event_id,
    threadId: row.stream_id,
    type: row.event_type,
    occurredAt: row.occurred_at,
    payload,
  });
  return yield* decodeV2StoredEvent({
    sequence: row.sequence,
    commandId: row.command_id,
    event,
  });
});

const rowToProjectEvent = Effect.fn("OrchestrationEventStore.rowToProjectEvent")(function* (
  row: ApplicationEventRow,
) {
  return yield* decodeProjectEvent({
    sequence: row.sequence,
    eventId: row.event_id,
    type: row.event_type,
    aggregateKind: row.aggregate_kind,
    aggregateId: row.stream_id,
    occurredAt: row.occurred_at,
    commandId: row.command_id,
    causationEventId: row.causation_event_id,
    correlationId: row.correlation_id,
    payload: yield* decodeJson(row.payload_json),
    metadata: yield* decodeJson(row.metadata_json),
  });
});

function rowToApplicationStoredEvent(
  row: ApplicationEventRow,
): Effect.Effect<ApplicationStoredEvent, Schema.SchemaError> {
  return row.aggregate_kind === "project" ? rowToProjectEvent(row) : rowToV2StoredEvent(row);
}

const isKnownProjectEventType = Schema.is(ProjectEventType);

const keepReplayRow = (row: ApplicationEventRow, skipUnknownEventTypes?: boolean) =>
  skipUnknownEventTypes !== true ||
  (row.aggregate_kind === "project"
    ? isKnownProjectEventType(row.event_type)
    : isKnownExecutionEventType(row.event_type))
    ? Effect.succeed(true)
    : Effect.logWarning("Skipping an application event row with an unknown event type", {
        aggregateKind: row.aggregate_kind,
        sequence: row.sequence,
        eventTypeLength: row.event_type.length,
      }).pipe(Effect.as(false));

function inferActorKind(event: UnsequencedProjectEvent): typeof ActorKind.Type {
  if (event.commandId !== null && event.commandId.startsWith("provider:")) {
    return "provider";
  }
  if (event.commandId !== null && event.commandId.startsWith("server:")) {
    return "server";
  }
  if (
    event.metadata.providerTurnId !== undefined ||
    event.metadata.providerItemId !== undefined ||
    event.metadata.adapterKey !== undefined
  ) {
    return "provider";
  }
  if (event.commandId === null) {
    return "server";
  }
  return "client";
}

const makeEventStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const committedEvents = yield* PubSub.unbounded<ApplicationStoredEvent>();
  const exodusCommits = yield* PubSub.sliding<void>(1);
  const exodusStreamId = uuidV4Unsafe();
  const promptHints = new Map<string, number>();
  const restoredPayloadJson = sql`CASE
    WHEN exodus_domain_events.event_type = 'turn-item.updated'
      AND json_type(exodus_domain_events.payload_json, '$.messageTextSequence') IS NOT NULL
    THEN json_set(
      json_remove(exodus_domain_events.payload_json, '$.messageTextSequence'),
      '$.text',
      (SELECT json_extract(anchor.payload_json, '$.text')
       FROM exodus_domain_events AS anchor
       WHERE json_type(exodus_domain_events.payload_json, '$.messageTextSequence') = 'integer'
         AND json_extract(exodus_domain_events.payload_json, '$.type') = 'assistant_message'
         AND exodus_domain_events.actor_kind = 'provider'
         AND anchor.sequence = json_extract(exodus_domain_events.payload_json, '$.messageTextSequence')
         AND anchor.sequence < exodus_domain_events.sequence
         AND anchor.aggregate_kind = 'thread'
         AND anchor.stream_id = exodus_domain_events.stream_id
         AND anchor.event_type = 'message.updated'
         AND anchor.actor_kind = 'provider'
         AND json_extract(anchor.payload_json, '$.role') = 'assistant'
         AND json_extract(anchor.payload_json, '$.creationSource') = 'provider'
         AND json_extract(anchor.payload_json, '$.createdBy') = 'agent'
         AND json_type(anchor.payload_json, '$.text') = 'text'
         AND json_extract(anchor.payload_json, '$.text') <> ''
         AND json_extract(anchor.payload_json, '$.streaming') = json_extract(exodus_domain_events.payload_json, '$.streaming')
         AND json_extract(anchor.payload_json, '$.id') = json_extract(exodus_domain_events.payload_json, '$.messageId')
         AND json_extract(anchor.payload_json, '$.threadId') = json_extract(exodus_domain_events.payload_json, '$.threadId')
         AND json_extract(anchor.payload_json, '$.runId') = json_extract(exodus_domain_events.payload_json, '$.runId')
         AND json_extract(anchor.payload_json, '$.nodeId') = json_extract(exodus_domain_events.payload_json, '$.nodeId'))
    )
    WHEN exodus_domain_events.event_type IN ('subagent.updated', 'turn-item.updated')
      AND json_type(exodus_domain_events.payload_json, '$.promptSequence') = 'integer'
    THEN json_set(
      json_remove(exodus_domain_events.payload_json, '$.promptSequence'),
      '$.prompt',
      (SELECT json_extract(anchor.payload_json, '$.prompt')
       FROM exodus_domain_events AS anchor
       WHERE anchor.sequence = json_extract(exodus_domain_events.payload_json, '$.promptSequence'))
    )
    ELSE exodus_domain_events.payload_json
  END`;

  const appendProjectEvent = Effect.fn("OrchestrationEventStore.appendProjectEvent")(
    function* (event: UnsequencedProjectEvent) {
      const payload =
        event.type === "project.deleted" || !event.payload.projectIcon
          ? event.payload
          : { ...event.payload, projectIcon: encodeProjectIcon(event.payload.projectIcon) };
      const [row] = yield* ExodusEvents.insert(sql, [
        {
          eventId: event.eventId,
          aggregateKind: "project",
          streamId: event.aggregateId,
          eventType: event.type,
          occurredAt: event.occurredAt,
          commandId: event.commandId,
          causationEventId: event.causationEventId,
          correlationId: event.correlationId,
          actorKind: inferActorKind(event),
          payloadJson: yield* encodeJson(payload),
          metadataJson: yield* encodeJson(event.metadata),
          applicationEventVersion: 2,
        },
      ]);
      if (row === undefined) {
        return yield* Effect.die("Event journal insert returned no project event row");
      }
      return yield* decodeProjectEvent({
        sequence: row.sequence,
        eventId: row.eventId,
        type: row.eventType,
        aggregateKind: row.aggregateKind,
        aggregateId: row.streamId,
        occurredAt: row.occurredAt,
        commandId: row.commandId,
        causationEventId: row.causationEventId,
        correlationId: row.correlationId,
        payload: yield* decodeJson(row.payloadJson),
        metadata: yield* decodeJson(row.metadataJson),
      });
    },
    Effect.mapError(
      toPersistenceSqlOrDecodeError(
        "OrchestrationEventStore.appendProjectEvent:insert",
        "OrchestrationEventStore.appendProjectEvent:decode",
      ),
    ),
  );

  const readApplicationRows = (input: {
    readonly afterSequence: number;
    readonly throughSequence?: number;
    readonly threadId?: ThreadId;
    readonly commandId?: CommandId;
    readonly eventType?: ExecutionDomainEvent["type"];
    readonly onlyAgentEvents?: boolean;
    readonly limit: number;
  }) =>
    sql<ApplicationEventRow>`
      SELECT
        sequence,
        event_id,
        command_id,
        aggregate_kind,
        stream_id,
        event_type,
        occurred_at,
        ${restoredPayloadJson} AS payload_json,
        metadata_json,
        application_event_version,
        causation_event_id,
        correlation_id
      FROM exodus_domain_events
      ${
        // Otherwise the sequence index wins and command lookups scan every V2 event.
        input.commandId !== undefined
          ? sql`INDEXED BY idx_exodus_domain_events_command_id`
          : input.onlyAgentEvents === true
            ? sql``
            : sql`INDEXED BY idx_exodus_domain_events_application_high_water`
      }
      WHERE sequence > ${input.afterSequence}
        AND sequence <= ${input.throughSequence ?? Number.MAX_SAFE_INTEGER}
        AND (
          ${
            input.onlyAgentEvents === true
              ? sql`application_event_version = 2 AND aggregate_kind = 'thread'`
              : sql`aggregate_kind = 'project'
                    OR (application_event_version = 2 AND aggregate_kind = 'thread')`
          }
        )
        AND ${sql.and([
          ...(input.threadId === undefined ? [] : [sql`stream_id = ${input.threadId}`]),
          ...(input.commandId === undefined ? [] : [sql`command_id = ${input.commandId}`]),
          ...(input.eventType === undefined ? [] : [sql`event_type = ${input.eventType}`]),
        ])}
      ORDER BY sequence ASC
      LIMIT ${input.limit}
    `.pipe(NodeSqliteClient.readOnly);

  const appendAgentEvents: OrchestrationEventStore["Service"]["appendAgentEvents"] = (input) =>
    Effect.suspend(() => {
      // A provider content delivery writes its message before the paired timeline item.
      // This reference is local to one append; no across-batch cache or newer body lookup.
      let previous: ExecutionStoredEvent | undefined;
      return Effect.forEach(
        input.events,
        (event) =>
          Effect.gen(function* () {
            const encoded = yield* encodeV2EventJson(event);
            const subagent =
              encoded.type === "subagent.updated"
                ? encoded.payload
                : encoded.type === "turn-item.updated" && encoded.payload.type === "subagent"
                  ? encoded.payload
                  : undefined;
            const promptKey = subagent === undefined ? undefined : `${event.type}:${subagent.id}`;
            const hint = promptKey === undefined ? undefined : promptHints.get(promptKey);
            const payloadJson = yield* encodeJson(encoded.payload);
            const item =
              event.type === "turn-item.updated" && event.payload.type === "assistant_message"
                ? event.payload
                : undefined;
            const message =
              previous?.event.type === "message.updated" ? previous.event.payload : undefined;
            // The journal stores one actual body. Only an exact provider-authored pair in this
            // append may borrow it. The returned event is still complete for every live reader.
            const messageAnchor =
              input.actorKind === "provider" &&
              item !== undefined &&
              message?.role === "assistant" &&
              message.creationSource === "provider" &&
              message.createdBy === "agent" &&
              message.id === item.messageId &&
              item.threadId === event.threadId &&
              previous?.event.threadId === item.threadId &&
              message.threadId === item.threadId &&
              item.runId !== null &&
              item.runId === message.runId &&
              item.nodeId !== null &&
              item.nodeId === message.nodeId &&
              item.nativeItemRef?.strength === "strong" &&
              message.streaming === item.streaming &&
              item.text !== "" &&
              item.text === message.text
                ? previous?.sequence
                : undefined;
            // Deduplicate repeated progress prompts via anchor rows; pruning keeps anchors that retained rows reference.
            const storedPayload =
              messageAnchor !== undefined
                ? sql`json_set(${payloadJson}, '$.text', '', '$.messageTextSequence', CAST(${messageAnchor} AS INTEGER))`
                : hint !== undefined && subagent !== undefined
                  ? sql`CASE WHEN EXISTS (
                  SELECT 1 FROM exodus_domain_events
                  WHERE sequence = ${hint}
                    AND json_type(payload_json, '$.promptSequence') IS NULL
                    AND json_extract(payload_json, '$.prompt') = ${subagent.prompt}
                ) THEN json_set(${payloadJson}, '$.prompt', '', '$.promptSequence', CAST(${hint} AS INTEGER))
                ELSE ${payloadJson} END`
                  : payloadJson;
            const [row] = yield* ExodusEvents.insert(sql, [
              {
                eventId: event.id,
                aggregateKind: "thread",
                streamId: event.threadId,
                eventType: event.type,
                occurredAt: encoded.occurredAt,
                commandId: input.commandId ?? null,
                causationEventId: null,
                correlationId: input.commandId ?? null,
                actorKind: input.actorKind ?? "server",
                payloadJson: storedPayload,
                metadataJson: yield* encodeJson(metadataForV2Event(event)),
                applicationEventVersion: 2,
              },
            ]);
            if (row === undefined) {
              return yield* Effect.die("Event journal insert returned no agent event row");
            }
            if (promptKey !== undefined) {
              const storedPayloadJson = yield* decodeJson(row.payloadJson);
              const storesFullPrompt =
                hint === undefined ||
                storedPayloadJson === null ||
                typeof storedPayloadJson !== "object" ||
                !Object.hasOwn(storedPayloadJson, "promptSequence");
              promptHints.delete(promptKey);
              promptHints.set(promptKey, storesFullPrompt ? row.sequence : hint);
              if (promptHints.size > 4096) {
                const oldest = promptHints.keys().next().value;
                if (oldest !== undefined) promptHints.delete(oldest);
              }
            }
            const stored = yield* decodeV2StoredEvent({
              sequence: row.sequence,
              commandId: input.commandId ?? null,
              event,
            });
            previous = stored;
            return stored;
          }),
        { concurrency: 1 },
      );
    }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "OrchestrationEventStore.appendAgentEvents:insert",
          "OrchestrationEventStore.appendAgentEvents:decode",
        ),
      ),
    );

  const readAgentEvents: OrchestrationEventStore["Service"]["readAgentEvents"] = (input) => {
    const totalLimit =
      input?.limit === undefined ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.floor(input.limit));
    if (totalLimit === 0) {
      return Stream.empty;
    }
    return Stream.paginate(
      { cursor: input?.afterSequence ?? 0, remaining: totalLimit },
      ({ cursor, remaining }) => {
        const pageLimit = Math.min(remaining, READ_PAGE_SIZE);
        return readApplicationRows({
          afterSequence: cursor,
          ...(input?.throughSequence === undefined
            ? {}
            : { throughSequence: input.throughSequence }),
          ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
          ...(input?.commandId === undefined ? {} : { commandId: input.commandId }),
          ...(input?.eventType === undefined ? {} : { eventType: input.eventType }),
          onlyAgentEvents: true,
          limit: pageLimit,
        }).pipe(
          Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.readAgentEvents:query")),
          Effect.map((rows) => {
            const last = rows.at(-1);
            const nextRemaining = remaining - rows.length;
            return [
              rows,
              last === undefined ||
              rows.length < pageLimit ||
              nextRemaining <= 0 ||
              (input?.throughSequence !== undefined && last.sequence >= input.throughSequence)
                ? Option.none()
                : Option.some({ cursor: last.sequence, remaining: nextRemaining }),
            ] as const;
          }),
        );
      },
    ).pipe(
      Stream.filterEffect((row) => keepReplayRow(row, input?.skipUnknownEventTypes)),
      Stream.mapEffect((row) =>
        rowToV2StoredEvent(row).pipe(
          Effect.mapError(
            toPersistenceDecodeError("OrchestrationEventStore.readAgentEvents:decode"),
          ),
        ),
      ),
    );
  };

  const getAgentReplayStats: OrchestrationEventStore["Service"]["getAgentReplayStats"] = (input) =>
    sql<{
      readonly eventCount: number;
      readonly rawPayloadBytes: number;
      readonly hasCreateEvent: number;
    }>`
      SELECT
        COUNT(*) AS "eventCount",
        COALESCE(SUM(octet_length(payload_json)), 0) AS "rawPayloadBytes",
        COALESCE(MAX(event_type = 'thread.created'), 0) AS "hasCreateEvent"
      FROM (
        SELECT ${restoredPayloadJson} AS payload_json, event_type
        FROM exodus_domain_events
        WHERE aggregate_kind = 'thread'
          AND stream_id = ${input.threadId}
          AND application_event_version = 2
          AND sequence > ${input.afterSequence}
          AND sequence <= ${input.throughSequence}
        ORDER BY sequence ASC
        LIMIT ${Math.max(0, Math.floor(input.maxEvents)) + 1}
      )
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.getAgentReplayStats:query")),
      Effect.map((rows) => ({
        eventCount: rows[0]?.eventCount ?? 0,
        rawPayloadBytes: rows[0]?.rawPayloadBytes ?? 0,
        hasCreateEvent: (rows[0]?.hasCreateEvent ?? 0) !== 0,
      })),
    );

  const getReplayStats: OrchestrationEventStore["Service"]["getReplayStats"] = (input) =>
    sql<{ readonly eventCount: number; readonly rawPayloadBytes: number }>`
      SELECT
        COUNT(*) AS "eventCount",
        COALESCE(SUM(octet_length(${restoredPayloadJson})), 0) AS "rawPayloadBytes"
      FROM exodus_domain_events INDEXED BY idx_exodus_domain_events_application_high_water
      WHERE sequence > ${input.afterSequence}
        AND sequence <= ${input.throughSequence}
        AND (
          aggregate_kind = 'project'
          OR (application_event_version = 2 AND aggregate_kind = 'thread')
        )
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.getReplayStats:query")),
      Effect.map((rows) => ({
        eventCount: rows[0]?.eventCount ?? 0,
        rawPayloadBytes: rows[0]?.rawPayloadBytes ?? 0,
      })),
    );

  const latestAgentSequence: OrchestrationEventStore["Service"]["latestAgentSequence"] = (
    threadId,
  ) =>
    sql<{ readonly sequence: number | null }>`
      SELECT MAX(sequence) AS sequence
      FROM exodus_domain_events
      ${
        threadId === undefined
          ? // The planner can otherwise pick the covering stream index and scan every agent event.
            sql`INDEXED BY idx_exodus_domain_events_application_sequence`
          : sql`INDEXED BY idx_exodus_domain_events_agent_stream_sequence`
      }
      WHERE application_event_version = 2
        AND aggregate_kind = 'thread'
        ${threadId === undefined ? sql`` : sql`AND stream_id = ${threadId}`}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.sequence ?? 0),
      Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.latestAgentSequence:query")),
    );

  // The OR planner otherwise scans every V2 event instead of seeking the final sequence.
  const latestApplicationSequence = sql<{ readonly sequence: number | null }>`
    SELECT MAX(sequence) AS sequence
    FROM exodus_domain_events INDEXED BY idx_exodus_domain_events_application_high_water
    WHERE aggregate_kind = 'project'
      OR (application_event_version = 2 AND aggregate_kind = 'thread')
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.sequence ?? 0),
    Effect.mapError(
      toPersistenceSqlError("OrchestrationEventStore.latestApplicationSequence:query"),
    ),
  );

  const prunedThroughSequence = sql<{ readonly last_sequence: number | null }>`
    SELECT pruned_through AS last_sequence FROM exodus_event_progress WHERE singleton = 1
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.last_sequence ?? 0),
    Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.prunedThroughSequence:query")),
  );

  // Advance over raw rows so even a full page of unknown types cannot end replay early.
  const catchUpApplicationEvents = (input: {
    readonly afterSequence: number;
    readonly throughSequence: number;
    readonly skipUnknownEventTypes?: boolean;
  }): Stream.Stream<ApplicationStoredEvent, OrchestrationEventStoreError> =>
    Stream.paginate(input.afterSequence, (afterSequence) =>
      readApplicationRows({
        afterSequence,
        throughSequence: input.throughSequence,
        limit: READ_PAGE_SIZE,
      }).pipe(
        Effect.mapError(
          toPersistenceSqlError("OrchestrationEventStore.readApplicationEvents:query"),
        ),
        Effect.map((rows) => {
          const last = rows.at(-1);
          return [
            rows,
            last === undefined ||
            rows.length < READ_PAGE_SIZE ||
            last.sequence >= input.throughSequence
              ? Option.none()
              : Option.some(last.sequence),
          ] as const;
        }),
      ),
    ).pipe(
      Stream.filterEffect((row) => keepReplayRow(row, input.skipUnknownEventTypes)),
      Stream.mapEffect((row) =>
        rowToApplicationStoredEvent(row).pipe(
          Effect.mapError(
            toPersistenceDecodeError("OrchestrationEventStore.readApplicationEvents:decode"),
          ),
        ),
      ),
    );

  const streamProjectedApplicationEvents: OrchestrationEventStore["Service"]["streamProjectedApplicationEvents"] =
    (input) =>
      replayAndBufferProjectedLiveEvents<
        ApplicationStoredEvent,
        ReturnType<typeof input.project>,
        OrchestrationEventStoreError,
        never
      >({
        subscribe: PubSub.subscribe(committedEvents),
        latestSequence: latestApplicationSequence,
        afterSequence: input.afterSequence ?? 0,
        project: input.project,
        ...(input.filter === undefined ? {} : { filter: input.filter }),
        replay: (throughSequence) =>
          catchUpApplicationEvents({
            afterSequence: input?.afterSequence ?? 0,
            throughSequence,
          }),
      }).pipe(
        Stream.catchTag("LiveStreamBufferError", (cause) =>
          Stream.fail(
            toPersistenceSqlError("OrchestrationEventStore.streamApplicationEvents:buffer")(cause),
          ),
        ),
      );

  const streamApplicationEvents: OrchestrationEventStore["Service"]["streamApplicationEvents"] = (
    input,
  ) => streamProjectedApplicationEvents({ ...input, project: (event) => event });

  return {
    appendProjectEvent,
    appendAgentEvents,
    readAgentEvents,
    getAgentReplayStats,
    getReplayStats,
    latestAgentSequence,
    latestApplicationSequence,
    prunedThroughSequence,
    appendExodusEvents: (events) =>
      ExodusEvents.append(sql, events).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "OrchestrationEventStore.appendExodusEvents:insert",
            "OrchestrationEventStore.appendExodusEvents:encode",
          ),
        ),
      ),
    latestExodusSequence: ExodusEvents.latestSequence(sql).pipe(
      Effect.mapError(toPersistenceSqlError("OrchestrationEventStore.latestExodusSequence:query")),
    ),
    readExodusEventsPage: (input) =>
      ExodusEvents.readPage(sql, input).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "OrchestrationEventStore.readExodusEventsPage:query",
            "OrchestrationEventStore.readExodusEventsPage:decode",
          ),
        ),
      ),
    notifyExodusCommitted: PubSub.publish(exodusCommits, undefined).pipe(Effect.asVoid),
    subscribeExodusCommits: PubSub.subscribe(exodusCommits).pipe(
      Effect.map((commits) => ({ streamId: exodusStreamId, commits })),
    ),
    readApplicationEvents: catchUpApplicationEvents,
    publishCommitted: (events) => PubSub.publishAll(committedEvents, events).pipe(Effect.asVoid),
    streamApplicationEvents,
    streamProjectedApplicationEvents,
  } satisfies OrchestrationEventStore["Service"];
});

export const layer = Layer.effect(OrchestrationEventStore, makeEventStore);
