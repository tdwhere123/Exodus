import { makeNewsSource } from "../../../src/composition/connectors/newsObservationCollector.ts";
import { forgeBinding } from "../../../src/composition/connectors/forgeObservationCollectors.ts";
import { IssueTrackerKind } from "@exodus/contracts/workspace";
import {
  issueCollectionConfig,
  issueSourceDefinition,
  issueSubscriptionRecord,
} from "@exodus/connector-issue/definition";
import {
  pullRequestSourceDefinition,
  pullRequestSubscriptionRecord,
} from "@exodus/connector-pull-request/definition";
import {
  ForgeSource,
  queryForgeSource,
} from "../../../src/observation/subscription/forgeSource.ts";
import { NewsSource, queryNewsSource } from "../../../src/observation/subscription/newsSource.ts";
import { newsSourceDefinition, normalizeNewsFilterDigest } from "@exodus/connector-news/definition";
import { registerWorkflowSchedules } from "../../../src/workflow/observation/workflowScheduleSubscriptions.ts";
import { expect, it } from "@effect/vitest";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  mailSourceDefinition,
  normalizeMailFilter,
} from "@exodus/connector-mail/definition";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  NonNegativeInt,
  PositiveInt,
  AutomationGrantId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import type {
  CommandEnvelope,
  CommandPayloadFor,
  CommandReceipt,
  CommandResultFor,
} from "@exodus/contracts/protocol/command";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  defineRegistrySource,
  layerFromDefinitions,
  ObservationSourceKind,
} from "@exodus/observation-core/source";
import { encodeRegistryConfig } from "@exodus/shared/observation/registryConfig";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { evaluateAutomationGrant } from "../../../src/automation/rule/automationRuleActivation.ts";
import { layerObservationCrud } from "../../../src/automation/rule/observationCrudService.ts";
import { ScheduleDueHint } from "../../../src/observation/subscription/ScheduleDueHint.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  listDueSubscriptionsInTx,
  readObservationDeliveryInTx,
  readObservationRuleInTx,
  readSubscriptionInTx,
  recordDeliveryInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { canonicalJsonDigest } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { ObservationPollDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import {
  botId,
  caller,
  grantProject,
  insertBinding,
  insertBot,
  insertConversation,
  layer as authorizationLayer,
  mainCaller,
  operatorPrincipal,
  otherBotId,
  projectA,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import {
  batch,
  ledger,
  ledgerSourceRegistry,
  observedAt,
  readCounts,
  seedSubscription,
} from "../truth/observationLedger.testkit.ts";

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
    ruleId,
    subscriptionId,
    grantId,
    action,
    executorKind: "bot_worker",
    responsibleBotId: botId,
    targetProjectId: null,
    workflowName: null,
    maxWakesPerWindow: PositiveInt.make(2),
  },
} as const satisfies CommandEnvelope<"automation.rule.create">;

function confirmationFor(
  rule: CommandResultFor<"automation.rule.update">["rule"],
): CommandEnvelope<"automation.confirmProposal"> {
  const proposal = rule.pendingProposal;
  if (proposal === null) throw new Error("Expected pending proposal");
  return {
    command: "automation.confirmProposal",
    requestId: request(`confirm:${proposal.requestId}`),
    expectedVersion: rule.version,
    payload: {
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
      grantId,
      expectedGrantRevision: Revision.make(1),
      proposalDigest: proposal.proposalDigest,
      proposalRequestId: proposal.requestId,
    },
  };
}

function success<R extends CommandReceipt>(receipt: R): CommandResultFor<R["command"]> {
  expect(receipt.outcome.kind).toBe("success");
  if (receipt.outcome.kind !== "success") throw new Error("Expected successful CRUD receipt");
  return receipt.outcome.value as CommandResultFor<R["command"]>;
}

it.effect.each(["computed", "explicit"] as const)(
  "resumes a workflow schedule on the Automation clock with %s due time",
  (dueTime) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const dispatch = yield* makeCommandDispatch(principal);
      const targetKey = JSON.stringify(["sync", "schedule", "every:60000"]);
      const subscriptionId = ObservationSubscriptionId.make(JSON.stringify([targetKey, null]));
      const sub = yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: "schedule",
        targetKey,
        filterDigest: targetKey,
        credentialScopeKey: "workflow",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: null,
        status: "paused",
        createdAt: observedAt,
        updatedAt: observedAt,
      });
      const resumed = success(
        yield* dispatch<"observation.subscription.resume">({
          command: "observation.subscription.resume",
          requestId: request("resume-workflow-schedule"),
          expectedVersion: sub.version,
          payload: { subscriptionId, ...(dueTime === "explicit" ? { nextDueAt: observedAt } : {}) },
        }),
      );
      expect(resumed.subscription.status).toBe("active");
      expect(resumed.subscription.nextDueAt).not.toBeNull();
      const update = yield* dispatch({
        command: "observation.subscription.update",
        requestId: request("update-workflow-schedule"),
        expectedVersion: resumed.subscription.version,
        payload: { subscriptionId, nextDueAt: observedAt },
      });
      expect(update.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });

      // The same persisted deadline is visible to the sole Automation clock.
      yield* sql`
        UPDATE exodus_observation_subscriptions SET next_due_at = ${observedAt}
        WHERE subscription_id = ${subscriptionId}
      `;
      expect(
        (yield* listDueSubscriptionsInTx(observedAt, { limit: 10 })).map(
          (sub) => sub.subscriptionId,
        ),
      ).toEqual([subscriptionId]);
      expect(
        (yield* listDueSubscriptionsInTx(observedAt, { limit: 10, botlessScheduleOnly: true })).map(
          (sub) => sub.subscriptionId,
        ),
      ).toEqual([subscriptionId]);
    }).pipe(Effect.provide(services)),
);

