import {
  makeConfirmAutomationProposalEnvelope,
  makeCreateAutomationRuleEnvelope,
  makePauseAutomationRuleEnvelope,
  makeRejectAutomationProposalEnvelope,
  makeResumeAutomationRuleEnvelope,
  makeRevokeAutomationRuleEnvelope,
  makeUpdateAutomationRuleEnvelope,
} from "@exodus/client-runtime/automation";
import { selectBotById } from "@exodus/client-runtime/bot";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  AutomationAudience,
  AutomationExecutorKind,
  AutomationRuleAction,
} from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  PositiveInt,
  RequestId,
  type AutomationGrantId,
  type BotId,
  type ConversationId,
  type ObservationRuleId,
  type ObservationSubscriptionId,
  type ProjectId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { randomUUID } from "~/host/identity/clientIds";

export type AutomationCommandPlan<E extends CommandEnvelope = CommandEnvelope> =
  | { readonly kind: "ready"; readonly envelope: E }
  | { readonly kind: "invalid"; readonly reason: string; readonly message: string };

export type AutomationCommandOutcome<T = unknown> =
  | { readonly kind: "accepted"; readonly receipt: CommandReceipt; readonly value: T }
  | {
      readonly kind: "error";
      readonly reason: "rejected" | "transport_failure" | "unknown_outcome" | "not_connected";
      readonly errorTag?: CommandError["_tag"];
      readonly receipt?: CommandReceipt;
      readonly message: string;
    };

const COMMAND_ERROR_MESSAGES: Record<CommandError["_tag"], string> = {
  version_conflict: msg("Automation state changed elsewhere. Refresh and try again."),
  target_invalidated: msg("Target Bot, subscription, or conversation is no longer valid."),
  permission_denied: msg("Permission denied for this automation action."),
  configuration_unavailable: msg("Requested automation configuration is unavailable."),
  request_conflict: msg("A conflicting request is already in flight."),
  unknown_outcome: msg("Command outcome is unknown. Check current status before retrying."),
  PersonaDocumentTooLargeError: msg("Payload exceeds the allowed size."),
  PersonaIntegrityError: msg("Integrity check failed for this request."),
  internal_fault: msg("Host environment reported an internal error."),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isValidReportTargetConversation(
  domainState: DomainProjectionState,
  conversationId: ConversationId,
): boolean {
  const conversation = domainState.conversations[conversationId];
  if (!conversation) return false;
  if (conversation.kind === "main") {
    const bot = domainState.bots[conversation.botId];
    return bot !== undefined && bot.lifecycle === "active";
  }
  if (conversation.kind === "room") {
    return domainState.rooms[conversation.roomId] !== undefined;
  }
  return false;
}

function resolveDefaultRuleAudience(input: {
  readonly subscription: ObservationSubscription;
  readonly responsibleBotId: BotId | null;
  readonly targetProjectId: ProjectId | null;
}): AutomationAudience {
  if (input.targetProjectId !== null) {
    return { kind: "project", projectId: input.targetProjectId };
  }
  if (input.subscription.ownerKind === "room") {
    return { kind: "room", roomId: input.subscription.ownerId as RoomId };
  }
  if (input.responsibleBotId !== null) {
    return { kind: "bot_private", botId: input.responsibleBotId };
  }
  return { kind: "user_private" };
}

export function validateAutomationRuleInput(
  domainState: DomainProjectionState,
  input: {
    readonly title: string;
    readonly executorKind: AutomationExecutorKind;
    readonly responsibleBotId: BotId | null;
    readonly workflowName?: string | null | undefined;
    readonly workflowVersion?: number | undefined;
    readonly reportTargetConversationId?: ConversationId | null | undefined;
  },
):
  | { readonly ok: true; readonly title: string; readonly workflowName: string | null }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly message: string;
    } {
  const title = input.title.trim();
  if (title.length === 0) {
    return {
      ok: false,
      reason: "empty_title",
      message: m(msg("Enter an automation name.")),
    };
  }

  if (input.responsibleBotId === null) {
    return {
      ok: false,
      reason: "responsible_bot_required",
      message: m(msg("Select an active Bot")),
    };
  }
  const bot = selectBotById(domainState, input.responsibleBotId);
  if (!bot || bot.lifecycle !== "active") {
    return {
      ok: false,
      reason: "responsible_bot_inactive",
      message: m(msg("Selected responsible Bot must be active.")),
    };
  }

  const workflowName =
    input.executorKind === "deterministic_workflow" ? input.workflowName?.trim() || null : null;

  if (
    input.executorKind === "deterministic_workflow" &&
    (!workflowName ||
      !Number.isSafeInteger(input.workflowVersion) ||
      (input.workflowVersion ?? 0) < 1)
  )
    return {
      ok: false,
      reason: "workflow_required",
      message: m(msg("Choose a registered workflow version.")),
    };
  if (
    input.reportTargetConversationId !== undefined &&
    input.reportTargetConversationId !== null &&
    !isValidReportTargetConversation(domainState, input.reportTargetConversationId)
  ) {
    return {
      ok: false,
      reason: "invalid_report_target",
      message: m(msg("Selected report delivery target conversation is unavailable.")),
    };
  }

  return { ok: true, title, workflowName };
}

