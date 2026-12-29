import { PositiveInt, type ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationAudience,
  ObservationBaselineSnapshot,
} from "@exodus/observation-core/collector";
import {
  ObservationBaselineRecord,
  ObservationChangeFeed,
  ObservationFactRecord,
  ObservationFeedCursor,
  ObservationTruthQuery,
  type ObservationChangeFeedEvent,
  type ObservationConsumerScope,
  type ObservationSourceCheckpoint,
  type ObservationFeedCoverage,
  type ObservationFeedChange,
  ObservationFeedError,
} from "@exodus/observation-core/feed";
import {
  EnvironmentSourceRegistry,
  ObservationCoverageInterval,
  ObservationCursor,
  type AnyEnvironmentSourceDefinition,
  type ObservationSourceKind,
} from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { FormalSourceCatalog } from "../../source/catalog/FormalSourceCatalog.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { builtinObservationSourceDefinitions } from "../subscription/builtinSourceCatalog.ts";
import { sourceKindAliases } from "../subscription/sourceKindSupport.ts";
import {
  decodeCoverageDetails,
  decodeCursorDetails,
  decodeFactDetails,
  decodeSourceOwner,
  parseOffset,
  readSourceKind,
  scopeKey,
  sourceOwnerInput,
  sourceTrustTier,
} from "../truth/observationLedgerCodec.ts";

const pageSize = PositiveInt.make(128);
const decodeFact = Schema.decodeUnknownEffect(ObservationFactRecord);
const decodeAudience = Schema.decodeUnknownEffect(ObservationAudience);
const decodeCoverageInterval = Schema.decodeUnknownEffect(ObservationCoverageInterval);
const decodeCursor = Schema.decodeUnknownEffect(ObservationCursor);
const decodeBaseline = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ObservationBaselineSnapshot),
);
const decodeEntity = Schema.decodeUnknownEffect(ObservationBaselineRecord);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const isFeedError = Schema.is(ObservationFeedError);
const mapReadError = (error: unknown) =>
  isFeedError(error)
    ? Effect.fail(error)
    : Effect.logError("Observation ledger read failed", error).pipe(
        Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const)),
      );

interface Filters {
  readonly sourceKind?: ObservationSourceKind;
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly botId?: ObservationConsumerScope["botId"];
}

interface SequenceRange {
  readonly after: number;
  readonly through?: number;
}

interface CoverageFields {
  readonly coverageMode: "full_catchup" | "latest_snapshot" | "history_gap";
  readonly coveredFromAt: ObservationInstant | null;
  readonly coveredThroughAt: ObservationInstant | null;
  readonly gapReason: string | null;
  readonly coverageDetails: string | null;
}

function scopeFilter(sql: SqlClient.SqlClient, filters: Filters) {
  const { subscriptionId, sourceKind, botId } = filters;
  return sql`
    ${subscriptionId === undefined ? sql`` : sql`AND s.subscription_id = ${subscriptionId}`}
    ${sourceKind === undefined ? sql`` : sql`AND s.source_kind IN ${sql.in(sourceKindAliases(sourceKind))}`}
    ${
      botId === undefined
        ? sql``
        : sql`AND s.owner_kind = 'bot_private' AND s.owner_id = ${botId}
      AND (s.exclusive_bot_id IS NULL OR s.exclusive_bot_id = ${botId})`
    }
  `;
}

function sequenceFilter(sql: SqlClient.SqlClient, range: SequenceRange) {
  return sql`AND c.sequence > ${range.after}
    ${range.through === undefined ? sql`` : sql`AND c.sequence <= ${range.through}`}`;
}

function legacyCoverage(row: CoverageFields, detectedAt: ObservationInstant) {
  if (row.coverageMode === "history_gap") {
    return {
      coverageMode: "latest_snapshot" as const,
      coveredFromAt: null,
      coveredThroughAt: null,
      historyGap: {
        reason: row.gapReason,
        gapFromAt: row.coveredFromAt,
        gapThroughAt: row.coveredThroughAt,
        detectedAt,
      },
    };
  }
  return {
    coverageMode: row.coverageMode,
    coveredFromAt: row.coveredFromAt,
    coveredThroughAt: row.coveredThroughAt,
    historyGap: null,
  };
}

