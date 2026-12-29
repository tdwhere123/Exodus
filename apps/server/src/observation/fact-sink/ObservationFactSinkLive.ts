import {
  EntityVersion,
  ObservationCorrelationId,
  ObservationEventId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  ObservationInstant,
  type ObservationEvent,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import type { SourceOwner } from "@exodus/contracts/source";
import {
  ObservationFactBatch,
  type ObservationBaselineEntitySnapshot,
  type NormalizedObservationFactInput,
  type ObservationSourceRevisionRef,
} from "@exodus/observation-core/collector";
import {
  ObservationFactSink,
  ObservationSinkError,
  type ObservationCollectionScope,
} from "@exodus/observation-core/sink";
import {
  EnvironmentSourceRegistry,
  type ObservationCoverageInterval,
  type ObservationCursor,
  type ObservationHistoryGap,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { createFormalSource } from "../../source/reader/sourceStore.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
} from "../subscription/sourceKindSupport.ts";
import {
  appendObservationChangeInTx,
  hasActiveSubscriptionOwnerInTx,
  notifyObservationCommitted,
  observationPayloadDigest,
  recordCorrelationInTx,
} from "../truth/observationStore.ts";
import {
  decodeSourceOwner,
  encodeCoverageDetails,
  encodeCursorDetails,
  encodeFactDetails,
  type OfflineWindowEnd,
  projectionCoverage,
  sourceOwnerInput,
} from "../truth/observationLedgerCodec.ts";

const decodeBatch = Schema.decodeUnknownEffect(ObservationFactBatch);
const isSinkError = Schema.is(ObservationSinkError);
const internalFault = { _tag: "internal_fault" } as const;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const mapCommitError = (error: unknown) =>
  isSinkError(error)
    ? Effect.fail(error)
    : Effect.logError("Observation commit failed", error).pipe(
        Effect.andThen(Effect.fail(internalFault)),
      );

export interface AutomationFactTiming {
  readonly group: string;
  readonly offlineBatch?: string | undefined;
  readonly awaitingCoverage?: boolean | undefined;
  readonly observedAfterSequence?: number | undefined;
  /** Unix epoch milliseconds, so the deadline survives a process restart. */
  readonly expiresAt?: number | undefined;
  readonly defaultWindowMs?: number | undefined;
}

const encodeAutomationTiming = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
export const attachAutomationTimingInTx = Effect.fn("ObservationCommit.attachTiming")(function* (
  eventIds: ReadonlyArray<ObservationEvent["eventId"]>,
  timing: AutomationFactTiming,
) {
  const sql = yield* SqlClient.SqlClient;
  const encoded = yield* encodeAutomationTiming(timing);
  yield* sql`
    UPDATE exodus_observation_events
    SET fact_details_json = json_set(fact_details_json, '$.automationTiming', json(${encoded}))
    WHERE event_id IN ${sql.in(eventIds)}
  `;
});

const insertEvent = Effect.fn("ObservationFactSink.insertEvent")(function* (
  event: ObservationEvent,
  collectionGeneration: number,
  owner: SourceOwner,
  fact: NormalizedObservationFactInput | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const { subscriptionId, eventId, sourceRef, createdAt } = event;
  const payload = yield* encodeJson(event.payload);
  yield* createFormalSource({
    ...sourceRef,
    owner,
    author: { kind: "system" },
    locator: { kind: "environment_event", subscriptionId, eventId },
    digest: observationPayloadDigest(payload),
    publicationStatus: "committed",
    createdAt,
    metadata: {
      resourceKind: "event",
      mimeType: "application/json",
      byteSize: Buffer.byteLength(payload),
      location: { kind: "inline_data" },
    },
  });
  const details =
    fact === null
      ? null
      : yield* encodeFactDetails({
          ...fact,
          correlationHints: fact.correlationHints ?? [],
        });
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, relay_received_at, summary_title, payload_json, created_at, is_baseline,
      fact_details_json, collection_generation
    ) VALUES (
      ${eventId}, ${subscriptionId}, ${event.dedupeKey}, ${sourceRef.sourceId}, ${sourceRef.revision},
      ${event.occurredAt}, ${event.receivedAt}, ${event.relayReceivedAt}, ${event.summaryTitle},
      ${payload}, ${createdAt}, ${Number(fact === null)}, ${details}, ${collectionGeneration}
    )
  `;
  yield* appendObservationChangeInTx(
    { kind: "upsert", entity: { entity: "event", value: event } },
    createdAt,
  );
});

const putEntity = Effect.fn("ObservationFactSink.putEntity")(function* (
  subscriptionId: ObservationEvent["subscriptionId"],
  entity: ObservationBaselineEntitySnapshot,
  sourceRef: ObservationSourceRevisionRef,
  updatedAt: ObservationInstant,
  cursorOrdered = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const state = yield* encodeJson(entity.state);
  yield* sql`
    INSERT INTO exodus_observation_entities (
      subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
    ) VALUES (
      ${subscriptionId}, ${entity.entityKey}, ${state}, ${sourceRef.sourceId},
      ${sourceRef.revision}, ${entity.observedAt}, ${updatedAt}
    )
    ON CONFLICT(subscription_id, entity_key) DO UPDATE SET
      state_json = excluded.state_json, source_id = excluded.source_id,
      source_revision = excluded.source_revision, observed_at = excluded.observed_at,
      updated_at = excluded.updated_at
    WHERE ${cursorOrdered ? 1 : 0} = 1 OR excluded.observed_at >= exodus_observation_entities.observed_at
  `;
});

const newEventId = () => ObservationEventId.make(uuidV4Unsafe());

const newSourceRef = () => ({
  sourceId: SourceId.make(uuidV4Unsafe()),
  revision: Revision.make(1),
});

const writeBaseline = Effect.fn("ObservationFactSink.writeBaseline")(function* (
  subscriptionId: ObservationEvent["subscriptionId"],
  collectionGeneration: number,
  snapshot: NonNullable<ObservationFactBatch["baselineSnapshot"]>,
  owner: SourceOwner,
  committedAt: ObservationInstant,
) {
  const sql = yield* SqlClient.SqlClient;
  const eventId = newEventId();
  const sourceRef = newSourceRef();
  // This event witnesses the captured state and gives its entities a resolvable formal source.
  yield* insertEvent(
    {
      eventId,
      subscriptionId,
      sourceRef,
      dedupeKey: `baseline:${eventId}`,
      occurredAt: snapshot.capturedAt,
      receivedAt: committedAt,
      relayReceivedAt: null,
      summaryTitle: "Observation baseline captured",
      payload: snapshot,
      createdAt: committedAt,
    },
    collectionGeneration,
    owner,
    null,
  );
  if (snapshot.replacesPriorBaseline) {
    yield* sql`DELETE FROM exodus_observation_entities WHERE subscription_id = ${subscriptionId}`;
  }
  for (const entity of snapshot.entities) {
    yield* putEntity(subscriptionId, entity, sourceRef, committedAt);
  }
});

const recordFact = Effect.fn("ObservationFactSink.recordFact")(function* (
  subscriptionId: ObservationEvent["subscriptionId"],
  collectionGeneration: number,
  fact: NormalizedObservationFactInput,
  owner: SourceOwner,
  committedAt: ObservationInstant,
  replacementCapturedAt: string | null,
  cursorOrdered: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const { dedupeKey } = fact;
  const [existing] = yield* sql<{
    eventId: ObservationEventId;
    sourceId: SourceId;
    revision: Revision;
    isBaseline: number;
  }>`
    SELECT event_id AS eventId, source_id AS sourceId, source_revision AS revision, is_baseline AS isBaseline
    FROM exodus_observation_events
    WHERE subscription_id = ${subscriptionId} AND collection_generation = ${collectionGeneration}
      AND dedupe_key = ${dedupeKey}
  `;
  if (existing !== undefined) {
    if (existing.isBaseline === 1) return yield* Effect.fail(internalFault);
    const { eventId, sourceId, revision } = existing;
    yield* writeCorrelationHints(eventId, fact.correlationHints, committedAt);
    return { dedupeKey, eventId, sourceRef: { sourceId, revision }, status: "duplicate" } as const;
  }
  const eventId = newEventId();
  const sourceRef = newSourceRef();
  yield* insertEvent(
    {
      eventId,
      subscriptionId,
      sourceRef,
      dedupeKey,
      occurredAt: fact.occurredAt,
      receivedAt: fact.receivedAt ?? committedAt,
      relayReceivedAt: fact.relayReceivedAt ?? null,
      summaryTitle: fact.summary,
      payload: fact.payload,
      createdAt: committedAt,
    },
    collectionGeneration,
    owner,
    fact,
  );
  if (
    fact.entityKey !== undefined &&
    fact.stateSnapshot !== undefined &&
    (cursorOrdered || replacementCapturedAt === null || fact.occurredAt > replacementCapturedAt)
  ) {
    yield* putEntity(
      subscriptionId,
      {
        entityKey: fact.entityKey,
        state: fact.stateSnapshot,
        observedAt: cursorOrdered ? (fact.receivedAt ?? committedAt) : fact.occurredAt,
      },
      sourceRef,
      committedAt,
      cursorOrdered,
    );
  }
  yield* writeCorrelationHints(eventId, fact.correlationHints, committedAt);
  return { dedupeKey, eventId, sourceRef, status: "recorded" } as const;
});

const writeCorrelationHints = Effect.fn("ObservationFactSink.writeCorrelationHints")(function* (
  eventId: ObservationEventId,
  hints: NormalizedObservationFactInput["correlationHints"],
  createdAt: ObservationInstant,
) {
  for (const hint of hints ?? []) {
    if (hint.authorizing !== false) continue;
    yield* recordCorrelationInTx({
      correlationId: ObservationCorrelationId.make(uuidV4Unsafe()),
      eventId,
      targetKind: hint.targetKind,
      targetId: hint.targetId,
      createdAt,
    });
  }
});

const writeCoverage = Effect.fn("ObservationFactSink.writeCoverage")(function* (
  interval: ObservationCoverageInterval,
  offlineWindowEnd?: OfflineWindowEnd,
) {
  const sql = yield* SqlClient.SqlClient;
  const {
    subscriptionId,
    cursorVersion,
    intervalOrdinal,
    coveredFromAt,
    coveredThroughAt,
    recordedAt,
  } = interval;
  const { coverageMode, gapReason } = projectionCoverage(interval);
  const details = yield* encodeCoverageDetails(
    offlineWindowEnd ? { ...interval, offlineWindowEnd } : interval,
  );
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, created_at, coverage_details_json
    ) VALUES (
      ${subscriptionId}, ${cursorVersion}, ${intervalOrdinal}, ${coverageMode},
      ${coveredFromAt}, ${coveredThroughAt}, ${gapReason}, ${recordedAt}, ${details}
    )
  `;
  yield* appendObservationChangeInTx(
    {
      kind: "upsert",
      entity: {
        entity: "coverage_interval",
        value: {
          subscriptionId,
          cursorVersion,
          intervalOrdinal,
          coverageMode,
          coveredFromAt,
          coveredThroughAt,
          gapReason,
          createdAt: recordedAt,
        },
      },
    },
    recordedAt,
  );
});

