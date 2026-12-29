import {
  PositiveInt,
  NonNegativeInt,
  ObservationRuleId,
  EntityVersion,
  ObservationSubscriptionId,
  type ProjectId,
  Revision,
} from "@exodus/contracts/protocol/identity";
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

import { createRuleInTx } from "../../../src/observation/truth/observationStore.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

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

export const seedObservationProject = Effect.fn("ObservationLedgerTest.seedProject")(function* (
  id: ProjectId,
  root = "/project",
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${id}, 'Observation project', ${root}, '[]', ${observedAt}, ${observedAt})
  `;
});

export const seedPrivateWorkflowRule = (
  subscription: ObservationSubscriptionId,
  id: string,
  created: string,
  resumeAfterSequence: number | null = null,
) =>
  createRuleInTx({
    ruleId: ObservationRuleId.make(id),
    subscriptionId: subscription,
    executorKind: "deterministic_workflow",
    workflowName: "observe",
    responsibleBotId: null,
    targetProjectId: null,
    creatorKind: "user",
    grantId: null,
    grantRevision: null,
    pendingProposal: null,
    resumeAfterSequence:
      resumeAfterSequence === null ? null : NonNegativeInt.make(resumeAfterSequence),
    action: {
      schemaVersion: 1,
      executorKind: "deterministic_workflow",
      subject: "Observe",
      params: {},
      toolIds: [],
      audience: { kind: "user_private" },
    },
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 10,
    quotaWindowMs: 1_000,
    status: "active",
    createdAt: created,
    updatedAt: created,
  });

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
      (SELECT count(*) FROM exodus_domain_events WHERE aggregate_kind = 'exodus_observation') AS projections
  `;
  return counts;
});