export function buildCreateAutomationRulePlan(
  domainState: DomainProjectionState,
  observationState: ObservationProjectionState,
  input: {
    readonly requestId: string;
    readonly ruleId?: ObservationRuleId | undefined;
    readonly subscriptionId: ObservationSubscriptionId;
    readonly title: string;
    readonly executorKind: AutomationExecutorKind;
    readonly responsibleBotId: BotId | null;
    readonly targetProjectId?: ProjectId | null | undefined;
    readonly workflowName?: string | null | undefined;
    readonly workflowVersion?: number | undefined;
    readonly grantId?: AutomationGrantId | null | undefined;
    readonly audience?: AutomationAudience | undefined;
    readonly reportTargetConversationId?: ConversationId | null | undefined;
    readonly params?: AutomationRuleAction["params"] | undefined;
    readonly eventHandling?: AutomationRuleAction["eventHandling"] | null;
    readonly matterId?: string | null | undefined;
  },
): AutomationCommandPlan {
  const subscription = observationState.subscriptions[input.subscriptionId];
  if (!subscription || subscription.status === "deleted" || subscription.status === "revoked") {
    return {
      kind: "invalid",
      reason: "subscription_unavailable",
      message: m(msg("Selected observation subscription is unavailable.")),
    };
  }

  const validation = validateAutomationRuleInput(domainState, {
    title: input.title,
    executorKind: input.executorKind,
    responsibleBotId: input.responsibleBotId,
    workflowName: input.workflowName,
    workflowVersion: input.workflowVersion,
    reportTargetConversationId: input.reportTargetConversationId,
  });
  if (!validation.ok) {
    return { kind: "invalid", reason: validation.reason, message: validation.message };
  }

  const targetProjectId = input.targetProjectId ?? subscription.projectId ?? null;
  const audience =
    input.audience ??
    resolveDefaultRuleAudience({
      subscription,
      responsibleBotId: input.responsibleBotId,
      targetProjectId,
    });
  if (input.executorKind === "bot_worker" && audience.kind === "restricted_work") {
    return {
      kind: "invalid",
      reason: "restricted_audience_forbidden",
      message: m(msg("Model-backed automations cannot target restricted work audience directly.")),
    };
  }

  const reportTarget = input.reportTargetConversationId ?? null;
  const action: AutomationRuleAction = {
    schemaVersion: 1,
    executorKind: input.executorKind,
    subject: validation.title,
    params: input.params ?? {},
    ...(input.executorKind === "bot_worker" && input.eventHandling
      ? { eventHandling: input.eventHandling }
      : {}),
    ...(typeof input.matterId === "string" ? { matterId: input.matterId } : {}),
    toolIds: [],
    audience,
    ...(input.executorKind === "deterministic_workflow"
      ? { workflowVersion: PositiveInt.make(input.workflowVersion!) }
      : {}),
    ...(reportTarget !== null ? { reportTargetConversationId: reportTarget } : {}),
  };

  return {
    kind: "ready",
    envelope: makeCreateAutomationRuleEnvelope({
      requestId: input.requestId,
      ...(input.ruleId ? { ruleId: input.ruleId } : {}),
      subscriptionId: input.subscriptionId,
      executorKind: input.executorKind,
      responsibleBotId: input.responsibleBotId,
      targetProjectId,
      workflowName: validation.workflowName,
      ...(input.grantId !== undefined ? { grantId: input.grantId } : {}),
      action,
      ...(reportTarget !== null ? { reportTargetConversationId: reportTarget } : {}),
    }),
  };
}