const gapKey = (gap: ObservationHistoryGap) =>
  JSON.stringify([gap.reason, gap.gapFromAt, gap.gapThroughAt, gap.detectedAt]);

const writeBatchCoverage = Effect.fn("ObservationFactSink.writeBatchCoverage")(function* (
  interval: ObservationCoverageInterval,
  gaps: ReadonlyArray<ObservationHistoryGap | null>,
  offlineWindowEnd?: OfflineWindowEnd,
) {
  yield* writeCoverage(interval, offlineWindowEnd);
  const seen = new Set(interval.historyGap === null ? [] : [gapKey(interval.historyGap)]);
  let ordinal = interval.intervalOrdinal;
  for (const gap of gaps) {
    if (gap === null || seen.has(gapKey(gap))) continue;
    seen.add(gapKey(gap));
    yield* writeCoverage({
      ...interval,
      intervalOrdinal: ++ordinal,
      coveredFromAt: null,
      coveredThroughAt: null,
      historyGap: gap,
    });
  }
});

const writeCursor = Effect.fn("ObservationFactSink.writeCursor")(function* (
  cursor: ObservationCursor,
  expectedCursorVersion: EntityVersion | null,
  subscriptionVersion: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const { subscriptionId, version, cursorToken, coveredFromAt, coveredThroughAt, syncedAt } =
    cursor;
  const { coverageMode, gapReason } = projectionCoverage(cursor);
  const details = yield* encodeCursorDetails(cursor);
  const [written] = yield* sql`
    INSERT INTO exodus_observation_cursors (
      subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at,
      gap_reason, last_sync_at, version, coverage_details_json
    )
    SELECT ${subscriptionId}, ${cursorToken}, ${coverageMode}, ${coveredFromAt}, ${coveredThroughAt},
      ${gapReason}, ${syncedAt}, ${version}, ${details}
    WHERE EXISTS (
      SELECT 1 FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId}
        AND status = 'active' AND version = ${subscriptionVersion}
    )
    ON CONFLICT(subscription_id) DO UPDATE SET
      cursor_value = excluded.cursor_value, coverage_mode = excluded.coverage_mode,
      covered_from_at = excluded.covered_from_at, covered_through_at = excluded.covered_through_at,
      gap_reason = excluded.gap_reason, last_sync_at = excluded.last_sync_at,
      version = excluded.version, coverage_details_json = excluded.coverage_details_json
    WHERE exodus_observation_cursors.version = ${expectedCursorVersion}
    RETURNING version
  `;
  if (written === undefined) return false;
  yield* appendObservationChangeInTx(
    {
      kind: "upsert",
      entity: {
        entity: "cursor",
        value: {
          subscriptionId,
          version,
          cursorValue: cursorToken,
          coveredFromAt,
          coveredThroughAt,
          coverageMode,
          gapReason,
          lastSyncAt: syncedAt,
        },
      },
    },
    syncedAt,
  );
  return true;
});