it.effect.each(["computed", "explicit"] as const)(
  "does not revive a removed workflow schedule through %s resume and preserves pause on reload",
  (dueTime) =>
    Effect.gen(function* () {
      const dispatch = yield* makeCommandDispatch(principal);
      const trigger = {
        kind: "schedule",
        id: "every:60000",
        schedule: { type: "interval", everyMs: 60_000 },
      } as const;
      const definitions = [{ name: "removed", triggers: [trigger] }];
      const target = JSON.stringify(["removed", "schedule", "every:60000"]);
      const subscriptionId = ObservationSubscriptionId.make(JSON.stringify([target, null]));
      yield* registerWorkflowSchedules(definitions);
      const sub = (yield* readSubscriptionInTx(subscriptionId))!;
      success(
        yield* dispatch<"observation.subscription.pause">({
          command: "observation.subscription.pause",
          requestId: request("pause-removed-workflow"),
          expectedVersion: sub.version,
          payload: { subscriptionId },
        }),
      );
      yield* registerWorkflowSchedules([]);
      const removed = (yield* readSubscriptionInTx(subscriptionId))!;
      expect(removed).toMatchObject({ status: "paused", schedule: null, nextDueAt: null });
      const resume = yield* dispatch<"observation.subscription.resume">({
        command: "observation.subscription.resume",
        requestId: request("resume-removed-workflow"),
        expectedVersion: removed.version,
        payload: { subscriptionId, ...(dueTime === "explicit" ? { nextDueAt: observedAt } : {}) },
      });
      expect(resume.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      yield* registerWorkflowSchedules(definitions);
      const reloaded = (yield* readSubscriptionInTx(subscriptionId))!;
      expect(reloaded).toMatchObject({
        status: "paused",
        schedule: trigger.schedule,
        nextDueAt: null,
      });
      const resumed = success(
        yield* dispatch<"observation.subscription.resume">({
          command: "observation.subscription.resume",
          requestId: request("resume-reloaded-workflow"),
          expectedVersion: reloaded.version,
          payload: { subscriptionId },
        }),
      );
      expect(resumed.subscription.status).toBe("active");
      expect(resumed.subscription.nextDueAt).not.toBeNull();
    }).pipe(Effect.provide(services)),
);

it.effect("invalidates the scheduler's idle hint on schedule create, update and resume", () =>
  Effect.gen(function* () {
    const hint = DueHint.make();
    const runner = makeScheduledObservation();
    const dispatch = yield* makeCommandDispatch(principal);
    const run = runner.runDueWork().pipe(Effect.provideService(ScheduleDueHint, hint));
    const at = Date.parse(observedAt);
    const next = (offset: number) => DateTime.formatIso(DateTime.makeUnsafe(at + offset));
    yield* TestClock.setTime(at);
    yield* run;
    expect(yield* hint.isIdle(at)).toBe(true);

    const created = success(
      yield* dispatch<"observation.subscription.create">({
        command: "observation.subscription.create",
        requestId: request("schedule-create"),
        payload: {
          ...createSub.payload,
          sourceKind: "schedule",
          ownerKind: "user_private",
          ownerId: "user",
          schedule: { type: "once", runAt: next(0) },
          nextDueAt: next(0),
        },
      }).pipe(Effect.provideService(ScheduleDueHint, hint)),
    ).subscription;
    expect(yield* hint.isIdle(at)).toBe(false);
    yield* run;
    expect(yield* hint.isIdle(at)).toBe(true);

    const sql = yield* SqlClient.SqlClient;
    const [first] = yield* sql<{ version: number }>`
      SELECT version FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId}
    `;
    yield* TestClock.setTime(at + 1_000);
    success(
      yield* dispatch<"observation.subscription.update">({
        command: "observation.subscription.update",
        requestId: request("schedule-update"),
        expectedVersion: version(first?.version ?? created.version),
        payload: {
          subscriptionId,
          schedule: { type: "once", runAt: next(1_000) },
          nextDueAt: next(1_000),
        },
      }).pipe(Effect.provideService(ScheduleDueHint, hint)),
    );
    expect(yield* hint.isIdle(at + 1_000)).toBe(false);
    yield* run;
    expect(yield* hint.isIdle(at + 1_000)).toBe(true);

    const [second] = yield* sql<{ version: number }>`
      SELECT version FROM exodus_observation_subscriptions WHERE subscription_id = ${subscriptionId}
    `;
    const paused = success(
      yield* dispatch<"observation.subscription.pause">({
        command: "observation.subscription.pause",
        requestId: request("schedule-pause"),
        expectedVersion: version(second!.version),
        payload: { subscriptionId },
      }),
    ).subscription;
    yield* TestClock.setTime(at + 2_000);
    success(
      yield* dispatch<"observation.subscription.resume">({
        command: "observation.subscription.resume",
        requestId: request("schedule-resume"),
        expectedVersion: paused.version,
        payload: { subscriptionId, nextDueAt: next(2_000) },
      }).pipe(Effect.provideService(ScheduleDueHint, hint)),
    );
    expect(yield* hint.isIdle(at + 2_000)).toBe(false);
    yield* run;
    expect(
      yield* sql`
      SELECT occurred_at FROM exodus_observation_events
      WHERE subscription_id = ${subscriptionId}
      ORDER BY occurred_at
    `,
    ).toEqual([0, 1_000, 2_000].map((offset) => ({ occurred_at: next(offset) })));
  }).pipe(Effect.provide(services)),
);

const seedGrant = Effect.fn("ObservationCrudTest.seedGrant")(function* (sourceKind = "webhook") {
  const dispatch = yield* makeCommandDispatch(principal);
  success(
    yield* dispatch<"automation.putGrant">({
      command: "automation.putGrant",
      requestId: request("put-grant"),
      expectedVersion: null,
      payload: {
        grantId,
        botId,
        projectId: null,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "bot_private", botId }, { ownerKind: "user_private" }],
          triggers: [sourceKind],
          allowedActions: [
            { schemaVersion: 1, executorKind: "bot_worker", toolIds: [toolSearch], audience },
            {
              schemaVersion: 1,
              executorKind: "bot_worker",
              toolIds: [],
              audience: { kind: "user_private" },
            },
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
    }),
  );
});

const createActiveRule = Effect.fn("ObservationCrudTest.createActiveRule")(function* (
  payload: CommandPayloadFor<"automation.rule.create"> = createRule.payload,
) {
  const dispatch = yield* makeCommandDispatch(principal);
  const result = success(
    yield* dispatch<"automation.rule.create">({
      ...createRule,
      requestId: request(`create-rule:${payload.ruleId}`),
      payload,
    }),
  );
  expect(result.approvalRequired).toBe(false);
  expect(result.rule.status).toBe("active");
  return result.rule;
});

const seedPendingDelivery = Effect.fn("ObservationCrudTest.seedPendingDelivery")(function* (
  rule: Pick<
    CommandResultFor<"automation.rule.create">["rule"],
    "ruleId" | "subscriptionId" | "version" | "grantId" | "grantRevision"
  >,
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

it.effect("keeps polling idle for webhook registration, replay and rule changes", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const hint = DueHint.make();
    const dispatch = yield* makeCommandDispatch(principal);
    const run = (input: typeof createSub | typeof createRule) =>
      dispatch(input).pipe(Effect.provideService(ObservationPollDueHint, hint));
    const initial = yield* hint.version;
    const created = yield* run(createSub);
    expect(created.outcome.kind).toBe("success");
    expect(yield* hint.version).toBe(initial);
    expect(yield* run(createSub)).toEqual(created);
    expect(yield* hint.version).toBe(initial);
    expect((yield* run(createRule)).outcome.kind).toBe("success");
    expect(yield* hint.version).toBe(initial);
  }).pipe(Effect.provide(services)),
);

it.effect("rejects unverified callers and replays verified subscription CRUD receipts", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const noPrincipal = yield* makeCommandDispatch();
    expect(yield* Effect.flip(noPrincipal(createSub))).toEqual({ _tag: "permission_denied" });
    const dispatch = yield* makeCommandDispatch(principal);
    const query = yield* ObservationQuery.ObservationQuery;
    expect(yield* query.getSubscription({ subscriptionId })).toEqual({
      subscription: null,
      cursor: null,
      supported: false,
    });
    const receipt = yield* dispatch<"observation.subscription.create">(createSub);
    const { subscription } = success(receipt);
    expect(yield* dispatch(createSub)).toEqual(receipt);
    expect(yield* query.getSubscription({ subscriptionId })).toEqual({
      subscription,
      cursor: null,
      supported: true,
    });
    expect(
      (yield* query.listSubscriptions({ botId, sourceKind: "webhook" })).subscriptions,
    ).toEqual([subscription]);

    const paused = success(
      yield* dispatch<"observation.subscription.pause">({
        command: "observation.subscription.pause",
        requestId: request("pause-sub"),
        expectedVersion: version(1),
        payload: { subscriptionId },
      }),
    );
    expect(paused.subscription).toMatchObject({ status: "paused", nextDueAt: null, version: 2 });
    const resume = {
      command: "observation.subscription.resume",
      requestId: request("resume-sub"),
      expectedVersion: version(1),
      payload: { subscriptionId, nextDueAt: observedAt },
    } as const;
    expect((yield* dispatch(resume)).outcome).toEqual({
      kind: "error",
      error: { _tag: "version_conflict", expectedVersion: 1, actualVersion: 2 },
    });
    const resumed = success(
      yield* dispatch<"observation.subscription.resume">({
        ...resume,
        requestId: request("resume-latest-sub"),
        expectedVersion: version(2),
      }),
    );
    expect(resumed.subscription).toMatchObject({
      status: "active",
      nextDueAt: observedAt,
      version: 3,
    });
  }).pipe(Effect.provide(services)),
);

