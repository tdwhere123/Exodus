import { expect, it } from "@effect/vitest";
import {
  AutomationGrantId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import { ThinObservationWakeHeader } from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  layer as authorizationLayer,
  projectA,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import type { StartWorkerRequest } from "../../../src/work/item/workService.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readObservationDeliveryInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";

const grantId = AutomationGrantId.make("grant:observation");
const ThinObservationWakeHeaderJson = Schema.fromJsonString(ThinObservationWakeHeader);
const decodeThinObservationWakeHeaderEffect = Schema.decodeUnknownEffect(
  ThinObservationWakeHeaderJson,
);
const decodeThinObservationWakeHeaderSync = Schema.decodeUnknownSync(ThinObservationWakeHeaderJson);
const fixture = Effect.fn("ObservationExecutionFixture.setup")(function* (
  ownerKind: "project" | "user_private" = "project",
) {
  yield* seedMainBot();
  yield* grantProject("grant-project-for-observation");
  const grants = yield* AutomationGrants;
  const audience = { kind: "bot_private", botId } as const;
  const grant = yield* grants.dispatchCommand({
    command: "automation.putGrant",
    requestId: RequestId.make("grant-automation"),
    expectedVersion: null,
    payload: {
      grantId,
      botId,
      projectId: projectA,
      ceiling: {
        schemaVersion: 1,
        sourceSelectors: [
          ownerKind === "project" ? { ownerKind, projectId: projectA } : { ownerKind },
        ],
        triggers: ["webhook"],
        allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required" },
        allowedAudiences: [audience],
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 1,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 1,
        maxDepth: 0,
        maxFanOut: 1,
        allowWebhook: true,
        allowOfflineCatchup: false,
      },
    },
  });
  expect(grant.outcome.kind).toBe("success");
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const subscription = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make("webhook"),
    sourceKind: "webhook",
    targetKey: "webhook",
    credentialScopeKey: "project:observation",
    filterDigest: "all",
    ownerKind,
    ownerId: ownerKind === "project" ? projectA : "user",
    projectId: ownerKind === "project" ? projectA : null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const rule = yield* createRuleInTx({
    ruleId: ObservationRuleId.make("webhook-rule"),
    subscriptionId: subscription.subscriptionId,
    executorKind: "bot_worker",
    responsibleBotId: botId,
    targetProjectId: projectA,
    workflowName: null,
    creatorKind: "bot",
    grantId,
    grantRevision: Revision.make(1),
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Inspect changes",
      params: {},
      toolIds: [],
      audience,
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 60_000,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 1,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const record = (dedupeKey: string, expiresAt?: number) =>
    sql.withTransaction(
      recordScheduledObservationInTx({
        subscription,
        dedupeKey,
        now,
        occurredAt: now,
        relayReceivedAt: null,
        summaryTitle: "Scheduled webhook received",
        payload: { body: "private webhook text" },
        group: "all",
        expiresAt,
      }),
    );
  return { sql, grants, rule, record };
});

it.effect("settles pending execution for an uninstalled source with a durable status", () =>
  Effect.gen(function* () {
    const { sql, rule, record } = yield* fixture();
    yield* record("historical");
    yield* sql`
      UPDATE exodus_observation_subscriptions SET source_kind = 'connector.retired-feed'
      WHERE subscription_id = ${rule.subscriptionId}
    `;
    const [row] = yield* sql<{ deliveryId: string }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}
    `;
    const execution = makeObservationExecution({
      work: { startWorker: () => Effect.die("Unsupported source reached Worker admission") },
    });
    yield* execution.dispatch(row!.deliveryId);
    expect(yield* readObservationDeliveryInTx(row!.deliveryId)).toMatchObject({
      status: "unsupported_source",
      executionRef: null,
      reason: "unsupported: source kind 'connector.retired-feed' is not supported",
    });
  }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.effect("prunes expired members before proposing a detached Worker with a thin prompt", () =>
  Effect.gen(function* () {
    const { sql, rule, record } = yield* fixture();
    const calls: StartWorkerRequest[] = [];
    const execution = makeObservationExecution({
      work: {
        startWorker: (request) =>
          Effect.sync(() => calls.push(request)).pipe(
            Effect.andThen(Effect.fail({ _tag: "configuration_unavailable" } as const)),
          ),
      },
    });
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const first = yield* record("expired", now - 1);
    const second = yield* record("live", now + 60_000);
    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
    yield* execution.drain();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.payload).toMatchObject({
      origin: {
        initiator: { kind: "automation" },
        conversationId: null,
        bindingId: null,
        messageId: null,
      },
      explicitSources: [second.event.sourceRef],
      responsibleBotId: botId,
    });
    const { prompt } = calls[0]!.payload;
    const header = yield* decodeThinObservationWakeHeaderEffect(prompt);
    expect(header.eventIds).toEqual([second.event.eventId]);
    expect(prompt).not.toContain(first.event.eventId);
    expect(prompt).not.toContain("private webhook text");
  }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.effect(
  "keeps collecting while a rule is paused and refuses execution after a project revocation",
  () =>
    Effect.gen(function* () {
      const { sql, grants, rule, record } = yield* fixture();
      const toggle = (paused: boolean, expectedVersion: number) =>
        grants.dispatchCommand({
          command: "automation.setPaused",
          expectedVersion: EntityVersion.make(expectedVersion),
          requestId: RequestId.make(paused ? "pause-observation" : "resume-observation"),
          payload: { subscriptionId: rule.subscriptionId, ruleId: rule.ruleId, paused },
        });
      expect((yield* toggle(true, 1)).outcome.kind).toBe("success");
      yield* record("paused");
      expect((yield* toggle(false, 2)).outcome.kind).toBe("success");
      yield* record("revoked");
      yield* revokeProject("revoke-before-admission");
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      yield* makeObservationExecution({
        work: {
          startWorker: () => Effect.die("A withheld or revoked occurrence must never start work"),
        },
      }).drain();
      expect(
        yield* sql`
      SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId} ORDER BY rowid
    `,
      ).toEqual([{ status: "withheld_rule_paused" }, { status: "denied_auth" }]);
      expect(yield* sql`SELECT event_id FROM exodus_observation_events`).toHaveLength(2);
    }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);

it.effect.each(["subscription", "exact", "first_member_only"] as const)(
  "checks every coalesced private member and seals its disclosure (%s)",
  (scope) =>
    Effect.gen(function* () {
      const { sql, record, rule } = yield* fixture("user_private");
      const first = yield* record("first");
      if (scope !== "exact") yield* record("second");
      const disclosureId = SourceDisclosureId.make("private-observation");
      const granted = yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("disclose-observation"),
        payload: {
          disclosureId,
          targetBotId: botId,
          ruleId: rule.ruleId,
          ...(scope === "subscription"
            ? { subscriptionId: rule.subscriptionId }
            : {
                sourceId: first.event.sourceRef.sourceId,
                sourceRevision: first.event.sourceRef.revision,
              }),
        },
      });
      expect(granted.outcome.kind).toBe("success");
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      let calls = 0;
      yield* makeObservationExecution({
        work: {
          startWorker: (request, actor) =>
            Effect.gen(function* () {
              calls++;
              if (actor.kind !== "automation")
                return yield* Effect.die("Expected automation actor");
              const { prompt } = request.payload;
              const header = decodeThinObservationWakeHeaderSync(prompt);
              expect(header.disclosureIds).toEqual([disclosureId]);
              const authority = yield* sql
                .withTransaction(actor.authorize(WorkAttemptId.make("attempt")))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              expect(authority.disclosures).toMatchObject([{ disclosureId, revision: 1 }]);
              return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
            }),
        },
      }).drain();
      expect(calls).toBe(scope === "first_member_only" ? 0 : 1);
      expect(
        yield* sql`
      SELECT
        status,
        json_extract(sealed_action_json, '$.disclosures[0].revision') AS revision,
        json_type(sealed_action_json, '$.reportTargetConversationId') AS frozenReportTargetType,
        json_extract(sealed_action_json, '$.reportTargetConversationId') AS frozenReportTarget
      FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}
    `,
      ).toEqual([
        scope === "first_member_only"
          ? {
              status: "denied_auth",
              revision: null,
              frozenReportTargetType: null,
              frozenReportTarget: null,
            }
          : {
              status: "admitted",
              revision: 1,
              frozenReportTargetType: "null",
              frozenReportTarget: null,
            },
      ]);
    }).pipe(Effect.provide(layerAutomationGrants.pipe(Layer.provideMerge(authorizationLayer)))),
);
