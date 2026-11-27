import { expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope, PositiveInt } from "@exodus/contracts";
import {
  AutomationGrantId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  ToolId,
  type CommandEnvelope,
  type CommandPayloadFor,
  type CommandReceipt,
  type CommandResultFor,
} from "@exodus/contracts/exodus";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  layerFromDefinitions,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { makeCommandDispatch } from "../../../src/exodus/admission/CommandDispatch.ts";
import { verifyHumanOperatePrincipal } from "../../../src/exodus/authorization/HumanPrincipal.ts";
import { layerAutomationGrants } from "../../../src/exodus/observation/automationGrants.ts";
import { layerObservationCrud } from "../../../src/exodus/observation/crud/observationCrudService.ts";
import { makeObservationExecution } from "../../../src/exodus/observation/observationExecution.ts";
import * as ObservationQuery from "../../../src/exodus/observation/observationQuery.ts";
import {
  createRuleInTx,
  listDueSubscriptionsInTx,
  readObservationDeliveryInTx,
  recordDeliveryInTx,
} from "../../../src/exodus/observation/observationStore.ts";
import { botId, layer as authorizationLayer, seedMainBot } from "../authorization/Authorization.testkit.ts";
import { batch, ledger, observedAt, readCounts, seedSubscription } from "./core/observationLedger.testkit.ts";

const services = Layer.mergeAll(
  layerObservationCrud,
  layerAutomationGrants,
  ObservationQuery.layer,
).pipe(Layer.provideMerge(ledger), Layer.provideMerge(authorizationLayer));

const principal = verifyHumanOperatePrincipal({
  sessionId: "crud-session",
  subject: "owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
});
const subscriptionId = ObservationSubscriptionId.make("crud-subscription");
const ruleId = ObservationRuleId.make("crud-rule");
const grantId = AutomationGrantId.make("crud-grant");
const version = (value: number) => EntityVersion.make(value);
const request = (value: string) => RequestId.make(value);
const audience = { kind: "bot_private", botId } as const;
const toolSearch = ToolId.make("tool_search");
const action = {
  schemaVersion: 1,
  executorKind: "bot_worker",
  subject: "Inspect observation",
  params: {},
  toolIds: [],
  audience,
} as const;
const createSub = {
  command: "observation.subscription.create",
  requestId: request("create-sub"),
  payload: {
    subscriptionId,
    sourceKind: "webhook",
    targetKey: "target",
    credentialScopeKey: "credential",
    filterDigest: "all",
    ownerKind: "bot_private",
    ownerId: botId,
    projectId: null,
  },
} as const satisfies CommandEnvelope<"observation.subscription.create">;

const createRule = {
  command: "automation.rule.create",
  requestId: request("create-rule"),
  payload: {
    ruleId, subscriptionId, grantId, action,
    executorKind: "bot_worker",
    responsibleBotId: botId,
    targetProjectId: null,
    workflowName: null,
    maxWakesPerWindow: PositiveInt.make(2),
  },
} as const satisfies CommandEnvelope<"automation.rule.create">;

function success<R extends CommandReceipt>(receipt: R): CommandResultFor<R["command"]> {
  expect(receipt.outcome.kind).toBe("success");
  if (receipt.outcome.kind !== "success") throw new Error("Expected successful CRUD receipt");
  return receipt.outcome.value as CommandResultFor<R["command"]>;
}

const seedGrant = Effect.fn("ObservationCrudTest.seedGrant")(function* () {
  const dispatch = yield* makeCommandDispatch(principal);
  success(yield* dispatch<"automation.putGrant">({
    command: "automation.putGrant",
    requestId: request("put-grant"),
    expectedVersion: null,
    payload: {
      grantId, botId, projectId: null,
      ceiling: {
        schemaVersion: 1,
        sourceSelectors: [
          { ownerKind: "bot_private", botId },
          { ownerKind: "user_private" },
        ],
        triggers: ["webhook"],
        allowedActions: [
          { schemaVersion: 1, executorKind: "bot_worker", toolIds: [toolSearch], audience },
          { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience: { kind: "user_private" } },
        ],
        allowedAudiences: [audience, { kind: "user_private" }],
        allowedToolIds: [toolSearch],
        runtimeCeiling: { maxRuntimeMode: "approval-required" },
        minIntervalMs: 0,
        quotaWindowMs: PositiveInt.make(1_000),
        maxRunsPerWindow: PositiveInt.make(10),
        maxCostUnitsPerWindow: null,
        maxConcurrency: PositiveInt.make(1),
        maxDepth: 0,
        maxFanOut: PositiveInt.make(1),
        allowWebhook: true,
        allowOfflineCatchup: true,
      },
    },
  }));
});

