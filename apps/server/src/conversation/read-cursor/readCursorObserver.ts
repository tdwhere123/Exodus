import { ConversationReadState } from "@exodus/contracts/conversation";
import {
  ConversationId,
  EventId,
  IsoDateTime,
  RoomId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionChange,
  type ApplicationStoredEvent,
  type DomainEvent,
} from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import {
  readConversationReadStateFromMetaInTx,
  readConversationReadStateInTx,
  readStateProjectionChange,
} from "./readCursorStore.ts";

class ReadCursorObservationDefect extends Schema.TaggedError<ReadCursorObservationDefect>()(
  "ReadCursorObservationDefect",
  { cause: Schema.Defect() },
) {}

const encodeReadStateJson = Schema.encodeEffect(Schema.fromJsonString(ConversationReadState));
const decodeDomainChangeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DomainProjectionChange),
);

const retryObservation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchDefect((cause) => Effect.fail(new ReadCursorObservationDefect({ cause }))),
    Effect.tapError((cause) =>
      Effect.logWarning("Conversation read cursor observation failed and will retry", { cause }),
    ),
    Effect.retry(Schedule.spaced("500 millis")),
  );

function isReadStateAffectingApplicationEvent(stored: ApplicationStoredEvent): boolean {
  if (!("event" in stored)) return false;
  const { event } = stored;
  if (event.type === "message.updated") {
    return event.payload.role === "assistant" && event.payload.streaming === false;
  }
  if (event.type === "turn-item.updated") {
    return (
      event.payload.type === "assistant_message" &&
      event.payload.status !== "pending" &&
      event.payload.status !== "running" &&
      event.payload.status !== "waiting"
    );
  }
  if (event.type === "run.updated") {
    return event.payload.status === "rolled_back";
  }
  return (
    event.type === "thread.deleted" ||
    event.type === "thread.archived" ||
    event.type === "thread.unarchived"
  );
}

const lookupConversationIdByThread = Effect.fn(
  "ConversationReadCursorObserver.lookupConversationId",
)(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly conversationId: string | null }>`
    SELECT conversation_id AS conversationId
    FROM exodus_execution_bindings
    WHERE thread_id = ${threadId}
      AND kind IN ('bot_main', 'bot_fork')
      AND conversation_id IS NOT NULL
    ORDER BY status = 'valid' DESC, generation DESC, updated_at DESC
    LIMIT 1
  `;
  return row?.conversationId == null ? undefined : ConversationId.make(row.conversationId);
});

const decodePersistedReadState = Effect.fn(
  "ConversationReadCursorObserver.decodePersistedReadState",
)(function* (payloadJson: string) {
  const change = yield* decodeDomainChangeJson(payloadJson);
  if (change.kind === "upsert" && change.entity.entity === "conversation_read_state") {
    return {
      kind: "upsert" as const,
      conversationId: change.entity.value.conversationId,
      serialized: yield* encodeReadStateJson(change.entity.value),
    };
  }
  if (change.kind === "remove" && change.key.entity === "conversation_read_state") {
    return {
      kind: "remove" as const,
      conversationId: change.key.conversationId,
    };
  }
  return undefined;
}, Effect.orDie);

const readPersistedReadStateMapInTx = Effect.fn(
  "ConversationReadCursorObserver.readPersistedReadStates",
)(function* (txSql: SqlClient.SqlClient) {
  const rows = yield* txSql<{ readonly payloadJson: string }>`
    SELECT payload_json AS payloadJson
    FROM orchestration_events INDEXED BY idx_orchestration_events_exodus_sequence
    WHERE aggregate_kind = 'exodus'
      AND event_type = 'exodus.projection.changed'
      AND (
        (
          json_extract(payload_json, '$.kind') = 'upsert'
          AND json_extract(payload_json, '$.entity.entity') = 'conversation_read_state'
        )
        OR (
          json_extract(payload_json, '$.kind') = 'remove'
          AND json_extract(payload_json, '$.key.entity') = 'conversation_read_state'
        )
      )
    ORDER BY sequence ASC
  `;
  const persisted = new Map<string, string>();
  for (const row of rows) {
    const entry = yield* decodePersistedReadState(row.payloadJson);
    if (entry === undefined) continue;
    if (entry.kind === "upsert") {
      persisted.set(entry.conversationId, entry.serialized);
    } else {
      persisted.delete(entry.conversationId);
    }
  }
  return persisted;
});

const readLatestPersistedReadStateJsonInTx = Effect.fn(
  "ConversationReadCursorObserver.readLatestPersistedReadState",
)(function* (txSql: SqlClient.SqlClient, conversationId: ConversationId) {
  const [row] = yield* txSql<{ readonly payloadJson: string }>`
    SELECT payload_json AS payloadJson
    FROM orchestration_events INDEXED BY idx_orchestration_events_exodus_sequence
    WHERE aggregate_kind = 'exodus'
      AND event_type = 'exodus.projection.changed'
      AND (
        (
          json_extract(payload_json, '$.kind') = 'upsert'
          AND json_extract(payload_json, '$.entity.entity') = 'conversation_read_state'
          AND json_extract(payload_json, '$.entity.value.conversationId') = ${conversationId}
        )
        OR (
          json_extract(payload_json, '$.kind') = 'remove'
          AND json_extract(payload_json, '$.key.entity') = 'conversation_read_state'
          AND json_extract(payload_json, '$.key.conversationId') = ${conversationId}
        )
      )
    ORDER BY sequence DESC
    LIMIT 1
  `;
  if (row === undefined) return undefined;
  const entry = yield* decodePersistedReadState(row.payloadJson);
  return entry?.kind === "upsert" ? entry.serialized : undefined;
});

