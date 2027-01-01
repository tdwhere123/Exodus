import { WorkflowInputError } from "../../../src/workflow/run/Workflows.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { ObservationExecutionDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { recordUsageCostInTx } from "../../../src/execution/usage/usageBudget.ts";
import { AuthorizedObservationWorkflow } from "../../../src/observation/fact-sink/workflowAdmissionPort.ts";
import { expect, it, vi } from "@effect/vitest";
import { readClaim } from "../../../src/automation/delivery/observationClaim.ts";
import {
  AutomationGrantId,
  BindingId,
  EntityVersion,
  IsoDateTime,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ReceiptId,
  RequestId,
  Revision,
  SourceDisclosureId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GrantSourceDisclosureCommand } from "@exodus/contracts/automation";
import { ServerSettingsError } from "@exodus/contracts/host";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import { ThinObservationWakeHeader } from "@exodus/contracts/observation";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  botId,
  grantProject,
  layer as accessLayer,
  projectA,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { seedObservationProject } from "../../observation/truth/observationLedger.testkit.ts";
import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  AutomationGrants,
  evaluateAutomationGrant,
  layerAutomationGrants,
  listAutomationGrantsInTx,
} from "../../../src/automation/grant/automationGrants.ts";
import {
  ObservationCrud,
  layerObservationCrud,
} from "../../../src/automation/rule/observationCrudService.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { makeDocumentExecutor } from "../../../src/observation/documentExtensions.ts";
import {
  changeDocumentExtension,
  documentPackageDigest,
} from "../../../src/observation/documentRegistry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import {
  InternalStartWorkerCommand,
  type StartWorkerReceipt,
  type StartWorkerRequest,
} from "../../../src/work/item/workService.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  ObservationProcessGeneration,
  readObservationDeliveryInTx,
  recordDeliveryInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";

const grantId = AutomationGrantId.make("grant:observation");
const authorizationLayer = Layer.effectDiscard(seedObservationProject(projectA)).pipe(
  Layer.provideMerge(accessLayer),
);
const confirmedSettings = ServerSettings.layerTest();
const claimRuntime = layerAutomationGrants.pipe(
  Layer.provideMerge(authorizationLayer),
  Layer.provideMerge(confirmedSettings),
);
const ThinObservationWakeHeaderJson = Schema.fromJsonString(ThinObservationWakeHeader);
const decodeThinObservationWakeHeaderEffect = Schema.decodeUnknownEffect(
  ThinObservationWakeHeaderJson,
);
const decodeThinObservationWakeHeaderSync = Schema.decodeUnknownSync(ThinObservationWakeHeaderJson);
const fixture = Effect.fn("ObservationExecutionFixture.setup")(function* (
  ownerKind: "project" | "user_private" = "project",
  workflow = false,
  minIntervalMs = 0,
  coalesceWindowMs = 60_000,
  maxCostUnitsPerWindow: number | null = null,
  schedulePolicy?: { eventHandling: "each" | "latest"; offlineCatchupEnabled: boolean },
) {
  yield* seedMainBot();
  yield* grantProject("grant-project-for-observation");
  const grants = yield* AutomationGrants;
  const audience = { kind: "bot_private", botId } as const;
  const scheduled = workflow || schedulePolicy !== undefined;
  const allowedAction = workflow
    ? ({
        schemaVersion: 1,
        executorKind: "deterministic_workflow",
        workflowName: "scheduled-work",
        workflowVersion: PositiveInt.make(1),
        audience,
      } as const)
    : ({ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience } as const);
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
        triggers: [scheduled ? "schedule" : "webhook"],
        allowedActions: [allowedAction],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required" },
        allowedAudiences: [audience],
        minIntervalMs,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 1,
        maxCostUnitsPerWindow,
        maxConcurrency: 1,
        maxDepth: 0,
        maxFanOut: 1,
        allowWebhook: true,
        allowOfflineCatchup: schedulePolicy?.offlineCatchupEnabled ?? false,
      },
    },
  });
  expect(grant.outcome.kind).toBe("success");
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const subscription = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make("webhook"),
    sourceKind: scheduled ? "schedule" : "webhook",
    targetKey: "webhook",
    credentialScopeKey: workflow ? "workflow" : "project:observation",
    filterDigest: "all",
    ownerKind,
    ownerId: ownerKind === "project" ? projectA : "user",
    projectId: ownerKind === "project" ? projectA : null,
    exclusiveBotId: null,
    schedule: scheduled ? { type: "interval", everyMs: Math.max(60_000, minIntervalMs) } : null,
    nextDueAt: workflow ? now : null,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const rule = yield* createRuleInTx({
    ruleId: ObservationRuleId.make("webhook-rule"),
    subscriptionId: subscription.subscriptionId,
    executorKind: allowedAction.executorKind,
    responsibleBotId: botId,
    targetProjectId: projectA,
    workflowName: workflow ? "scheduled-work" : null,
    creatorKind: "bot",
    grantId,
    grantRevision: Revision.make(1),
    action: {
      ...(workflow ? { workflowVersion: 1 } : {}),
      ...(schedulePolicy === undefined ? {} : { eventHandling: schedulePolicy.eventHandling }),
      schemaVersion: 1,
      executorKind: allowedAction.executorKind,
      subject: "Inspect changes",
      params: {},
      toolIds: [],
      audience,
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs,
    offlineCatchupEnabled: schedulePolicy?.offlineCatchupEnabled ?? false,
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
  return { sql, grants, rule, record, now, subscription };
});

it.effect("does not start a task when the only hard budget cannot be read", () =>
  Effect.gen(function* () {
    const { sql, rule, record } = yield* fixture();
    const settings = yield* ServerSettings.ServerSettingsService;
    const configured = yield* settings.getSettings;
    expect(configured.usagePeriodBudgets.global.day).toMatchObject({
      maxCostUnits: 1,
      enforcement: "hard",
    });
    expect(configured.usagePeriodBudgets.global.week).toBeNull();
    const execution = makeObservationExecution({
      work: {
        startWorker: () => Effect.die("A task must not start when the budget cannot be confirmed"),
      },
    });
    yield* record("budgeted");
    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
    yield* execution.drain().pipe(
      Effect.provideService(
        ServerSettings.ServerSettingsService,
        ServerSettings.ServerSettingsService.of({
          ...settings,
          getSettings: Effect.fail(
            new ServerSettingsError({ settingsPath: "<memory>", operation: "read-file" }),
          ),
        }),
      ),
    );
    expect(
      yield* sql<{ status: string; reason: string | null }>`
        SELECT status, reason FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}
      `,
    ).toEqual([
      {
        status: "suppressed_quota",
        reason: "Usage budget settings could not be confirmed, so the task cannot start",
      },
    ]);
  }).pipe(
    Effect.provide(
      layerAutomationGrants.pipe(
        Layer.provideMerge(authorizationLayer),
        Layer.provideMerge(
          ServerSettings.layerTest({
            usagePeriodBudgets: {
              global: {
                day: { maxCostUnits: 1, maxTokens: null, enforcement: "hard" },
                week: null,
                month: null,
              },
              byBot: {},
            },
          }),
        ),
      ),
    ),
  ),
);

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
  }).pipe(Effect.provide(claimRuntime)),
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
  }).pipe(Effect.provide(claimRuntime)),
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
    }).pipe(Effect.provide(claimRuntime)),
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
    }).pipe(Effect.provide(claimRuntime)),
);