const createActiveRule = Effect.fn("ObservationCrudTest.createActiveRule")(function* (
  payload: CommandPayloadFor<"automation.rule.create"> = createRule.payload,
) {
  const dispatch = yield* makeCommandDispatch(principal);
  const result = success(yield* dispatch<"automation.rule.create">({
    ...createRule,
    requestId: request(`create-rule:${payload.ruleId}`),
    payload,
  }));
  expect(result.approvalRequired).toBe(false);
  expect(result.rule.status).toBe("active");
  return result.rule;
});

const seedPendingDelivery = Effect.fn("ObservationCrudTest.seedPendingDelivery")(function* (
  rule: Pick<CommandResultFor<"automation.rule.create">["rule"],
    "ruleId" | "subscriptionId" | "version" | "grantId" | "grantRevision">,
) {
  const deliveryId = ObservationDeliveryId.make(`pending:${rule.ruleId}`);
  yield* recordDeliveryInTx({
    deliveryId,
    subscriptionId: rule.subscriptionId,
    ruleId: rule.ruleId,
    ruleVersion: rule.version,
    grantId: rule.grantId,
    grantRevision: rule.grantRevision,
    channel: "worker_execution",
    coalesceKey: deliveryId,
    eventIds: [],
    sourceRefs: [],
    sealedAction: null,
    timingGeneration: null,
    dueMonoMs: null,
    claimGeneration: null,
    claimedMonoMs: null,
    status: "pending",
    executionRef: null,
    reason: null,
    createdAt: observedAt,
    updatedAt: observedAt,
  });
  return deliveryId;
});

it.effect("rejects unverified callers and replays verified subscription CRUD receipts", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const noPrincipal = yield* makeCommandDispatch();
    expect(yield* Effect.flip(noPrincipal(createSub))).toEqual({ _tag: "permission_denied" });
    const dispatch = yield* makeCommandDispatch(principal);
    const query = yield* ObservationQuery.ObservationQuery;
    expect(yield* query.getSubscription({ subscriptionId })).toEqual({
      subscription: null, cursor: null, supported: false,
    });
    const receipt = yield* dispatch<"observation.subscription.create">(createSub);
    const { subscription } = success(receipt);
    expect(yield* dispatch(createSub)).toEqual(receipt);
    expect(yield* query.getSubscription({ subscriptionId })).toEqual({
      subscription, cursor: null, supported: true,
    });
    expect((yield* query.listSubscriptions({ botId, sourceKind: "webhook" })).subscriptions).toEqual([subscription]);

    const paused = success(yield* dispatch<"observation.subscription.pause">({
      command: "observation.subscription.pause", requestId: request("pause-sub"),
      expectedVersion: version(1), payload: { subscriptionId },
    }));
    expect(paused.subscription).toMatchObject({ status: "paused", nextDueAt: null, version: 2 });
    const resume = {
      command: "observation.subscription.resume", requestId: request("resume-sub"),
      expectedVersion: version(1), payload: { subscriptionId, nextDueAt: observedAt },
    } as const;
    expect((yield* dispatch(resume)).outcome).toEqual({
      kind: "error", error: { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
    });
    const resumed = success(yield* dispatch<"observation.subscription.resume">({
      ...resume, requestId: request("resume-latest-sub"), expectedVersion: version(2),
    }));
    expect(resumed.subscription).toMatchObject({ status: "active", nextDueAt: observedAt, version: 3 });
  }).pipe(Effect.provide(services)),
);

