import type { SecretRequestSource } from "@exodus/client-runtime/access";
import { GMAIL_OBSERVATION_SOURCE_KIND as MAIL_SOURCE_KIND } from "@exodus/contracts/observation";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AutomationExecutorKind } from "@exodus/contracts/automation";
import type {
  ExternalAccountPublic,
  ObservationRule,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
  ScheduledTaskSchedule,
} from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  ObservationSubscriptionId,
  type AutomationGrantId,
  type BotId,
  type ConversationId,
  type ProjectId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";

import type { AutomationKind } from "../automationTypes";
import {
  isCalDavDraft,
  isGoogleCalendarDraft,
  resolveSubscriptionIdentity,
  type SubscriptionSourceDraft,
} from "../sources/subscriptionSourceConfig";
import {
  buildCreateAutomationRulePlan,
  buildCreateObservationSubscriptionPlan,
  buildUpdateAutomationRulePlan,
  buildUpdateObservationSubscriptionPlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  validateAutomationRuleInput,
  type AutomationCommandOutcome,
} from "./automationProjection";

export const SENTINEL_NONE = "__none__";
export const SENTINEL_NEW_TRIGGER = "__new_trigger__";

export type SchedulePreset =
  | "weekdays_0900"
  | "daily_0900"
  | "interval_15m"
  | "interval_1h"
  | "webhook"
  | "none";

export interface ConnectedAutomationEditorSubmitInput {
  readonly mode: AutomationKind;
  readonly editingRule?: ObservationRule | null | undefined;
  readonly editingSubscription?: ObservationSubscription | null | undefined;
  readonly title: string;
  readonly executorKind: AutomationExecutorKind;
  readonly responsibleBotId: BotId | null;
  readonly workflowName?: string | null | undefined;
  readonly workflowVersion?: number | undefined;
  readonly params?:
    | import("@exodus/contracts/automation").AutomationRuleAction["params"]
    | undefined;
  readonly reportTargetConversationId: ConversationId | null;
  readonly subscriptionSelection: string;
  readonly grantId?: AutomationGrantId | null | undefined;
  readonly sourceKind: ObservationSourceKind;
  readonly targetKey: string;
  readonly sourceCatalog?: readonly ObservationSourceCatalogEntry[] | null | undefined;
  readonly sourceDraft?: SubscriptionSourceDraft | undefined;
  readonly externalAccounts?: readonly ExternalAccountPublic[] | undefined;
  readonly secretSources?: readonly SecretRequestSource[] | undefined;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly projectId: ProjectId | null;
  readonly roomId: RoomId | null;
  readonly schedulePreset: SchedulePreset;
}

function buildScheduleFromPreset(preset: SchedulePreset): ScheduledTaskSchedule | null {
  switch (preset) {
    case "weekdays_0900":
      return { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] };
    case "daily_0900":
      return { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] };
    case "interval_15m":
      return { type: "interval", everyMs: 900_000 };
    case "interval_1h":
      return { type: "interval", everyMs: 3_600_000 };
    case "webhook":
      return { type: "webhook", signature: null };
    case "none":
      return null;
  }
}

export function inferSchedulePreset(
  subscription: ObservationSubscription | null | undefined,
): SchedulePreset {
  const schedule = subscription?.schedule;
  if (!schedule) {
    return subscription?.sourceKind === "schedule" ||
      subscription?.sourceKind === "builtin.schedule"
      ? "weekdays_0900"
      : "none";
  }
  if (schedule.type === "webhook") return "webhook";
  if (schedule.type === "interval") {
    return schedule.everyMs <= 1_200_000 ? "interval_15m" : "interval_1h";
  }
  if (schedule.type === "fixed_time") {
    return schedule.weekdays && schedule.weekdays.length === 5 ? "weekdays_0900" : "daily_0900";
  }
  return "weekdays_0900";
}