const readSubscriptionKind = Effect.fn("ObservationTruthQuery.readSubscriptionKind")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ sourceKind: string }>`
    SELECT source_kind AS sourceKind FROM exodus_observation_subscriptions
    WHERE subscription_id = ${subscriptionId}
  `;
  if (row === undefined)
    return yield* Effect.fail({ _tag: "subscription_not_found", subscriptionId } as const);
  return yield* readSourceKind(row.sourceKind);
});

export const subscriptionResetReason =
  "Subscription identity or credential scope changed; new baseline required";
export function awaitsSubscriptionBaseline(cursor: ObservationCursor) {
  return cursor.cursorToken === null && cursor.historyGap?.reason === subscriptionResetReason;
}

export const readObservationLedgerCursor = Effect.fn("ObservationTruthQuery.readCursor")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<
    CoverageFields & {
      cursorToken: string | null;
      syncedAt: ObservationInstant;
      version: number;
    }
  >`
    SELECT cursor_value AS cursorToken, coverage_mode AS coverageMode,
      covered_from_at AS coveredFromAt, covered_through_at AS coveredThroughAt,
      gap_reason AS gapReason, last_sync_at AS syncedAt, version, coverage_details_json AS coverageDetails
    FROM exodus_observation_cursors WHERE subscription_id = ${subscriptionId}
  `;
  if (row === undefined) return null;
  const { cursorToken, syncedAt, version } = row;
  const details =
    row.coverageDetails === null ? null : yield* decodeCursorDetails(row.coverageDetails);
  const coverage =
    details?.version !== version
      ? legacyCoverage(row, syncedAt)
      : {
          coverageMode: details.coverageMode,
          historyGap: details.historyGap,
          coveredFromAt: row.coveredFromAt,
          coveredThroughAt: row.coveredThroughAt,
        };
  return yield* decodeCursor({ subscriptionId, cursorToken, syncedAt, version, ...coverage });
});

const readIntervals = Effect.fn("ObservationTruthQuery.readIntervals")(function* (
  filters: Filters,
  range: SequenceRange = { after: 0 },
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<
    CoverageFields & {
      sequence: number;
      subscriptionId: ObservationSubscriptionId;
      cursorVersion: number;
      intervalOrdinal: number;
      recordedAt: ObservationInstant;
    }
  >`
    SELECT c.sequence, i.subscription_id AS subscriptionId, i.cursor_version AS cursorVersion,
      i.interval_ordinal AS intervalOrdinal, i.coverage_mode AS coverageMode, i.gap_reason AS gapReason,
      i.covered_from_at AS coveredFromAt, i.covered_through_at AS coveredThroughAt,
      i.created_at AS recordedAt, i.coverage_details_json AS coverageDetails
    FROM exodus_observation_changes c
    JOIN exodus_observation_coverage_intervals i USING (subscription_id, cursor_version, interval_ordinal)
    JOIN exodus_observation_subscriptions s ON s.subscription_id = c.subscription_id
    WHERE c.event_id IS NULL ${scopeFilter(sql, filters)} ${sequenceFilter(sql, range)}
    ORDER BY c.sequence
  `;
  return yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const { subscriptionId, cursorVersion, intervalOrdinal, recordedAt } = row;
      const coverage =
        row.coverageDetails === null
          ? legacyCoverage(row, recordedAt)
          : {
              ...(yield* decodeCoverageDetails(row.coverageDetails)),
              coveredFromAt: row.coveredFromAt,
              coveredThroughAt: row.coveredThroughAt,
            };
      const interval = yield* decodeCoverageInterval({
        subscriptionId,
        cursorVersion,
        intervalOrdinal,
        recordedAt,
        ...coverage,
      });
      return { sequence: row.sequence, interval };
    }),
  );
});