it.effect("records an identity-change coverage boundary and retains immutable facts on deletion", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const dispatch = yield* makeCommandDispatch(principal);
    const query = yield* ObservationQuery.ObservationQuery;
    const sink = yield* ObservationFactSink;
    const truth = yield* ObservationTruthQuery;
    success(yield* dispatch<"observation.subscription.create">(createSub));
    const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;
    yield* sink.commit({
      ...batch(["original"], 1, { subscriptionId, sourceKind }),
      baselineSnapshot: {
        baselineId: "initial", capturedAt: observedAt, replacesPriorBaseline: true,
        entities: [{ entityKey: "page", state: "initial", observedAt }],
      },
    }, null);
    const before = yield* readCounts;
    expect(before?.entities).toBe(1);
    const changed = success(yield* dispatch<"observation.subscription.update">({
      command: "observation.subscription.update", requestId: request("rotate-credentials"),
      expectedVersion: version(1), payload: { subscriptionId, credentialScopeKey: "rotated" },
    }));
    expect(changed.baselineReset).toBe(true);
    expect(changed.coverageBoundaryReason).toBe("Subscription identity or credential scope changed; new baseline required");
    expect((yield* query.getSubscription({ subscriptionId })).cursor).toMatchObject({
      version: 2, cursorValue: null, coverageMode: "history_gap", gapReason: changed.coverageBoundaryReason,
    });
    const reset = yield* truth.readTruthSnapshot({ subscriptionId });
    expect(reset.baseline).toBeNull();
    expect(reset.entities).toEqual([]);
    expect(reset.coverage.intervals).toEqual(expect.arrayContaining([
      expect.objectContaining({ cursorVersion: 2, intervalOrdinal: 0, historyGap: expect.objectContaining({ reason: changed.coverageBoundaryReason }) }),
    ]));

    const active = yield* createActiveRule();
    const pausedRuleId = ObservationRuleId.make("crud-paused");
    yield* createActiveRule({ ...createRule.payload, ruleId: pausedRuleId });
    const paused = success(yield* dispatch<"automation.rule.pause">({
      command: "automation.rule.pause", requestId: request("pause-dependent"),
      expectedVersion: version(1), payload: { subscriptionId, ruleId: pausedRuleId },
    })).rule;
    const revokedRuleId = ObservationRuleId.make("crud-revoked");
    yield* createActiveRule({ ...createRule.payload, ruleId: revokedRuleId });
    const revoked = success(yield* dispatch<"automation.rule.revoke">({
      command: "automation.rule.revoke", requestId: request("revoke-dependent"),
      expectedVersion: version(1), payload: { subscriptionId, ruleId: revokedRuleId },
    })).rule;
    const pending = yield* Effect.all([seedPendingDelivery(active), seedPendingDelivery(paused)]);
    const deleted = success(yield* dispatch<"observation.subscription.delete">({
      command: "observation.subscription.delete", requestId: request("delete-sub"),
      expectedVersion: version(2), payload: { subscriptionId },
    }));
    expect(deleted.subscription).toMatchObject({ status: "deleted", nextDueAt: null, version: 3 });
    expect(deleted.invalidatedRuleIds).toEqual([pausedRuleId, ruleId]);
    expect(yield* query.listSubscriptions({})).toEqual({ subscriptions: [] });
    expect(yield* query.listSubscriptions({ status: "deleted", includeDeleted: true })).toEqual({
      subscriptions: [deleted.subscription],
    });
    expect((yield* query.getSubscription({ subscriptionId })).subscription).toEqual(deleted.subscription);
    expect(yield* listDueSubscriptionsInTx(observedAt, { limit: 10 })).toEqual([]);
    const unbound = yield* query.listRules({ subscriptionId, status: "unbound" });
    expect(unbound.rules.map((rule) => rule.ruleId)).toEqual([pausedRuleId, ruleId]);
    expect((yield* query.getRule({ ruleId: revokedRuleId })).rule).toEqual(revoked);
    for (const deliveryId of pending) {
      expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
        status: "denied_auth", reason: "Subscription deleted",
      });
    }
    expect(yield* Effect.flip(sink.commit(
      batch(["too-late"], 3, { subscriptionId, sourceKind }), version(2),
    ))).toMatchObject({ _tag: "subscription_inactive", status: "deleted" });
    const after = yield* readCounts;
    expect(after?.events).toBe(before?.events);
    expect(after?.sources).toBe(before?.sources);
  }).pipe(Effect.provide(services)),
);