export async function submitConnectedAutomationEditor(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly values: ConnectedAutomationEditorSubmitInput;
  readonly dispatchCommand: (envelope: CommandEnvelope) => Promise<unknown>;
  readonly makeRequestId?: (() => string) | undefined;
}): Promise<AutomationCommandOutcome> {
  const { domainState, observationState, values, dispatchCommand } = input;
  const nextRequestId = input.makeRequestId ?? makeAutomationRequestId;
  const calDav = isCalDavDraft(values.sourceKind, values.sourceDraft);
  if (calDav && values.mode === "rule" && values.subscriptionSelection === SENTINEL_NEW_TRIGGER) {
    return {
      kind: "error",
      reason: "rejected",
      message: m(msg("Create a personal CalDAV subscription first, then select it for this rule.")),
    };
  }
  const identity = values.sourceDraft
    ? await resolveSubscriptionIdentity({
        sourceKind: values.sourceKind,
        targetKey: values.targetKey,
        catalog: values.sourceCatalog ?? null,
        draft: values.sourceDraft,
        ownerKind: values.ownerKind,
        subscriptionProjectId: values.projectId,
        externalAccounts: values.externalAccounts,
        secretSources: values.secretSources,
        editingSubscription: values.editingSubscription,
      })
    : null;
  if (identity && !identity.ok) {
    return { kind: "error", reason: "rejected", message: identity.message };
  }
  const targetKey = identity?.ok ? identity.targetKey : values.targetKey.trim();
  const schedule =
    identity?.ok && identity.clearSchedule ? null : buildScheduleFromPreset(values.schedulePreset);
  const precise = identity?.ok && identity.precise ? identity : null;
  const googleCalendar = isGoogleCalendarDraft(values.sourceKind, values.sourceDraft);
  const privateSource = values.sourceKind === MAIL_SOURCE_KIND || googleCalendar || calDav;
  if (
    privateSource &&
    values.mode === "rule" &&
    values.subscriptionSelection === SENTINEL_NEW_TRIGGER
  ) {
    return {
      kind: "error",
      reason: "rejected",
      message: googleCalendar
        ? m(
            msg(
              "Create a personal Google Calendar subscription first, then select it for this rule.",
            ),
          )
        : m(msg("Create a personal email subscription first, then select it for this rule.")),
    };
  }
  if (privateSource && values.mode === "subscription" && !precise) {
    return {
      kind: "error",
      reason: "rejected",
      message: m(msg("Choose a read-only email account.")),
    };
  }

  if (values.mode === "subscription") {
    const plan = values.editingSubscription
      ? buildUpdateObservationSubscriptionPlan(values.editingSubscription, {
          requestId: nextRequestId(),
          targetKey,
          schedule,
          ...(precise
            ? {
                credentialScopeKey: precise.credentialScopeKey,
                filterDigest: precise.filterDigest,
              }
            : {}),
        })
      : buildCreateObservationSubscriptionPlan(domainState, {
          requestId: nextRequestId(),
          sourceKind: values.sourceKind,
          targetKey,
          ownerKind: privateSource ? "user_private" : values.ownerKind,
          projectId: privateSource ? null : values.projectId,
          botId:
            !privateSource && values.ownerKind === "bot_private" ? values.responsibleBotId : null,
          roomId: privateSource ? null : values.roomId,
          schedule,
          ...(precise
            ? {
                credentialScopeKey: precise.credentialScopeKey,
                filterDigest: precise.filterDigest,
              }
            : {}),
        });
    if (plan.kind === "invalid") {
      return { kind: "error", reason: "rejected", message: plan.message };
    }
    return classifyAutomationCommandResult(await dispatchCommand(plan.envelope));
  }

  // Validate rule fields first so we never create a dangling trigger subscription on validation failure.
  const ruleValidation = validateAutomationRuleInput(domainState, {
    title: values.title,
    executorKind: values.executorKind,
    responsibleBotId: values.responsibleBotId,
    workflowName: values.workflowName,
    workflowVersion: values.workflowVersion,
    reportTargetConversationId: values.reportTargetConversationId,
  });
  if (!ruleValidation.ok) {
    return { kind: "error", reason: "rejected", message: ruleValidation.message };
  }

  if (values.editingRule) {
    const plan = buildUpdateAutomationRulePlan(domainState, values.editingRule, {
      requestId: nextRequestId(),
      title: values.title,
      reportTargetConversationId: values.reportTargetConversationId,
      ...(values.grantId !== undefined ? { grantId: values.grantId } : {}),
    });
    if (plan.kind === "invalid") {
      return { kind: "error", reason: "rejected", message: plan.message };
    }
    return classifyAutomationCommandResult(await dispatchCommand(plan.envelope));
  }

  let effectiveObservationState = observationState;
  let subscriptionId: ObservationSubscriptionId;

  if (values.subscriptionSelection === SENTINEL_NEW_TRIGGER) {
    const subReqId = nextRequestId();
    subscriptionId = ObservationSubscriptionId.make(`sub:${subReqId}`);
    const subPlan = buildCreateObservationSubscriptionPlan(domainState, {
      requestId: subReqId,
      subscriptionId,
      sourceKind: values.sourceKind,
      targetKey,
      ownerKind: values.ownerKind,
      projectId: values.projectId,
      botId: values.ownerKind === "bot_private" ? values.responsibleBotId : null,
      roomId: values.roomId,
      schedule,
      ...(precise
        ? {
            credentialScopeKey: precise.credentialScopeKey,
            filterDigest: precise.filterDigest,
          }
        : {}),
    });
    if (subPlan.kind === "invalid") {
      return { kind: "error", reason: "rejected", message: subPlan.message };
    }
    const subOutcome = classifyAutomationCommandResult(await dispatchCommand(subPlan.envelope));
    if (subOutcome.kind !== "accepted") {
      return subOutcome;
    }

    const createdSubscription: ObservationSubscription = {
      subscriptionId,
      sourceKind: values.sourceKind,
      targetKey,
      credentialScopeKey: precise?.credentialScopeKey ?? "default",
      filterDigest: precise?.filterDigest ?? "default",
      ownerKind: values.ownerKind,
      ownerId:
        values.ownerKind === "project"
          ? (values.projectId ?? "user")
          : values.ownerKind === "bot_private"
            ? (values.responsibleBotId ?? "user")
            : values.ownerKind === "room"
              ? (values.roomId ?? "user")
              : "user",
      projectId: values.ownerKind === "project" ? values.projectId : null,
      exclusiveBotId: values.ownerKind === "bot_private" ? values.responsibleBotId : null,
      schedule,
      nextDueAt: null,
      status: "active",
      version: EntityVersion.make(1),
      createdAt: "1970-01-01T00:00:00.000Z" as ObservationSubscription["createdAt"],
      updatedAt: "1970-01-01T00:00:00.000Z" as ObservationSubscription["updatedAt"],
    };
    effectiveObservationState = {
      ...observationState,
      subscriptions: { ...observationState.subscriptions, [subscriptionId]: createdSubscription },
    };
  } else {
    subscriptionId = ObservationSubscriptionId.make(values.subscriptionSelection);
  }

  const targetSubscription = effectiveObservationState.subscriptions[subscriptionId];
  const inferredProjectId = values.projectId ?? targetSubscription?.projectId ?? null;
  const matchedGrantId =
    values.grantId !== undefined
      ? values.grantId
      : values.executorKind === "bot_worker" && values.responsibleBotId !== null
        ? (selectAutomationGrants(effectiveObservationState, {
            forRuleId: null,
            botId: values.responsibleBotId,
          }).find((g) => g.projectId === inferredProjectId)?.grantId ?? null)
        : null;

  const rulePlan = buildCreateAutomationRulePlan(domainState, effectiveObservationState, {
    params: values.params,
    requestId: nextRequestId(),
    subscriptionId,
    title: values.title,
    executorKind: values.executorKind,
    responsibleBotId: values.responsibleBotId,
    targetProjectId: inferredProjectId,
    workflowName: values.workflowName,
    workflowVersion: values.workflowVersion,
    grantId: matchedGrantId,
    reportTargetConversationId: values.reportTargetConversationId,
  });
  if (rulePlan.kind === "invalid") {
    return { kind: "error", reason: "rejected", message: rulePlan.message };
  }

  return classifyAutomationCommandResult(await dispatchCommand(rulePlan.envelope));
}
