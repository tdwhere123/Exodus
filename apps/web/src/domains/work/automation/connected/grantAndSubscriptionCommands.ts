import {
  makeGrantSourceDisclosureEnvelope,
  makeRevokeSourceDisclosureEnvelope,
} from "@exodus/client-runtime/access";
import {
  makePutAutomationGrantEnvelope,
  makeRevokeAutomationGrantEnvelope,
  selectAutomationGrants,
} from "@exodus/client-runtime/automation";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  makeCreateObservationSubscriptionEnvelope,
  makeDeleteObservationSubscriptionEnvelope,
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
  makeUpdateObservationSubscriptionEnvelope,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  AutomationAudience,
  AutomationGrant,
  AutomationGrantCeiling,
  SourceDisclosureGrant,
} from "@exodus/contracts/automation";
import {
  forgeSourceKind,
  type ObservationInstant,
  type ObservationRule,
  type ObservationSourceKind,
  type ObservationSubscription,
  type ScheduledTaskSchedule,
} from "@exodus/contracts/observation";
import {
  AutomationGrantId,
  NonNegativeInt,
  PositiveInt,
  type BotId,
  type ObservationRuleId,
  type ObservationSubscriptionId,
  type ProjectId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { isValidReportTargetConversation, type AutomationCommandPlan } from "./automationCommands";

export const CANONICAL_OBSERVATION_SOURCE_KINDS: readonly ObservationSourceKind[] = [
  "builtin.schedule",
  "builtin.webhook",
  "builtin.pull-request",
  "builtin.issue",
  "builtin.host-perception",
  "builtin.workflow",
];

const LANDED_ENVIRONMENT_SOURCE_KINDS: readonly ObservationSourceKind[] = [
  "builtin.workspace-files",
  "external.news",
];

const ALL_GRANT_TRIGGER_KINDS: readonly ObservationSourceKind[] = [
  ...CANONICAL_OBSERVATION_SOURCE_KINDS,
  ...LANDED_ENVIRONMENT_SOURCE_KINDS,
  "schedule",
  "webhook",
  "pull_request",
  "issue",
  "host_perception",
  "workflow",
];

export function buildDefaultAutomationGrantCeiling(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
}): AutomationGrantCeiling {
  const audiences: AutomationAudience[] = [
    { kind: "user_private" },
    { kind: "bot_private", botId: input.botId },
    ...(input.projectId !== null ? [{ kind: "project" as const, projectId: input.projectId }] : []),
    ...Object.values(input.domainState.rooms).map((room) => ({
      kind: "room" as const,
      roomId: room.roomId,
    })),
  ];

  const reportConversationIds = Object.values(input.domainState.conversations)
    .filter((conversation) =>
      isValidReportTargetConversation(input.domainState, conversation.conversationId),
    )
    .map((conversation) => conversation.conversationId);

  return {
    schemaVersion: 1,
    sourceSelectors: [
      { ownerKind: "user_private" },
      { ownerKind: "bot_private", botId: input.botId },
      ...(input.projectId !== null
        ? [{ ownerKind: "project" as const, projectId: input.projectId }]
        : []),
      ...Object.values(input.domainState.rooms).map((room) => ({
        ownerKind: "room" as const,
        roomId: room.roomId,
      })),
    ],
    triggers: [...ALL_GRANT_TRIGGER_KINDS],
    allowedActions: audiences.map((audience) => ({
      schemaVersion: 1,
      executorKind: "bot_worker",
      toolIds: [],
      audience,
    })),
    allowedToolIds: [],
    runtimeCeiling: { maxRuntimeMode: "auto-accept-edits" },
    allowedAudiences: audiences,
    allowedReportConversationIds: reportConversationIds,
    minIntervalMs: NonNegativeInt.make(0),
    quotaWindowMs: PositiveInt.make(3_600_000),
    maxRunsPerWindow: PositiveInt.make(30),
    maxCostUnitsPerWindow: null,
    maxConcurrency: PositiveInt.make(2),
    maxDepth: NonNegativeInt.make(2),
    maxFanOut: PositiveInt.make(4),
    allowWebhook: true,
    allowOfflineCatchup: false,
  };
}