it.effect("keeps widened actions pending, resumes at the head, and makes revocation terminal", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const dispatch = yield* makeCommandDispatch(principal);
    const query = yield* ObservationQuery.ObservationQuery;
    const { subscription } = success(yield* dispatch<"observation.subscription.create">(createSub));
    yield* createActiveRule();

    const direct = success(yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update", requestId: request("reduce-quota"),
      expectedVersion: version(1), payload: { subscriptionId, ruleId, maxWakesPerWindow: PositiveInt.make(1) },
    }));
    expect(direct).toMatchObject({ approvalRequired: false, rule: { maxWakesPerWindow: 1, version: 2 } });
    const proposedAction = { ...action, toolIds: [toolSearch] };
    const pending = success(yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update", requestId: request("add-tool"),
      expectedVersion: version(2),
      payload: { subscriptionId, ruleId, action: proposedAction, maxWakesPerWindow: PositiveInt.make(4) },
    }));
    expect(pending).toMatchObject({
      approvalRequired: true, rule: {
        version: 3, status: "active", action, maxWakesPerWindow: 1,
        pendingProposal: {
          expectedRuleVersion: 3, expectedGrantRevision: 1, proposedAction,
          proposedPolicy: { maxWakesPerWindow: 4 },
        },
      },
    });
    const proposal = pending.rule.pendingProposal;
    if (proposal === null) throw new Error("Expected pendingProposal");
    const confirmed = success(yield* dispatch<"automation.confirmProposal">({
      command: "automation.confirmProposal", requestId: request("confirm-proposal"),
      expectedVersion: version(3),
      payload: {
        subscriptionId, ruleId, grantId,
        expectedGrantRevision: Revision.make(1),
        proposalDigest: proposal.proposalDigest,
        proposalRequestId: proposal.requestId,
      },
    }));
    expect(confirmed).toEqual({ ruleId, version: version(4) });
    expect((yield* query.getRule({ ruleId })).rule).toMatchObject({
      version: 4, status: "active", action: proposedAction, maxWakesPerWindow: 4, pendingProposal: null,
    });
    const payload = { subscriptionId, ruleId };
    const paused = success(yield* dispatch<"automation.rule.pause">({
      command: "automation.rule.pause", requestId: request("pause-rule"),
      expectedVersion: version(4), payload,
    }));
    expect(paused.rule.status).toBe("paused");
    const resumed = success(yield* dispatch<"automation.rule.resume">({
      command: "automation.rule.resume", requestId: request("resume-rule"),
      expectedVersion: version(5), payload,
    }));
    expect(resumed.rule.status).toBe("active");
    expect(resumed.rule.resumeAfterSequence).toBeGreaterThan(0);
    const deliveryId = yield* seedPendingDelivery(resumed.rule);
    const revoked = success(yield* dispatch<"automation.rule.revoke">({
      command: "automation.rule.revoke", requestId: request("revoke-rule"),
      expectedVersion: version(6), payload,
    }));
    expect(revoked.rule).toMatchObject({
      status: "revoked", pendingProposal: null, grantId: null, grantRevision: null, version: 7,
    });
    expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
      status: "denied_auth", reason: "Automation rule revoked",
    });
    for (const command of [
      "automation.rule.update", "automation.rule.pause", "automation.rule.resume", "automation.rule.revoke",
    ] as const) {
      expect((yield* dispatch({
        command, requestId: request(`terminal:${command}`), expectedVersion: version(7), payload,
      })).outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    }
    expect(yield* query.getRule({ ruleId })).toEqual({ rule: revoked.rule });
    expect((yield* query.getSubscription({ subscriptionId })).subscription).toEqual(subscription);
  }).pipe(Effect.provide(services)),
);

it.effect("requires live subscription disclosure for private Automation grants", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const dispatch = yield* makeCommandDispatch(principal);
    success(yield* dispatch<"observation.subscription.create">({
      ...createSub, payload: { ...createSub.payload, ownerKind: "user_private", ownerId: "user" },
    }));
    const waiting = success(yield* dispatch<"automation.rule.create">(createRule));
    expect(waiting).toMatchObject({
      approvalRequired: true,
      rule: { status: "awaiting_approval", grantId: null, pendingProposal: { expectedGrantRevision: 1 } },
    });
    const disclosureId = SourceDisclosureId.make("subscription-disclosure");
    const disclosure = success(yield* dispatch<"disclosure.grant">({
      command: "disclosure.grant",
      requestId: request("grant-subscription-disclosure"),
      payload: { disclosureId, targetBotId: botId, subscriptionId },
    }));
    const ready = yield* createActiveRule({ ...createRule.payload, ruleId: ObservationRuleId.make("disclosed-rule") });
    success(yield* dispatch<"disclosure.revoke">({
      command: "disclosure.revoke", requestId: request("revoke-subscription-disclosure"),
      expectedVersion: disclosure.revision, payload: { disclosureId },
    }));
    const result = success(yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update", requestId: request("update-without-disclosure"),
      expectedVersion: version(1), payload: {
        subscriptionId,
        ruleId: ready.ruleId,
        action: { ...action, audience: { kind: "user_private" } },
      },
    }));
    expect(result).toMatchObject({
      approvalRequired: true,
      rule: { action, pendingProposal: { proposedAction: { audience: { kind: "user_private" } } } },
    });
  }).pipe(Effect.provide(services)),
);

