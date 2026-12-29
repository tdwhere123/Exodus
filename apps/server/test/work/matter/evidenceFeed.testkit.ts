// @effect-diagnostics nodeBuiltinImport:off - the feed fixture listens on a local loopback socket.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import {
  NEWS_SOURCE_KIND,
  canonicalNewsFeedUrl,
  normalizeNewsFilterDigest,
  normalizeNewsTarget,
} from "@exodus/connector-news/definition";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { BotId, ObservationSubscriptionId, PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { makeNewsObservationDriver } from "../../../src/composition/connectors/newsObservationCollector.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationQueryLive from "../../../src/observation/awareness/observationQuery.ts";
import { createSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";

const decodeScope = Schema.decodeEffect(ScopedObservationSubscription);
const decodeBudget = Schema.decodeEffect(ObservationCollectBudget);
export const principal = verifyHumanOperatePrincipal({
  subject: "local-user",
  sessionId: "matter-evidence-session",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;
export const peer = BotId.make("bot:matter-evidence-peer");
export const subscriptionId = ObservationSubscriptionId.make("matter-news");
export const at = ObservationInstant.make("2026-12-01T00:00:00.000Z");
export const text = {
  title: "Compare rail options",
  goal: "Choose a route",
  decisions: "",
  progress: "",
  next: "Read the announcement",
  questions: [],
};
export const draft = { text, sources: [], documentIds: [] };
export const host = ServerConfig.layerTest(process.cwd(), { prefix: "matter-evidence-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
export const database = Layer.mergeAll(
  SourceAuthorization.layer,
  ObservationFactSinkLive.layer,
  ObservationQueryLive.layer,
).pipe(
  Layer.provideMerge(admissionLayer),
  Layer.provideMerge(layerObservationSources),
  Layer.provideMerge(Sqlite.layerConfig),
);
export const runtime = database.pipe(Layer.provideMerge(host));

export const sideEffects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`
    SELECT (SELECT COUNT(*) FROM exodus_observation_subscriptions) AS subscriptions,
      (SELECT COUNT(*) FROM exodus_observation_events) AS facts,
      (SELECT COUNT(*) FROM exodus_observation_deliveries) AS deliveries,
      (SELECT COUNT(*) FROM exodus_work_items) AS workItems,
      (SELECT COUNT(*) FROM exodus_work_attempts) AS attempts,
      (SELECT COUNT(*) FROM exodus_runs) AS runs,
      (SELECT COUNT(*) FROM exodus_effect_outbox) AS outbox,
      (SELECT COUNT(*) FROM exodus_usage_cost_ledger) AS usage
  `;
});

function article(id: string, title: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><item><title>${title}</title>
<link>https://example.com/${id}</link><guid>${id}</guid>
<description>Announcement body ${id}</description></item></channel></rss>`;
}

export const seedFeed = Effect.fn("MatterEvidenceTest.seedFeed")(function* () {
  const bodies = { current: article("baseline", "Existing timetable") };
  let requests = 0;
  const opened = yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ url: string; server: NodeHttp.Server }>((resolve) => {
          const server = NodeHttp.createServer((_request, response) => {
            requests += 1;
            response.writeHead(200, { "content-type": "application/rss+xml" });
            response.end(bodies.current);
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address === null || typeof address === "string")
              throw new Error("Feed did not bind");
            resolve({ url: `http://127.0.0.1:${address.port}/feed`, server });
          });
        }),
    ),
    ({ server }) =>
      Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  const feedUrl = canonicalNewsFeedUrl(opened.url);
  if (feedUrl === undefined) return yield* Effect.die("Loopback feed URL was rejected");
  const config = { feedUrl, pollIntervalSeconds: 900, maxItems: 20 };
  yield* insertBot(peer);
  yield* createSubscriptionInTx({
    subscriptionId,
    sourceKind: NEWS_SOURCE_KIND,
    targetKey: normalizeNewsTarget(config),
    credentialScopeKey: "user:news",
    filterDigest: normalizeNewsFilterDigest(config),
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: at,
    updatedAt: at,
  });
  const scope = yield* decodeScope({
    hostScope: {
      owner: { kind: "user_private" },
      credentialScopeKey: "user:news",
      projectId: null,
      exclusiveBotId: null,
    },
    subscriptionId,
    sourceKind: NEWS_SOURCE_KIND,
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(1),
    config,
    normalizedTarget: normalizeNewsTarget(config),
    normalizedFilter: normalizeNewsFilterDigest(config),
    audience: { kind: "user_private" },
    cursor: null,
    version: 1,
  });
  const driver = makeNewsObservationDriver({ permitLoopback: true });
  const budget = yield* decodeBudget({ maxFacts: 100, timeoutMs: 5_000 });
  const sink = yield* ObservationFactSink;
  let cursor = yield* driver.collect(scope, null, budget);
  expect(cursor.facts[0]?.payload).toMatchObject({ change: "snapshot" });
  const initial = yield* sink.commit(cursor, null);
  const baseline = initial.recordedFacts[0]!;
  const add = Effect.fn("MatterEvidenceTest.addNews")(function* (id: string) {
    bodies.current = article(id, `New timetable ${id}`);
    const next = yield* driver.collect(scope, cursor.nextCursor, budget);
    expect(next.facts[0]?.payload).toMatchObject({ change: "added" });
    const receipt = yield* sink.commit(next, cursor.nextCursor.version);
    cursor = next;
    expect(receipt.recordedFacts).toHaveLength(1);
    const event = receipt.recordedFacts[0]!;
    return { source: event.sourceRef, eventId: event.eventId };
  });
  return { add, baseline, requests: () => requests };
});