it.effect(
  "records an identity-change coverage boundary and retains immutable facts on deletion",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedGrant();
      const dispatch = yield* makeCommandDispatch(principal);
      const query = yield* ObservationQuery.ObservationQuery;
      const sink = yield* ObservationFactSink;
      const truth = yield* ObservationTruthQuery;
      success(yield* dispatch<"observation.subscription.create">(createSub));
      const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;
      yield* sink.commit(
        {
          ...batch(["original"], 1, { subscriptionId, sourceKind }),
          baselineSnapshot: {
            baselineId: "initial",
            capturedAt: observedAt,
            replacesPriorBaseline: true,
            entities: [{ entityKey: "page", state: "initial", observedAt }],
          },
        },
        null,
      );
      const before = yield* readCounts;
      expect(before?.entities).toBe(1);
      const changed = success(
        yield* dispatch<"observation.subscription.update">({
          command: "observation.subscription.update",
          requestId: request("rotate-credentials"),
          expectedVersion: version(1),
          payload: { subscriptionId, credentialScopeKey: "rotated" },
        }),
      );
      expect(changed.baselineReset).toBe(true);
      expect(changed.coverageBoundaryReason).toBe(
        "Subscription identity or credential scope changed; new baseline required",
      );
      expect((yield* query.getSubscription({ subscriptionId })).cursor).toMatchObject({
        version: 2,
        cursorValue: null,
        coverageMode: "history_gap",
        gapReason: changed.coverageBoundaryReason,
      });
      const reset = yield* truth.readTruthSnapshot({ subscriptionId });
      expect(reset.baseline).toBeNull();
      expect(reset.entities).toEqual([]);
      expect(reset.coverage.intervals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            cursorVersion: 2,
            intervalOrdinal: 0,
            historyGap: expect.objectContaining({ reason: changed.coverageBoundaryReason }),
          }),
        ]),
      );

      const active = yield* createActiveRule();
      const pausedRuleId = ObservationRuleId.make("crud-paused");
      yield* createActiveRule({ ...createRule.payload, ruleId: pausedRuleId });
      const revokedRuleId = ObservationRuleId.make("crud-revoked");
      yield* createActiveRule({ ...createRule.payload, ruleId: revokedRuleId });
      const revoked = success(
        yield* dispatch<"automation.rule.revoke">({
          command: "automation.rule.revoke",
          requestId: request("revoke-dependent"),
          expectedVersion: version(1),
          payload: { subscriptionId, ruleId: revokedRuleId },
        }),
      ).rule;
      const paused = success(
        yield* dispatch<"automation.rule.pause">({
          command: "automation.rule.pause",
          requestId: request("pause-dependent"),
          expectedVersion: version(1),
          payload: { subscriptionId, ruleId: pausedRuleId },
        }),
      ).rule;
      const pending = yield* Effect.all([seedPendingDelivery(active), seedPendingDelivery(paused)]);
      const deleted = success(
        yield* dispatch<"observation.subscription.delete">({
          command: "observation.subscription.delete",
          requestId: request("delete-sub"),
          expectedVersion: version(2),
          payload: { subscriptionId },
        }),
      );
      expect(deleted.subscription).toMatchObject({
        status: "deleted",
        nextDueAt: null,
        version: 3,
      });
      expect(deleted.invalidatedRuleIds).toEqual([pausedRuleId, ruleId]);
      expect(yield* query.listSubscriptions({})).toEqual({ subscriptions: [] });
      expect(yield* query.listSubscriptions({ status: "deleted", includeDeleted: true })).toEqual({
        subscriptions: [deleted.subscription],
      });
      expect((yield* query.getSubscription({ subscriptionId })).subscription).toEqual(
        deleted.subscription,
      );
      expect(yield* listDueSubscriptionsInTx(observedAt, { limit: 10 })).toEqual([]);
      const unbound = yield* query.listRules({ subscriptionId, status: "unbound" });
      expect(unbound.rules.map((rule) => rule.ruleId)).toEqual([pausedRuleId, ruleId]);
      expect((yield* query.getRule({ ruleId: revokedRuleId })).rule).toEqual(revoked);
      for (const deliveryId of pending) {
        expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
          status: "denied_auth",
          reason: "Subscription deleted",
        });
      }
      expect(
        yield* Effect.flip(
          sink.commit(batch(["too-late"], 3, { subscriptionId, sourceKind }), version(2)),
        ),
      ).toMatchObject({ _tag: "subscription_inactive", status: "deleted" });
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

    const direct = success(
      yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: request("reduce-quota"),
        expectedVersion: version(1),
        payload: { subscriptionId, ruleId, maxWakesPerWindow: PositiveInt.make(1) },
      }),
    );
    expect(direct).toMatchObject({
      approvalRequired: false,
      rule: { maxWakesPerWindow: 1, version: 2 },
    });
    const proposedAction = { ...action, toolIds: [toolSearch] };
    const pending = success(
      yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: request("add-tool"),
        expectedVersion: version(2),
        payload: {
          subscriptionId,
          ruleId,
          action: proposedAction,
          maxWakesPerWindow: PositiveInt.make(4),
        },
      }),
    );
    expect(pending).toMatchObject({
      approvalRequired: true,
      rule: {
        version: 3,
        status: "active",
        action,
        maxWakesPerWindow: 1,
        pendingProposal: {
          expectedRuleVersion: 3,
          expectedGrantRevision: 1,
          proposedAction,
          proposedPolicy: { maxWakesPerWindow: 4 },
        },
      },
    });
    const confirmed = success(
      yield* dispatch<"automation.confirmProposal">(confirmationFor(pending.rule)),
    );
    expect(confirmed).toEqual({ ruleId, version: version(4) });
    expect((yield* query.getRule({ ruleId })).rule).toMatchObject({
      version: 4,
      status: "active",
      action: proposedAction,
      maxWakesPerWindow: 4,
      pendingProposal: null,
    });
    const payload = { subscriptionId, ruleId };
    const paused = success(
      yield* dispatch<"automation.rule.pause">({
        command: "automation.rule.pause",
        requestId: request("pause-rule"),
        expectedVersion: version(4),
        payload,
      }),
    );
    expect(paused.rule.status).toBe("paused");
    const resumed = success(
      yield* dispatch<"automation.rule.resume">({
        command: "automation.rule.resume",
        requestId: request("resume-rule"),
        expectedVersion: version(5),
        payload,
      }),
    );
    expect(resumed.rule.status).toBe("active");
    expect(resumed.rule.resumeAfterSequence).toBe(0);
    const deliveryId = yield* seedPendingDelivery(resumed.rule);
    const revoked = success(
      yield* dispatch<"automation.rule.revoke">({
        command: "automation.rule.revoke",
        requestId: request("revoke-rule"),
        expectedVersion: version(6),
        payload,
      }),
    );
    expect(revoked.rule).toMatchObject({
      status: "revoked",
      pendingProposal: null,
      grantId: null,
      grantRevision: null,
      version: 7,
    });
    expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
      status: "denied_auth",
      reason: "Automation rule revoked",
    });
    for (const command of [
      "automation.rule.update",
      "automation.rule.pause",
      "automation.rule.resume",
      "automation.rule.revoke",
    ] as const) {
      expect(
        (yield* dispatch({
          command,
          requestId: request(`terminal:${command}`),
          expectedVersion: version(7),
          payload,
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    }
    expect(yield* query.getRule({ ruleId })).toEqual({ rule: revoked.rule });
    expect((yield* query.getSubscription({ subscriptionId })).subscription).toEqual(subscription);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "excludes paused grant peers on create, update, confirmation, and both resume commands",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedGrant();
      const dispatch = yield* makeCommandDispatch(principal);
      success(yield* dispatch(createSub));
      const peer = yield* createActiveRule();
      const other = yield* createActiveRule({
        ...createRule.payload,
        ruleId: ObservationRuleId.make("other-rule"),
      });
      const peerTarget = { subscriptionId, ruleId: peer.ruleId };
      const otherTarget = { subscriptionId, ruleId: other.ruleId };
      const paused = success(
        yield* dispatch<"automation.rule.pause">({
          command: "automation.rule.pause",
          requestId: request("pause-peer"),
          expectedVersion: peer.version,
          payload: peerTarget,
        }),
      ).rule;

      const otherSubscriptionId = ObservationSubscriptionId.make("other-subscription");
      success(
        yield* dispatch({
          ...createSub,
          requestId: request("create-other-subscription"),
          payload: {
            ...createSub.payload,
            subscriptionId: otherSubscriptionId,
            targetKey: "other-target",
          },
        }),
      );
      const waiting = success(
        yield* dispatch<"automation.rule.create">({
          ...createRule,
          requestId: request("create-with-paused-peer"),
          payload: {
            ...createRule.payload,
            subscriptionId: otherSubscriptionId,
            ruleId: ObservationRuleId.make("waiting-rule"),
          },
        }),
      );
      expect(waiting).toMatchObject({
        approvalRequired: true,
        rule: { status: "awaiting_approval", grantId: null },
      });
      const updatedWaiting = success(
        yield* dispatch<"automation.rule.update">({
          command: "automation.rule.update",
          requestId: request("activate-with-paused-peer"),
          expectedVersion: waiting.rule.version,
          payload: { subscriptionId: otherSubscriptionId, ruleId: waiting.rule.ruleId, grantId },
        }),
      );
      expect(updatedWaiting).toMatchObject({
        approvalRequired: true,
        rule: { status: "awaiting_approval", grantId: null },
      });
      const confirm = confirmationFor(updatedWaiting.rule);
      const denied = { kind: "error", error: { _tag: "permission_denied" } };
      expect((yield* dispatch(confirm)).outcome).toEqual(denied);

      const edit = success(
        yield* dispatch<"automation.rule.update">({
          command: "automation.rule.update",
          requestId: request("edit-with-paused-peer"),
          expectedVersion: other.version,
          payload: { ...otherTarget, maxWakesPerWindow: PositiveInt.make(1) },
        }),
      );
      expect(edit).toMatchObject({
        approvalRequired: true,
        rule: { status: "active", maxWakesPerWindow: 2 },
      });
      const toggle = success(
        yield* dispatch<"automation.setPaused">({
          command: "automation.setPaused",
          requestId: request("pause-other"),
          expectedVersion: edit.rule.version,
          payload: { ...otherTarget, paused: true },
        }),
      );
      const resume = {
        command: "automation.setPaused",
        requestId: request("resume-other"),
        expectedVersion: toggle.version,
        payload: { ...otherTarget, paused: false },
      } as const;
      expect((yield* dispatch(resume)).outcome).toEqual(denied);
      expect(
        (yield* dispatch({
          command: "automation.rule.resume",
          requestId: request("resume-other-via-crud"),
          expectedVersion: toggle.version,
          payload: otherTarget,
        })).outcome,
      ).toEqual(denied);
      const query = yield* ObservationQuery.ObservationQuery;
      expect((yield* query.getRule({ ruleId: other.ruleId })).rule).toMatchObject({
        status: "paused",
        version: toggle.version,
        pendingProposal: { expectedRuleVersion: toggle.version },
      });
      success(
        yield* dispatch({
          command: "automation.rule.revoke",
          requestId: request("revoke-peer"),
          expectedVersion: paused.version,
          payload: peerTarget,
        }),
      );
      const resumed = success(
        yield* dispatch<"automation.setPaused">({
          ...resume,
          requestId: request("resume-after-peer-revoke"),
        }),
      );
      const result = (yield* query.getRule({ ruleId: other.ruleId })).rule;
      expect(result).toMatchObject({
        status: "active",
        version: resumed.version,
        pendingProposal: { expectedRuleVersion: resumed.version },
      });
      expect(result?.resumeAfterSequence).toBe(0);
      success(yield* dispatch({ ...confirm, requestId: request("confirm-after-peer-revoke") }));
    }).pipe(Effect.provide(services)),
);

it.effect.each(["subject", "params", "coalesceWindowMs"] as const)(
  "requires confirmation to change executable %s",
  (field) =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedGrant();
      const dispatch = yield* makeCommandDispatch(principal);
      success(yield* dispatch(createSub));
      const baseAction = { ...action, params: { config: { a: 1, b: 2 } } };
      const active = yield* createActiveRule({
        ...createRule.payload,
        action: baseAction,
        coalesceWindowMs: 100,
      });
      const direct = success(
        yield* dispatch<"automation.rule.update">({
          command: "automation.rule.update",
          requestId: request("reorder-params"),
          expectedVersion: active.version,
          payload: {
            subscriptionId,
            ruleId,
            action: { ...baseAction, params: { config: { b: 2, a: 1 } } },
          },
        }),
      );
      expect(direct.approvalRequired).toBe(false);
      const proposedAction =
        field === "subject"
          ? { ...baseAction, subject: "Inspect the revised scope" }
          : field === "params"
            ? { ...baseAction, params: { ...baseAction.params, prompt: "Check the status" } }
            : baseAction;
      const coalesceWindowMs = NonNegativeInt.make(field === "coalesceWindowMs" ? 50 : 100);
      const proposedPolicy = {
        coalesceWindowMs,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 2,
        quotaWindowMs: 3_600_000,
      };
      const pending = success(
        yield* dispatch<"automation.rule.update">({
          command: "automation.rule.update",
          requestId: request("change-executable-rule"),
          expectedVersion: direct.rule.version,
          payload: { subscriptionId, ruleId, action: proposedAction, coalesceWindowMs },
        }),
      );
      expect(pending).toMatchObject({
        approvalRequired: true,
        rule: {
          status: "active",
          action: baseAction,
          coalesceWindowMs: 100,
          pendingProposal: {
            proposedAction,
            proposedPolicy,
            proposalDigest: canonicalJsonDigest({ action: proposedAction, policy: proposedPolicy }),
          },
        },
      });
      const confirmed = success(
        yield* dispatch<"automation.confirmProposal">(confirmationFor(pending.rule)),
      );
      const query = yield* ObservationQuery.ObservationQuery;
      expect((yield* query.getRule({ ruleId })).rule).toMatchObject({
        ...proposedPolicy,
        action: proposedAction,
        version: confirmed.version,
        status: "active",
        pendingProposal: null,
      });
    }).pipe(Effect.provide(services)),
);