export function buildUpdateAutomationRulePlan(
  domainState: DomainProjectionState,
  rule: ObservationRule,
  input: {
    readonly requestId: string;
    readonly title: string;
    readonly eventHandling?: AutomationRuleAction["eventHandling"] | null;
    readonly matterId?: string | null | undefined;
    readonly reportTargetConversationId?: ConversationId | null | undefined;
    readonly grantId?: AutomationGrantId | null | undefined;
  },
): AutomationCommandPlan {
  if (rule.status === "revoked" || rule.status === "unbound") {
    return {
      kind: "invalid",
      reason: "rule_terminal",
      message: m(msg("Revoked or unbound automations cannot be edited.")),
    };
  }

  const validation = validateAutomationRuleInput(domainState, {
    title: input.title,
    executorKind: rule.executorKind,
    responsibleBotId: rule.responsibleBotId,
    workflowName: rule.workflowName,
    workflowVersion: rule.action.workflowVersion,
    reportTargetConversationId: input.reportTargetConversationId,
  });
  if (!validation.ok) {
    return { kind: "invalid", reason: validation.reason, message: validation.message };
  }

  const nextReportTarget =
    input.reportTargetConversationId !== undefined
      ? input.reportTargetConversationId
      : (rule.action.reportTargetConversationId ?? rule.reportTargetConversationId ?? null);

  const {
    matterId: previousMatterId,
    eventHandling: previousHandling,
    ...previousAction
  } = rule.action;
  const eventHandling = input.eventHandling === undefined ? previousHandling : input.eventHandling;
  const matterId = input.matterId === undefined ? previousMatterId : input.matterId;
  const action: AutomationRuleAction = {
    ...previousAction,
    ...(rule.executorKind === "bot_worker" && eventHandling ? { eventHandling } : {}),
    ...(typeof matterId === "string" ? { matterId } : {}),
    subject: validation.title,
    reportTargetConversationId: nextReportTarget,
  };

  return {
    kind: "ready",
    envelope: makeUpdateAutomationRuleEnvelope({
      requestId: input.requestId,
      expectedVersion: rule.version,
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
      action,
      reportTargetConversationId: nextReportTarget,
      ...(input.grantId !== undefined ? { grantId: input.grantId } : {}),
    }),
  };
}

export function buildUpdateReportTargetPlan(
  domainState: DomainProjectionState,
  rule: ObservationRule,
  targetConversationId: ConversationId | null,
  requestId: string,
): AutomationCommandPlan {
  return buildUpdateAutomationRulePlan(domainState, rule, {
    requestId,
    title: rule.action.subject,
    reportTargetConversationId: targetConversationId,
  });
}

export function buildToggleAutomationRulePlan(
  rule: ObservationRule,
  enabled: boolean,
  requestId: string,
): AutomationCommandPlan {
  if (
    rule.status === "awaiting_approval" ||
    rule.status === "revoked" ||
    rule.status === "unbound"
  ) {
    return {
      kind: "invalid",
      reason: "rule_not_toggleable",
      message: m(msg("Approve or rebind this automation before changing its run state.")),
    };
  }
  const base = {
    requestId,
    expectedVersion: rule.version,
    subscriptionId: rule.subscriptionId,
    ruleId: rule.ruleId,
  };
  return {
    kind: "ready",
    envelope: enabled
      ? makeResumeAutomationRuleEnvelope(base)
      : makePauseAutomationRuleEnvelope(base),
  };
}