export function buildApproveContinuousGrantPlan(
  domainState: DomainProjectionState,
  observationState: ObservationProjectionState,
  input: {
    readonly requestId: string;
    readonly botId: BotId;
    readonly projectId?: ProjectId | null | undefined;
    readonly grantId?: AutomationGrantId | undefined;
    readonly ceiling?: AutomationGrantCeiling | undefined;
  },
): AutomationCommandPlan {
  const bot = selectBotById(domainState, input.botId);
  if (!bot || bot.lifecycle !== "active") {
    return {
      kind: "invalid",
      reason: "bot_inactive",
      message: m(msg("Only active Bots can receive continuous execution grants.")),
    };
  }

  const projectId = input.projectId ?? null;
  const existing = selectAutomationGrants(observationState, {
    ...(input.grantId ? {} : { forRuleId: null }),
    botId: input.botId,
    includeRevoked: true,
  }).find((grant) =>
    input.grantId ? grant.grantId === input.grantId : grant.projectId === projectId,
  );
  const grantId =
    input.grantId ??
    existing?.grantId ??
    AutomationGrantId.make(`grant:${input.botId}:${projectId ?? "global"}`);

  return {
    kind: "ready",
    envelope: makePutAutomationGrantEnvelope({
      requestId: input.requestId,
      expectedVersion: existing?.revision ?? null,
      grantId,
      botId: input.botId,
      projectId,
      ceiling:
        input.ceiling ??
        buildDefaultAutomationGrantCeiling({ domainState, botId: input.botId, projectId }),
    }),
  };
}

export function buildWorkflowGrantPlan(
  domainState: DomainProjectionState,
  observationState: ObservationProjectionState,
  rule: ObservationRule,
  requestId: string,
): AutomationCommandPlan {
  const source = observationState.subscriptions[rule.subscriptionId];
  const action = rule.pendingProposal?.proposedAction ?? rule.action;
  const { audience, workflowVersion } = action;
  const { workflowName, responsibleBotId } = rule;
  if (
    !source ||
    !responsibleBotId ||
    !workflowVersion ||
    !workflowName ||
    action.executorKind !== "deterministic_workflow" ||
    rule.status !== "awaiting_approval"
  ) {
    return {
      kind: "invalid",
      reason: "workflow_unavailable",
      message: m(msg("Choose a registered workflow version.")),
    };
  }
  const owner =
    source.ownerKind === "project"
      ? { ownerKind: source.ownerKind, projectId: source.ownerId as ProjectId }
      : source.ownerKind === "room"
        ? { ownerKind: source.ownerKind, roomId: source.ownerId as RoomId }
        : source.ownerKind === "bot_private"
          ? { ownerKind: source.ownerKind, botId: source.ownerId as BotId }
          : { ownerKind: source.ownerKind };
  const target = action.reportTargetConversationId ?? rule.reportTargetConversationId;
  return buildApproveContinuousGrantPlan(domainState, observationState, {
    requestId,
    botId: responsibleBotId,
    projectId: rule.targetProjectId,
    grantId: AutomationGrantId.make(requestId),
    ceiling: {
      schemaVersion: 1,
      sourceSelectors: [
        {
          ...owner,
          sourceKind: source.sourceKind,
          subscription: {
            subscriptionId: source.subscriptionId,
            ruleId: rule.ruleId,
            targetKey: source.targetKey,
            filterDigest: source.filterDigest,
          },
        },
      ],
      triggers: [source.sourceKind],
      allowedActions: [
        {
          schemaVersion: 1,
          executorKind: "deterministic_workflow",
          workflowName,
          workflowVersion,
          audience,
        },
      ],
      allowedToolIds: [],
      allowedAudiences: [audience],
      allowedReportConversationIds: target ? [target] : [],
      runtimeCeiling: { maxRuntimeMode: "approval-required" },
      minIntervalMs: NonNegativeInt.make(0),
      quotaWindowMs: rule.quotaWindowMs,
      maxRunsPerWindow: rule.maxWakesPerWindow,
      maxCostUnitsPerWindow: null,
      maxConcurrency: PositiveInt.make(1),
      maxDepth: NonNegativeInt.make(0),
      maxFanOut: PositiveInt.make(1),
      allowWebhook: source.sourceKind === "webhook" || source.sourceKind === "builtin.webhook",
      allowOfflineCatchup: false,
    },
  });
}