it.effect("reports caller version conflict separately from a stale proposal binding", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const dispatch = yield* makeCommandDispatch(principal);
    success(yield* dispatch(createSub));
    const active = yield* createActiveRule();
    const { rule } = success(
      yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: request("propose-for-cas"),
        expectedVersion: active.version,
        payload: { subscriptionId, ruleId, action: { ...action, subject: "A revised goal" } },
      }),
    );
    const confirm = confirmationFor(rule);
    expect((yield* dispatch({ ...confirm, expectedVersion: active.version })).outcome).toEqual({
      kind: "error",
      error: {
        _tag: "version_conflict",
        expectedVersion: active.version,
        actualVersion: rule.version,
      },
    });
    const invalidated = { kind: "error", error: { _tag: "target_invalidated" } };
    for (const [binding, patch] of [
      ["digest", { proposalDigest: "different-digest" }],
      ["request", { proposalRequestId: request("different-proposal") }],
      ["grant", { expectedGrantRevision: Revision.make(2) }],
    ] as const) {
      expect(
        (yield* dispatch({
          ...confirm,
          requestId: request(`confirm-different-${binding}`),
          payload: { ...confirm.payload, ...patch },
        })).outcome,
      ).toEqual(invalidated);
    }

    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_observation_rules
      SET pending_proposal_json = json_set(pending_proposal_json, '$.proposedPolicy.coalesceWindowMs', 100)
      WHERE rule_id = ${ruleId}
    `;
    expect(
      (yield* dispatch({ ...confirm, requestId: request("confirm-changed-policy") })).outcome,
    ).toEqual(invalidated);

    yield* sql`
      UPDATE exodus_observation_rules SET version = version + 1,
        pending_proposal_json = json_set(pending_proposal_json, '$.proposedPolicy.coalesceWindowMs', 0)
      WHERE rule_id = ${ruleId}
    `;
    const currentVersion = version(rule.version + 1);
    expect(
      (yield* dispatch({
        ...confirm,
        requestId: request("confirm-stale-proposal-version"),
        expectedVersion: currentVersion,
      })).outcome,
    ).toEqual(invalidated);
    const query = yield* ObservationQuery.ObservationQuery;
    expect((yield* query.getRule({ ruleId })).rule).toEqual({ ...rule, version: currentVersion });
  }).pipe(Effect.provide(services)),
);

it.effect("requires live subscription disclosure for private Automation grants", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant();
    const dispatch = yield* makeCommandDispatch(principal);
    success(
      yield* dispatch<"observation.subscription.create">({
        ...createSub,
        payload: { ...createSub.payload, ownerKind: "user_private", ownerId: "user" },
      }),
    );
    const waiting = success(yield* dispatch<"automation.rule.create">(createRule));
    expect(waiting).toMatchObject({
      approvalRequired: true,
      rule: {
        status: "awaiting_approval",
        grantId: null,
        pendingProposal: { expectedGrantRevision: 1 },
      },
    });
    const disclosureId = SourceDisclosureId.make("subscription-disclosure");
    const disclosure = success(
      yield* dispatch<"disclosure.grant">({
        command: "disclosure.grant",
        requestId: request("grant-subscription-disclosure"),
        payload: { disclosureId, targetBotId: botId, subscriptionId },
      }),
    );
    const ready = yield* createActiveRule({
      ...createRule.payload,
      ruleId: ObservationRuleId.make("disclosed-rule"),
    });
    success(
      yield* dispatch<"disclosure.revoke">({
        command: "disclosure.revoke",
        requestId: request("revoke-subscription-disclosure"),
        expectedVersion: disclosure.revision,
        payload: { disclosureId },
      }),
    );
    const result = success(
      yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: request("update-without-disclosure"),
        expectedVersion: version(1),
        payload: {
          subscriptionId,
          ruleId: ready.ruleId,
          action: { ...action, audience: { kind: "user_private" } },
        },
      }),
    );
    expect(result).toMatchObject({
      approvalRequired: true,
      rule: { action, pendingProposal: { proposedAction: { audience: { kind: "user_private" } } } },
    });
    const payload = { subscriptionId, ruleId: ready.ruleId };
    const paused = success(
      yield* dispatch<"automation.rule.pause">({
        command: "automation.rule.pause",
        requestId: request("pause-after-disclosure-revoke"),
        expectedVersion: result.rule.version,
        payload,
      }),
    );
    expect(
      (yield* dispatch({
        command: "automation.setPaused",
        requestId: request("resume-without-disclosure"),
        expectedVersion: paused.rule.version,
        payload: { ...payload, paused: false },
      })).outcome,
    ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
    const query = yield* ObservationQuery.ObservationQuery;
    expect((yield* query.getRule({ ruleId: ready.ruleId })).rule).toEqual(paused.rule);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "inspects unknown sources while rejecting activation and execution with typed unsupported detail",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const unknown = ObservationSourceKind.make("connector.legacy-rss");
      yield* seedSubscription(subscriptionId, unknown);
      const sink = yield* ObservationFactSink;
      yield* sink
        .commit(batch(["archived"], 1, { subscriptionId, sourceKind: unknown }), null)
        .pipe(Effect.provide(ledgerSourceRegistry(unknown)));
      const query = yield* ObservationQuery.ObservationQuery;
      const truth = yield* ObservationTruthQuery;
      const feed = yield* ObservationChangeFeed;
      const counts = yield* readCounts;
      expect(yield* query.getSubscription({ subscriptionId })).toMatchObject({
        supported: false,
        subscription: { sourceKind: unknown },
        cursor: { version: 1 },
      });
      expect((yield* query.listSubscriptions({ sourceKind: unknown })).subscriptions).toHaveLength(
        1,
      );
      expect((yield* query.snapshot({ subscriptionId })).subscriptions).toHaveLength(1);
      expect((yield* query.queryHistory({ subscriptionId, kind: "events" })).items).toHaveLength(1);
      expect((yield* truth.readTruthSnapshot({ subscriptionId })).recentFacts).toHaveLength(1);
      expect(
        (yield* feed.readAfter(
          {
            consumer: "automation",
            consumerId: "crud-reader",
            subscriptionId,
          },
          null,
          PositiveInt.make(8),
        )).facts,
      ).toHaveLength(1);
      expect(yield* readCounts).toEqual(counts);

      const dispatch = yield* makeCommandDispatch(principal);
      const unsupported = {
        kind: "error",
        error: {
          _tag: "configuration_unavailable",
          detail: { _tag: "unsupported", sourceKind: unknown },
        },
      };
      const attempts = [
        { ...createSub, payload: { ...createSub.payload, sourceKind: unknown } },
        {
          command: "observation.subscription.resume",
          requestId: request("resume-unknown"),
          expectedVersion: version(1),
          payload: { subscriptionId },
        },
        createRule,
      ] as const;
      for (const envelope of attempts)
        expect((yield* dispatch(envelope)).outcome).toEqual(unsupported);

      yield* seedGrant(unknown);
      success(
        yield* dispatch<"disclosure.grant">({
          command: "disclosure.grant",
          requestId: request("disclose-legacy-subscription"),
          payload: { targetBotId: botId, subscriptionId },
        }),
      );
      const oldRule = yield* createRuleInTx({
        ...createRule.payload,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: true,
        quotaWindowMs: PositiveInt.make(1_000),
        status: "active",
        createdAt: observedAt,
        updatedAt: observedAt,
      });
      const deliveryId = yield* seedPendingDelivery(oldRule);
      const execution = makeObservationExecution({
        work: { startWorker: () => Effect.die("Unknown source attempted Worker execution") },
      });
      yield* execution.dispatch(deliveryId);
      expect(yield* readObservationDeliveryInTx(deliveryId)).toMatchObject({
        status: "unsupported_source",
        reason: "unsupported: source kind 'connector.legacy-rss' is not supported",
      });
      const payload = { subscriptionId, ruleId };
      const { rule: paused } = success(
        yield* dispatch<"automation.rule.pause">({
          command: "automation.rule.pause",
          requestId: request("pause-legacy-source"),
          expectedVersion: oldRule.version,
          payload,
        }),
      );
      expect(
        (yield* dispatch({
          command: "automation.setPaused",
          requestId: request("resume-legacy-source"),
          expectedVersion: paused.version,
          payload: { ...payload, paused: false },
        })).outcome,
      ).toEqual(unsupported);
      expect((yield* query.getRule({ ruleId })).rule).toEqual(paused);
    }).pipe(Effect.provide(services)),
);

it.effect("reuses a catalog subscription across requests without merging different filters", () => {
  const definition = defineRegistrySource({
    kind: ObservationSourceKind.make("external.releases"),
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(3),
    configSchema: Schema.Struct({ url: Schema.String, channel: Schema.String }),
    supportedCoverageModes: ["latest_snapshot"],
  });
  return Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(principal);
    const url = "https://example.org/releases.json";
    const beta = encodeRegistryConfig({ channel: "beta", url }, definition.configVersion);
    const create = (
      id: string,
      fields: Partial<CommandPayloadFor<"observation.subscription.create">> = {},
    ) =>
      dispatch<"observation.subscription.create">({
        command: "observation.subscription.create",
        requestId: request(id),
        payload: {
          sourceKind: definition.kind,
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          ...beta,
          ...fields,
        },
      });
    const schedule = { type: "interval", everyMs: 60_000 } as const;
    const prior = success(yield* create("scheduled-first", { schedule })).subscription;
    const [first, second] = yield* Effect.all([create("first"), create("second")], {
      concurrency: 2,
    });
    const saved = success(first).subscription;
    expect(saved.subscriptionId).not.toBe(prior.subscriptionId);
    expect(success(second).subscription).toEqual(saved);
    expect((yield* create("orphan-deadline", { nextDueAt: observedAt })).outcome).toMatchObject({
      kind: "error",
      error: { _tag: "target_invalidated" },
    });
    const scheduled = success(yield* create("scheduled", { schedule })).subscription;
    expect(scheduled.subscriptionId).not.toBe(saved.subscriptionId);
    expect(scheduled.subscriptionId).not.toBe(prior.subscriptionId);
    const stable = success(
      yield* create(
        "stable",
        encodeRegistryConfig({ url, channel: "stable" }, definition.configVersion),
      ),
    ).subscription;
    expect(stable.subscriptionId).not.toBe(saved.subscriptionId);
    const paused = success(
      yield* dispatch<"observation.subscription.pause">({
        command: "observation.subscription.pause",
        requestId: request("pause-beta"),
        expectedVersion: saved.version,
        payload: { subscriptionId: saved.subscriptionId },
      }),
    ).subscription;
    expect(success(yield* create("again")).subscription).toEqual(paused);
    const resume = yield* dispatch({
      command: "observation.subscription.resume",
      requestId: request("resume-without-schedule"),
      expectedVersion: paused.version,
      payload: { subscriptionId: paused.subscriptionId, nextDueAt: observedAt },
    });
    expect(resume.outcome).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
    expect((yield* create("explicit", { subscriptionId })).outcome).toMatchObject({
      kind: "error",
      error: { _tag: "target_invalidated" },
    });
    const edit = yield* dispatch({
      command: "observation.subscription.update",
      requestId: request("merge"),
      expectedVersion: stable.version,
      payload: { subscriptionId: stable.subscriptionId, ...beta },
    });
    expect(edit.outcome).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(yield* readSubscriptionInTx(stable.subscriptionId)).toEqual(stable);
  }).pipe(Effect.provide(services.pipe(Layer.provide(layerFromDefinitions([definition])))));
});

const registeredKind = ObservationSourceKind.make("connector.registered-feed");
const registry = layerFromDefinitions([
  defineEnvironmentSource({
    kind: registeredKind,
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(1),
    configSchema: Schema.String,
    supportedCoverageModes: ["latest_snapshot"],
    normalizeTarget: (config) => config,
    normalizeFilter: () => "all",
  }),
]);

it.effect(
  "recognizes configured namespaced sources for creation, inspection, and rule resume",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedGrant(registeredKind);
      const dispatch = yield* makeCommandDispatch(principal);
      const { subscription } = success(
        yield* dispatch<"observation.subscription.create">({
          ...createSub,
          payload: { ...createSub.payload, sourceKind: registeredKind },
        }),
      );
      const query = yield* ObservationQuery.ObservationQuery;
      expect(yield* query.getSubscription({ subscriptionId })).toEqual({
        subscription,
        cursor: null,
        supported: true,
      });
      const active = yield* createActiveRule();
      const payload = { subscriptionId, ruleId };
      const { rule: paused } = success(
        yield* dispatch<"automation.rule.pause">({
          command: "automation.rule.pause",
          requestId: request("pause-registered-source"),
          expectedVersion: active.version,
          payload,
        }),
      );
      const { subscription: pausedSubscription } = success(
        yield* dispatch<"observation.subscription.pause">({
          command: "observation.subscription.pause",
          requestId: request("pause-registered-subscription"),
          expectedVersion: subscription.version,
          payload: { subscriptionId },
        }),
      );
      const resume = {
        command: "automation.setPaused",
        requestId: request("resume-with-paused-subscription"),
        expectedVersion: paused.version,
        payload: { ...payload, paused: false },
      } as const;
      expect((yield* dispatch(resume)).outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
      success(
        yield* dispatch({
          command: "observation.subscription.resume",
          requestId: request("resume-registered-subscription"),
          expectedVersion: pausedSubscription.version,
          payload: { subscriptionId },
        }),
      );
      const resumed = success(
        yield* dispatch<"automation.setPaused">({
          ...resume,
          requestId: request("resume-registered-source"),
        }),
      );
      expect((yield* query.getRule({ ruleId })).rule).toMatchObject({
        status: "active",
        version: resumed.version,
      });
    }).pipe(Effect.provide(services.pipe(Layer.provide(registry)))),
);

const t1 = "2026-11-28T00:00:00.000Z";
const otherRoomCaller = caller({
  bindingId: BindingId.make("binding:room:other"),
  conversationId: roomCaller.conversationId,
  botId: otherBotId,
  kind: "room_member",
  projectId: projectA,
  threadId: ThreadId.make("thread:room:other"),
});

const seedProjectAndRoom = Effect.fn("ReportDeliveryFixture.seedRoom")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, 'Granted Project', '/workspace', '[]', ${t1}, ${t1})
  `;
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  yield* sql`
    INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at)
    VALUES (${roomId}, ${roomCaller.conversationId}, 'Ops Room', ${botId}, ${projectA}, 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at)
    VALUES (${roomId}, ${botId}, 'active', 1, ${t1}, NULL, ${t1}), (${roomId}, ${otherBotId}, 'active', 1, ${t1}, NULL, ${t1})
  `;
  yield* insertBinding({
    bindingId: otherRoomCaller.bindingId,
    conversationId: roomCaller.conversationId,
    botId: otherBotId,
    kind: "room_member",
    projectId: projectA,
    threadId: otherRoomCaller.threadId,
  });
});