function summarizeIntervals(
  rows: ReadonlyArray<{ readonly interval: ObservationCoverageInterval }>,
): ObservationFeedCoverage {
  const intervals = rows.map(({ interval }) => interval);
  const gaps = intervals.flatMap(({ historyGap }) => (historyGap === null ? [] : [historyGap]));
  return { intervals, gaps, hasHistoryGap: gaps.length > 0 };
}

const readCoverageSummary = Effect.fn("ObservationTruthQuery.readCoverageSummary")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const cursor = yield* readObservationLedgerCursor(subscriptionId);
  const { intervals, gaps } = summarizeIntervals(yield* readIntervals({ subscriptionId }));
  const latestGap = gaps.reduce<ObservationCoverageInterval["historyGap"]>(
    (latest, gap) => (latest === null || gap.detectedAt >= latest.detectedAt ? gap : latest),
    cursor?.historyGap ?? null,
  );
  return { cursor, intervals, hasHistoryGap: latestGap !== null, latestGap };
});

const readFacts = Effect.fn("ObservationTruthQuery.readFacts")(function* (
  filters: Filters,
  range: SequenceRange,
  limit: number,
  recent = false,
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition> = builtinObservationSourceDefinitions,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    sequence: number;
    sourceKind: string;
    ownerKind: string;
    ownerId: string;
    sourceId: string;
    revision: number;
    payload: string;
    details: string | null;
  }>`
    SELECT c.sequence, e.event_id AS eventId, e.subscription_id AS subscriptionId,
      s.source_kind AS sourceKind, r.owner_kind AS ownerKind, r.owner_id AS ownerId,
      e.dedupe_key AS dedupeKey, e.source_id AS sourceId, e.source_revision AS revision,
      e.occurred_at AS occurredAt, e.received_at AS receivedAt, e.relay_received_at AS relayReceivedAt,
      e.summary_title AS summary, e.payload_json AS payload, e.created_at AS createdAt,
      e.fact_details_json AS details
    FROM exodus_observation_changes c JOIN exodus_observation_events e ON e.event_id = c.event_id
    JOIN exodus_source_refs r ON r.source_id = e.source_id
    JOIN exodus_observation_subscriptions s ON s.subscription_id = c.subscription_id
    WHERE e.is_baseline = 0 AND r.deleted_at IS NULL
      ${filters.botId === undefined ? sql`` : sql`AND r.owner_kind = 'bot_private' AND r.owner_id = ${filters.botId}`}
      ${scopeFilter(sql, filters)} ${sequenceFilter(sql, range)}
    ORDER BY c.sequence ${recent ? sql`DESC` : sql`ASC`} LIMIT ${limit}
  `;
  return yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const {
        sequence,
        sourceKind: storedKind,
        ownerKind,
        ownerId,
        payload,
        sourceId,
        revision,
        details,
        ...fact
      } = row;
      const sourceKind = yield* readSourceKind(storedKind);
      const audience =
        ownerKind === "restricted_work"
          ? { kind: "restricted_work" as const }
          : yield* decodeAudience(sourceOwnerInput(ownerKind, ownerId));
      const record = yield* decodeFact({
        ...fact,
        sourceKind,
        trustTier: sourceTrustTier(sourceKind, definitions),
        audience,
        sourceRef: { sourceId, revision },
        payload: yield* decodeJson(payload),
        ...(details === null ? { correlationHints: [] } : yield* decodeFactDetails(details)),
      });
      return { sequence, record };
    }),
  );
});

