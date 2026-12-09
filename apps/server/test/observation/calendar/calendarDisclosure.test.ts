import * as Clock from "effect/Clock";
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off - the calendar fixture listens on a local loopback socket and stamps events inside the default window.
import * as NodeHttp from "node:http";

import { expect, it } from "@effect/vitest";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import {
  CALENDAR_SOURCE_KIND,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
  type CalendarSubscriptionConfig,
} from "@exodus/connector-calendar/definition";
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
import { makeCalendarObservationDriver } from "../../../src/composition/connectors/calendarObservationCollector.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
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
const subscriptionId = ObservationSubscriptionId.make("cal-private");
const ruleId = ObservationRuleId.make("cal-private-rule");
const grantId = AutomationGrantId.make("grant:cal");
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

function stamp(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(".000Z", "Z");
}

function event(eventStart: number, uid: string, summary: string): string {
  const start = stamp(eventStart);
  const end = stamp(eventStart + 3_600_000);
  return `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:${start}\r\nDTEND:${end}\r\nSUMMARY:${summary}\r\nEND:VEVENT`;
}

it.live(
  "keeps a private calendar fact from a worker until disclosure, then starts one without waking Main",
  () =>
    Effect.gen(function* () {
      const eventStart =
        Math.floor(((yield* Clock.currentTimeMillis) + 2 * 86_400_000) / 1000) * 1000;
      const bodies = {
        current: `BEGIN:VCALENDAR\r\n${event(eventStart, "one", "Planning @Bot <script>x</script>")}\r\nEND:VCALENDAR`,
      };
      const opened = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<{ url: string; server: NodeHttp.Server }>((resolve) => {
              const server = NodeHttp.createServer((_request, response) => {
                response.writeHead(200, { "content-type": "text/calendar" });
                response.end(bodies.current);
              });
              server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address === null || typeof address === "string")
                  throw new Error("calendar disclosure server did not bind");
                resolve({ url: `http://127.0.0.1:${address.port}/calendar.ics`, server });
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
      const config = {
        access: "ics",
        feedUrl: opened.url,
        pollIntervalSeconds: 900,
        reminderLeadMinutes: 0,
      } satisfies CalendarSubscriptionConfig;
      yield* seedMainBot();
      yield* grantProject("grant-cal-project");
      const grants = yield* AutomationGrants;
      const audience = { kind: "bot_private", botId } as const;
      const granted = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("grant-cal"),
        expectedVersion: null,
        payload: {
          grantId,
          botId,
          projectId: projectA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "user_private" }],
            triggers: [CALENDAR_SOURCE_KIND],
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
        sourceKind: CALENDAR_SOURCE_KIND,
        targetKey: normalizeCalendarTarget(config),
        credentialScopeKey: "user:calendar",
        filterDigest: normalizeCalendarFilterDigest(config),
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
          subject: "Prepare for the private event",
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
          credentialScopeKey: "user:calendar",
          projectId: null,
          exclusiveBotId: null,
        },
        subscriptionId,
        sourceKind: CALENDAR_SOURCE_KIND,
        trustTier: "external_untrusted",
        configVersion: PositiveInt.make(1),
        config,
        normalizedTarget: normalizeCalendarTarget(config),
        normalizedFilter: normalizeCalendarFilterDigest(config),
        audience: { kind: "user_private" },
        cursor: null,
        version: EntityVersion.make(1),
      });
      const driver = makeCalendarObservationDriver({ permitLoopback: true });
      const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });
      const sink = yield* ObservationFactSink;
      const first = yield* driver.collect(scope, null, budget);
      expect(first.facts).toHaveLength(1);
      expect(first.facts[0]?.summary.includes("@Bot")).toBe(false);
      expect(first.facts[0]?.summary.includes("<script")).toBe(false);
      yield* sink.commit(first, null);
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
                return yield* Effect.die("calendar disclosure must start an automation worker");
              }
              yield* sql
                .withTransaction(actor.authorize(WorkAttemptId.make("cal-attempt")))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
            }),
        },
      });
      yield* execution.drain();
      expect(calls).toBe(0);
      expect(
        yield* sql<{ status: string }>`
      SELECT status FROM exodus_observation_deliveries WHERE subscription_id = ${subscriptionId}
    `,
      ).toEqual([{ status: "denied_auth" }]);
      bodies.current = `BEGIN:VCALENDAR\r\n${event(eventStart, "one", "Planning @Bot <script>x</script>")}\r\n${event(eventStart, "two", "Follow up")}\r\nEND:VCALENDAR`;
      const second = yield* driver.collect(scope, first.nextCursor, budget);
      expect(second.facts).toHaveLength(1);
      yield* sink.commit(second, first.nextCursor.version);
      const disclosed = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("disclose-cal"),
        payload: {
          disclosureId: SourceDisclosureId.make("cal-disclosure"),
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
      const [runs] = yield* sql<{ runs: number }>`
      SELECT count(*) AS runs FROM orchestration_v2_projection_runs
    `;
      expect(runs?.runs).toBe(0);
      expect(
        yield* sql<{ status: string }>`
      SELECT status FROM exodus_observation_deliveries
      WHERE subscription_id = ${subscriptionId}
      ORDER BY rowid
    `,
      ).toEqual([{ status: "denied_auth" }, { status: "admitted" }]);
    }).pipe(Effect.provide(runtime)),
);