it.effect(
  "refuses bot_worker restricted_work rule activation and settles persisted restricted_work deliveries without starving valid work",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-project-restricted-check");
      const sql = yield* SqlClient.SqlClient;
      const grants = yield* AutomationGrants;
      const crud = yield* ObservationCrud;
      const restrictedAudience = { kind: "restricted_work" } as const;
      const validAudience = { kind: "bot_private", botId } as const;
      const grantResult = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("grant-restricted-check"),
        expectedVersion: null,
        payload: {
          grantId,
          botId,
          projectId: projectA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
            triggers: ["webhook"],
            allowedActions: [
              {
                schemaVersion: 1,
                executorKind: "bot_worker",
                toolIds: [],
                audience: restrictedAudience,
              },
              {
                schemaVersion: 1,
                executorKind: "bot_worker",
                toolIds: [],
                audience: validAudience,
              },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [restrictedAudience, validAudience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 10,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 10,
            maxDepth: 0,
            maxFanOut: 10,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
        },
      });
      expect(grantResult.outcome.kind).toBe("success");
      if (grantResult.outcome.kind !== "success") return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const restrictedSub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub-restricted-worker"),
        sourceKind: "webhook",
        targetKey: "webhook:restricted",
        credentialScopeKey: "project:restricted",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const validSub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub-valid-after-restricted"),
        sourceKind: "webhook",
        targetKey: "webhook:valid",
        credentialScopeKey: "project:valid",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });

      const restrictedAction = {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Unsupported audience",
        params: {},
        toolIds: [],
        audience: restrictedAudience,
      };
      const [storedGrant] = yield* listAutomationGrantsInTx(botId, projectA);
      expect(storedGrant).toBeDefined();
      const evaluated = evaluateAutomationGrant({
        grant: storedGrant!,
        subscription: restrictedSub,
        rule: {
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: projectA,
          workflowName: null,
          action: restrictedAction,
          offlineCatchupEnabled: false,
          maxWakesPerWindow: PositiveInt.make(1),
          quotaWindowMs: PositiveInt.make(60_000),
        },
        liveSourceRead: true,
        projectGranted: true,
        effectiveToolIds: [],
        intervalMs: 0,
      });
      expect(evaluated.execution).toBe(false);
      expect(Object.values(evaluated).every(Boolean)).toBe(false);

      const rejectedCreate = yield* crud.dispatchCommand({
        command: "automation.rule.create",
        requestId: RequestId.make("create-restricted-worker-rule"),
        payload: {
          ruleId: ObservationRuleId.make("rule-restricted-rejected"),
          subscriptionId: restrictedSub.subscriptionId,
          grantId,
          action: restrictedAction,
          executorKind: "bot_worker",
          responsibleBotId: botId,
          targetProjectId: projectA,
          workflowName: null,
          maxWakesPerWindow: PositiveInt.make(1),
        },
      });
      expect(rejectedCreate.outcome).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });

      // Seed a legacy persisted bot_worker rule with restricted_work audience and fill a full 64-row drain batch before 1 valid delivery.
      const restrictedRule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule-restricted-legacy"),
        subscriptionId: restrictedSub.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: projectA,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: restrictedAction,
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 100,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const validRule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule-valid-trailing"),
        subscriptionId: validSub.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: projectA,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: { ...restrictedAction, subject: "Valid trailing", audience: validAudience },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 10,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      for (let i = 0; i < 64; i++) {
        yield* sql.withTransaction(
          recordScheduledObservationInTx({
            subscription: restrictedSub,
            dedupeKey: `restricted-${i}`,
            now,
            occurredAt: now,
            relayReceivedAt: null,
            summaryTitle: `Restricted ${i}`,
            payload: {},
            group: `r-${i}`,
          }),
        );
      }
      yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription: validSub,
          dedupeKey: "valid-trailing",
          now,
          occurredAt: now,
          relayReceivedAt: null,
          summaryTitle: "Valid trailing",
          payload: {},
          group: "v-0",
        }),
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${restrictedRule.ruleId}`;
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 1 WHERE rule_id = ${validRule.ruleId}`;

      const startedSubjects: string[] = [];
      const execution = makeObservationExecution({
        work: {
          startWorker: (req, actor) =>
            Effect.gen(function* () {
              if (actor.kind !== "automation")
                return yield* Effect.die("Expected automation actor");
              const attemptId = WorkAttemptId.make(`attempt:${actor.deliveryId}`);
              const workItemId = WorkItemId.make(`work:${actor.deliveryId}`);
              const workerBindingId = BindingId.make(`binding:${actor.deliveryId}`);
              const childThreadId = ThreadId.make(`thread:${actor.deliveryId}`);
              yield* sql
                .withTransaction(actor.authorize(attemptId))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              startedSubjects.push(req.payload.goal);
              const createdAt = IsoDateTime.make(now);
              return {
                requestId: req.requestId,
                receiptId: ReceiptId.make(`receipt:${actor.deliveryId}`),
                command: InternalStartWorkerCommand,
                createdAt,
                outcome: {
                  kind: "success",
                  value: {
                    workItem: {
                      workItemId,
                      title: null,
                      goal: req.payload.goal,
                      completionCondition: req.payload.completionCondition,
                      origin: req.payload.origin,
                      responsibleBotId: req.payload.responsibleBotId,
                      projectId: req.payload.projectId,
                      currentAttemptId: attemptId,
                      result: null,
                      artifacts: [],
                      version: EntityVersion.make(1),
                      createdAt,
                      updatedAt: createdAt,
                      status: "running",
                    },
                    attempt: {
                      attemptId,
                      workItemId,
                      attemptOrdinal: PositiveInt.make(1),
                      bindingId: workerBindingId,
                      childThreadId,
                      launchMode: "idle_standalone",
                      parentRunId: null,
                      delegatedTaskId: null,
                      runId: null,
                      executionSnapshotId: null,
                      phase: "accepted",
                      terminalOutcome: null,
                      result: null,
                      failureReason: null,
                      isArchivedLateResult: false,
                      version: EntityVersion.make(1),
                      createdAt,
                      updatedAt: createdAt,
                    },
                    workerBindingId,
                    childThreadId,
                  },
                },
              } satisfies StartWorkerReceipt;
            }),
        },
      });
      yield* execution.drain();
      yield* execution.drain();

      expect(startedSubjects).toEqual(["Valid trailing"]);
      expect(
        yield* sql`
          SELECT status, count(*) AS count
          FROM exodus_observation_deliveries
          WHERE rule_id = ${restrictedRule.ruleId}
          GROUP BY status
        `,
      ).toEqual([{ status: "denied_auth", count: 64 }]);
      expect(
        yield* sql`
          SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${validRule.ruleId}
        `,
      ).toEqual([{ status: "admitted" }]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerAutomationGrants, layerObservationCrud).pipe(
          Layer.provideMerge(authorizationLayer),
          Layer.provideMerge(confirmedSettings),
        ),
      ),
    ),
);

