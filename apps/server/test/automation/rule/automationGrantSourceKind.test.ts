import { assert, it } from "@effect/vitest";
import {
  AutomationGrantId,
  BotId,
  ConversationId,
  EntityVersion,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS as builtins } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";

import { evaluateAutomationGrant } from "../../../src/automation/rule/automationRuleActivation.ts";

const at = "2026-11-26T00:00:00.000Z";
const botId = BotId.make("bot-grant");
const projectId = ProjectId.make("project-grant");
const conversationId = ConversationId.make("conversation-grant");

const evaluated = (subscriptionKind: string, trigger: string, allowWebhook: boolean) =>
  evaluateAutomationGrant({
    liveSourceRead: true,
    projectGranted: true,
    effectiveToolIds: [],
    intervalMs: 60_000,
    subscription: {
      subscriptionId: ObservationSubscriptionId.make("sub-grant"),
      sourceKind: subscriptionKind,
      targetKey: "repo",
      credentialScopeKey: projectId,
      filterDigest: "all",
      ownerKind: "project",
      ownerId: projectId,
      projectId,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      version: EntityVersion.make(1),
      createdAt: at,
      updatedAt: at,
    },
    rule: {
      responsibleBotId: botId,
      targetProjectId: projectId,
      executorKind: "bot_worker" as const,
      workflowName: null,
      action: {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Watch",
        params: {},
        toolIds: [],
        audience: { kind: "bot_private" as const, botId },
        reportTargetConversationId: conversationId,
      },
      reportTargetConversationId: conversationId,
      offlineCatchupEnabled: false,
      maxWakesPerWindow: PositiveInt.make(5),
      quotaWindowMs: PositiveInt.make(60_000),
    },
    grant: {
      grantId: AutomationGrantId.make("grant"),
      botId,
      projectId,
      ceiling: {
        schemaVersion: 1,
        sourceSelectors: [{ ownerKind: "project", projectId, sourceKind: trigger }],
        triggers: [trigger],
        allowedActions: [
          {
            schemaVersion: 1,
            executorKind: "bot_worker",
            toolIds: [],
            audience: { kind: "bot_private", botId },
          },
        ],
        allowedToolIds: [],
        allowedAudiences: [{ kind: "bot_private", botId }],
        allowedReportConversationIds: [conversationId],
        runtimeCeiling: { maxRuntimeMode: "approval-required" },
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 5,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 1,
        maxDepth: 1,
        maxFanOut: 1,
        allowWebhook,
        allowOfflineCatchup: false,
      },
      revision: Revision.make(1),
      revokedAt: null,
      commandRequestId: RequestId.make("eval"),
      createdAt: at,
      updatedAt: at,
    },
  });

it.effect("matches webhook grants across the legacy and canonical source kind", () =>
  Effect.sync(() => {
    const matched = evaluated("webhook", builtins.webhook, true);
    assert.equal(matched.source, true);
    assert.equal(matched.execution, true);
    assert.equal(matched.cadence, true);
    const reverse = evaluated(builtins.webhook, "webhook", true);
    assert.equal(reverse.source, true);
    assert.equal(reverse.execution, true);
    assert.equal(evaluated("webhook", builtins.webhook, false).cadence, false);
    assert.equal(evaluated(builtins.webhook, "webhook", false).cadence, false);
  }),
);
