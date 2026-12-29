import { expect, it } from "@effect/vitest";
import * as Id from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { layerAutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { layerObservationCrud } from "../../../src/automation/rule/observationCrudService.ts";
import { makeNewsSource } from "../../../src/composition/connectors/newsObservationCollector.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerSourceAccessLookupPort } from "../../../src/composition/runtime/accessHostPorts.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { NewsSource } from "../../../src/observation/subscription/newsSource.ts";
import { readSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { pinnedOutboundFetch } from "../../../src/platform/http/outboundUrlGuard.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import * as Feed from "../../work/matter/evidenceFeed.testkit.ts";

const req = Id.RequestId.make;
const grantId = Id.AutomationGrantId.make("grant:public-feed-matter");
const disclosureId = Id.SourceDisclosureId.make("disclosure:public-feed-matter");
const ruleId = Id.ObservationRuleId.make("rule:public-feed-matter");
const audience = { kind: "bot_private", botId: Feed.peer } as const;
const worker = { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience } as const;
const loopbackNews = makeNewsSource({
  get: ({ url, headers, maxBytes }) =>
    pinnedOutboundFetch({ url, method: "GET", headers, addresses: ["127.0.0.1"], maxBytes }).pipe(
      Effect.map((r) => ({ ...r, finalUrl: url })),
      Effect.mapError((e) => ({ _tag: "transport", reason: e.reason }) as const),
    ),
});
const testLayer = Layer.mergeAll(
  layerObservationCrud,
  layerAutomationGrants,
  layerSourceAccessLookupPort,
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(Feed.runtime));

it.live("claims added public RSS news for active matter and refuses after pause or revoke", () =>
  Effect.gen(function* () {
    const feed = yield* Feed.seedFeed();
    const sql = yield* SqlClient.SqlClient;
    const dispatch = yield* makeCommandDispatch(Feed.principal);
    const sub = (yield* readSubscriptionInTx(Feed.subscriptionId))!;
    const subscribe = dispatch<"observation.subscription.create">({
      command: "observation.subscription.create",
      requestId: req("subscribe:public-feed"),
      payload: {
        sourceKind: "external.news",
        targetKey: sub.targetKey,
        credentialScopeKey: sub.credentialScopeKey,
        filterDigest: sub.filterDigest,
        ownerKind: sub.ownerKind,
        ownerId: sub.ownerId,
        projectId: sub.projectId,
      },
    }).pipe(Effect.provideService(NewsSource, loopbackNews));
    const subReceipt = yield* subscribe;
    if (subReceipt.outcome.kind !== "success") return yield* Effect.die(subReceipt.outcome);
    expect(subReceipt.outcome.value.subscription.subscriptionId).toBe(Feed.subscriptionId);
    const matter = yield* changeMatter(Feed.principal, {
      action: "organize",
      requestId: req("organize:public-feed"),
      draft: Feed.draft,
    });
    const grant = yield* dispatch<"automation.putGrant">({
      command: "automation.putGrant",
      requestId: req("grant"),
      expectedVersion: null,
      payload: {
        grantId,
        botId: Feed.peer,
        projectId: null,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "user_private", sourceKind: "external.news" }],
          triggers: ["external.news"],
          allowedActions: [worker],
          allowedToolIds: [],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          allowedAudiences: [audience],
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 10,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 2,
          maxDepth: 0,
          maxFanOut: 10,
          allowWebhook: false,
          allowOfflineCatchup: false,
        },
      },
    });
    const disclosure = yield* dispatch<"disclosure.grant">({
      command: "disclosure.grant",
      requestId: req("disclose"),
      payload: { disclosureId, targetBotId: Feed.peer, subscriptionId: Feed.subscriptionId },
    });
    expect([grant.outcome.kind, disclosure.outcome.kind]).toEqual(["success", "success"]);
    const createRule = (matterId: string, id: string) =>
      dispatch<"automation.rule.create">({
        command: "automation.rule.create",
        requestId: req(id),
        payload: {
          ruleId,
          subscriptionId: Feed.subscriptionId,
          grantId,
          executorKind: "bot_worker",
          responsibleBotId: Feed.peer,
          targetProjectId: null,
          workflowName: null,
          action: { ...worker, subject: "Follow news", matterId, params: {} },
        },
      });
    const badRule = yield* createRule("matter:missing", "rule:bad");
    expect(badRule.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(yield* subscribe).toEqual(subReceipt);
    expect(feed.requests()).toBe(2);
    const active = yield* createRule(matter.matterId, "rule:ok");
    expect(active.outcome).toMatchObject({ kind: "success", value: { approvalRequired: false } });
    yield* drainAutomationFeed();
    expect(
      yield* sql`SELECT (SELECT sequence > 0 FROM exodus_observation_consumer_cursors
          WHERE consumer_kind = 'automation' AND consumer_id = 'automation') AS ok,
        (SELECT count(*) FROM exodus_observation_deliveries WHERE rule_id = ${ruleId}) AS n`,
    ).toEqual([{ ok: 1, n: 0 }]);
    const added = yield* feed.add("news-1");
    let calls = 0;
    const attemptId = Id.WorkAttemptId.make("attempt:rss");
    const execution = makeObservationExecution({
      work: {
        startWorker: (request, actor) =>
          Effect.gen(function* () {
            calls += 1;
            if (actor.kind !== "automation") return yield* Effect.die("Expected automation");
            expect(actor.matterId).toBe(matter.matterId);
            expect(request.payload.origin.conversationId).toBeNull();
            expect(request.payload.explicitSources).toEqual([added.source]);
            expect(JSON.parse(request.payload.prompt)).toMatchObject({
              eventIds: [added.eventId],
              disclosureIds: [disclosureId],
              summaryTitle: "New timetable news-1",
              coverageMode: "latest_snapshot",
            });
            expect(request.payload.prompt).not.toMatch(/Announcement body|Compare rail options/);
            yield* sql
              .withTransaction(actor.authorize(attemptId))
              .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
            return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
          }),
      },
    });
    const drain = () => drainAutomationFeed().pipe(Effect.andThen(execution.drain()));
    yield* drain();
    const paused = yield* changeMatter(Feed.principal, {
      action: "status",
      requestId: req("pause:matter"),
      matterId: matter.matterId,
      expectedVersion: matter.version,
      status: "paused",
    });
    yield* feed.add("after-pause").pipe(Effect.andThen(drain()));
    // Isolate the disclosure check from the earlier pause.
    yield* changeMatter(Feed.principal, {
      action: "status",
      requestId: req("resume:matter"),
      matterId: matter.matterId,
      expectedVersion: paused.version,
      status: "active",
    });
    const revoked = yield* dispatch<"disclosure.revoke">({
      command: "disclosure.revoke",
      requestId: req("revoke:disclosure"),
      expectedVersion: Id.Revision.make(1),
      payload: { disclosureId },
    });
    expect(revoked.outcome.kind).toBe("success");
    yield* feed.add("after-revoke").pipe(Effect.andThen(drain()));
    expect(calls).toBe(1);
    type Row = { status: string; reason: string | null; ref: string | null; json: string | null };
    const rows = yield* sql<Row>`SELECT status, reason, execution_ref AS ref,
      sealed_action_json AS json FROM exodus_observation_deliveries
      WHERE rule_id = ${ruleId} ORDER BY rowid`;
    expect(rows.map((r) => [r.status, r.reason, r.ref, r.json === null])).toEqual([
      ["admitted", null, attemptId, false],
      ["denied_auth", "The selected matter is unavailable for work", null, true],
      ["denied_auth", "Execution authority is unavailable", null, true],
    ]);
    const sealed = JSON.parse(rows[0]!.json!);
    expect(sealed).toMatchObject({
      action: { matterId: matter.matterId },
      disclosures: [{ disclosureId, revision: 1, subscriptionId: Feed.subscriptionId }],
      members: [{ eventId: added.eventId, sourceRef: added.source, expiresAt: null }],
    });
    expect(sealed.members).toHaveLength(1);
    expect(rows[0]!.json).not.toContain(feed.baseline.eventId);
  }).pipe(Effect.provide(testLayer)),
);
