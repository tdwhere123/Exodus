import { currentRuleProposal } from "./automationCommands";
import { selectDisclosureGrants } from "@exodus/client-runtime/access";
import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  emptyObservationProjectionState,
  selectObservationCursorHealth,
  selectObservationRules,
  selectObservationSubscriptions,
  selectSubscriptionsWithHistoryGap,
  type ObservationCursorHealthView,
  type ObservationGapSummary,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type {
  AutomationExecutorKind,
  AutomationGrant,
  AutomationRuleProposal,
  SourceDisclosureGrant,
} from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import type {
  Bot,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";
import type { AutomationLastRunStatus, AutomationRuleSummary } from "../automationTypes";
import {
  formatSourceKindLabel,
  formatSubscriptionScheduleLabel,
  mapDeliveryToLastRunStatus,
  resolveContinuousGrantState,
  resolveReportTarget,
  resolveRuleDisclosureState,
  selectActiveAutomationBots,
  selectAutomationReportTargets,
  selectLatestDelivery,
  subscriptionResponsibleBotId,
  type AutomationBotOption,
  type AutomationProjectOption,
  type AutomationReportTargetOption,
  type ContinuousExecutionGrantStatus,
  type DisclosureGrantStatus,
  type ResolvedReportTarget,
} from "./automationDisplayHelpers";

export {
  buildApproveAutomationProposalPlan,
  buildCreateAutomationRulePlan,
  buildDeleteAutomationRulePlan,
  buildRejectAutomationProposalPlan,
  buildToggleAutomationRulePlan,
  buildUpdateAutomationRulePlan,
  buildUpdateReportTargetPlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  validateAutomationRuleInput,
  type AutomationCommandOutcome,
  type AutomationCommandPlan,
} from "./automationCommands";
export {
  buildApproveContinuousGrantPlan,
  buildCreateObservationSubscriptionPlan,
  buildDefaultAutomationGrantCeiling,
  buildDeleteObservationSubscriptionPlan,
  buildGrantUserPrivateDisclosurePlan,
  buildRevokeContinuousGrantPlan,
  buildRevokeUserPrivateDisclosurePlan,
  buildToggleObservationSubscriptionPlan,
  buildUpdateObservationSubscriptionPlan,
} from "./grantAndSubscriptionCommands";
export {
  formatSourceKindLabel,
  formatSubscriptionScheduleLabel,
  selectActiveAutomationBots,
  selectAutomationReportTargets,
  type AutomationBotOption,
  type AutomationProjectOption,
  type AutomationReportTargetOption,
  type ContinuousExecutionGrantStatus,
  type DisclosureGrantStatus,
  type ResolvedReportTarget,
};

export interface ProjectedAutomationRule {
  readonly kind: "rule";
  readonly id: ObservationRuleId;
  readonly ruleId: ObservationRuleId;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly subscription: ObservationSubscription | null;
  readonly rule: ObservationRule;
  readonly title: string;
  readonly executorKind: AutomationExecutorKind;
  readonly responsibleBotId: BotId | null;
  readonly responsibleBotName: string | null;
  readonly responsibleBotActive: boolean;
  readonly lifecycleState: ObservationRule["status"];
  readonly enabled: boolean;
  readonly scheduleSummary: string;
  readonly lastRunStatus: AutomationLastRunStatus;
  readonly lastRunLabel: string | null;
  readonly pendingApprovalId: RequestId | null;
  readonly pendingProposal: AutomationRuleProposal | null;
  readonly continuousGrantStatus: ContinuousExecutionGrantStatus;
  readonly continuousGrant: AutomationGrant | null;
  readonly matchingActiveGrants: ReadonlyArray<AutomationGrant>;
  readonly disclosureStatus: DisclosureGrantStatus;
  readonly disclosureGrant: SourceDisclosureGrant | null;
  readonly reportTarget: ResolvedReportTarget | null;
  readonly historyGap: boolean;
  readonly historyGapReason: string | null;
  readonly summary: AutomationRuleSummary;
}

export interface ProjectedObservationSubscription {
  readonly kind: "subscription";
  readonly id: ObservationSubscriptionId;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly subscription: ObservationSubscription;
  readonly title: string;
  readonly responsibleBotId: BotId | null;
  readonly responsibleBotName: string | null;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly status: ObservationSubscription["status"];
  readonly lifecycleState: "active" | "paused" | "revoked";
  readonly enabled: boolean;
  readonly scheduleSummary: string;
  readonly cursorHealth: ObservationCursorHealthView;
  readonly historyGap: boolean;
  readonly historyGapReason: string | null;
  readonly lastRunStatus: AutomationLastRunStatus;
  readonly lastRunLabel: string | null;
  readonly disclosureGrants: ReadonlyArray<SourceDisclosureGrant>;
  readonly summary: AutomationRuleSummary;
}

export interface BotAutomationGroup {
  readonly kind: "bot";
  readonly botId: BotId;
  readonly botName: string;
  readonly botAvatar: string | null;
  readonly botLifecycle: Bot["lifecycle"] | "missing";
  readonly botActive: boolean;
  readonly portraitSrc?: string | undefined;
  readonly rules: ReadonlyArray<ProjectedAutomationRule>;
  readonly subscriptions: ReadonlyArray<ProjectedObservationSubscription>;
  readonly summaries: ReadonlyArray<AutomationRuleSummary>;
  readonly continuousGrants: ReadonlyArray<AutomationGrant>;
  readonly activeContinuousGrant: AutomationGrant | null;
  readonly disclosureGrants: ReadonlyArray<SourceDisclosureGrant>;
  readonly pendingApprovalCount: number;
}

export interface UnassignedAutomationGroup {
  readonly kind: "unassigned";
  readonly label: string;
  readonly deterministicRules: ReadonlyArray<ProjectedAutomationRule>;
  readonly standaloneSubscriptions: ReadonlyArray<ProjectedObservationSubscription>;
  readonly summaries: ReadonlyArray<AutomationRuleSummary>;
}

export interface GlobalAutomationsGroupedByBot {
  readonly botGroups: ReadonlyArray<BotAutomationGroup>;
  readonly unassignedGroup: UnassignedAutomationGroup;
  readonly allRuleSummaries: ReadonlyArray<AutomationRuleSummary>;
  readonly historyGaps: ReadonlyArray<ObservationGapSummary>;
  readonly activeBots: ReadonlyArray<AutomationBotOption>;
  readonly reportTargets: ReadonlyArray<AutomationReportTargetOption>;
}

function projectRule(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly rule: ObservationRule;
  readonly resolve: MessageResolver;
  readonly nowMs: number;
}): ProjectedAutomationRule {
  const { domainState, observationState, rule, resolve, nowMs } = input;
  const subscription = observationState.subscriptions[rule.subscriptionId];
  const bot =
    rule.responsibleBotId === null ? undefined : selectBotById(domainState, rule.responsibleBotId);
  const cursorHealth = selectObservationCursorHealth(observationState, rule.subscriptionId);
  const latestDelivery = selectLatestDelivery(observationState, (d) => d.ruleId === rule.ruleId);
  const pendingProposal = currentRuleProposal(rule);
  const pendingApprovalId = pendingProposal?.requestId ?? null;
  const grantState = resolveContinuousGrantState(observationState, rule);
  const disclosureState = resolveRuleDisclosureState(observationState, rule, subscription, nowMs);
  const rawReportTarget =
    rule.action.reportTargetConversationId ?? rule.reportTargetConversationId ?? null;
  const reportTarget = resolveReportTarget(domainState, rawReportTarget, resolve);
  const scheduleSummary = formatSubscriptionScheduleLabel(subscription, resolve);
  const lastRunStatus = mapDeliveryToLastRunStatus(latestDelivery);
  const proposal = pendingProposal?.proposedAction;

  const summary: AutomationRuleSummary = {
    id: rule.ruleId,
    title: rule.action.subject,
    proposedEventHandlingLabel:
      proposal?.executorKind === "bot_worker" &&
      proposal.eventHandling !== rule.action.eventHandling
        ? resolve(
            proposal.eventHandling === "each"
              ? msg("Check each event")
              : proposal.eventHandling === "latest"
                ? msg("Check latest state")
                : msg("Look up as needed"),
          )
        : undefined,
    matterId: rule.action.matterId,
    proposedMatterId:
      proposal && proposal.matterId !== rule.action.matterId
        ? (proposal.matterId ?? null)
        : undefined,
    kind: "rule",
    responsibleBotId: rule.responsibleBotId,
    responsibleBotName: bot?.name ?? rule.responsibleBotId,
    scheduleSummary,
    enabled: rule.status === "active",
    lifecycleState: rule.status,
    historyGap: cursorHealth.hasHistoryGap,
    lastRunStatus,
    lastRunLabel: null,
    pendingApprovalId,
  };

  return {
    kind: "rule",
    id: rule.ruleId,
    ruleId: rule.ruleId,
    subscriptionId: rule.subscriptionId,
    subscription: subscription ?? null,
    rule,
    title: rule.action.subject,
    executorKind: rule.executorKind,
    responsibleBotId: rule.responsibleBotId,
    responsibleBotName: bot?.name ?? rule.responsibleBotId,
    responsibleBotActive: bot !== undefined && bot.lifecycle === "active",
    lifecycleState: rule.status,
    enabled: rule.status === "active",
    scheduleSummary,
    lastRunStatus,
    lastRunLabel: null,
    pendingApprovalId,
    pendingProposal,
    continuousGrantStatus: grantState.status,
    continuousGrant: grantState.grant,
    matchingActiveGrants: grantState.matchingActiveGrants,
    disclosureStatus: disclosureState.status,
    disclosureGrant: disclosureState.grant,
    reportTarget,
    historyGap: cursorHealth.hasHistoryGap,
    historyGapReason: cursorHealth.gapReason,
    summary,
  };
}