function buildGrantCeiling(input: {
  readonly responsibleBotId?: BotId;
  readonly ownerKind?: "project" | "user_private";
  readonly executorKind?: "bot_worker" | "deterministic_workflow";
  readonly workflowName?: string;
  readonly allowedReportConversationIds?: ReadonlyArray<ConversationId>;
}) {
  const targetBotId = input.responsibleBotId ?? botId;
  const audience = { kind: "bot_private" as const, botId: targetBotId };
  const allowedAction =
    input.executorKind === "deterministic_workflow"
      ? {
          schemaVersion: 1 as const,
          executorKind: "deterministic_workflow" as const,
          workflowName: input.workflowName ?? "repo-watch",
          workflowVersion: PositiveInt.make(1),
          audience,
        }
      : { schemaVersion: 1 as const, executorKind: "bot_worker" as const, toolIds: [], audience };
  return {
    schemaVersion: 1 as const,
    sourceSelectors: [
      input.ownerKind === "user_private"
        ? ({ ownerKind: "user_private" } as const)
        : ({ ownerKind: "project", projectId: projectA } as const),
    ],
    triggers: ["webhook" as const],
    allowedActions: [allowedAction],
    allowedToolIds: [],
    allowedAudiences: [audience],
    ...(input.allowedReportConversationIds === undefined
      ? {}
      : { allowedReportConversationIds: input.allowedReportConversationIds }),
    runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
    minIntervalMs: 0,
    quotaWindowMs: 60_000,
    maxRunsPerWindow: 5,
    maxCostUnitsPerWindow: null,
    maxConcurrency: 1,
    maxDepth: 1,
    maxFanOut: 5,
    allowWebhook: true,
    allowOfflineCatchup: false,
  };
}

const putReportGrant = Effect.fn("ReportDeliveryFixture.putGrant")(function* (input: {
  readonly grantId: AutomationGrantId;
  readonly responsibleBotId?: BotId;
  readonly allowedReportConversationIds?: ReadonlyArray<ConversationId>;
  readonly ownerKind?: "project" | "user_private";
  readonly executorKind?: "bot_worker" | "deterministic_workflow";
  readonly workflowName?: string;
  readonly expectedVersion?: Revision | null;
}) {
  const targetBotId = input.responsibleBotId ?? botId;
  const grants = yield* AutomationGrants;
  const receipt = yield* grants.dispatchCommand({
    command: "automation.putGrant",
    requestId: RequestId.make(`grant:${input.grantId}:${input.expectedVersion ?? 0}`),
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      grantId: input.grantId,
      botId: targetBotId,
      projectId: projectA,
      ceiling: buildGrantCeiling(input),
    },
  });
  expect(receipt.outcome.kind).toBe("success");
});

