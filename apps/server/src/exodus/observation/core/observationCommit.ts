import {
  EntityVersion,
  ObservationDeliveryId,
  type ObservationInstant,
  Revision,
  ObservationEvent,
  type ObservationSubscription,
} from "@exodus/contracts/exodus";
import type {
  NormalizedObservationFactInput,
  ObservationFactBatch,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationSourceKind } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import * as EventStore from "../../../persistence/OrchestrationEventStore.ts";
import {
  readCursorInTx,
  readSubscriptionInTx,
  recordDeliveryInTx,
} from "../observationStore.ts";
import * as SinkLive from "./ObservationFactSinkLive.ts";

export interface AutomationFactTiming {
  readonly group: string;
  readonly offlineBatch?: string | undefined;
  /** Unix epoch milliseconds, so the deadline survives a process restart. */
  readonly expiresAt?: number | undefined;
  readonly defaultWindowMs?: number | undefined;
}

const decodeEventPayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeObservationEvent = Schema.decodeUnknownEffect(ObservationEvent);
const encodeAutomationTiming = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const commitObservationBatchInTx = Effect.fn("ObservationCommit.commitBatch")(function* (
  batch: ObservationFactBatch,
  expectedCursorVersion: EntityVersion | null,
) {
  const sink = yield* Effect.serviceOption(ObservationFactSink);
  if (Option.isSome(sink)) return yield* sink.value.commit(batch, expectedCursorVersion);
  const events = yield* Effect.serviceOption(EventStore.OrchestrationEventStore);
  const layer = SinkLive.layer.pipe(
    Layer.provide(
      Option.isSome(events)
        ? Layer.succeed(EventStore.OrchestrationEventStore, events.value)
        : EventStore.layer,
    ),
  );
  return yield* Effect.flatMap(ObservationFactSink, (service) =>
    service.commit(batch, expectedCursorVersion),
  ).pipe(Effect.provide(layer));
});

export const recordObservationViewInTx = Effect.fn("ObservationCommit.recordView")(function* (
  event: ObservationEvent,
) {
  const inserted = yield* recordDeliveryInTx({
    deliveryId: ObservationDeliveryId.make(uuidV4Unsafe()),
    subscriptionId: event.subscriptionId,
    ruleId: null,
    ruleVersion: null,
    grantId: null,
    grantRevision: null,
    sealedAction: null,
    timingGeneration: null,
    dueMonoMs: null,
    claimGeneration: null,
    claimedMonoMs: null,
    channel: "notification_view",
    coalesceKey: event.dedupeKey,
    eventIds: [event.eventId],
    sourceRefs: [event.sourceRef],
    status: "delivered",
    executionRef: null,
    reason: null,
    createdAt: event.createdAt,
    updatedAt: event.createdAt,
  });
  if (!inserted) return yield* Effect.fail({ _tag: "ObservationWriteConflict", message: "Notification view already exists" } as const);
});

export const attachAutomationTimingInTx = Effect.fn("ObservationCommit.attachTiming")(function* (
  eventId: ObservationEvent["eventId"],
  timing: AutomationFactTiming,
) {
  const sql = yield* SqlClient.SqlClient;
  const encoded = yield* encodeAutomationTiming(timing);
  yield* sql`
    UPDATE exodus_observation_events
    SET fact_details_json = json_set(fact_details_json, '$.automationTiming', json(${encoded}))
    WHERE event_id = ${eventId}
  `;
});

export const recordObservationThroughSinkInTx = Effect.fn("ObservationCommit.recordFact")(function* (
  input: {
    readonly subscription: ObservationSubscription;
    readonly sourceKind: ObservationSourceKind;
    readonly fact: NormalizedObservationFactInput;
    readonly now: ObservationInstant;
    readonly cursorValue: string | null;
    readonly coverage: Pick<
      ObservationFactBatch["coverageInterval"],
      "coverageMode" | "coveredFromAt" | "coveredThroughAt" | "historyGap"
    >;
    readonly timing?: AutomationFactTiming;
    readonly notificationView?: boolean;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(Effect.gen(function* () {
    const { subscription, sourceKind, fact, now, cursorValue } = input;
    const { coverageMode, coveredFromAt, coveredThroughAt, historyGap } = input.coverage;
    const coverage = { coverageMode, coveredFromAt, coveredThroughAt, historyGap };
    const { subscriptionId } = subscription;
    const current = yield* readSubscriptionInTx(subscriptionId);
    if (current?.status !== "active" || current.version !== subscription.version) {
      return yield* Effect.fail({ _tag: "ObservationWriteConflict", message: "Subscription changed before commit" } as const);
    }
    const [duplicate] = yield* sql<{
      eventId: string;
      sourceId: string;
      revision: number;
      occurredAt: string;
      receivedAt: string;
      relayReceivedAt: string | null;
      summaryTitle: string;
      payloadJson: string;
      createdAt: string;
    }>`
      SELECT e.event_id AS eventId, e.source_id AS sourceId, e.source_revision AS revision,
        e.occurred_at AS occurredAt, e.received_at AS receivedAt, e.relay_received_at AS relayReceivedAt,
        e.summary_title AS summaryTitle, e.payload_json AS payloadJson, e.created_at AS createdAt
      FROM exodus_observation_events e
      JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
      WHERE e.subscription_id = ${subscriptionId} AND e.dedupe_key = ${fact.dedupeKey}
        AND e.is_baseline = 0
    `;
    if (duplicate !== undefined) {
      const { sourceId, revision, payloadJson, ...stored } = duplicate;
      const event = yield* decodeObservationEvent({
        ...stored, subscriptionId, dedupeKey: fact.dedupeKey, sourceRef: { sourceId, revision },
        payload: yield* decodeEventPayload(payloadJson),
      });
      return { kind: "duplicate", event } as const;
    }
    const previous = yield* readCursorInTx(subscriptionId);
    const version = EntityVersion.make((previous?.version ?? 0) + 1);
    const receipt = yield* commitObservationBatchInTx({
      subscriptionId,
      sourceKind,
      facts: [fact],
      nextCursor: { subscriptionId, ...coverage, cursorToken: cursorValue, syncedAt: now, version },
      coverageInterval: {
        subscriptionId, ...coverage, cursorVersion: Revision.make(version), intervalOrdinal: 0,
        recordedAt: now,
      },
    }, previous?.version ?? null);
    const [recorded] = receipt.recordedFacts;
    if (recorded?.status !== "recorded") {
      return yield* Effect.fail({
        _tag: "ObservationWriteConflict",
        message: "The fact was not recorded after acquiring the subscription transaction",
      } as const);
    }
    const event: ObservationEvent = {
      subscriptionId,
      eventId: recorded.eventId,
      sourceRef: recorded.sourceRef,
      dedupeKey: fact.dedupeKey,
      occurredAt: fact.occurredAt,
      receivedAt: fact.receivedAt ?? receipt.committedAt,
      relayReceivedAt: fact.relayReceivedAt ?? null,
      summaryTitle: fact.summary,
      payload: fact.payload,
      createdAt: receipt.committedAt,
    };
    if (input.timing !== undefined) yield* attachAutomationTimingInTx(event.eventId, input.timing);
    if (input.notificationView === true) yield* recordObservationViewInTx(event);
    return { kind: "recorded", event } as const;
  }));
});