function projectSubscription(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly subscription: ObservationSubscription;
  readonly resolve: MessageResolver;
}): ProjectedObservationSubscription {
  const { domainState, observationState, subscription, resolve } = input;
  const responsibleBotId = subscriptionResponsibleBotId(subscription);
  const bot = responsibleBotId === null ? undefined : selectBotById(domainState, responsibleBotId);
  const cursorHealth = selectObservationCursorHealth(observationState, subscription.subscriptionId);
  const latestDelivery = selectLatestDelivery(
    observationState,
    (d) => d.subscriptionId === subscription.subscriptionId && d.ruleId === null,
  );
  const scheduleSummary = formatSubscriptionScheduleLabel(subscription, resolve);
  const lastRunStatus = mapDeliveryToLastRunStatus(latestDelivery);
  const lifecycleState: "active" | "paused" | "revoked" =
    subscription.status === "paused"
      ? "paused"
      : subscription.status === "revoked"
        ? "revoked"
        : "active";
  const disclosureGrants = selectDisclosureGrants(observationState, {
    subscriptionId: subscription.subscriptionId,
    includeRevoked: true,
  });

  const title = subscription.targetKey || formatSourceKindLabel(subscription.sourceKind, resolve);
  const summary: AutomationRuleSummary = {
    id: subscription.subscriptionId,
    title,
    kind: "subscription",
    responsibleBotId,
    responsibleBotName: bot?.name ?? responsibleBotId,
    scheduleSummary,
    enabled: subscription.status === "active",
    lifecycleState,
    historyGap: cursorHealth.hasHistoryGap,
    lastRunStatus,
    lastRunLabel: null,
  };

  return {
    kind: "subscription",
    id: subscription.subscriptionId,
    subscriptionId: subscription.subscriptionId,
    subscription,
    title,
    responsibleBotId,
    responsibleBotName: bot?.name ?? responsibleBotId,
    ownerKind: subscription.ownerKind,
    status: subscription.status,
    lifecycleState,
    enabled: subscription.status === "active",
    scheduleSummary,
    cursorHealth,
    historyGap: cursorHealth.hasHistoryGap,
    historyGapReason: cursorHealth.gapReason,
    lastRunStatus,
    lastRunLabel: null,
    disclosureGrants,
    summary,
  };
}