it.effect(
  "rejects invalid report targets and fails closed when allowedReportConversationIds omits target",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:project:gov1", { botId, projectId: projectA });
      const forkId = ConversationId.make("conversation:fork:invalid");
      const archivedBotId = BotId.make("bot:archived");
      const archivedMainId = ConversationId.make("conversation:archived:main");
      yield* insertBot(archivedBotId, "archived");
      yield* insertConversation(forkId, "fork", botId, null);
      yield* insertConversation(archivedMainId, "main", archivedBotId, null);

      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const subId = ObservationSubscriptionId.make("gov-sub-1");
      expect(
        (yield* dispatch<"observation.subscription.create">({
          command: "observation.subscription.create",
          requestId: RequestId.make("gov:sub:1"),
          payload: {
            subscriptionId: subId,
            sourceKind: "webhook",
            targetKey: "repo",
            credentialScopeKey: projectA,
            filterDigest: "all",
            ownerKind: "project",
            ownerId: projectA,
            projectId: projectA,
          },
        })).outcome.kind,
      ).toBe("success");

      const grantId = AutomationGrantId.make("gov-grant-1");
      yield* putReportGrant({ grantId });
      const baseAction = {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Watch builds",
        params: {},
        toolIds: [],
        audience: { kind: "bot_private" as const, botId },
      };
      for (const badTarget of [
        ConversationId.make("conversation:missing"),
        forkId,
        archivedMainId,
      ]) {
        const res = yield* dispatch<"automation.rule.create">({
          command: "automation.rule.create",
          requestId: RequestId.make(`gov:bad:${badTarget}`),
          payload: {
            ruleId: ObservationRuleId.make(`bad-${badTarget}`),
            subscriptionId: subId,
            grantId,
            executorKind: "bot_worker",
            responsibleBotId: botId,
            targetProjectId: projectA,
            workflowName: null,
            action: baseAction,
            reportTargetConversationId: badTarget,
            maxWakesPerWindow: PositiveInt.make(5),
          },
        });
        expect(res.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      }

      const ungrantedCreate = yield* dispatch<"automation.rule.create">({
        command: "automation.rule.create",
        requestId: RequestId.make("gov:ungranted"),
        payload: {
          ruleId: ObservationRuleId.make("gov-ungranted"),
          subscriptionId: subId,
          grantId,
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: projectA,
          workflowName: null,
          action: baseAction,
          reportTargetConversationId: mainCaller.conversationId,
          maxWakesPerWindow: PositiveInt.make(5),
        },
      });
      expect(ungrantedCreate.outcome.kind).toBe("success");
      if (ungrantedCreate.outcome.kind === "success")
        expect(ungrantedCreate.outcome.value.approvalRequired).toBe(true);

      const evaluated = evaluateAutomationGrant({
        subscription: {
          subscriptionId: subId,
          sourceKind: "webhook",
          targetKey: "repo",
          credentialScopeKey: projectA,
          filterDigest: "all",
          ownerKind: "project",
          ownerId: projectA,
          projectId: projectA,
          exclusiveBotId: null,
          schedule: null,
          nextDueAt: null,
          status: "active",
          version: EntityVersion.make(1),
          createdAt: t1,
          updatedAt: t1,
        },
        rule: {
          responsibleBotId: botId,
          targetProjectId: projectA,
          action: { ...baseAction, reportTargetConversationId: mainCaller.conversationId },
          executorKind: "bot_worker",
          workflowName: null,
          reportTargetConversationId: mainCaller.conversationId,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: PositiveInt.make(5),
          quotaWindowMs: PositiveInt.make(60_000),
        },
        grant: {
          grantId,
          botId,
          projectId: projectA,
          ceiling: buildGrantCeiling({}),
          revision: Revision.make(1),
          revokedAt: null,
          commandRequestId: RequestId.make("eval"),
          createdAt: t1,
          updatedAt: t1,
        },
        liveSourceRead: true,
        projectGranted: true,
        effectiveToolIds: [],
        intervalMs: 60_000,
      });
      expect(evaluated.reportTarget).toBe(false);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "treats setting or switching reportTargetConversationId as widening requiring confirmation",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:project:gov2", { botId, projectId: projectA });
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const subId = ObservationSubscriptionId.make("gov-sub-2");
      expect(
        (yield* dispatch<"observation.subscription.create">({
          command: "observation.subscription.create",
          requestId: RequestId.make("gov:sub:2"),
          payload: {
            subscriptionId: subId,
            sourceKind: "webhook",
            targetKey: "repo-2",
            credentialScopeKey: projectA,
            filterDigest: "all",
            ownerKind: "project",
            ownerId: projectA,
            projectId: projectA,
          },
        })).outcome.kind,
      ).toBe("success");

      const grantId = AutomationGrantId.make("gov-grant-2");
      yield* putReportGrant({
        grantId,
        allowedReportConversationIds: [mainCaller.conversationId, roomCaller.conversationId],
      });
      const ruleId = ObservationRuleId.make("gov-rule-widen");
      const created = yield* dispatch<"automation.rule.create">({
        command: "automation.rule.create",
        requestId: RequestId.make("gov:create:2"),
        payload: {
          ruleId,
          subscriptionId: subId,
          grantId,
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: projectA,
          workflowName: null,
          action: {
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "Watch builds",
            params: {},
            toolIds: [],
            audience: { kind: "bot_private", botId },
          },
          maxWakesPerWindow: PositiveInt.make(5),
        },
      });
      expect(created.outcome.kind).toBe("success");
      if (created.outcome.kind !== "success") return;
      expect(created.outcome.value.approvalRequired).toBe(false);

      const widenedMain = yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: RequestId.make("gov:widen-main"),
        expectedVersion: created.outcome.value.rule.version,
        payload: {
          subscriptionId: subId,
          ruleId,
          reportTargetConversationId: mainCaller.conversationId,
        },
      });
      expect(widenedMain.outcome.kind).toBe("success");
      if (widenedMain.outcome.kind !== "success") return;
      expect(widenedMain.outcome.value.approvalRequired).toBe(true);
      const propMain = widenedMain.outcome.value.rule.pendingProposal!;
      expect(propMain.proposalDigest).toBe(
        canonicalJsonDigest({ action: propMain.proposedAction, policy: propMain.proposedPolicy }),
      );
      expect((yield* readObservationRuleInTx(ruleId))?.reportTargetConversationId).toBeUndefined();

      expect(
        (yield* dispatch<"automation.confirmProposal">({
          command: "automation.confirmProposal",
          requestId: RequestId.make("gov:confirm-main"),
          expectedVersion: widenedMain.outcome.value.rule.version,
          payload: {
            subscriptionId: subId,
            ruleId,
            grantId,
            expectedGrantRevision: Revision.make(1),
            proposalDigest: propMain.proposalDigest,
            proposalRequestId: propMain.requestId,
          },
        })).outcome.kind,
      ).toBe("success");
      const afterMain = yield* readObservationRuleInTx(ruleId);
      expect(afterMain?.reportTargetConversationId).toBe(mainCaller.conversationId);

      const switchRoom = yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: RequestId.make("gov:switch-room"),
        expectedVersion: afterMain!.version,
        payload: {
          subscriptionId: subId,
          ruleId,
          reportTargetConversationId: roomCaller.conversationId,
        },
      });
      expect(switchRoom.outcome.kind).toBe("success");
      if (switchRoom.outcome.kind !== "success") return;
      expect(switchRoom.outcome.value.approvalRequired).toBe(true);
      const propRoom = switchRoom.outcome.value.rule.pendingProposal!;
      expect(propRoom.proposalDigest).not.toBe(propMain.proposalDigest);

      expect(
        (yield* dispatch<"automation.confirmProposal">({
          command: "automation.confirmProposal",
          requestId: RequestId.make("gov:confirm-room"),
          expectedVersion: switchRoom.outcome.value.rule.version,
          payload: {
            subscriptionId: subId,
            ruleId,
            grantId,
            expectedGrantRevision: Revision.make(1),
            proposalDigest: propRoom.proposalDigest,
            proposalRequestId: propRoom.requestId,
          },
        })).outcome.kind,
      ).toBe("success");
      const afterRoom = yield* readObservationRuleInTx(ruleId);
      expect(afterRoom?.reportTargetConversationId).toBe(roomCaller.conversationId);

      const cleared = yield* dispatch<"automation.rule.update">({
        command: "automation.rule.update",
        requestId: RequestId.make("gov:clear"),
        expectedVersion: afterRoom!.version,
        payload: { subscriptionId: subId, ruleId, reportTargetConversationId: null },
      });
      expect(cleared.outcome.kind).toBe("success");
      if (cleared.outcome.kind !== "success") return;
      expect(cleared.outcome.value.approvalRequired).toBe(false);
      expect((yield* readObservationRuleInTx(ruleId))?.reportTargetConversationId).toBeUndefined();
    }).pipe(Effect.provide(services)),
);

