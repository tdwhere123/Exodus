import { PositiveInt } from "@exodus/contracts";
import { EntityVersion, ObservationSubscriptionId, Revision } from "@exodus/contracts/exodus";
import type { ObservationFactBatch } from "@exodus/observation-core/collector";
import {
  defineEnvironmentSource,
  layerFromDefinitions,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ObservationFactSinkLive from "../../../../src/exodus/observation/core/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../../src/exodus/observation/core/ObservationFeedLive.ts";
import * as OrchestrationEventStore from "../../../../src/persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../../src/persistence/Sqlite.ts";

export const observedAt = "2026-11-26T00:00:00.000Z";
export const later = "2026-11-26T00:01:00.000Z";
export const externalKind = ObservationSourceKind.make("acme.news-feed");
export const subscriptionId = ObservationSubscriptionId.make("news");

export const ledgerSourceRegistry = (kind: ObservationSourceKind) =>
  layerFromDefinitions([
    defineEnvironmentSource({
      kind,
      trustTier: "external_untrusted",
      configVersion: PositiveInt.make(1),
      configSchema: Schema.String,
      supportedCoverageModes: ["push_stream"],
      normalizeTarget: (target) => target,
      normalizeFilter: () => "all",
    }),
  ]);

export const ledger = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(ledgerSourceRegistry(externalKind)),
);
export const memoryLedger = ledger.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

export const seedSubscription = Effect.fn("ObservationLedgerTest.seedSubscription")(function* (
  id = subscriptionId,
  kind: string = externalKind,
  status = "active",
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES (${id}, ${kind}, 'target', 'credentials', 'filter', 'user_private', 'user',
      ${status}, 1, ${observedAt}, ${observedAt})
  `;
});

export const batch = (
  keys: ReadonlyArray<string>,
  version = 1,
  overrides: Pick<ObservationFactBatch, "subscriptionId" | "sourceKind"> = {
    subscriptionId,
    sourceKind: externalKind,
  },
): ObservationFactBatch => ({
  ...overrides,
  facts: keys.map((dedupeKey) => ({
    dedupeKey,
    occurredAt: observedAt,
    summary: "Article observed",
    payload: { dedupeKey },
  })),
  nextCursor: {
    subscriptionId: overrides.subscriptionId,
    cursorToken: `position-${version}`,
    coverageMode: "push_stream",
    coveredFromAt: observedAt,
    coveredThroughAt: later,
    historyGap: null,
    syncedAt: later,
    version: EntityVersion.make(version),
  },
  coverageInterval: {
    subscriptionId: overrides.subscriptionId,
    cursorVersion: Revision.make(version),
    intervalOrdinal: 0,
    coverageMode: "push_stream",
    coveredFromAt: observedAt,
    coveredThroughAt: later,
    historyGap: null,
    recordedAt: later,
  },
});

export const readCounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counts] = yield* sql`
    SELECT (SELECT count(*) FROM exodus_source_refs) AS sources,
      (SELECT count(*) FROM exodus_observation_events) AS events,
      (SELECT count(*) FROM exodus_observation_changes) AS changes,
      (SELECT count(*) FROM exodus_observation_cursors) AS cursors,
      (SELECT count(*) FROM exodus_observation_coverage_intervals) AS intervals,
      (SELECT count(*) FROM exodus_observation_entities) AS entities,
      (SELECT count(*) FROM orchestration_events WHERE aggregate_kind = 'exodus_observation') AS projections
  `;
  return counts;
});
