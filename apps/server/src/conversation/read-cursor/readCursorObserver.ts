import { ConversationReadState } from "@exodus/contracts/conversation";
import {
  ConversationId,
  EventId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ApplicationStoredEvent, DomainEvent } from "@exodus/contracts/protocol/projection";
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
  readConversationReadStateInTx,
  readStateProjectionChange,
} from "./readCursorStore.ts";

class ReadCursorObservationDefect extends Schema.TaggedError<ReadCursorObservationDefect>()(
  "ReadCursorObservationDefect",
  { cause: Schema.Defect() },
) {}

const encodeReadStateJson = Schema.encodeEffect(Schema.fromJsonString(ConversationReadState));

const retryObservation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchDefect((cause) => Effect.fail(new ReadCursorObservationDefect({ cause }))),
    Effect.tapError((cause) =>
      Effect.logWarning("Conversation read cursor observation failed and will retry", { cause }),
    ),
    Effect.retry(Schedule.spaced("500 millis")),
  );

function isFinalizedAssistantApplicationEvent(stored: ApplicationStoredEvent): boolean {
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
  return false;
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

export const emitConversationReadStateForThread = Effect.fn(
  "ConversationReadCursorObserver.emitForThread",
)(function* (
  threadId: ThreadId,
  lastEmittedByConversation?: Map<string, string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const conversationId = yield* lookupConversationIdByThread(threadId);
  if (conversationId === undefined) return false;

  const outcome = yield* sql.withTransaction(
    Effect.gen(function* () {
      const txSql = yield* SqlClient.SqlClient;
      const state = yield* readConversationReadStateInTx(txSql, conversationId);
      if (state === undefined || state.unreadCount === 0) {
        return { emitted: false as const };
      }
      const serialized = yield* encodeReadStateJson(state).pipe(Effect.orDie);
      if (lastEmittedByConversation?.get(conversationId) === serialized) {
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
  if (!outcome.emitted) return false;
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
          Effect.suspend(() =>
            Stream.runForEach(
              events.streamApplicationEvents({ afterSequence: cursor }),
              Effect.fn("ConversationReadCursorObserver.consumeApplicationEvent")(function* (stored) {
                if ("event" in stored && isFinalizedAssistantApplicationEvent(stored)) {
                  yield* emitConversationReadStateForThread(
                    stored.event.threadId,
                    lastEmittedByConversation,
                  );
                }
                cursor = stored.sequence;
              }),
            ),
          ),
        );
      }),
    );
  }),
);