it.effect("shares one private external mail subscription and does not transfer its identity", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const dispatch = yield* makeCommandDispatch(principal);
    const accountId = "gmail-command-fixture";
    const credentialScopeKey = externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, accountId);
    yield* sql`
      INSERT INTO exodus_external_accounts (
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, published_generation, gmail_identity_hash, authorize_url, token_url, created_at, updated_at
      ) VALUES (
        ${accountId}, ${GMAIL_CONNECTOR_KIND}, 'synthetic', ${JSON.stringify([GMAIL_READONLY_SCOPE])},
        ${credentialScopeKey}, 'active', 4, 3, ${"a".repeat(96)}, 'https://unused.invalid/authorize',
        'https://unused.invalid/token', ${observedAt}, ${observedAt}
      )
    `;
    const base = {
      command: "observation.subscription.create",
      requestId: request("gmail-create"),
      payload: {
        expectedGmailGrantRevision: 3,
        sourceKind: mailSourceDefinition.kind,
        targetKey: "gmail:" + accountId,
        filterDigest: normalizeMailFilter({ accountId, label: "INBOX" }),
        credentialScopeKey,
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
      },
    } as const satisfies CommandEnvelope<"observation.subscription.create">;
    const stale = { ...base.payload, expectedGmailGrantRevision: 1 };
    const delayed = yield* dispatch({
      ...base,
      requestId: request("gmail-late-create"),
      payload: stale,
    });
    expect(delayed.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(
      yield* sql`SELECT 1 FROM exodus_observation_subscriptions
      WHERE credential_scope_key = ${credentialScopeKey}`,
    ).toEqual([]);
    const { subscription } = success(yield* dispatch<"observation.subscription.create">(base));
    expect(subscription).not.toHaveProperty("expectedGmailGrantRevision");
    const lateJoin = yield* dispatch({
      ...base,
      requestId: request("gmail-late-join"),
      payload: stale,
    });
    expect(lateJoin.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    const joined = success(
      yield* dispatch<"observation.subscription.create">({
        ...base,
        requestId: request("gmail-join"),
      }),
    );
    expect(joined.subscription.subscriptionId).toBe(subscription.subscriptionId);
    const retarget = yield* dispatch({
      command: "observation.subscription.update",
      requestId: request("gmail-retarget"),
      expectedVersion: subscription.version,
      payload: {
        subscriptionId: subscription.subscriptionId,
        filterDigest: normalizeMailFilter({ accountId, label: "OTHER" }),
      },
    });
    expect(retarget.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    const wrong = yield* dispatch({
      ...base,
      requestId: request("gmail-wrong-owner"),
      payload: { ...base.payload, ownerKind: "bot_private", ownerId: botId },
    });
    expect(wrong.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(
      yield* sql`
      SELECT subscription_id FROM exodus_observation_subscriptions
      WHERE source_kind = ${mailSourceDefinition.kind}
    `,
    ).toEqual([{ subscription_id: subscription.subscriptionId }]);
  }).pipe(
    Effect.provide(services.pipe(Layer.provide(layerFromDefinitions([mailSourceDefinition])))),
  ),
);

it.effect(
  "rechecks the project binding on Forge changes while keeping rejected and paused records manageable",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      const sql = yield* SqlClient.SqlClient;
      const config = { host: "github.com", repository: "org/app" };
      const record = {
        ...pullRequestSubscriptionRecord(config),
        credentialScopeKey: "project-bound",
      };
      const requestConfig = {
        kind: "prepare",
        sourceKind: "pull_request",
        projectId: projectA,
        config,
      } as const;
      let valid = true;
      let reads = 0;
      const source = ForgeSource.of({
        prepare: () => Effect.succeed(record),
        stored: () => record.config,
        verify: (sub) =>
          Effect.gen(function* () {
            expect((yield* Effect.serviceOption(sql.transactionService))._tag).toBe("None");
            reads++;
            return valid && sub.credentialScopeKey === record.credentialScopeKey
              ? forgeBinding(record)
              : undefined;
          }),
      });
      expect(yield* queryForgeSource(source, undefined, requestConfig)).toEqual({
        status: "restricted",
      });
      const prepared = yield* queryForgeSource(source, principal, requestConfig);
      if (prepared.status !== "ready") return yield* Effect.die("Expected a project binding");
      const { targetKey, credentialScopeKey, filterDigest } = prepared;
      const create = {
        command: "observation.subscription.create",
        requestId: request("forge-create"),
        payload: {
          sourceKind: pullRequestSourceDefinition.kind,
          targetKey,
          credentialScopeKey,
          filterDigest,
          projectId: projectA,
          ownerKind: "project",
          ownerId: projectA,
        },
      } as const;
      const dispatch = yield* makeCommandDispatch(principal);
      yield* Effect.gen(function* () {
        const receipt = yield* dispatch<"observation.subscription.create">(create);
        const { subscriptionId, version } = success(receipt).subscription;
        expect(
          yield* queryForgeSource(source, principal, { kind: "stored", subscriptionId, version }),
        ).toMatchObject(prepared);
        valid = false;
        expect(yield* dispatch(create)).toEqual(receipt);
        expect(reads).toBe(1);
        const refused = yield* dispatch({
          command: "observation.subscription.update",
          requestId: request("forge-edit"),
          expectedVersion: version,
          payload: { subscriptionId, filterDigest },
        });
        expect(refused.outcome).toMatchObject({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
        const paused = success(
          yield* dispatch<"observation.subscription.pause">({
            command: "observation.subscription.pause",
            requestId: request("forge-pause"),
            expectedVersion: version,
            payload: { subscriptionId },
          }),
        ).subscription;
        expect(
          (yield* dispatch({
            command: "observation.subscription.resume",
            requestId: request("forge-resume"),
            expectedVersion: paused.version,
            payload: { subscriptionId },
          })).outcome,
        ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
        expect(yield* readSubscriptionInTx(subscriptionId)).toEqual(paused);
        expect(reads).toBe(3);
        valid = true;
        const short = pullRequestSourceDefinition.normalizeTarget(config);
        yield* sql`UPDATE exodus_observation_subscriptions
          SET source_kind='pull_request',target_key=${short} WHERE subscription_id=${subscriptionId}`;
        const old = yield* readSubscriptionInTx(subscriptionId);
        for (const [suffix, sourceKind, candidateTarget] of [
          ["canonical", create.payload.sourceKind, targetKey],
          [
            "alias",
            "pull_request",
            JSON.stringify({ repository: config.repository, host: config.host }),
          ],
          ["short", create.payload.sourceKind, short],
        ] as const) {
          const reused = success(
            yield* dispatch<"observation.subscription.create">({
              ...create,
              requestId: request("forge-reuse-" + suffix),
              payload: { ...create.payload, sourceKind, targetKey: candidateTarget },
            }),
          );
          expect(reused.subscription).toEqual(old);
          expect(reused.canonicalForgeTargetKey).toBe(targetKey);
        }
        expect(yield* readSubscriptionInTx(subscriptionId)).toEqual(old);
        const changed = yield* dispatch<"observation.subscription.create">({
          ...create,
          requestId: request("forge-rebind"),
        }).pipe(
          Effect.provideService(ForgeSource, {
            ...source,
            verify: () =>
              sql`
          UPDATE exodus_projects SET workspace_root='/changed' WHERE project_id=${projectA}
        `.pipe(Effect.orDie, Effect.as(forgeBinding(record))),
          }),
        );
        expect(changed.outcome).toMatchObject({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
      }).pipe(Effect.provideService(ForgeSource, source));
    }).pipe(
      Effect.provide(
        services.pipe(Layer.provide(layerFromDefinitions([pullRequestSourceDefinition]))),
      ),
    ),
);

it.effect(
  "reuses paused Issue bindings across host and label spellings without rewriting them",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      const sql = yield* SqlClient.SqlClient;
      const config = {
        tracker: IssueTrackerKind.make("github"),
        scope: "acme/exodus",
        host: "github.com",
      };
      const initial = issueSubscriptionRecord({ ...config, label: "Original" });
      const source = ForgeSource.of({
        prepare: () => Effect.undefined,
        stored: issueCollectionConfig,
        verify: (sub) => {
          const stored = issueCollectionConfig(sub);
          return Effect.succeed(
            stored && forgeBinding(issueSubscriptionRecord({ ...stored, host: config.host })),
          );
        },
      });
      const dispatch = yield* makeCommandDispatch(principal);
      const create = (suffix: string, targetKey: string) =>
        dispatch<"observation.subscription.create">({
          command: "observation.subscription.create",
          requestId: request("issue-create-" + suffix),
          payload: {
            sourceKind: issueSourceDefinition.kind,
            targetKey,
            credentialScopeKey: "project-bound",
            filterDigest: initial.filterDigest,
            projectId: projectA,
            ownerKind: "project",
            ownerId: projectA,
          },
        }).pipe(Effect.provideService(ForgeSource, source));
      const created = success(yield* create("first", initial.targetKey)).subscription;
      expect(source.stored(created)).toEqual(initial.config);
      const { subscriptionId } = created;
      const paused = success(
        yield* dispatch<"observation.subscription.pause">({
          command: "observation.subscription.pause",
          requestId: request("pause-issues"),
          expectedVersion: created.version,
          payload: { subscriptionId },
        }),
      ).subscription;
      const short = "issue:github:default:acme/exodus";
      expect(success(yield* create("short", short)).subscription).toEqual(paused);
      const renamed = issueSubscriptionRecord({ ...config, label: "Different" });
      expect(success(yield* create("renamed", renamed.targetKey)).subscription).toEqual(paused);
      yield* sql`UPDATE exodus_observation_subscriptions SET source_kind='issue', target_key=${short}
      WHERE subscription_id=${subscriptionId}`;
      const legacy = yield* readSubscriptionInTx(subscriptionId);
      expect(success(yield* create("explicit", renamed.targetKey))).toMatchObject({
        subscription: legacy,
        canonicalForgeTargetKey: renamed.targetKey,
      });
      expect(yield* readSubscriptionInTx(subscriptionId)).toEqual(legacy);
      yield* sql`UPDATE exodus_observation_subscriptions SET target_key='issue:github:other.example:acme/exodus'
      WHERE subscription_id=${subscriptionId}`;
      expect(
        success(yield* create("different-host", renamed.targetKey)).subscription.subscriptionId,
      ).not.toEqual(subscriptionId);
    }).pipe(
      Effect.provide(services.pipe(Layer.provide(layerFromDefinitions([issueSourceDefinition])))),
    ),
);

it.effect("keeps a news address fixed and retires subscription disclosures on filter changes", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedGrant(newsSourceDefinition.kind);
    const dispatch = yield* makeCommandDispatch(principal);
    const sql = yield* SqlClient.SqlClient;
    const feedUrl = "https://example.org/local";
    const { subscriptionId, version } = success(
      yield* dispatch<"observation.subscription.create">({
        command: "observation.subscription.create",
        requestId: request("create-personal-feed"),
        payload: {
          sourceKind: newsSourceDefinition.kind,
          targetKey: feedUrl,
          credentialScopeKey: "user:news",
          filterDigest: normalizeNewsFilterDigest({ feedUrl, titleIncludes: "local" }),
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
        },
      }),
    ).subscription;
    const disclosureId = SourceDisclosureId.make("personal-feed");
    success(
      yield* dispatch<"disclosure.grant">({
        command: "disclosure.grant",
        requestId: request("grant-personal-feed"),
        payload: { disclosureId, targetBotId: botId, subscriptionId },
      }),
    );
    const rule = yield* createActiveRule({ ...createRule.payload, subscriptionId });
    const sink = yield* ObservationFactSink;
    const article = batch(["original"], 1, {
      subscriptionId,
      sourceKind: newsSourceDefinition.kind,
    });
    const original = yield* sink.commit(
      {
        ...article,
        nextCursor: { ...article.nextCursor, coverageMode: "latest_snapshot" },
        coverageInterval: { ...article.coverageInterval, coverageMode: "latest_snapshot" },
      },
      null,
    );
    const source = original.recordedFacts[0]!.sourceRef;
    const pinned = success(
      yield* dispatch<"disclosure.grant">({
        command: "disclosure.grant",
        requestId: request("grant-original-article"),
        payload: { targetBotId: botId, sourceId: source.sourceId, sourceRevision: source.revision },
      }),
    );
    const grant = sql`
      SELECT revision, revoked_at IS NOT NULL AS revoked, command_request_id AS requestId
      FROM exodus_source_disclosure_grants WHERE disclosure_id = ${disclosureId}
    `;
    const replace = yield* dispatch({
      command: "observation.subscription.update",
      requestId: request("replace-feed-url"),
      expectedVersion: version,
      payload: { subscriptionId, targetKey: "https://other.example.org/feed" },
    });
    expect(replace.outcome).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(yield* grant).toEqual([{ revision: 1, revoked: 0, requestId: "grant-personal-feed" }]);
    const broaden = dispatch<"observation.subscription.update">({
      command: "observation.subscription.update",
      requestId: request("broaden-filter"),
      expectedVersion: version,
      payload: { subscriptionId, filterDigest: normalizeNewsFilterDigest({ feedUrl }) },
    });
    const receipt = yield* broaden;
    expect(success(receipt).baselineReset).toBe(true);
    expect(yield* broaden).toEqual(receipt);
    expect(yield* grant).toEqual([{ revision: 2, revoked: 1, requestId: "broaden-filter" }]);
    expect(yield* readObservationRuleInTx(rule.ruleId)).toEqual(rule);
    expect(
      yield* sql`
      SELECT revision, revoked_at AS revokedAt FROM exodus_source_disclosure_grants
      WHERE disclosure_id = ${pinned.disclosureId}
    `,
    ).toEqual([{ revision: pinned.revision, revokedAt: null }]);
  }).pipe(
    Effect.provide(services.pipe(Layer.provideMerge(layerFromDefinitions([newsSourceDefinition])))),
    Effect.provideService(
      NewsSource,
      makeNewsSource({
        get: ({ url }) =>
          Effect.succeed({
            status: 200,
            finalUrl: url,
            headers: { "content-type": "application/rss+xml" },
            body: new TextEncoder().encode(
              "<rss><channel><item><title>Local</title></item></channel></rss>",
            ),
          }),
      }),
    ),
  ),
);