interface AutomationListOptions {
  readonly resolve?: MessageResolver;
  readonly nowMs?: number;
  readonly search?: string;
}

function matchesAutomation(search = "") {
  const term = search.trim().toLowerCase();
  return (item: ProjectedAutomationRule | ProjectedObservationSubscription) => {
    if (!term) return true;
    const { title, responsibleBotName, scheduleSummary } = item.summary;
    return [
      title,
      responsibleBotName,
      scheduleSummary,
      item.subscription?.targetKey,
      item.kind === "rule" ? item.rule.workflowName : item.subscription.sourceKind,
    ].some((value) => value?.toLowerCase().includes(term));
  };
}

/** Single source of truth for automations attributed strictly to `responsibleBotId`. */
export function selectAutomationsByResponsibleBot(
  domainState: DomainProjectionState = emptyDomainProjectionState,
  observationState: ObservationProjectionState = emptyObservationProjectionState,
  botId: BotId,
  options?: AutomationListOptions,
): BotAutomationGroup {
  const resolve = options?.resolve ?? m;
  const nowMs = options?.nowMs ?? Date.now();
  const bot = selectBotById(domainState, botId);
  const portrait = resolveNeighborPortrait(bot?.avatar, "headshot");

  const matches = matchesAutomation(options?.search);
  const rules = selectObservationRules(observationState, { responsibleBotId: botId })
    .map((rule) => projectRule({ domainState, observationState, rule, resolve, nowMs }))
    .filter(matches);
  const subscriptions = selectObservationSubscriptions(observationState)
    .filter((sub) => subscriptionResponsibleBotId(sub) === botId)
    .map((subscription) =>
      projectSubscription({ domainState, observationState, subscription, resolve }),
    )
    .filter(matches);
  const continuousGrants = selectAutomationGrants(observationState, {
    forRuleId: null,
    botId,
    includeRevoked: true,
  });
  const disclosureGrants = selectDisclosureGrants(observationState, {
    targetBotId: botId,
    includeRevoked: true,
  });

  return {
    kind: "bot",
    botId,
    botName: bot?.name ?? botId,
    botAvatar: bot?.avatar ?? null,
    botLifecycle: bot?.lifecycle ?? "missing",
    botActive: bot !== undefined && bot.lifecycle === "active",
    ...(portrait.src ? { portraitSrc: portrait.src } : {}),
    rules,
    subscriptions,
    summaries: [...rules.map((r) => r.summary), ...subscriptions.map((s) => s.summary)],
    continuousGrants,
    activeContinuousGrant: continuousGrants.find((g) => g.revokedAt === null) ?? null,
    disclosureGrants,
    pendingApprovalCount: rules.filter((r) => r.pendingApprovalId !== null).length,
  };
}

