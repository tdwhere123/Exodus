import { PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationChangeFeed,
  type ObservationConsumerScope,
  type ObservationFactRecord,
} from "@exodus/observation-core/feed";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import { queueObservationExecutionInTx } from "./observationExecution.ts";
import { notifyObservationCommitted, ObservationProcessGeneration } from "../../observation/truth/observationStore.ts";
import * as FeedLive from "../../observation/feed/ObservationFeedLive.ts";
import { advanceConsumerCursorInTx, readConsumerCursorInTx } from "../../observation/feed/observationConsumerCursor.ts";

const scope = { consumer: "automation", consumerId: "automation" } satisfies ObservationConsumerScope;
const pageSize = PositiveInt.make(64);
const decodeTiming = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  group: Schema.String,
  offlineBatch: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.Finite),
  defaultWindowMs: Schema.optionalKey(Schema.Finite),
})));

const queueFact = Effect.fn("AutomationFeedConsumer.queueFact")(function* (
  fact: ObservationFactRecord,
) {
  const sql = yield* SqlClient.SqlClient;
  const generation = yield* ObservationProcessGeneration;
  // Rule resume boundaries are positions in the orchestration projection log.
  const [current] = yield* sql<{
    timing: string | null;
    producerGeneration: string | null;
    projectionSequence: number | null;
  }>`
    SELECT json_extract(e.fact_details_json, '$.automationTiming') AS timing,
      e.producer_generation AS producerGeneration,
      CASE WHEN EXISTS (
        SELECT 1 FROM exodus_observation_rules r
        WHERE r.subscription_id = e.subscription_id AND r.resume_after_sequence IS NOT NULL
      ) THEN (
        SELECT max(o.sequence) FROM orchestration_events o
        WHERE o.aggregate_kind = 'exodus_observation' AND o.stream_id = 'exodus_observation'
          AND json_extract(o.payload_json, '$.entity.entity') = 'event'
          AND json_extract(o.payload_json, '$.entity.value.eventId') = e.event_id
      ) END AS projectionSequence
    FROM exodus_observation_events e
    JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
    WHERE e.event_id = ${fact.eventId} AND s.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM exodus_observation_deliveries d
        JOIN json_each(d.event_ids_json) m ON m.value = e.event_id
        WHERE d.subscription_id = e.subscription_id AND d.rule_id IS NOT NULL
      )
  `;
  if (current === undefined) return false;
  const timing = current.timing === null ? undefined : yield* decodeTiming(current.timing);
  // Pre-upgrade facts lack producer provenance and are also backlog.
  const offlineBatch = timing?.offlineBatch ??
    (current.producerGeneration === generation ? undefined : `restart:${generation}`);
  return yield* queueObservationExecutionInTx(
    {
      eventId: fact.eventId,
      subscriptionId: fact.subscriptionId,
      dedupeKey: fact.dedupeKey,
      sourceRef: fact.sourceRef,
      occurredAt: fact.occurredAt,
      receivedAt: fact.receivedAt,
      relayReceivedAt: fact.relayReceivedAt,
      summaryTitle: fact.summary,
      payload: fact.payload,
      createdAt: fact.createdAt,
    },
    current.projectionSequence,
    timing?.group ?? fact.sourceKind,
    offlineBatch,
    timing?.expiresAt,
    timing?.defaultWindowMs,
  );
});

const consumePage = Effect.fn("AutomationFeedConsumer.consumePage")(function* (
  feed: ObservationChangeFeed["Service"],
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(Effect.gen(function* () {
    const cursor = yield* readConsumerCursorInTx(scope);
    const page = yield* feed.readAfter(scope, cursor, pageSize);
    if (page.nextCursor === null || page.nextCursor.token === cursor?.token) return false;
    let queued = false;
    for (const change of page.changes) {
      if (change._tag === "fact" && (yield* queueFact(change.fact))) queued = true;
    }
    yield* advanceConsumerCursorInTx(scope, page.nextCursor);
    if (queued) yield* sql.afterCommit(notifyObservationCommitted);
    return page.hasMore;
  }));
});

export const drainAutomationFeed = Effect.fn("AutomationFeedConsumer.drain")(function* () {
  const drain = Effect.fn("AutomationFeedConsumer.drainPages")(function* (
    feed: ObservationChangeFeed["Service"],
  ) {
    while (yield* consumePage(feed)) {}
  });
  const feed = yield* Effect.serviceOption(ObservationChangeFeed);
  if (Option.isSome(feed)) return yield* drain(feed.value);
  const events = yield* Effect.serviceOption(EventStore.OrchestrationEventStore);
  return yield* Effect.flatMap(ObservationChangeFeed, drain).pipe(
    Effect.provide(FeedLive.layer.pipe(Layer.provide(
      Option.isSome(events)
        ? Layer.succeed(EventStore.OrchestrationEventStore, events.value)
        : EventStore.layer,
    ))),
  );
});