it.effect.each(["full_catchup", "latest_snapshot", "history_gap"] as const)(
  "preserves %s coverageMode on offline scheduled catch-up wakes",
  (mode) =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-project-sched-catchup");
      const sql = yield* SqlClient.SqlClient;
      const grants = yield* AutomationGrants;
      const audience = { kind: "bot_private", botId } as const;
      const baseTime = "2026-11-26T00:00:00.000Z";
      const startupAt = "2026-11-26T00:03:30.000Z";
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(startupAt)));

      const grantResult = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make(`grant-sched-${mode}`),
        expectedVersion: null,
        payload: {
          grantId,
          botId,
          projectId: null,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "bot_private", botId }],
            triggers: ["schedule"],
            allowedActions: [
              { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 5,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 2,
            maxDepth: 0,
            maxFanOut: 5,
            allowWebhook: false,
            allowOfflineCatchup: true,
          },
        },
      });
      expect(grantResult.outcome.kind).toBe("success");
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make(`sub-sched-${mode}`),
        sourceKind: "schedule",
        targetKey: `sched:${mode}`,
        credentialScopeKey: `bot:${botId}`,
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: botId,
        projectId: null,
        exclusiveBotId: botId,
        schedule: { type: "interval", everyMs: 60_000 },
        nextDueAt: mode === "full_catchup" ? "2026-11-26T00:01:00.000Z" : baseTime,
        status: "active",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      const rule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make(`rule-sched-${mode}`),
        subscriptionId: subscription.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Scheduled catchup",
          params: {},
          toolIds: [],
          audience,
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 60_000,
        offlineCatchupEnabled: true,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      yield* makeScheduledObservation({
        catchup: mode === "latest_snapshot" ? "latest_snapshot" : "full_catchup",
        maxCatchupOccurrences: mode === "full_catchup" ? 10 : 2,
        startupAt,
      }).runDueWork();
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;

      const prompts: string[] = [];
      yield* makeObservationExecution({
        work: {
          startWorker: (req) =>
            Effect.sync(() => void prompts.push(req.payload.prompt)).pipe(
              Effect.andThen(Effect.fail({ _tag: "configuration_unavailable" } as const)),
            ),
        },
      }).drain();

      expect(prompts).toHaveLength(1);
      const header = decodeThinObservationWakeHeaderSync(prompts[0]!);
      expect(header.coverageMode).toBe(mode);
      expect(header.totalMemberCount).toBe(mode === "full_catchup" ? 3 : 1);
      expect(header.windowStartAt).toBe(
        mode === "full_catchup" ? "2026-11-26T00:01:00.000Z" : "2026-11-26T00:03:00.000Z",
      );
      expect(header.windowEndAt).toBe("2026-11-26T00:03:00.000Z");
    }).pipe(Effect.provide(claimRuntime)),
);