it.effect("inspects unknown sources while rejecting activation and execution with typed unsupported detail", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const unknown = ObservationSourceKind.make("connector.legacy-rss");
    yield* seedSubscription(subscriptionId, unknown);
    const sink = yield* ObservationFactSink;
    yield* sink.commit(batch(["archived"], 1, { subscriptionId, sourceKind: unknown }), null);
    const query = yield* ObservationQuery.ObservationQuery;
    const truth = yield* ObservationTruthQuery;
    const feed = yield* ObservationChangeFeed;
    const counts = yield* readCounts;
    expect(yield* query.getSubscription({ subscriptionId })).toMatchObject({
      supported: false, subscription: { sourceKind: unknown }, cursor: { version: 1 },
    });
    expect((yield* query.listSubscriptions({ sourceKind: unknown })).subscriptions).toHaveLength(1);
    expect((yield* query.snapshot({ subscriptionId })).subscriptions).toHaveLength(1);
    expect((yield* query.queryHistory({ subscriptionId, kind: "events" })).items).toHaveLength(1);
    expect((yield* truth.readTruthSnapshot({ subscriptionId })).recentFacts).toHaveLength(1);
    expect((yield* feed.readAfter({
      consumer: "automation", consumerId: "crud-reader", subscriptionId,
    }, null, PositiveInt.make(8))).facts).toHaveLength(1);
    expect(yield* readCounts).toEqual(counts);

    const dispatch = yield* makeCommandDispatch(principal);
    const unsupported = {
      kind: "error", error: { _tag: "configuration_unavailable", detail: { _tag: "unsupported", sourceKind: unknown } },
    };
    const attempts = [
      { ...createSub, payload: { ...createSub.payload, sourceKind: unknown } },
      { command: "observation.subscription.resume", requestId: request("resume-unknown"), expectedVersion: version(1), payload: { subscriptionId } },
      createRule,
    ] as const;
    for (const envelope of attempts) expect((yield* dispatch(envelope)).outcome).toEqual(unsupported);

    const oldRule = yield* createRuleInTx({
      ...createRule.payload,
      creatorKind: "user",
      grantId: null, grantRevision: null, pendingProposal: null, resumeAfterSequence: null,
      coalesceWindowMs: 0, offlineCatchupEnabled: true, quotaWindowMs: PositiveInt.make(1_000),
      status: "active", createdAt: observedAt, updatedAt: observedAt,
    });
    const deliveryId = yield* seedPendingDelivery(oldRule);
    const execution = makeObservationExecution({
      work: { startWorker: () => Effect.die("Unknown source attempted Worker execution") },
    });
    yield* execution.dispatch(deliveryId);
    expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
      status: "failed", reason: "unsupported: source kind 'connector.legacy-rss' is not supported",
    });
  }).pipe(Effect.provide(services)),
);

const registeredKind = ObservationSourceKind.make("connector.registered-feed");
const registry = layerFromDefinitions([defineEnvironmentSource({
  kind: registeredKind,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: Schema.String,
  supportedCoverageModes: ["latest_snapshot"],
  normalizeTarget: (config) => config,
  normalizeFilter: () => "all",
})]);

it.effect("recognizes configured namespaced sources for subscription creation and inspection", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const dispatch = yield* makeCommandDispatch(principal);
    const { subscription } = success(yield* dispatch<"observation.subscription.create">({
      ...createSub, payload: { ...createSub.payload, sourceKind: registeredKind },
    }));
    const query = yield* ObservationQuery.ObservationQuery;
    expect(yield* query.getSubscription({ subscriptionId })).toEqual({
      subscription, cursor: null, supported: true,
    });
  }).pipe(Effect.provide(services.pipe(Layer.provide(registry)))),
);