const readCommitTarget = Effect.fn("ObservationFactSink.readCommitTarget")(function* (
  { subscriptionId, sourceKind, nextCursor }: ObservationFactBatch,
  expectedCursorVersion: EntityVersion | null,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
  collection?: ObservationCollectionScope,
) {
  const sql = yield* SqlClient.SqlClient;
  const [subscription] = yield* sql<{
    sourceKind: string;
    status: "active" | "paused" | "revoked" | "deleted";
    ownerKind: ObservationSubscription["ownerKind"];
    ownerId: ObservationSubscription["ownerId"];
    projectId: ObservationSubscription["projectId"];
    exclusiveBotId: ObservationSubscription["exclusiveBotId"];
    version: number;
    collectionGeneration: number;
    cursorVersion: EntityVersion | null;
  }>`
    SELECT s.source_kind AS sourceKind, s.status, s.owner_kind AS ownerKind, s.owner_id AS ownerId,
      s.project_id AS projectId, s.exclusive_bot_id AS exclusiveBotId, s.version,
      s.collection_generation AS collectionGeneration, c.version AS cursorVersion
    FROM exodus_observation_subscriptions s
    LEFT JOIN exodus_observation_cursors c ON c.subscription_id = s.subscription_id
    WHERE s.subscription_id = ${subscriptionId}
  `;
  if (subscription === undefined) {
    return yield* Effect.fail({ _tag: "subscription_not_found", subscriptionId } as const);
  }
  if (subscription.status !== "active") {
    return yield* Effect.fail({
      _tag: "subscription_inactive",
      subscriptionId,
      status: subscription.status,
    } as const);
  }
  const { sourceKind: storedKind, collectionGeneration, version } = subscription;
  if (
    collection &&
    (collection.subscriptionId !== subscriptionId ||
      collection.version !== version ||
      !(yield* hasActiveSubscriptionOwnerInTx(subscription)) ||
      !collection.isActive())
  ) {
    return yield* Effect.fail({ _tag: "collection_invalidated", subscriptionId } as const);
  }
  if (!isSupportedObservationSourceKind(storedKind, registry)) {
    return yield* Effect.fail({
      _tag: "unsupported_source_kind",
      subscriptionId,
      sourceKind: storedKind,
    } as const);
  }
  if (canonicalObservationSourceKind(storedKind) !== sourceKind) {
    return yield* Effect.fail({
      _tag: "unsupported_source_kind",
      subscriptionId,
      sourceKind,
    } as const);
  }
  const actualCursorVersion = subscription.cursorVersion;
  const conflict = {
    _tag: "cursor_version_conflict",
    subscriptionId,
    expectedCursorVersion,
    actualCursorVersion,
  } as const;
  if (
    actualCursorVersion !== expectedCursorVersion ||
    nextCursor.version !== (actualCursorVersion ?? 0) + 1
  ) {
    return yield* Effect.fail(conflict);
  }
  const owner = yield* decodeSourceOwner(
    sourceOwnerInput(subscription.ownerKind, subscription.ownerId),
  );
  return { owner, version, collectionGeneration, conflict };
});