it.effect(
  "seals all 65 occurrences even when the last one contradicts the first 64 wake references",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-project-coalesce-window");
      const sql = yield* SqlClient.SqlClient;
      const grants = yield* AutomationGrants;
      const audience = { kind: "bot_private", botId } as const;
      const baseMs = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-26T00:00:00.000Z"));
      const isoAt = (offsetSec: number) =>
        DateTime.formatIso(DateTime.makeUnsafe(baseMs + offsetSec * 1000));
      const createdAt = isoAt(0);
      yield* TestClock.setTime(baseMs + 70_000);
      const receivedAt = isoAt(70);

      expect(
        (yield* grants.dispatchCommand({
          command: "automation.putGrant",
          requestId: RequestId.make("grant-coalesce-65"),
          expectedVersion: null,
          payload: {
            grantId,
            botId,
            projectId: projectA,
            ceiling: {
              schemaVersion: 1,
              sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
              triggers: ["webhook"],
              allowedActions: [
                { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
              ],
              allowedToolIds: [],
              runtimeCeiling: { maxRuntimeMode: "approval-required" },
              allowedAudiences: [audience],
              minIntervalMs: 0,
              quotaWindowMs: 60_000,
              maxRunsPerWindow: 5,
              maxCostUnitsPerWindow: null,
              maxConcurrency: 2,
              maxDepth: 0,
              maxFanOut: 5,
              allowWebhook: true,
              allowOfflineCatchup: false,
            },
          },
        })).outcome.kind,
      ).toBe("success");
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub-coalesce-65"),
        sourceKind: "webhook",
        targetKey: "webhook:coalesce-65",
        credentialScopeKey: "project:coalesce-65",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt,
        updatedAt: createdAt,
      });
      const rule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule-coalesce-65"),
        subscriptionId: subscription.subscriptionId,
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
          subject: "Coalesce burst",
          params: {},
          toolIds: [],
          audience,
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 60_000,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt,
        updatedAt: createdAt,
      });

      for (let i = 0; i < 65; i++) {
        yield* sql.withTransaction(
          recordScheduledObservationInTx({
            subscription,
            dedupeKey: `burst-${i}`,
            now: receivedAt,
            occurredAt: isoAt(i),
            relayReceivedAt: null,
            summaryTitle: i === 64 ? "Check failed" : "Check passed",
            payload: {},
            group: "all",
          }),
        );
      }
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;

      const prompts: string[] = [];
      yield* makeObservationExecution({
        work: {
          startWorker: (req, actor) =>
            Effect.gen(function* () {
              if (actor.kind !== "automation") return yield* Effect.die("Expected automation");
              prompts.push(req.payload.prompt);
              const header = decodeThinObservationWakeHeaderSync(req.payload.prompt);
              expect(req.payload.explicitSources).toEqual(header.sourceRefs);
              yield* sql
                .withTransaction(actor.authorize(WorkAttemptId.make("attempt-65")))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
            }),
        },
      }).drain();

      expect(prompts).toHaveLength(1);
      const header = decodeThinObservationWakeHeaderSync(prompts[0]!);
      expect(header.eventIds).toHaveLength(64);
      expect(header.sourceRefs).toHaveLength(64);
      expect(header.totalMemberCount).toBe(65);
      expect(header.summaryTitle).toBe("Check failed");
      const [claim] = yield* sql<{ total: number; lastId: string; lastTitle: string }>`
        SELECT json_array_length(sealed_action_json, '$.members') AS total,
          json_extract(sealed_action_json, '$.members[64].eventId') AS lastId,
          json_extract(sealed_action_json, '$.members[64].summaryTitle') AS lastTitle
        FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}`;
      expect(claim).toMatchObject({ total: 65, lastTitle: "Check failed" });
      expect(header.eventIds).not.toContain(claim?.lastId);
      expect(header.windowStartAt).toBe(isoAt(0));
      expect(header.windowEndAt).toBe(isoAt(64));
      expect(header.occurredAt).toBe(isoAt(64));
    }).pipe(Effect.provide(claimRuntime)),
);

