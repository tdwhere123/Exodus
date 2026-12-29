// @effect-diagnostics nodeBuiltinImport:off - the feed fixture listens on a local loopback socket.
import * as NodeHttp from "node:http";

import { expect, it } from "@effect/vitest";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import {
  NEWS_SOURCE_KIND,
  canonicalNewsFeedUrl,
  normalizeNewsFilterDigest,
  normalizeNewsTarget,
  type NewsSubscriptionConfig,
} from "@exodus/connector-news/definition";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  AutomationGrantId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  RequestId,
  Revision,
  SourceDisclosureId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import { makeNewsObservationDriver } from "../../../src/composition/connectors/newsObservationCollector.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  botId,
  grantProject,
  layer as authorizationLayer,
  projectA,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";

const at = ObservationInstant.make("2026-12-01T00:00:00.000Z");
const subscriptionId = ObservationSubscriptionId.make("news-private");
const ruleId = ObservationRuleId.make("news-private-rule");
const grantId = AutomationGrantId.make("grant:news");
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget);

const runtime = Layer.mergeAll(
  ObservationFactSinkLive.layer,
  ObservationFeedLive.layer,
  layerAutomationGrants,
).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(layerObservationSources),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(authorizationLayer),
);

function article(id: string, title: string, dated = false): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><item>
  <title>${title}</title>
  <link>http://example.com/${id}</link>
  <guid>${id}</guid>
  ${dated ? "<pubDate>Tue, 01 Dec 2020 00:00:00 GMT</pubDate>" : ""}
  <description>Plain ${id} &lt;script&gt;alert(1)&lt;/script&gt;</description>
</item></channel></rss>`;
}

it.live(
  "keeps a private news fact from a worker until disclosure, then starts one without waking Main",
  () =>
    Effect.gen(function* () {
      const bodies = { current: article("one", "First headline @Bot") };
      const opened = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<{ url: string; server: NodeHttp.Server }>((resolve) => {
              const server = NodeHttp.createServer((_request, response) => {
                response.writeHead(200, { "content-type": "application/rss+xml" });
                response.end(bodies.current);
              });
              server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address === null || typeof address === "string") {
                  throw new Error("news disclosure server did not bind");
                }
                resolve({ url: `http://127.0.0.1:${address.port}/feed`, server });
              });
            }),
        ),
        (server) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                server.server.close(() => resolve());
              }),
          ),
      );
      const feedUrl = canonicalNewsFeedUrl(opened.url);
      if (feedUrl === undefined) return yield* Effect.die("loopback feed URL was rejected");
      const config = {
        feedUrl,
        pollIntervalSeconds: 900,
        maxItems: 20,
      } satisfies NewsSubscriptionConfig;
      yield* seedMainBot();
      yield* grantProject("grant-news-project");
      const grants = yield* AutomationGrants;
      const audience = { kind: "bot_private", botId } as const;
      const granted = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("grant-news"),
        expectedVersion: null,
        payload: {
          grantId,
          botId,
          projectId: projectA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "user_private" }],
            triggers: [NEWS_SOURCE_KIND],
            allowedActions: [
              { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 10,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 0,
            maxFanOut: 10,
            allowWebhook: false,
            allowOfflineCatchup: false,
          },
        },
      });
      expect(granted.outcome.kind).toBe("success");
      const sql = yield* SqlClient.SqlClient;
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
      yield* createRuleInTx({
        ruleId,
        subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: projectA,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Read the private headline",
          params: {},
          toolIds: [],
          audience,
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 10,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      const scope = decodeSubscription({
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
        version: EntityVersion.make(1),
      });
      const driver = makeNewsObservationDriver({ permitLoopback: true });
      const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });
      const sink = yield* ObservationFactSink;
      const initial = yield* driver.collect(scope, null, budget);
      yield* sink.commit(initial, null);
      yield* drainAutomationFeed();
      bodies.current = article("denied", "Private @Bot");
      const first = yield* driver.collect(scope, initial.nextCursor, budget);
      expect(first.facts).toHaveLength(1);
      expect(first.facts[0]?.summary.includes("@Bot")).toBe(false);
      expect(first.facts[0]?.summary.includes("<script")).toBe(false);
      yield* sink.commit(first, initial.nextCursor.version);
      yield* drainAutomationFeed();
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE subscription_id = ${subscriptionId}`;
      let calls = 0;
      const execution = makeObservationExecution({
        work: {
          startWorker: (request, actor) =>
            Effect.gen(function* () {
              calls += 1;
              expect(request.payload.origin.conversationId).toBeNull();
              expect(request.payload.origin.initiator.kind).toBe("automation");
              if (actor.kind !== "automation") {
                return yield* Effect.die("news disclosure must start an automation worker");
              }
              yield* sql
                .withTransaction(actor.authorize(WorkAttemptId.make("news-attempt")))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
            }),
        },
      });
      yield* execution.drain();
      expect(calls).toBe(0);
      expect(
        yield* sql<{ status: string }>`
      SELECT status FROM exodus_observation_deliveries WHERE subscription_id = ${subscriptionId} ORDER BY rowid
    `,
      ).toEqual([{ status: "denied_auth" }]);

      bodies.current = article("old", "Delayed publication", true).replace(
        "</channel>",
        "<item><title>Undated entry</title><guid>undated</guid></item></channel>",
      );
      const second = yield* driver.collect(scope, first.nextCursor, budget);
      expect(second.facts).toHaveLength(2);
      yield* sink.commit(second, first.nextCursor.version);
      const disclosed = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("disclose-news"),
        payload: {
          disclosureId: SourceDisclosureId.make("news-disclosure"),
          targetBotId: botId,
          ruleId,
          subscriptionId,
        },
      });
      expect(disclosed.outcome.kind).toBe("success");
      yield* drainAutomationFeed();
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE subscription_id = ${subscriptionId} AND status = 'pending'`;
      yield* execution.drain();
      expect(calls).toBe(1);
      const repeated = yield* driver.collect(scope, second.nextCursor, budget);
      expect((yield* sink.commit(repeated, second.nextCursor.version)).duplicateCount).toBe(2);
      bodies.current = article("undated", "Corrected headline").replace(
        "</channel>",
        "<item><title>No identity</title></item></channel>",
      );
      const edits = yield* driver.collect(scope, repeated.nextCursor, budget);
      expect((yield* sink.commit(edits, repeated.nextCursor.version)).recordedCount).toBe(2);
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(calls).toBe(1);
      expect(
        yield* sql`
        SELECT e.summary_title AS title, d.status
        FROM exodus_observation_events e JOIN exodus_observation_deliveries d
          ON d.event_ids_json ->> '$[0]' = e.event_id
        WHERE e.summary_title IN ('Delayed publication', 'Undated entry') ORDER BY title
      `,
      ).toEqual([
        { title: "Delayed publication", status: "suppressed_offline" },
        { title: "Undated entry", status: "admitted" },
      ]);
      const [runs] = yield* sql<{ runs: number }>`
      SELECT count(*) AS runs FROM exodus_runs
    `;
      expect(runs?.runs).toBe(0);
      expect(
        yield* sql<{ status: string }>`
      SELECT status FROM exodus_observation_deliveries
      WHERE subscription_id = ${subscriptionId}
      ORDER BY rowid
    `,
      ).toEqual([
        { status: "denied_auth" },
        { status: "suppressed_offline" },
        { status: "admitted" },
      ]);
    }).pipe(Effect.provide(runtime)),
);