// Both the payload reader and the existence probe must use the same source visibility.
function visibleBaselines(sql: SqlClient.SqlClient, subscriptionId: ObservationSubscriptionId) {
  return sql`
    FROM exodus_observation_baselines b
    JOIN exodus_observation_subscriptions s
      ON s.subscription_id = b.subscription_id AND s.collection_generation = b.collection_generation
    JOIN exodus_observation_changes c ON c.event_id = b.event_id
    JOIN exodus_observation_events e ON e.event_id = b.event_id
    JOIN exodus_source_refs r ON r.source_id = e.source_id
    WHERE b.subscription_id = ${subscriptionId} AND r.deleted_at IS NULL
  `;
}

export const readVisibleObservationBaseline = Effect.fn("ObservationTruthQuery.readBaseline")(
  function* (subscriptionId: ObservationSubscriptionId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ payload: string }>`
    SELECT e.payload_json AS payload ${visibleBaselines(sql, subscriptionId)}
    ORDER BY c.sequence DESC LIMIT 1
  `;
    return row === undefined ? null : yield* decodeBaseline(row.payload);
  },
);

export const readEntities = Effect.fn("ObservationTruthQuery.readEntities")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ state: string; sourceId: string; revision: number }>`
    SELECT e.entity_key AS entityKey, e.state_json AS state, e.source_id AS sourceId,
      e.source_revision AS revision, e.observed_at AS observedAt, e.updated_at AS updatedAt
    FROM exodus_observation_entities e JOIN exodus_source_refs r ON r.source_id = e.source_id
    WHERE e.subscription_id = ${subscriptionId} AND r.deleted_at IS NULL
    ORDER BY e.entity_key
  `;
  return yield* Effect.forEach(rows, ({ state, sourceId, revision, ...entity }) =>
    Effect.gen(function* () {
      return yield* decodeEntity({
        ...entity,
        subscriptionId,
        state: yield* decodeJson(state),
        sourceRef: { sourceId, revision },
      });
    }),
  );
});

/** Internal collector checkpoint, not a subscriber API. No coverage history or fact bodies. */
export const readObservationLedgerBaselineState = Effect.fn("ObservationLedger.readBaselineState")(
  function* (subscriptionId: ObservationSubscriptionId) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const cursor = yield* readObservationLedgerCursor(subscriptionId);
          const [marker] = yield* sql<{ present: number }>`
          SELECT 1 AS present ${visibleBaselines(sql, subscriptionId)}
          AND json_type(e.payload_json, '$.replacesPriorBaseline') = 'true' LIMIT 1
        `;
          const entities = yield* readEntities(subscriptionId);
          return { cursor, hasCompleteBaseline: marker !== undefined, entities };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);
  },
);

/** A reset advances the cursor version without observing the new collection. */
export const readIssueLedgerCheckpoint = Effect.fn("ObservationLedger.readIssueCheckpoint")(
  function* (subscriptionId: ObservationSubscriptionId) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* readSubscriptionKind(subscriptionId);
          const cursor = yield* readObservationLedgerCursor(subscriptionId);
          const baseline = yield* readVisibleObservationBaseline(subscriptionId);
          const entities = yield* readEntities(subscriptionId);
          const resetting = cursor !== null && awaitsSubscriptionBaseline(cursor);
          return {
            ...(resetting && { resetAt: cursor.syncedAt }),
            baselineEstablished:
              baseline !== null || entities.length > 0 || (cursor !== null && !resetting),
            entities,
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);
  },
  Effect.catch(mapReadError),
);

const readOffsets = Effect.fn("ObservationChangeFeed.readOffsets")(function* (
  filters: Filters,
  after: number,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ sequence: number }>`
    SELECT c.sequence FROM exodus_observation_changes c
    JOIN exodus_observation_subscriptions s ON s.subscription_id = c.subscription_id
    WHERE c.sequence > ${after} ${scopeFilter(sql, filters)}
    ORDER BY c.sequence LIMIT ${limit}
  `;
});

const trustDefinitions = Effect.gen(function* () {
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  return registry?.definitions ?? builtinObservationSourceDefinitions;
});

