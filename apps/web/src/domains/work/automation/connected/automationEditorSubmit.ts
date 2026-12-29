import type { SecretRequestSource } from "@exodus/client-runtime/access";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import {
  forgeSourceKind,
  GMAIL_OBSERVATION_SOURCE_KIND as MAIL_SOURCE_KIND,
} from "@exodus/contracts/observation";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AutomationExecutorKind, AutomationRuleAction } from "@exodus/contracts/automation";
import type {
  ExternalAccountPublic,
  ObservationRule,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
  ScheduledTaskSchedule,
} from "@exodus/contracts/observation";
import {
  CommandReceipt,
  type CommandEnvelope,
  type CommandPayloadFor,
} from "@exodus/contracts/protocol/command";
import {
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
  readonly matterId?: string | null | undefined;
  readonly editingSubscription?: ObservationSubscription | null | undefined;
  readonly title: string;
  readonly executorKind: AutomationExecutorKind;
  readonly responsibleBotId: BotId | null;
  readonly workflowName?: string | null | undefined;
  readonly workflowVersion?: number | undefined;
  readonly params?: AutomationRuleAction["params"] | undefined;
  readonly eventHandling?: AutomationRuleAction["eventHandling"] | null;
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

export interface AutomationEditorRecovery {
  readonly subscription?: ObservationSubscription;
  readonly pending?: CommandEnvelope;
}

const isReceipt = Schema.is(CommandReceipt);

export function matchesCreatedSubscription(
  subscription: ObservationSubscription,
  expected: CommandPayloadFor<"observation.subscription.create">,
  canonicalForgeTargetKey?: string,
) {
  const forge = forgeSourceKind(expected.sourceKind);
  return (
    (forge
      ? forge === forgeSourceKind(subscription.sourceKind)
      : subscription.sourceKind === expected.sourceKind) &&
    (forge ? (canonicalForgeTargetKey ?? subscription.targetKey) : subscription.targetKey) ===
      expected.targetKey &&
    subscription.credentialScopeKey === expected.credentialScopeKey &&
    subscription.filterDigest === expected.filterDigest &&
    subscription.ownerKind === expected.ownerKind &&
    subscription.ownerId === expected.ownerId &&
    subscription.projectId === expected.projectId &&
    subscription.exclusiveBotId === (expected.exclusiveBotId ?? null) &&
    Equal.equals(subscription.schedule, expected.schedule ?? null) &&
    (subscription.status === "active" || subscription.status === "paused")
  );
}

export function confirmsSave(
  receipt: unknown,
  envelope: CommandEnvelope,
): receipt is CommandReceipt {
  if (
    !isReceipt(receipt) ||
    receipt.command !== envelope.command ||
    receipt.requestId !== envelope.requestId
  )
    return false;
  if (receipt.outcome.kind === "error") return true;
  if (
    envelope.command === "observation.subscription.create" &&
    receipt.command === envelope.command
  ) {
    if (receipt.outcome.kind !== "success") return false;
    return matchesCreatedSubscription(
      receipt.outcome.value.subscription,
      envelope.payload,
      receipt.outcome.value.canonicalForgeTargetKey,
    );
  }
  if (
    envelope.command === "observation.subscription.update" &&
    receipt.command === envelope.command
  ) {
    return (
      receipt.outcome.kind === "success" &&
      receipt.outcome.value.subscription.subscriptionId === envelope.payload.subscriptionId
    );
  }
  if (
    (envelope.command === "automation.rule.create" ||
      envelope.command === "automation.rule.update") &&
    receipt.command === envelope.command &&
    receipt.outcome.kind === "success"
  ) {
    const { rule } = receipt.outcome.value;
    const action = rule.pendingProposal?.proposedAction ?? rule.action;
    return (
      rule.subscriptionId === envelope.payload.subscriptionId &&
      action.matterId === envelope.payload.action?.matterId &&
      action.eventHandling === envelope.payload.action?.eventHandling &&
      (envelope.command === "automation.rule.create" || rule.ruleId === envelope.payload.ruleId)
    );
  }
  return false;
}

export async function submitConnectedAutomationEditor(input: {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly values: ConnectedAutomationEditorSubmitInput;
  readonly dispatchCommand: (envelope: CommandEnvelope) => Promise<unknown>;
  readonly makeRequestId?: (() => string) | undefined;
  readonly recovery?: AutomationEditorRecovery | undefined;
  readonly canAssignMatter?: (id: string) => boolean;
  readonly onRecoveryChange?: ((next: AutomationEditorRecovery | undefined) => void) | undefined;
}): Promise<AutomationCommandOutcome> {
  const { domainState, observationState, values, dispatchCommand } = input;
  const pending = input.recovery?.pending;
  const nextRequestId = input.makeRequestId ?? makeAutomationRequestId;
  let saved =
    values.mode === "rule" &&
    input.recovery?.subscription?.subscriptionId === values.subscriptionSelection
      ? input.recovery.subscription
      : undefined;

  const dispatch = async (envelope: CommandEnvelope): Promise<AutomationCommandOutcome> => {
    const unconfirmed = (): AutomationCommandOutcome => {
      input.onRecoveryChange?.({
        ...(saved ? { subscription: saved } : {}),
        pending: envelope,
      });
      return {
        kind: "error",
        reason: "unknown_outcome",
        message: saved
          ? m(
              msg(
                "Subscription saved. The automation is not confirmed. Retry to check the same request.",
              ),
            )
          : m(msg("The save is not confirmed. Retry to check the same request.")),
      };
    };
    let outcome;
    try {
      outcome = classifyAutomationCommandResult(await dispatchCommand(envelope));
    } catch {
      return unconfirmed();
    }
    if (
      !confirmsSave(outcome.receipt, envelope) ||
      (outcome.kind === "error" && outcome.errorTag === "unknown_outcome")
    )
      return unconfirmed();
    const receipt = outcome.receipt;
    if (
      values.mode === "rule" &&
      receipt.command === "observation.subscription.create" &&
      receipt.outcome.kind === "success"
    ) {
      saved = receipt.outcome.value.subscription;
      input.onRecoveryChange?.({ subscription: saved });
    } else {
      input.onRecoveryChange?.(
        saved && outcome.kind === "error" ? { subscription: saved } : undefined,
      );
    }
    if (saved && outcome.kind === "error" && envelope.command === "automation.rule.create") {
      return {
        ...outcome,
        message:
          m(msg("Subscription saved. The automation was not created.")) + " " + outcome.message,
      };
    }
    return outcome;
  };
  // Reconcile the exact prior command before consulting mutable projection data or deriving a new grant.
  if (pending) {
    const outcome = await dispatch(pending);
    if (
      outcome.kind === "error" ||
      values.mode === "subscription" ||
      pending.command !== "observation.subscription.create"
    ) {
      return outcome;
    }
  }
  const checkMatter = (): AutomationCommandOutcome | undefined => {
    if (typeof values.matterId !== "string" || input.canAssignMatter?.(values.matterId)) return;
    return {
      kind: "error",
      reason: "rejected",
      message: saved
        ? m(msg("Subscription saved. Choose an active matter or clear the selection."))
        : m(msg("Choose an active matter or clear the selection.")),
    };
  };
  if (values.mode === "rule") {
    const invalidMatter = checkMatter();
    if (invalidMatter) return invalidMatter;
    const validation = validateAutomationRuleInput(domainState, values);
    if (!validation.ok) return { kind: "error", reason: "rejected", message: validation.message };
    if (values.editingRule) {
      const plan = buildUpdateAutomationRulePlan(domainState, values.editingRule, {
        requestId: nextRequestId(),
        title: values.title,
        matterId: values.matterId,
        eventHandling: values.eventHandling,
        reportTargetConversationId: values.reportTargetConversationId,
        ...(values.grantId !== undefined ? { grantId: values.grantId } : {}),
      });
      if (plan.kind === "invalid")
        return { kind: "error", reason: "rejected", message: plan.message };
      return dispatch(plan.envelope);
    }
  }
  if (
    values.mode === "subscription" ||
    (!saved && values.subscriptionSelection === SENTINEL_NEW_TRIGGER)
  ) {
    const calDav = isCalDavDraft(values.sourceKind, values.sourceDraft);
    if (calDav && values.mode === "rule") {
      return {
        kind: "error",
        reason: "rejected",
        message: m(
          msg("Create a personal CalDAV subscription first, then select it for this rule."),
        ),
      };
    }
    const identity = values.sourceDraft
      ? resolveSubscriptionIdentity({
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
      identity?.ok && identity.clearSchedule
        ? null
        : buildScheduleFromPreset(values.schedulePreset);
    const precise = identity?.ok && identity.precise ? identity : null;
    const googleCalendar = isGoogleCalendarDraft(values.sourceKind, values.sourceDraft);
    const privateSource = values.sourceKind === MAIL_SOURCE_KIND || googleCalendar || calDav;
    if (privateSource && values.mode === "rule") {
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

    const identityFields = precise
      ? { credentialScopeKey: precise.credentialScopeKey, filterDigest: precise.filterDigest }
      : {};
    const plan =
      values.mode === "subscription" && values.editingSubscription
        ? buildUpdateObservationSubscriptionPlan(values.editingSubscription, {
            requestId: nextRequestId(),
            targetKey,
            schedule,
            ...identityFields,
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
            ...identityFields,
          });
    if (plan.kind === "invalid") {
      return { kind: "error", reason: "rejected", message: plan.message };
    }
    const outcome = await dispatch(plan.envelope);
    if (values.mode === "subscription" || outcome.kind === "error") return outcome;
    const invalidMatter = checkMatter();
    if (invalidMatter) return invalidMatter;
  }

  const subscriptionId =
    saved?.subscriptionId ?? ObservationSubscriptionId.make(values.subscriptionSelection);
  // Bridge only projection lag. A newer pause or revocation supersedes the receipt.
  const projected = observationState.subscriptions[subscriptionId];
  const effectiveObservationState =
    saved && (!projected || projected.version < saved.version)
      ? {
          ...observationState,
          subscriptions: { ...observationState.subscriptions, [subscriptionId]: saved },
        }
      : observationState;
  const targetSubscription = effectiveObservationState.subscriptions[subscriptionId];
  if (targetSubscription?.status === "paused") {
    return {
      kind: "error",
      reason: "rejected",
      message: m(msg("This subscription is paused. Resume it before creating an automation.")),
    };
  }
  const inferredProjectId = targetSubscription?.projectId ?? null;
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
    matterId: values.matterId,
    params: values.params,
    eventHandling: values.eventHandling,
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

  return dispatch(rulePlan.envelope);
}