const reconcileConversationReadStatesOnStartup = Effect.fn(
  "ConversationReadCursorObserver.reconcileOnStartup",
)(function* (lastEmittedByConversation: Map<string, string>) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const outcome = yield* sql.withTransaction(
    Effect.gen(function* () {
      const txSql = yield* SqlClient.SqlClient;
      const persisted = yield* readPersistedReadStateMapInTx(txSql);
      const activeRows = yield* txSql<{
        readonly conversationId: string;
        readonly kind: "main" | "fork";
        readonly roomId: string | null;
        readonly updatedAt: string;
      }>`
        SELECT c.conversation_id AS conversationId, c.kind, c.room_id AS roomId, c.updated_at AS updatedAt
        FROM exodus_conversations AS c
        JOIN exodus_bots AS b ON b.bot_id = c.bot_id
        LEFT JOIN exodus_forks AS f ON f.fork_conversation_id = c.conversation_id
        WHERE (c.kind = 'main' AND b.lifecycle = 'active')
           OR (c.kind = 'fork' AND b.lifecycle = 'active' AND (f.status IS NULL OR f.status = 'active'))
        ORDER BY c.conversation_id ASC
      `;
      const occurredAt = DateTime.formatIso(yield* DateTime.now);
      const domainEvents: Array<DomainEvent> = [];
      const nextEmitted = new Map<string, string>(persisted);
      for (const row of activeRows) {
        const conversationId = ConversationId.make(row.conversationId);
        const state = yield* readConversationReadStateFromMetaInTx(txSql, {
          conversationId,
          kind: row.kind,
          roomId: row.roomId === null ? null : RoomId.make(row.roomId),
          updatedAt: IsoDateTime.make(row.updatedAt),
        });
        if (state === undefined) continue;
        const serialized = yield* encodeReadStateJson(state).pipe(Effect.orDie);
        const prior = persisted.get(conversationId);
        if (prior === serialized) continue;
        if (prior === undefined && state.unreadCount === 0) continue;
        domainEvents.push({
          eventId: EventId.make(uuidV4Unsafe()),
          requestId: null,
          occurredAt,
          change: readStateProjectionChange(state),
        });
        nextEmitted.set(conversationId, serialized);
      }
      if (domainEvents.length > 0) {
        yield* events.appendExodusEvents(domainEvents);
      }
      return { emittedCount: domainEvents.length, nextEmitted };
    }),
  );
  lastEmittedByConversation.clear();
  for (const [conversationId, serialized] of outcome.nextEmitted) {
    lastEmittedByConversation.set(conversationId, serialized);
  }
  if (outcome.emittedCount > 0) {
    yield* events.notifyExodusCommitted;
  }
});

const emitConversationReadStateForThread = Effect.fn(
  "ConversationReadCursorObserver.emitForThread",
)(function* (threadId: ThreadId, lastEmittedByConversation?: Map<string, string>) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const conversationId = yield* lookupConversationIdByThread(threadId);
  if (conversationId === undefined) return false;

  const outcome = yield* sql.withTransaction(
    Effect.gen(function* () {
      const txSql = yield* SqlClient.SqlClient;
      const state = yield* readConversationReadStateInTx(txSql, conversationId);
      if (state === undefined) {
        return { emitted: false as const };
      }
      const serialized = yield* encodeReadStateJson(state).pipe(Effect.orDie);
      if (lastEmittedByConversation?.get(conversationId) === serialized) {
        return { emitted: false as const };
      }
      const persisted = yield* readLatestPersistedReadStateJsonInTx(txSql, conversationId);
      if (persisted === serialized) {
        return { emitted: false as const, syncedSerialized: serialized };
      }
      const prior = lastEmittedByConversation?.get(conversationId) ?? persisted;
      if (
        prior === undefined &&
        state.unreadCount === 0 &&
        state.cursor === null &&
        state.version <= 1
      ) {
        return { emitted: false as const };
      }
      const occurredAt = DateTime.formatIso(yield* DateTime.now);
      const domainEvent: DomainEvent = {
        eventId: EventId.make(uuidV4Unsafe()),
        requestId: null,
        occurredAt,
        change: readStateProjectionChange(state),
      };
      yield* events.appendExodusEvents([domainEvent]);
      return { emitted: true as const, serialized };
    }),
  );
  if (!outcome.emitted) {
    if ("syncedSerialized" in outcome && outcome.syncedSerialized !== undefined) {
      lastEmittedByConversation?.set(conversationId, outcome.syncedSerialized);
    }
    return false;
  }
  lastEmittedByConversation?.set(conversationId, outcome.serialized);
  yield* events.notifyExodusCommitted;
  return true;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = yield* OrchestrationEventStore;
    const lastEmittedByConversation = new Map<string, string>();
    yield* forkParked(
      Effect.gen(function* () {
        let cursor = yield* retryObservation(events.latestApplicationSequence);
        yield* retryObservation(
          reconcileConversationReadStatesOnStartup(lastEmittedByConversation),
        );
        yield* retryObservation(
          Effect.suspend(() =>
            Stream.runForEach(
              events.streamApplicationEvents({ afterSequence: cursor }),
              Effect.fn("ConversationReadCursorObserver.consumeApplicationEvent")(
                function* (stored) {
                  if ("event" in stored && isReadStateAffectingApplicationEvent(stored)) {
                    yield* emitConversationReadStateForThread(
                      stored.event.threadId,
                      lastEmittedByConversation,
                    );
                  }
                  cursor = stored.sequence;
                },
              ),
            ),
          ),
        );
      }),
    );
  }),
);