export function selectGlobalAutomationsGroupedByBot(
  domainState: DomainProjectionState = emptyDomainProjectionState,
  observationState: ObservationProjectionState = emptyObservationProjectionState,
  options?: AutomationListOptions,
): GlobalAutomationsGroupedByBot {
  const resolve = options?.resolve ?? m;
  const nowMs = options?.nowMs ?? Date.now();

  const allRules = selectObservationRules(observationState);
  const allSubscriptions = selectObservationSubscriptions(observationState);

  const botIdSet = new Set<BotId>();
  for (const rule of allRules) {
    if (rule.responsibleBotId !== null) botIdSet.add(rule.responsibleBotId);
  }
  for (const sub of allSubscriptions) {
    const ownerBotId = subscriptionResponsibleBotId(sub);
    if (ownerBotId !== null) botIdSet.add(ownerBotId);
  }
  for (const grant of Object.values(observationState.automationGrants)) {
    botIdSet.add(grant.botId);
  }
  for (const disclosure of Object.values(observationState.disclosureGrants)) {
    botIdSet.add(disclosure.targetBotId);
  }

  const matches = matchesAutomation(options?.search);
  const botGroups = [...botIdSet]
    .map((botId) =>
      selectAutomationsByResponsibleBot(domainState, observationState, botId, options),
    )
    .filter((group) => !options?.search?.trim() || group.summaries.length > 0)
    .sort((left, right) => {
      if (left.botActive !== right.botActive) return left.botActive ? -1 : 1;
      return left.botName.localeCompare(right.botName) || left.botId.localeCompare(right.botId);
    });

  const deterministicRules = allRules
    .filter((rule) => rule.responsibleBotId === null)
    .map((rule) => projectRule({ domainState, observationState, rule, resolve, nowMs }))
    .filter(matches);

  const standaloneSubscriptions = allSubscriptions
    .filter((sub) => subscriptionResponsibleBotId(sub) === null)
    .map((subscription) =>
      projectSubscription({ domainState, observationState, subscription, resolve }),
    )
    .filter(matches);

  const unassignedSummaries = [
    ...deterministicRules.map((r) => r.summary),
    ...standaloneSubscriptions.map((s) => s.summary),
  ];

  const unassignedGroup: UnassignedAutomationGroup = {
    kind: "unassigned",
    label: resolve(msg("No responsible Bot")),
    deterministicRules,
    standaloneSubscriptions,
    summaries: unassignedSummaries,
  };

  const allRuleSummaries: AutomationRuleSummary[] = [
    ...botGroups.flatMap((group) => group.summaries),
    ...unassignedSummaries,
  ];

  return {
    botGroups,
    unassignedGroup,
    allRuleSummaries,
    historyGaps: selectSubscriptionsWithHistoryGap(observationState),
    activeBots: selectActiveAutomationBots(domainState),
    reportTargets: selectAutomationReportTargets(domainState, resolve),
  };
}