export function buildDeleteAutomationRulePlan(
  rule: ObservationRule,
  requestId: string,
): AutomationCommandPlan {
  if (rule.status === "revoked") {
    return {
      kind: "invalid",
      reason: "already_revoked",
      message: m(msg("Automation rule is already revoked.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeRevokeAutomationRuleEnvelope({
      requestId,
      expectedVersion: rule.version,
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
    }),
  };
}

export function currentRuleProposal(rule: ObservationRule) {
  if (rule.status === "revoked" || rule.status === "unbound") return null;
  const proposal = rule.pendingProposal;
  return proposal?.expectedRuleVersion === rule.version ? proposal : null;
}

export function buildApproveAutomationProposalPlan(
  observationState: ObservationProjectionState,
  rule: ObservationRule,
  grantId: AutomationGrantId,
  requestId: string,
): AutomationCommandPlan {
  const proposal = currentRuleProposal(rule);
  if (!proposal) {
    return {
      kind: "invalid",
      reason: "no_pending_proposal",
      message: m(msg("This automation does not have a pending approval proposal.")),
    };
  }
  const grant = observationState.automationGrants[grantId];
  if (!grant || grant.revokedAt !== null || grant.botId !== rule.responsibleBotId) {
    return {
      kind: "invalid",
      reason: "grant_unavailable",
      message: m(msg("An active continuous execution grant for this Bot is required first.")),
    };
  }
  if (
    proposal.expectedGrantRevision !== null &&
    grant.revision !== proposal.expectedGrantRevision
  ) {
    return {
      kind: "invalid",
      reason: "grant_revision_mismatch",
      message: m(msg("Continuous execution grant revision does not match the pending proposal.")),
    };
  }

  return {
    kind: "ready",
    envelope: makeConfirmAutomationProposalEnvelope({
      requestId,
      expectedVersion: rule.version,
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
      proposalDigest: proposal.proposalDigest,
      proposalRequestId: proposal.requestId,
      grantId: grant.grantId,
      expectedGrantRevision: grant.revision,
    }),
  };
}

export function buildRejectAutomationProposalPlan(
  rule: ObservationRule,
  requestId: string,
): AutomationCommandPlan {
  const proposal = currentRuleProposal(rule);
  if (!proposal) {
    return {
      kind: "invalid",
      reason: "no_pending_proposal",
      message: m(msg("This automation does not have a pending approval proposal.")),
    };
  }
  return {
    kind: "ready",
    envelope: makeRejectAutomationProposalEnvelope({
      requestId,
      expectedVersion: rule.version,
      subscriptionId: rule.subscriptionId,
      ruleId: rule.ruleId,
      proposalDigest: proposal.proposalDigest,
      proposalRequestId: proposal.requestId,
    }),
  };
}

function formatAutomationCommandError(error: CommandError): string {
  return m(COMMAND_ERROR_MESSAGES[error._tag]);
}

export function classifyAutomationCommandResult(result: unknown): AutomationCommandOutcome {
  if (isRecord(result) && result._tag === "Failure" && "cause" in result) {
    const squashed = Cause.squash(result.cause as Cause.Cause<unknown>);
    const message = errorDisplayMessage(squashed, m);
    return {
      kind: "error",
      reason: "transport_failure",
      message: message ?? m(msg("Automation request failed. Check connection and try again.")),
    };
  }

  const candidate =
    isRecord(result) && result._tag === "Success" && "value" in result ? result.value : result;
  if (
    !isRecord(candidate) ||
    typeof candidate.command !== "string" ||
    !isRecord(candidate.outcome) ||
    typeof candidate.outcome.kind !== "string"
  ) {
    return {
      kind: "error",
      reason: "unknown_outcome",
      message: m(msg("Host returned an unconfirmed response. Check status before retrying.")),
    };
  }

  const receipt = candidate as CommandReceipt;
  if (receipt.outcome.kind === "success") {
    return { kind: "accepted", receipt, value: receipt.outcome.value };
  }

  const errorTag = receipt.outcome.error._tag;
  return {
    kind: "error",
    reason: "rejected",
    errorTag,
    receipt,
    message: formatAutomationCommandError(receipt.outcome.error),
  };
}

export function makeAutomationRequestId(): RequestId {
  return RequestId.make(randomUUID());
}