const makeTruth = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const definitions = yield* trustDefinitions;
  const read = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    sql
      .withTransaction(effect)
      .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql));

  const readTruthSnapshot: ObservationTruthQuery["Service"]["readTruthSnapshot"] = Effect.fn(
    "ObservationTruthQuery.readTruthSnapshot",
  )(function* ({ subscriptionId, factLimit }) {
    const filters = { subscriptionId };
    return {
      subscriptionId,
      ...(yield* read(
        Effect.gen(function* () {
          const sourceKind = yield* readSubscriptionKind(subscriptionId);
          const coverage = yield* readCoverageSummary(subscriptionId);
          const facts = yield* readFacts(
            filters,
            { after: 0 },
            factLimit ?? pageSize,
            true,
            definitions,
          );
          return {
            sourceKind,
            trustTier: sourceTrustTier(sourceKind, definitions),
            cursor: coverage.cursor,
            coverage,
            baseline: yield* readVisibleObservationBaseline(subscriptionId),
            entities: yield* readEntities(subscriptionId),
            recentFacts: facts.map(({ record }) => record),
            capturedAt: ObservationInstant.make(DateTime.formatIso(yield* DateTime.now)),
          };
        }),
      )),
    };
  }, Effect.catch(mapReadError));

  const listFacts: ObservationTruthQuery["Service"]["listFacts"] = Effect.fn(
    "ObservationTruthQuery.listFacts",
  )(function* ({ afterCursor, limit, ...filters }) {
    const key = scopeKey(filters);
    const after = yield* parseOffset(afterCursor ?? null, key);
    return yield* read(
      Effect.gen(function* () {
        if (filters.subscriptionId !== undefined)
          yield* readSubscriptionKind(filters.subscriptionId);
        const rows = yield* readFacts(filters, { after }, limit + 1, false, definitions);
        const page = rows.slice(0, limit);
        const through = page.at(-1)?.sequence;
        return {
          facts: page.map(({ record }) => record),
          nextCursor: through === undefined ? (afterCursor ?? null) : `${key}:${through}`,
          hasMore: rows.length > limit,
          coverage: summarizeIntervals(yield* readIntervals(filters)),
        };
      }),
    );
  }, Effect.catch(mapReadError));

  const readCoverage: ObservationTruthQuery["Service"]["readCoverage"] = Effect.fn(
    "ObservationTruthQuery.readCoverage",
  )(
    (subscriptionId) =>
      read(
        Effect.gen(function* () {
          yield* readSubscriptionKind(subscriptionId);
          return yield* readCoverageSummary(subscriptionId);
        }),
      ),
    Effect.catch(mapReadError),
  );

  return ObservationTruthQuery.of({ readTruthSnapshot, listFacts, readCoverage });
});

const makeFeed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const definitions = yield* trustDefinitions;
  const eventStore = yield* OrchestrationEventStore;
  const readAfter: ObservationChangeFeed["Service"]["readAfter"] = Effect.fn(
    "ObservationChangeFeed.readAfter",
  )(function* (scope, afterCursor, limit) {
    if (afterCursor !== null && afterCursor.consumer !== scope.consumer) {
      return yield* Effect.fail({ _tag: "invalid_cursor", reason: "consumer_mismatch" } as const);
    }
    const key = scopeKey(scope);
    const after = yield* parseOffset(afterCursor?.token ?? null, key);
    const cursorAt = (sequence: number) =>
      ObservationFeedCursor.make({ consumer: scope.consumer, token: `${key}:${sequence}` });
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const offsets = yield* readOffsets(scope, after, limit + 1);
          const through = offsets.slice(0, limit).at(-1)?.sequence ?? after;
          const range = { after, through };
          const facts = yield* readFacts(scope, range, limit, false, definitions);
          const intervals = yield* readIntervals(scope, range);
          const changes: ObservationFeedChange[] = facts.map(({ sequence, record }) => ({
            _tag: "fact",
            sequence: PositiveInt.make(sequence),
            cursor: cursorAt(sequence),
            fact: record,
          }));
          for (const { sequence, interval } of intervals) {
            if (interval.historyGap === null) continue;
            changes.push({
              _tag: "gap",
              sequence: PositiveInt.make(sequence),
              cursor: cursorAt(sequence),
              subscriptionId: interval.subscriptionId,
              gap: interval.historyGap,
            });
          }
          return {
            changes: changes.sort((a, b) => a.sequence - b.sequence),
            facts: facts.map(({ record }) => record),
            nextCursor: through === after ? afterCursor : cursorAt(through),
            hasMore: offsets.length > limit,
            coverage: summarizeIntervals(intervals),
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql));
  }, Effect.catch(mapReadError));

  const subscribe: ObservationChangeFeed["Service"]["subscribe"] = (scope, afterCursor) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { commits } = yield* eventStore.subscribeExodusCommits;
        const next = Effect.fn("ObservationChangeFeed.next")(function* (
          cursor: ObservationFeedCursor | null,
        ) {
          while (true) {
            const page = yield* readAfter(scope, cursor, pageSize);
            if (page.nextCursor !== cursor) {
              const event: ObservationChangeFeedEvent = { _tag: "facts", page };
              return [event, page.nextCursor] as const;
            }
            yield* PubSub.take(commits);
          }
        });
        return Stream.unfold(afterCursor, next);
      }),
    );

  return ObservationChangeFeed.of({ readAfter, subscribe });
});