export function buildRevokeContinuousGrantPlan(
  grant: AutomationGrant,
  requestId: string,
): AutomationCommandPlan {
  if (grant.revokedAt !== null) {
    return {
      kind: "invalid",
      reason: "already_revoked",
      message: m(msg("Continuous execution grant is already revoked.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeRevokeAutomationGrantEnvelope({
      requestId,
      expectedVersion: grant.revision,
      grantId: grant.grantId,
      botId: grant.botId,
      projectId: grant.projectId,
    }),
  };
}

export function buildGrantUserPrivateDisclosurePlan(
  domainState: DomainProjectionState,
  subscription: ObservationSubscription,
  input: {
    readonly requestId: string;
    readonly targetBotId: BotId;
    readonly ruleId?: ObservationRuleId | null | undefined;
    readonly expiresAt?: ObservationInstant | null | undefined;
  },
): AutomationCommandPlan {
  if (subscription.ownerKind !== "user_private") {
    return {
      kind: "invalid",
      reason: "not_user_private",
      message: m(msg("Private disclosure grants apply only to user-private sources.")),
    };
  }
  if (subscription.status !== "active") {
    return {
      kind: "invalid",
      reason: "subscription_inactive",
      message: m(msg("Subscription must be active before granting disclosure.")),
    };
  }
  const bot = selectBotById(domainState, input.targetBotId);
  if (!bot || bot.lifecycle !== "active") {
    return {
      kind: "invalid",
      reason: "bot_inactive",
      message: m(msg("Select an active Bot to receive private source disclosure.")),
    };
  }

  return {
    kind: "ready",
    envelope: makeGrantSourceDisclosureEnvelope({
      requestId: input.requestId,
      targetBotId: input.targetBotId,
      subscriptionId: subscription.subscriptionId,
      ...(input.ruleId ? { ruleId: input.ruleId } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    }),
  };
}

export function buildRevokeUserPrivateDisclosurePlan(
  disclosure: SourceDisclosureGrant,
  requestId: string,
): AutomationCommandPlan {
  if (disclosure.revokedAt !== null) {
    return {
      kind: "invalid",
      reason: "already_revoked",
      message: m(msg("Disclosure grant is already revoked.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeRevokeSourceDisclosureEnvelope({
      requestId,
      expectedVersion: disclosure.revision,
      disclosureId: disclosure.disclosureId,
    }),
  };
}

export function buildCreateObservationSubscriptionPlan(
  domainState: DomainProjectionState,
  input: {
    readonly requestId: string;
    readonly subscriptionId?: ObservationSubscriptionId | undefined;
    readonly sourceKind: ObservationSourceKind;
    readonly targetKey: string;
    readonly ownerKind: ObservationSubscription["ownerKind"];
    readonly projectId?: ProjectId | null | undefined;
    readonly botId?: BotId | null | undefined;
    readonly roomId?: RoomId | null | undefined;
    readonly schedule?: ScheduledTaskSchedule | null | undefined;
    readonly credentialScopeKey?: string | undefined;
    readonly filterDigest?: string | undefined;
  },
): AutomationCommandPlan {
  const targetKey = input.targetKey.trim();
  if (
    forgeSourceKind(input.sourceKind) &&
    (input.ownerKind !== "project" ||
      !input.credentialScopeKey?.trim() ||
      !input.filterDigest?.trim())
  ) {
    return {
      kind: "invalid",
      reason: "forge_binding_required",
      message: m(msg("Check the project binding before saving.")),
    };
  }
  if (targetKey.length === 0) {
    return {
      kind: "invalid",
      reason: "empty_target",
      message: m(msg("Enter a subscription target or label.")),
    };
  }

  let ownerId = "user";
  let projectId: ProjectId | null = null;
  let exclusiveBotId: BotId | null = null;

  if (input.ownerKind === "project") {
    if (!input.projectId) {
      return {
        kind: "invalid",
        reason: "project_required",
        message: m(msg("Select a project for project-scoped subscriptions.")),
      };
    }
    ownerId = input.projectId;
    projectId = input.projectId;
  } else if (input.ownerKind === "bot_private") {
    if (!input.botId) {
      return {
        kind: "invalid",
        reason: "bot_required",
        message: m(msg("Select an active Bot for private Bot subscriptions.")),
      };
    }
    const bot = selectBotById(domainState, input.botId);
    if (!bot || bot.lifecycle !== "active") {
      return {
        kind: "invalid",
        reason: "bot_inactive",
        message: m(msg("Selected Bot must be active.")),
      };
    }
    ownerId = input.botId;
    exclusiveBotId = input.botId;
  } else if (input.ownerKind === "room") {
    if (!input.roomId || !domainState.rooms[input.roomId]) {
      return {
        kind: "invalid",
        reason: "room_required",
        message: m(msg("Select an active Room for Room-scoped subscriptions.")),
      };
    }
    ownerId = input.roomId;
  }

  const isScheduleSource =
    input.sourceKind === "schedule" || input.sourceKind === "builtin.schedule";
  const schedule = isScheduleSource
    ? (input.schedule ?? { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] })
    : (input.schedule ?? null);

  return {
    kind: "ready",
    envelope: makeCreateObservationSubscriptionEnvelope({
      requestId: input.requestId,
      ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
      sourceKind: input.sourceKind,
      targetKey,
      credentialScopeKey: input.credentialScopeKey?.trim() || "default",
      filterDigest: input.filterDigest?.trim() || "default",
      ownerKind: input.ownerKind,
      ownerId,
      projectId,
      ...(exclusiveBotId !== null ? { exclusiveBotId } : {}),
      ...(schedule !== null ? { schedule } : {}),
    }),
  };
}

export function buildToggleObservationSubscriptionPlan(
  subscription: ObservationSubscription,
  enabled: boolean,
  requestId: string,
): AutomationCommandPlan {
  if (subscription.status === "deleted" || subscription.status === "revoked") {
    return {
      kind: "invalid",
      reason: "subscription_terminal",
      message: m(msg("Revoked or deleted subscriptions cannot be toggled.")),
    };
  }
  const base = {
    requestId,
    expectedVersion: subscription.version,
    subscriptionId: subscription.subscriptionId,
  };
  return {
    kind: "ready",
    envelope: enabled
      ? makeResumeObservationSubscriptionEnvelope(base)
      : makePauseObservationSubscriptionEnvelope(base),
  };
}

export function buildDeleteObservationSubscriptionPlan(
  subscription: ObservationSubscription,
  requestId: string,
): AutomationCommandPlan {
  if (subscription.status === "deleted") {
    return {
      kind: "invalid",
      reason: "already_deleted",
      message: m(msg("Subscription is already deleted.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeDeleteObservationSubscriptionEnvelope({
      requestId,
      expectedVersion: subscription.version,
      subscriptionId: subscription.subscriptionId,
    }),
  };
}

export function buildUpdateObservationSubscriptionPlan(
  subscription: ObservationSubscription,
  input: {
    readonly requestId: string;
    readonly targetKey?: string | undefined;
    readonly credentialScopeKey?: string | undefined;
    readonly filterDigest?: string | undefined;
    readonly schedule?: ScheduledTaskSchedule | null | undefined;
  },
): AutomationCommandPlan {
  if (subscription.status === "deleted" || subscription.status === "revoked") {
    return {
      kind: "invalid",
      reason: "subscription_terminal",
      message: m(msg("Revoked or deleted subscriptions cannot be updated.")),
    };
  }
  const trimmedTarget = input.targetKey?.trim();
  if (trimmedTarget !== undefined && trimmedTarget.length === 0) {
    return {
      kind: "invalid",
      reason: "empty_target",
      message: m(msg("Subscription target cannot be empty.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeUpdateObservationSubscriptionEnvelope({
      requestId: input.requestId,
      expectedVersion: subscription.version,
      subscriptionId: subscription.subscriptionId,
      ...(trimmedTarget !== undefined ? { targetKey: trimmedTarget } : {}),
      ...(input.credentialScopeKey !== undefined
        ? { credentialScopeKey: input.credentialScopeKey }
        : {}),
      ...(input.filterDigest !== undefined ? { filterDigest: input.filterDigest } : {}),
      ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
    }),
  };
}
