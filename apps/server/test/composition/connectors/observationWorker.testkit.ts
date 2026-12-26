import { assert } from "@effect/vitest";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import {
  AutomationGrantId,
  ObservationRuleId,
  RequestId,
  Revision,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { createRuleInTx } from "../../../src/observation/truth/observationStore.ts";
import {
  botId,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";

export const workerServices = Layer.mergeAll(
  layerAutomationGrants.pipe(Layer.provide(admissionLayer)),
  layerSourceAuthorizationWithFolders(layerNoScratchProjects),
  ServerSettings.layerTest(),
);

export const observeWorkerStarts = Effect.fn("ObservationWorkerFixture.observeStarts")(function* (
  subscription: ObservationSubscription,
  offlineCatchupEnabled: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* seedMainBot();
  const grants = yield* AutomationGrants;
  const grantId = AutomationGrantId.make("grant:collector");
  const ruleId = ObservationRuleId.make("rule:collector");
  const audience = { kind: "bot_private", botId } as const;
  const action = { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience } as const;
  const grant = yield* grants.dispatchCommand({
    command: "automation.putGrant",
    requestId: RequestId.make("grant-collector"),
    expectedVersion: null,
    payload: {
      grantId,
      botId,
      projectId: null,
      ceiling: {
        schemaVersion: 1,
        sourceSelectors: [{ ownerKind: "user_private" }],
        triggers: [subscription.sourceKind],
        allowedActions: [action],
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
        allowOfflineCatchup: offlineCatchupEnabled,
      },
    },
  });
  assert.equal(grant.outcome.kind, "success");
  yield* createRuleInTx({
    ruleId,
    subscriptionId: subscription.subscriptionId,
    executorKind: action.executorKind,
    responsibleBotId: botId,
    targetProjectId: null,
    workflowName: null,
    creatorKind: "user",
    grantId,
    grantRevision: Revision.make(1),
    action: { ...action, subject: "Inspect the new entry", params: {} },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled,
    maxWakesPerWindow: 10,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: subscription.createdAt,
    updatedAt: subscription.createdAt,
  });
  const disclosure = yield* dispatchDisclosureCommand({
    command: GrantSourceDisclosureCommand,
    requestId: RequestId.make("disclose-collector"),
    payload: { targetBotId: botId, ruleId, subscriptionId: subscription.subscriptionId },
  });
  assert.equal(disclosure.outcome.kind, "success");
  const starts: string[] = [];
  const execution = makeObservationExecution({
    work: {
      startWorker: (request, actor) =>
        Effect.gen(function* () {
          if (actor.kind !== "automation") return yield* Effect.die("Unexpected Worker initiator");
          yield* sql
            .withTransaction(
              actor.authorize(WorkAttemptId.make("collector-attempt-" + starts.length)),
            )
            .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
          starts.push(request.payload.prompt);
          return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
        }),
    },
  });
  return Effect.gen(function* () {
    yield* drainAutomationFeed();
    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms=0 WHERE rule_id=${ruleId} AND status='pending'`;
    yield* execution.drain();
    return starts.length;
  });
});