export const layer = Layer.merge(
  Layer.effect(ObservationTruthQuery, makeTruth),
  Layer.effect(ObservationChangeFeed, makeFeed),
);

/**
 * @public Trusted subscription capture. Apply feed changes first, then remove all
 * stored revisions for each withdrawn source and checkpoint the pair atomically.
 * Poll even when the event feed is idle. A tombstone does not append an event.
 */
export const readObservationSourceDelta = Effect.fn("ObservationChangeFeed.readSourceDelta")(
  function* (
    scope: ObservationConsumerScope & { readonly subscriptionId: ObservationSubscriptionId },
    after: ObservationSourceCheckpoint | null,
    limit: typeof PositiveInt.Type,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const feed = yield* ObservationChangeFeed;
    const catalog = yield* FormalSourceCatalog;
    const key = scopeKey(scope);
    if (after !== null && after.scopeKey !== key) {
      return yield* Effect.fail({ _tag: "invalid_cursor", reason: "consumer_mismatch" } as const);
    }
    const [subscription] = yield* sql<{ ownerKind: string; ownerId: string }>`
      SELECT s.owner_kind AS ownerKind, s.owner_id AS ownerId
      FROM exodus_observation_subscriptions s WHERE 1 = 1 ${scopeFilter(sql, scope)}
    `;
    if (!subscription) {
      return yield* Effect.fail({
        _tag: "subscription_not_found",
        subscriptionId: scope.subscriptionId,
      } as const);
    }
    const owner = yield* decodeSourceOwner(
      sourceOwnerInput(subscription.ownerKind, subscription.ownerId),
    );
    // Read live facts first so a deletion racing this page is either withdrawn
    // here or remains ahead of the catalog cursor for the next poll.
    const events = yield* feed.readAfter(scope, after?.feed ?? null, limit);
    const sources = yield* catalog.page(owner, after?.catalog ?? null, limit);
    const withdrawals = sources.entries.flatMap((entry) =>
      entry.kind === "tombstone" &&
      entry.locator.kind === "environment_event" &&
      entry.locator.subscriptionId === scope.subscriptionId
        ? [{ sourceId: entry.sourceId, revision: entry.revision, deletedAt: entry.deletedAt }]
        : [],
    );
    return {
      changes: events.changes,
      coverage: events.coverage,
      withdrawals,
      hasMore: events.hasMore || sources.hasMore,
      checkpoint: {
        scopeKey: key,
        feed: events.nextCursor,
        catalog: sources.nextCursor,
      } satisfies ObservationSourceCheckpoint,
    };
  },
  Effect.catch(mapReadError),
);