it.effect.each(["active", "revoked", "removed", "changed matter", "paused matter"] as const)(
  "claims clock occurrence time and rechecks %s authority before Workflow admission",
  (state) =>
    Effect.gen(function* () {
      const { sql, rule, grants, now, subscription } = yield* fixture("project", true);
      if (state === "changed matter" || state === "paused matter") {
        yield* sql`INSERT INTO exodus_matters(matter_id, version, status, draft_json, updated_at)
          VALUES ('alpha', 1, 'active', '{}', ${now}), ('beta', 1, 'ongoing', '{}', ${now})`;
        yield* sql`UPDATE exodus_observation_rules SET action_json=json_set(action_json,'$.matterId','alpha')
          WHERE rule_id=${rule.ruleId}`;
      }
      yield* TestClock.adjust("30 seconds");
      yield* makeScheduledObservation().runDueWork();
      const [fact] = yield* sql<{
        occurredAt: string;
        receivedAt: string;
      }>`SELECT occurred_at AS occurredAt,
        received_at AS receivedAt FROM exodus_observation_events WHERE subscription_id = ${subscription.subscriptionId}`;
      expect(fact?.occurredAt).toBe(now);
      expect(fact?.receivedAt).not.toBe(now);
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      let starts = 0;
      let attempts = 0;
      yield* makeObservationExecution({
        work: {
          startWorker: () => Effect.die("A deterministic workflow must not dispatch a model"),
        },
        workflows: {
          start: (_name, _input, options) =>
            Effect.gen(function* () {
              attempts++;
              const authorization = yield* AuthorizedObservationWorkflow;
              expect(authorization?.scheduledAt).toBe(now);
              expect(authorization?.key).toBe(options.idempotencyKey);
              if (authorization === undefined)
                return yield* Effect.die("Missing Automation admission");
              if (state === "revoked") {
                const receipt = yield* grants
                  .dispatchCommand({
                    command: "automation.revokeGrant",
                    requestId: RequestId.make("revoke-workflow-grant"),
                    expectedVersion: Revision.make(1),
                    payload: { grantId, botId, projectId: projectA },
                  })
                  .pipe(
                    Effect.mapError(
                      () => new WorkflowInputError({ problem: "Grant revocation failed" }),
                    ),
                  );
                expect(receipt.outcome.kind).toBe("success");
              }
              if (state === "removed")
                yield* sql`UPDATE exodus_observation_subscriptions
                SET schedule_json = NULL, next_due_at = NULL, status = 'paused', version = version + 1
                WHERE subscription_id = ${subscription.subscriptionId}`;
              // Hold the version fixed to isolate the prepared action digest check.
              if (state === "changed matter")
                yield* sql`UPDATE exodus_observation_rules SET action_json=json_set(action_json,'$.matterId','beta')
                  WHERE rule_id=${rule.ruleId}`;
              if (state === "paused matter")
                yield* sql`UPDATE exodus_matters SET status='paused', version=version+1 WHERE matter_id='alpha'`;
              yield* sql
                .withTransaction(authorization.claimInTx("workflow:occurrence"))
                .pipe(Effect.mapError(() => new WorkflowInputError({ problem: "Grant revoked" })));
              starts++;
              return { runId: "workflow:occurrence" };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        },
      }).drain();
      expect(attempts).toBe(1);
      expect(starts).toBe(state === "active" ? 1 : 0);
      const [delivery] = yield* sql<{
        status: string;
      }>`SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}`;
      expect(delivery?.status).toBe(state === "active" ? "admitted" : "denied_auth");
    }).pipe(Effect.provide(claimRuntime)),
);

it.live(
  "deduplicates concurrent drains of the same pending delivery under bounded DocumentExecutor concurrency",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-project-for-dedupe");
      const pkgJson = buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id: "local.summary.dedupe",
          version: "1.0.0",
          provides: { name: "local.summary.dedupe", major: 1 },
          input: "document",
        },
        title: "Summary dedupe",
        permissions: ["selection", "observationSummary"],
        program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
        tests: [{ input: "hello", expected: "HELLO" }],
      });
      const digest = documentPackageDigest(pkgJson);
      yield* changeDocumentExtension({
        action: "installLocal",
        id: "local.summary.dedupe",
        json: pkgJson,
        digest,
        expectedRevision: 0,
        acceptSummary: true,
      });
      yield* changeDocumentExtension({
        action: "enable",
        id: "local.summary.dedupe",
        expectedRevision: 1,
      });
      const granted = yield* changeDocumentExtension({
        action: "grant",
        id: "local.summary.dedupe",
        botId,
        expectedRevision: 2,
      });
      const summaryTransform = {
        id: "local.summary.dedupe",
        digest,
        revision: granted.revision,
      };
      const grants = yield* AutomationGrants;
      const audience = { kind: "bot_private", botId } as const;
      const allowedAction = {
        schemaVersion: 1,
        executorKind: "bot_worker",
        toolIds: [],
        audience,
      } as const;
      const grant = yield* grants.dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("grant-automation-dedupe"),
        expectedVersion: null,
        payload: {
          grantId,
          botId,
          projectId: projectA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [
              {
                ownerKind: "project",
                projectId: projectA,
                sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles,
                subscription: {
                  subscriptionId: ObservationSubscriptionId.make("webhook-dedupe"),
                  ruleId: ObservationRuleId.make("webhook-dedupe-rule"),
                  targetKey: "webhook-dedupe",
                  filterDigest: "all",
                },
              },
            ],
            triggers: [BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles],
            allowedActions: [allowedAction],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            summaryTransform,
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 2,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 0,
            maxFanOut: 1,
            allowWebhook: false,
            allowOfflineCatchup: false,
          },
        },
      });
      expect(grant.outcome).toMatchObject({ kind: "success" });

      const sql = yield* SqlClient.SqlClient;
      const now = DateTime.formatIso(yield* DateTime.now);
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("webhook-dedupe"),
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles,
        targetKey: "webhook-dedupe",
        credentialScopeKey: "project:observation",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const rule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("webhook-dedupe-rule"),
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
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 2,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription,
          dedupeKey: "dedupe-event-1",
          now,
          occurredAt: now,
          relayReceivedAt: null,
          summaryTitle: "Changed file",
          payload: {},
          group: "all",
        }),
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;

      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let docExecutions = 0;
      const documents = yield* makeDocumentExecutor({
        maxConcurrency: 4,
        runWorker: Effect.fn("ObservationDedupeFixture.runWorker")(function* (input) {
          docExecutions += 1;
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          return {
            _tag: "run" as const,
            text: input.operation === "run" ? input.text.toUpperCase() : "",
            usage: { steps: 1, inputBytes: 12, outputBytes: 12, workUnits: 24 },
          };
        }),
      });
      let workerStarts = 0;
      const work = {
        startWorker: () =>
          Effect.sync(() => {
            workerStarts += 1;
          }).pipe(Effect.andThen(Effect.fail({ _tag: "configuration_unavailable" } as const))),
      };

      // Two distinct makeObservationExecution instances sharing the same SqlClient drain concurrently.
      const drain1 = yield* makeObservationExecution({ work, documents })
        .drain()
        .pipe(Effect.forkScoped);
      yield* Deferred.await(entered).pipe(Effect.timeout("8 seconds"));

      // Concurrent second drain must wait for the in-flight dispatch to finish without re-running documents.execute.
      let drain2Done = false;
      const drain2 = yield* makeObservationExecution({ work, documents })
        .drain()
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              drain2Done = true;
            }),
          ),
          Effect.forkScoped,
        );
      for (let i = 0; i < 5; i++) yield* Effect.yieldNow;
      expect(drain2Done).toBe(false);
      expect(docExecutions).toBe(1);

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(drain2);
      yield* Fiber.join(drain1);
      expect(drain2Done).toBe(true);
      expect(docExecutions).toBe(1);
      expect(workerStarts).toBe(1);
      const [settled] = yield* sql<{ status: string }>`
        SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}
      `;
      expect(settled?.status).not.toBe("pending");
    }).pipe(Effect.provide(claimRuntime)),
);