it.effect(
  "verifies a selected feed outside the transaction, replays receipts and reuses paused subscriptions",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const calls: string[] = [];
      const feedUrl = "https://example.org/feed";
      const news = makeNewsSource({
        get: ({ url }) =>
          Effect.gen(function* () {
            expect((yield* Effect.serviceOption(sql.transactionService))._tag).toBe("None");
            calls.push(url);
            const page = url !== feedUrl;
            return {
              status: 200,
              finalUrl: url,
              headers: { "content-type": page ? "text/html" : "application/rss+xml" },
              body: new TextEncoder().encode(
                page
                  ? '<link rel="alternate" type="application/rss+xml" href="/feed">'
                  : "<rss><channel><item><title>First</title></item></channel></rss>",
              ),
            };
          }),
      });
      yield* Effect.gen(function* () {
        const preview = {
          kind: "preview",
          feedUrl: "https://example.org/",
          maxItems: 7,
          pollIntervalSeconds: 1234,
        } as const;
        expect((yield* queryNewsSource(news, undefined, preview)).status).toBe("restricted");
        const escaped = {
          ...preview,
          keywords: Array.from({ length: 8 }, (_, i) => '"'.repeat(63) + i),
        };
        expect((yield* queryNewsSource(news, principal, escaped)).status).toBe("invalid");
        expect(calls).toHaveLength(0);
        const result = yield* queryNewsSource(news, principal, preview);
        const candidate = result.candidates[0];
        if (!candidate) return yield* Effect.die("Missing feed preview");
        const { targetKey, filterDigest, credentialScopeKey } = candidate;
        expect(calls).toEqual([preview.feedUrl, feedUrl]);
        expect(yield* sql`SELECT * FROM exodus_observation_subscriptions`).toEqual([]);
        const create = {
          command: "observation.subscription.create",
          requestId: request("create-news"),
          payload: {
            targetKey,
            filterDigest,
            credentialScopeKey,
            sourceKind: newsSourceDefinition.kind,
            ownerKind: "user_private",
            ownerId: "user",
            projectId: null,
          },
        } as const;
        const denied = yield* makeCommandDispatch();
        expect(yield* Effect.flip(denied(create))).toEqual({ _tag: "permission_denied" });
        const dispatch = yield* makeCommandDispatch(principal);
        const hint = DueHint.make();
        const save = dispatch<"observation.subscription.create">(create).pipe(
          Effect.provideService(ObservationPollDueHint, hint),
        );
        const initial = yield* hint.version;
        const receipt = yield* save;
        const saved = success(receipt).subscription;
        expect(yield* hint.version).toBe(initial + 1);
        expect(yield* save).toEqual(receipt);
        expect(yield* hint.version).toBe(initial + 1);
        const { subscriptionId, version } = saved;
        const stored = { kind: "stored", subscriptionId, version } as const;
        expect((yield* queryNewsSource(news, principal, stored)).candidates[0]).toMatchObject({
          targetKey,
          filterDigest,
          maxItems: 7,
          pollIntervalSeconds: 1234,
          state: "stored",
        });
        expect(calls).toHaveLength(3);
        const invalidUpdate = {
          command: "observation.subscription.update",
          requestId: request("html-target"),
          expectedVersion: version,
          payload: { subscriptionId, targetKey: preview.feedUrl },
        } as const;
        const rejection = yield* dispatch(invalidUpdate);
        expect(rejection.outcome).toMatchObject({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
        expect(yield* dispatch(invalidUpdate)).toEqual(rejection);
        expect(yield* readSubscriptionInTx(subscriptionId)).toEqual(saved);
        const edited = success(
          yield* dispatch<"observation.subscription.update">({
            command: "observation.subscription.update",
            requestId: request("news-filter"),
            expectedVersion: version,
            payload: { subscriptionId, targetKey, filterDigest },
          }),
        ).subscription;
        expect((yield* queryNewsSource(news, principal, stored)).status).toBe("invalid");
        // A replacement address is rejected before outbound verification.
        expect(calls).toHaveLength(3);
        success(
          yield* dispatch({
            command: "observation.subscription.pause",
            requestId: request("pause-news"),
            expectedVersion: edited.version,
            payload: { subscriptionId },
          }),
        );
        const beforeReuse = yield* hint.version;
        const reused = success(
          yield* dispatch<"observation.subscription.create">({
            ...create,
            requestId: request("another-news"),
          }).pipe(Effect.provideService(ObservationPollDueHint, hint)),
        ).subscription;
        expect(yield* hint.version).toBe(beforeReuse);
        expect(reused).toMatchObject({ subscriptionId, status: "paused" });
        expect(
          yield* sql`SELECT subscription_id FROM exodus_observation_subscriptions`,
        ).toHaveLength(1);
        const other = success(
          yield* dispatch<"observation.subscription.create">({
            ...create,
            requestId: request("other-news"),
            payload: {
              ...create.payload,
              filterDigest: normalizeNewsFilterDigest({ feedUrl, titleIncludes: "other" }),
            },
          }),
        ).subscription;
        const duplicate = yield* dispatch({
          command: "observation.subscription.update",
          requestId: request("colliding-filter"),
          expectedVersion: other.version,
          payload: { subscriptionId: other.subscriptionId, filterDigest },
        });
        expect(duplicate.outcome).toMatchObject({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
        expect(yield* readSubscriptionInTx(other.subscriptionId)).toEqual(other);
      }).pipe(Effect.provideService(NewsSource, news));
    }).pipe(
      Effect.provide(services.pipe(Layer.provide(layerFromDefinitions([newsSourceDefinition])))),
    ),
);