const readReplacementTime = Effect.fn("ObservationFactSink.readReplacementTime")(function* (
  subscriptionId: ObservationEvent["subscriptionId"],
  collectionGeneration: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const [replacement] = yield* sql<{ occurredAt: string }>`
    SELECT e.occurred_at AS occurredAt
    FROM exodus_observation_baselines b
    JOIN exodus_observation_changes c ON c.event_id = b.event_id
    JOIN exodus_observation_events e ON e.event_id = b.event_id
    WHERE b.subscription_id = ${subscriptionId} AND b.collection_generation = ${collectionGeneration}
      AND json_extract(e.payload_json, '$.replacesPriorBaseline') = 1
    ORDER BY c.sequence DESC LIMIT 1
  `;
  return replacement?.occurredAt ?? null;
});

const commitBatch = Effect.fn("ObservationFactSink.commitBatch")(function* (
  batch: ObservationFactBatch,
  expectedCursorVersion: EntityVersion | null,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
  collection?: ObservationCollectionScope,
) {
  const { subscriptionId, sourceKind, nextCursor, coverageInterval, historyGap, baselineSnapshot } =
    batch;
  const { owner, version, collectionGeneration, conflict } = yield* readCommitTarget(
    batch,
    expectedCursorVersion,
    registry,
    collection,
  );
  const committedAt = ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
  const cursor = {
    ...nextCursor,
    historyGap: nextCursor.historyGap ?? historyGap ?? coverageInterval.historyGap,
  };
  const interval = {
    ...coverageInterval,
    // Keep carried-forward gaps on `cursor`, never duplicate them onto a clean coverage interval.
    historyGap: coverageInterval.historyGap ?? historyGap ?? null,
  };
  const advanced = yield* writeCursor(cursor, expectedCursorVersion, version);
  if (!advanced) return yield* Effect.fail(conflict);
  if (baselineSnapshot !== undefined) {
    yield* writeBaseline(
      subscriptionId,
      collectionGeneration,
      baselineSnapshot,
      owner,
      committedAt,
    );
  }
  // Calendar facts can name a future appointment, not the time its state changed.
  // Its trusted collector serializes changes (including cancellation) by checkpoint version.
  const cursorOrdered =
    registry?.definitions.some(
      (definition) => definition.kind === sourceKind && definition.entityOrder === "cursor",
    ) ?? false;
  const replacementCapturedAt =
    !cursorOrdered && batch.facts.some(({ stateSnapshot }) => stateSnapshot !== undefined)
      ? yield* readReplacementTime(subscriptionId, collectionGeneration)
      : null;
  const recordedFacts = yield* Effect.forEach(batch.facts, (fact) =>
    recordFact(
      subscriptionId,
      collectionGeneration,
      fact,
      owner,
      committedAt,
      replacementCapturedAt,
      cursorOrdered,
    ),
  );
  const recorded = recordedFacts.filter(({ status }) => status === "recorded");
  const recordedCount = recorded.length;
  // Only the first insert owns timing. A replay cannot relabel a live fact as
  // backlog or remove the offline boundary of an older occurrence.
  const timingGroups = new Map<string | undefined, ObservationEventId[]>();
  for (const [index, receipt] of recordedFacts.entries()) {
    if (receipt.status !== "recorded") continue;
    const group = batch.offlineBatch ?? batch.facts[index]?.offlineBatch;
    if (group === undefined && batch.observedAfterCursorVersion === undefined) continue;
    const ids = timingGroups.get(group) ?? [];
    ids.push(receipt.eventId);
    timingGroups.set(group, ids);
  }
  let observedAfterSequence: number | undefined;
  if (timingGroups.size && batch.observedAfterCursorVersion !== undefined) {
    const sql = yield* SqlClient.SqlClient;
    const [prior] = yield* sql<{ sequence: number }>`
      SELECT sequence FROM exodus_observation_changes WHERE subscription_id = ${subscriptionId}
      AND cursor_version = ${batch.observedAfterCursorVersion} AND interval_ordinal = 0
    `;
    observedAfterSequence = prior?.sequence ?? 0;
  }
  for (const [offlineBatch, ids] of timingGroups) {
    yield* attachAutomationTimingInTx(ids, {
      group: sourceKind,
      offlineBatch,
      awaitingCoverage: batch.offlineWindowState === undefined ? undefined : true,
      observedAfterSequence,
    });
  }
  const { offlineBatch, offlineWindowState } = batch;
  yield* writeBatchCoverage(
    interval,
    [historyGap ?? null],
    offlineBatch !== undefined &&
      (offlineWindowState === "closed" || offlineWindowState === "invalidated")
      ? { batch: offlineBatch, state: offlineWindowState }
      : undefined,
  );
  return {
    subscriptionId,
    sourceKind,
    cursor,
    recordedCount,
    duplicateCount: recordedFacts.length - recordedCount,
    recordedFacts,
    committedAt,
    baselineUpdated: baselineSnapshot !== undefined,
  };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* OrchestrationEventStore;
  const configuredRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(EnvironmentSourceRegistry),
  );
  const notify = notifyObservationCommitted.pipe(
    Effect.provideService(OrchestrationEventStore, eventStore),
  );

  const commit: ObservationFactSink["Service"]["commit"] = Effect.fn("ObservationFactSink.commit")(
    function* (
      input: ObservationFactBatch,
      expectedCursorVersion: EntityVersion | null,
      collection?: ObservationCollectionScope,
    ) {
      const batch = yield* decodeBatch(input);
      const registry =
        Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry)) ??
        configuredRegistry;
      return yield* sql
        .withTransaction(
          commitBatch(batch, expectedCursorVersion, registry, collection).pipe(
            Effect.tap(() => sql.afterCommit(notify)),
          ),
        )
        .pipe(Effect.provideService(SqlClient.SqlClient, sql));
    },
    Effect.catch(mapCommitError),
  );

  return ObservationFactSink.of({ commit });
});

export const layer = Layer.effect(ObservationFactSink, make);
