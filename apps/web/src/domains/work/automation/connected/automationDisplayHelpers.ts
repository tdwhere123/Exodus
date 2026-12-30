import { selectDisclosureGrants } from "@exodus/client-runtime/access";
import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import type {
  ObservationDelivery,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type { BotId, ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";
import type { AutomationLastRunStatus } from "../automationTypes";
import { currentRuleProposal, isValidReportTargetConversation } from "./automationCommands";

export type ContinuousExecutionGrantStatus =
  | "granted"
  | "available_unapproved"
  | "missing"
  | "revoked"
  | "revision_mismatch"
  | "not_applicable";

export type DisclosureGrantStatus = "not_required" | "granted" | "missing" | "revoked" | "expired";

export interface ResolvedReportTarget {
  readonly conversationId: ConversationId;
  readonly kind: "main" | "room" | "unknown";
  readonly label: string;
  readonly valid: boolean;
}

export interface AutomationBotOption {
  readonly id: BotId;
  readonly name: string;
  readonly avatar: string | null;
  readonly portraitSrc?: string | undefined;
}

export interface AutomationReportTargetOption {
  readonly conversationId: ConversationId;
  readonly kind: "main" | "room";
  readonly label: string;
}

export interface AutomationProjectOption {
  readonly id: ProjectId;
  readonly title: string;
  readonly isScratch?: boolean | undefined;
}

export function formatSourceKindLabel(sourceKind: string, resolve: MessageResolver = m): string {
  switch (sourceKind) {
    case "schedule":
    case "builtin.schedule":
      return resolve(msg("Schedule"));
    case "webhook":
    case "builtin.webhook":
      return resolve(msg("Webhook"));
    case "pull_request":
    case "builtin.pull-request":
      return resolve(msg("Pull requests"));
    case "issue":
    case "builtin.issue":
      return resolve(msg("Issues"));
    case "workflow":
    case "builtin.workflow":
      return resolve(msg("Workflow"));
    case "host_perception":
    case "builtin.host-perception":
      return resolve(msg("Host perception"));
    case "builtin.workspace-files":
      return resolve(msg("Workspace files"));
    case "external.news":
      return resolve(msg("News"));
    case "external.calendar":
      return resolve(msg("Calendar"));
    case "external.mail":
      return resolve(msg("Email"));
    default:
      return sourceKind;
  }
}

export function formatSubscriptionScheduleLabel(
  subscription: ObservationSubscription | undefined,
  resolve: MessageResolver = m,
): string {
  if (!subscription) return resolve(msg("Unbound trigger"));
  const { schedule } = subscription;
  if (!schedule) {
    return `${formatSourceKindLabel(subscription.sourceKind, resolve)} · ${subscription.targetKey}`;
  }
  switch (schedule.type) {
    case "interval": {
      const minutes = Math.round(schedule.everyMs / 60_000);
      if (minutes < 60) return resolve(msg("Every {count}m"), { count: Math.max(1, minutes) });
      const hours = Math.round(minutes / 60);
      return resolve(msg("Every {count}h"), { count: hours });
    }
    case "fixed_time": {
      const weekdays = schedule.weekdays;
      if (
        weekdays &&
        weekdays.length === 5 &&
        [1, 2, 3, 4, 5].every((day) => weekdays.includes(day))
      ) {
        return resolve(msg("Weekdays {time}"), { time: schedule.timeOfDay });
      }
      if (!weekdays || weekdays.length === 0 || weekdays.length === 7) {
        return resolve(msg("Daily {time}"), { time: schedule.timeOfDay });
      }
      return schedule.timeOfDay;
    }
    case "once":
      return resolve(msg("Once {date}"), { date: schedule.runAt.slice(0, 10) });
    case "webhook":
      return resolve(msg("Webhook"));
  }
}

export function mapDeliveryToLastRunStatus(
  delivery: ObservationDelivery | undefined,
): AutomationLastRunStatus {
  if (delivery === undefined) return "never";
  switch (delivery.status) {
    case "pending":
      return "running";
    case "delivered":
    case "admitted":
      return "succeeded";
    case "failed":
    case "denied_auth":
    case "unsupported_source":
      return "failed";
    case "withheld_rule_paused":
    case "suppressed_quota":
    case "suppressed_offline":
    case "expired":
      return "skipped";
    case "unknown":
      return "unknown";
  }
}

export function selectLatestDelivery(
  observationState: ObservationProjectionState,
  predicate: (delivery: ObservationDelivery) => boolean,
): ObservationDelivery | undefined {
  let latest: ObservationDelivery | undefined;
  let latestSeq = -1;
  for (const delivery of Object.values(observationState.deliveries)) {
    if (!predicate(delivery)) continue;
    const seq = observationState.deliverySequences[delivery.deliveryId] ?? 0;
    if (
      latest === undefined ||
      seq > latestSeq ||
      (seq === latestSeq && delivery.updatedAt.localeCompare(latest.updatedAt) > 0)
    ) {
      latest = delivery;
      latestSeq = seq;
    }
  }
  return latest;
}

export function resolveReportTarget(
  domainState: DomainProjectionState,
  conversationId: ConversationId | null | undefined,
  resolve: MessageResolver = m,
): ResolvedReportTarget | null {
  if (!conversationId) return null;
  const conversation = domainState.conversations[conversationId];
  if (!conversation) {
    return { conversationId, kind: "unknown", label: conversationId, valid: false };
  }
  if (conversation.kind === "main") {
    const bot = domainState.bots[conversation.botId];
    const botLabel = bot?.name ?? conversation.botId;
    return {
      conversationId,
      kind: "main",
      label: resolve(msg("{name} (Main)"), { name: botLabel }),
      valid: bot !== undefined && bot.lifecycle === "active",
    };
  }
  if (conversation.kind === "room") {
    const room = domainState.rooms[conversation.roomId];
    return {
      conversationId,
      kind: "room",
      label: room ? resolve(msg("Room: {name}"), { name: room.name }) : conversation.roomId,
      valid: room !== undefined,
    };
  }
  return { conversationId, kind: "unknown", label: conversationId, valid: false };
}

export function selectAutomationReportTargets(
  domainState: DomainProjectionState,
  resolve: MessageResolver = m,
): ReadonlyArray<AutomationReportTargetOption> {
  const targets: AutomationReportTargetOption[] = [];
  for (const conversation of Object.values(domainState.conversations)) {
    if (!isValidReportTargetConversation(domainState, conversation.conversationId)) continue;
    const resolved = resolveReportTarget(domainState, conversation.conversationId, resolve);
    if (resolved && (resolved.kind === "main" || resolved.kind === "room")) {
      targets.push({
        conversationId: resolved.conversationId,
        kind: resolved.kind,
        label: resolved.label,
      });
    }
  }
  return targets.sort((left, right) => left.label.localeCompare(right.label));
}

export function selectActiveAutomationBots(
  domainState: DomainProjectionState,
): ReadonlyArray<AutomationBotOption> {
  return selectActiveBots(domainState)
    .map((bot) => {
      const portrait = resolveNeighborPortrait(bot.avatar, "headshot");
      return {
        id: bot.botId,
        name: bot.name,
        avatar: bot.avatar,
        ...(portrait.src ? { portraitSrc: portrait.src } : {}),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

export function proposalGrant(rule: ObservationRule, matching: readonly AutomationGrant[]) {
  const proposal = currentRuleProposal(rule);
  if (!proposal) return;
  const grants = matching.filter(
    (grant) =>
      proposal.expectedGrantRevision === null || grant.revision === proposal.expectedGrantRevision,
  );
  return grants.find((grant) => grant.grantId === rule.grantId) ?? grants[0];
}

export function resolveContinuousGrantState(
  observationState: ObservationProjectionState,
  rule: ObservationRule,
): {
  readonly status: ContinuousExecutionGrantStatus;
  readonly grant: AutomationGrant | null;
  readonly matchingActiveGrants: ReadonlyArray<AutomationGrant>;
} {
  if (rule.responsibleBotId === null) {
    return { status: "not_applicable", grant: null, matchingActiveGrants: [] };
  }
  const action = currentRuleProposal(rule)?.proposedAction ?? rule.action;
  const target = action.reportTargetConversationId ?? rule.reportTargetConversationId;
  const activeGrants = selectAutomationGrants(observationState, {
    forRuleId: rule.ruleId,
    botId: rule.responsibleBotId,
  }).filter(
    (candidate) =>
      candidate.projectId === rule.targetProjectId &&
      (!target || candidate.ceiling.allowedReportConversationIds?.includes(target)) &&
      candidate.ceiling.allowedActions.some((allowed) =>
        allowed.executorKind === "deterministic_workflow"
          ? action.executorKind === "deterministic_workflow" &&
            allowed.workflowName === rule.workflowName &&
            allowed.workflowVersion === action.workflowVersion
          : action.executorKind === "bot_worker",
      ),
  );

  const bound = rule.grantId ? observationState.automationGrants[rule.grantId] : undefined;
  if (bound) {
    if (bound.revokedAt !== null) {
      return { status: "revoked", grant: bound, matchingActiveGrants: activeGrants };
    }
    if (rule.grantRevision !== null && bound.revision !== rule.grantRevision) {
      return { status: "revision_mismatch", grant: bound, matchingActiveGrants: activeGrants };
    }
    return {
      status: activeGrants.includes(bound) ? "granted" : "missing",
      grant: bound,
      matchingActiveGrants: activeGrants,
    };
  }
  if (rule.grantId !== null) {
    return { status: "missing", grant: null, matchingActiveGrants: activeGrants };
  }
  return {
    status: activeGrants.length > 0 ? "available_unapproved" : "missing",
    grant: activeGrants[0] ?? null,
    matchingActiveGrants: activeGrants,
  };
}

export function resolveRuleDisclosureState(
  observationState: ObservationProjectionState,
  rule: ObservationRule,
  subscription: ObservationSubscription | undefined,
  nowMs: number,
): {
  readonly status: DisclosureGrantStatus;
  readonly grant: SourceDisclosureGrant | null;
} {
  if (subscription?.ownerKind !== "user_private" || rule.responsibleBotId === null) {
    return { status: "not_required", grant: null };
  }
  const matches = selectDisclosureGrants(observationState, {
    targetBotId: rule.responsibleBotId,
    subscriptionId: subscription.subscriptionId,
    includeRevoked: true,
  }).filter((entry) => entry.ruleId === null || entry.ruleId === rule.ruleId);

  const active = matches.find(
    (entry) =>
      entry.revokedAt === null && (entry.expiresAt === null || Date.parse(entry.expiresAt) > nowMs),
  );
  if (active) return { status: "granted", grant: active };

  const expired = matches.find(
    (entry) =>
      entry.revokedAt === null && entry.expiresAt !== null && Date.parse(entry.expiresAt) <= nowMs,
  );
  if (expired) return { status: "expired", grant: expired };

  const revoked = matches.find((entry) => entry.revokedAt !== null);
  if (revoked) return { status: "revoked", grant: revoked };

  return { status: "missing", grant: null };
}

/** Strict ownership attribution for observation subscriptions: standalone sources return null. */
export function subscriptionResponsibleBotId(subscription: ObservationSubscription): BotId | null {
  if (subscription.exclusiveBotId !== null) return subscription.exclusiveBotId;
  if (subscription.ownerKind === "bot_private") return subscription.ownerId as BotId;
  return null;
}