it.effect.each([
  { elapsed: 25 * 60 * 60 * 1000, minIntervalMs: 0, legacyUpperBoundMs: null, expected: "ready" },
  { elapsed: 30_000, minIntervalMs: 0, legacyUpperBoundMs: null, expected: "refused" },
  { elapsed: -60_000, minIntervalMs: 0, legacyUpperBoundMs: null, expected: "refused" },
  {
    elapsed: 24 * 60 * 60 * 1000,
    minIntervalMs: 23 * 60 * 60 * 1000,
    legacyUpperBoundMs: null,
    expected: "ready",
  },
  {
    elapsed: 60 * 60 * 1000,
    minIntervalMs: 23 * 60 * 60 * 1000,
    legacyUpperBoundMs: null,
    expected: "refused",
  },
  { elapsed: 25 * 60 * 60 * 1000, minIntervalMs: 0, legacyUpperBoundMs: 0, expected: "ready" },
  {
    elapsed: 25 * 60 * 60 * 1000,
    minIntervalMs: 0,
    legacyUpperBoundMs: 25 * 60 * 60 * 1000,
    expected: "refused",
  },
])(
  "accounts prior-process claims by persisted time, not uptime: $elapsed",
  ({ elapsed, minIntervalMs, legacyUpperBoundMs, expected }) =>
    Effect.gen(function* () {
      const start = Date.parse("2026-12-31T00:00:00.000Z");
      yield* TestClock.setTime(start);
      const monotonic = yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(performance, "now").mockReturnValue(1_000)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      const { sql, rule, record } = yield* fixture("project", true, minIntervalMs, 0);
      // Exercise the production admission transaction; the port is a deterministic fixture,
      // not evidence that a provider or an external side effect ran.
      let starts = 0;
      const execution = makeObservationExecution({
        workflows: {
          start: (_name, _input, options) =>
            Effect.gen(function* () {
              const authorization = yield* AuthorizedObservationWorkflow;
              if (authorization === undefined) return yield* Effect.die("Missing authorization");
              const runId = "clock:" + options.idempotencyKey;
              yield* sql
                .withTransaction(authorization.claimInTx(runId))
                .pipe(Effect.mapError(() => new WorkflowInputError({ problem: "Claim refused" })));
              starts++;
              return { runId };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        },
      });
      yield* record("first").pipe(
        Effect.provideService(ObservationProcessGeneration, "first-process"),
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      yield* execution
        .drain()
        .pipe(Effect.provideService(ObservationProcessGeneration, "first-process"));
      const [first] = yield* sql<{
        claimedAt: string;
        deliveryId: string;
      }>`SELECT claimed_at AS claimedAt, delivery_id AS deliveryId
      FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId}`;
      expect(starts).toBe(1);
      expect(first?.claimedAt).toBe(DateTime.formatIso(DateTime.makeUnsafe(start)));
      // Admission evidence cannot be rewritten by recovery or a later status update.
      yield* Effect.flip(
        sql`UPDATE exodus_observation_deliveries SET claimed_at = NULL WHERE delivery_id = ${first!.deliveryId}`,
      );
      if (legacyUpperBoundMs !== null) {
        const claimed = yield* readObservationDeliveryInTx(first!.deliveryId);
        // Simulate an admitted record from before the timestamp migration, not a new admission.
        yield* recordDeliveryInTx({
          ...claimed!,
          deliveryId: ObservationDeliveryId.make("legacy-clock-claim"),
          coalesceKey: JSON.stringify({
            ...JSON.parse(claimed!.coalesceKey),
            id: "legacy-clock-claim",
          }),
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(start + legacyUpperBoundMs)),
        });
        expect(
          yield* sql`SELECT claimed_at FROM exodus_observation_deliveries WHERE delivery_id = 'legacy-clock-claim'`,
        ).toEqual([{ claimed_at: null }]);
      }
      yield* TestClock.setTime(start + elapsed);
      monotonic.mockReturnValue(1_000);
      yield* record("next").pipe(
        Effect.provideService(ObservationProcessGeneration, "next-process"),
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE status = 'pending'`;
      const [next] = yield* sql<{
        id: string;
      }>`SELECT delivery_id AS id FROM exodus_observation_deliveries WHERE status = 'pending'`;
      const check = () =>
        sql
          .withTransaction(readClaim(next!.id))
          .pipe(Effect.provideService(ObservationProcessGeneration, "next-process"));
      expect((yield* check())?.kind).toBe(expected);
      if (expected === "refused") {
        const pending = yield* readObservationDeliveryInTx(next!.id);
        expect(pending?.status).toBe("pending");
        expect(pending?.dueMonoMs).toBeGreaterThan(1_000);
        // A delayed admission must not merge a new per-occurrence delivery.
        yield* record("after-delay").pipe(
          Effect.provideService(ObservationProcessGeneration, "next-process"),
        );
        const deliveries = yield* sql<{ memberCount: number }>`
          SELECT json_array_length(event_ids_json) AS memberCount
          FROM exodus_observation_deliveries WHERE status = 'pending'
        `;
        expect(deliveries).toHaveLength(2);
        expect(deliveries.every((delivery) => delivery.memberCount === 1)).toBe(true);
        yield* execution
          .dispatch(next!.id)
          .pipe(Effect.provideService(ObservationProcessGeneration, "next-process"));
        expect(starts).toBe(1);
        // A wall-clock jump does not release a deferred quota; elapsed monotonic time does.
        yield* TestClock.setTime(start + 30 * 24 * 60 * 60 * 1000);
        expect(yield* check()).toBeUndefined();
        monotonic.mockReturnValue(Math.max(61_001, minIntervalMs + 1_001));
        expect((yield* check())?.kind).toBe("ready");
      }
      yield* execution
        .dispatch(next!.id)
        .pipe(Effect.provideService(ObservationProcessGeneration, "next-process"));
      yield* execution
        .dispatch(next!.id)
        .pipe(Effect.provideService(ObservationProcessGeneration, "next-process"));
      expect(starts).toBe(2);
    }).pipe(Effect.provide(claimRuntime), Effect.scoped),
);

it.effect.each(["concurrency", "usage"] as const)(
  "rechecks an unclaimed pending delivery on real %s settlement, not a retry timer",
  (blockedBy) =>
    Effect.gen(function* () {
      const start = Date.parse("2026-12-31T00:00:00.000Z");
      yield* TestClock.setTime(start);
      const monotonic = yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(performance, "now").mockReturnValue(1_000)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      const { sql, record } = yield* fixture(
        "project",
        true,
        0,
        0,
        blockedBy === "usage" ? 10 : null,
      );
      const store = yield* WorkflowStore.make;
      const runs: string[] = [];
      // Deterministic fixture port invokes the real claim and WorkflowStore
      // start/end transactions; it never calls a provider or external service.
      const execution = makeObservationExecution({
        workflows: {
          start: (name, _input, options) =>
            Effect.gen(function* () {
              const auth = yield* AuthorizedObservationWorkflow;
              if (!auth) return yield* Effect.die("Missing workflow admission");
              const runId = "settlement:" + options.idempotencyKey;
              yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    yield* auth.claimInTx(runId);
                    yield* store.runStarted({
                      runId,
                      workflow: name,
                      version: 1,
                      engineTag: name + "@1",
                      idempotencyKey: options.idempotencyKey,
                      input: {},
                    });
                  }),
                )
                .pipe(Effect.mapError(() => new WorkflowInputError({ problem: "Claim refused" })));
              runs.push(runId);
              return { runId };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        },
      });
      const initialCost = {
        runId: "unsettled-usage",
        attemptId: "",
        botId,
        providerInstanceId: "pi-fixture",
        occurredAt: DateTime.formatIso(DateTime.makeUnsafe(start)),
        inputTokens: null,
        outputTokens: null,
        tokenState: "unknown" as const,
      };
      if (blockedBy === "concurrency") {
        yield* record("first");
        yield* execution.drain();
        expect(runs).toHaveLength(1);
        yield* TestClock.setTime(start + 60_001);
        monotonic.mockReturnValue(61_001);
      } else {
        yield* recordUsageCostInTx({
          ...initialCost,
          costUnits: null,
          costState: "unknown",
        });
      }
      yield* record("blocked");
      yield* execution.drain();
      const [waiting] = yield* sql<{ id: string; due: number; claim: string | null }>`
        SELECT delivery_id AS id, due_mono_ms AS due, claim_generation AS claim
        FROM exodus_observation_deliveries WHERE status = 'pending'
      `;
      expect(waiting).toBeDefined();
      expect(waiting?.claim).toBeNull();
      expect(waiting?.due).toBeGreaterThan(blockedBy === "concurrency" ? 61_001 : 1_000);
      expect(runs).toHaveLength(blockedBy === "concurrency" ? 1 : 0);
      yield* execution.drain();
      const hint = (yield* ObservationExecutionDueHint)!;
      const stableVersion = yield* hint.version;
      yield* execution.drain();
      expect(yield* hint.version).toBe(stableVersion);
      if (blockedBy === "concurrency") {
        expect(yield* store.runEnded(runs[0]!, "completed", null, {})).toBe(true);
      } else {
        yield* recordUsageCostInTx({
          ...initialCost,
          costUnits: 1,
          costState: "known",
        });
      }
      expect(yield* hint.version).toBeGreaterThan(stableVersion);
      yield* execution.drain();
      yield* execution.drain();
      expect(runs).toHaveLength(blockedBy === "concurrency" ? 2 : 1);
      expect((yield* readObservationDeliveryInTx(waiting!.id))?.status).toBe("admitted");
    }).pipe(
      Effect.provideService(ObservationExecutionDueHint, DueHint.make()),
      Effect.provide(claimRuntime),
      Effect.scoped,
    ),
);

it.effect.each([
  { eventHandling: "latest" as const, offlineCatchupEnabled: true, superseded: true },
  { eventHandling: "each" as const, offlineCatchupEnabled: true, superseded: false },
  { eventHandling: "latest" as const, offlineCatchupEnabled: false, superseded: false },
])(
  "supersedes only the explicitly authorized latest schedule: $eventHandling $offlineCatchupEnabled",
  ({ eventHandling, offlineCatchupEnabled, superseded }) =>
    Effect.gen(function* () {
      const { sql, record } = yield* fixture("project", false, 0, 0, null, {
        eventHandling,
        offlineCatchupEnabled,
      });
      const first = yield* record("first-latest-policy");
      const second = yield* record("second-latest-policy");
      const idFor = (eventId: string) => sql<{ id: string }>`
        SELECT delivery_id AS id FROM exodus_observation_deliveries
        WHERE status = 'pending' AND json_extract(event_ids_json, '$[0]') = ${eventId}
      `;
      const [older] = yield* idFor(first.event.eventId);
      const [newer] = yield* idFor(second.event.eventId);
      expect(older?.id).toBeDefined();
      expect(newer?.id).toBeDefined();
      const firstClaim = yield* sql.withTransaction(readClaim(older!.id));
      if (superseded)
        expect(firstClaim).toMatchObject({
          kind: "refused",
          status: "expired",
          reason: "A newer scheduled event supersedes this latest-state delivery",
        });
      else expect(firstClaim?.kind).toBe("ready");
      expect((yield* sql.withTransaction(readClaim(newer!.id)))?.kind).toBe("ready");
    }).pipe(Effect.provide(claimRuntime)),
);

it.effect(
  "never parks or replays a durable Worker refusal when a budget changes during admission",
  () =>
    Effect.gen(function* () {
      const { sql, record } = yield* fixture("project", false, 0, 0, 1);
      let calls = 0;
      const execution = makeObservationExecution({
        work: {
          startWorker: (request) =>
            Effect.gen(function* () {
              calls++;
              // Controlled admission port returns the business rejection which
              // is already recorded by the true command-admission contract.
              yield* recordUsageCostInTx({
                runId: "spent-during-admission",
                attemptId: "",
                botId,
                providerInstanceId: "pi-fixture",
                occurredAt: DateTime.formatIso(yield* DateTime.now),
                inputTokens: null,
                outputTokens: null,
                tokenState: "unknown",
                costUnits: 1,
                costState: "known",
              }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              return {
                requestId: request.requestId,
                receiptId: ReceiptId.make("budget-race-refusal"),
                command: InternalStartWorkerCommand,
                createdAt: IsoDateTime.make(DateTime.formatIso(yield* DateTime.now)),
                outcome: { kind: "error", error: { _tag: "permission_denied" } },
              } satisfies StartWorkerReceipt;
            }),
        },
      });
      yield* record("budget-race");
      const [pending] = yield* sql<{ id: string }>`
      SELECT delivery_id AS id FROM exodus_observation_deliveries WHERE status = 'pending'
    `;
      yield* execution.dispatch(pending!.id);
      yield* execution.dispatch(pending!.id);
      expect(calls).toBe(1);
      expect((yield* readObservationDeliveryInTx(pending!.id))?.status).toBe("denied_auth");
    }).pipe(Effect.provide(claimRuntime)),
);
