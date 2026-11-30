import type { ObservationRule } from "@exodus/contracts/observation";
import type {
  AutomationGrantId,
  BotId,
  ConversationId,
  ObservationRuleId,
  SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";

import {
  CheckCircle,
  Lock,
  LockOpen,
  PencilSimple,
  ShieldCheck,
  Trash,
  Warning,
  XCircle,
} from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { AutomationRow } from "../AutomationRow";
import type {
  AutomationBotOption,
  AutomationReportTargetOption,
  BotAutomationGroup,
  ContinuousExecutionGrantStatus,
  DisclosureGrantStatus,
  ProjectedAutomationRule,
  ProjectedObservationSubscription,
} from "./automationProjection";

export const SECTION_SENTINEL_NONE = "__none__";

export interface AutomationSectionHandlers {
  readonly pendingKeys: ReadonlySet<string>;
  readonly highlightedRuleId?: ObservationRuleId | null | undefined;
  readonly activeBots: ReadonlyArray<AutomationBotOption>;
  readonly reportTargets: ReadonlyArray<AutomationReportTargetOption>;
  readonly onToggleRule: (rule: ProjectedAutomationRule, enabled: boolean) => void;
  readonly onApproveProposal: (rule: ProjectedAutomationRule, grantId: AutomationGrantId) => void;
  readonly onRejectProposal: (rule: ProjectedAutomationRule) => void;
  readonly onEditRule: (rule: ProjectedAutomationRule) => void;
  readonly onDeleteRule: (rule: ProjectedAutomationRule) => void;
  readonly onChangeReportTarget: (
    rule: ProjectedAutomationRule,
    conversationId: ConversationId | null,
  ) => void;
  readonly onApproveContinuousGrant: (group: BotAutomationGroup) => void;
  readonly onRevokeContinuousGrant: (grantId: AutomationGrantId, group: BotAutomationGroup) => void;
  readonly onGrantDisclosure: (
    subscription:
      | ProjectedObservationSubscription
      | NonNullable<ProjectedAutomationRule["subscription"]>,
    targetBotId: BotId,
    ruleId?: ObservationRuleId | null,
  ) => void;
  readonly onRevokeDisclosure: (disclosureId: SourceDisclosureId) => void;
  readonly onToggleSubscription: (
    subscription: ProjectedObservationSubscription,
    enabled: boolean,
  ) => void;
  readonly onEditSubscription: (subscription: ProjectedObservationSubscription) => void;
  readonly onDeleteSubscription: (subscription: ProjectedObservationSubscription) => void;
}

function lifecycleBadge(
  status: ObservationRule["status"] | "active" | "paused" | "revoked",
  resolve: ReturnType<typeof useMessages>,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "secondary" | "destructive" | "outline";
} {
  switch (status) {
    case "active":
      return { label: resolve(msg("Active")), variant: "success" };
    case "paused":
      return { label: resolve(msg("Paused")), variant: "secondary" };
    case "awaiting_approval":
      return { label: resolve(msg("Awaiting approval")), variant: "warning" };
    case "revoked":
      return { label: resolve(msg("Revoked")), variant: "destructive" };
    case "unbound":
      return { label: resolve(msg("Unbound")), variant: "outline" };
  }
}

function continuousGrantLabel(
  status: ContinuousExecutionGrantStatus,
  resolve: ReturnType<typeof useMessages>,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "destructive" | "outline";
} | null {
  switch (status) {
    case "not_applicable":
      return null;
    case "granted":
      return { label: resolve(msg("Grant active")), variant: "success" };
    case "available_unapproved":
      return { label: resolve(msg("Grant available")), variant: "outline" };
    case "missing":
      return { label: resolve(msg("Needs grant")), variant: "warning" };
    case "revoked":
      return { label: resolve(msg("Grant revoked")), variant: "destructive" };
    case "revision_mismatch":
      return { label: resolve(msg("Grant updated")), variant: "warning" };
  }
}

function disclosureLabel(
  status: DisclosureGrantStatus,
  resolve: ReturnType<typeof useMessages>,
): { readonly label: string; readonly variant: "info" | "warning" | "destructive" } | null {
  switch (status) {
    case "not_required":
      return null;
    case "granted":
      return { label: resolve(msg("Disclosure granted")), variant: "info" };
    case "missing":
      return { label: resolve(msg("Disclosure needed")), variant: "warning" };
    case "revoked":
      return { label: resolve(msg("Disclosure revoked")), variant: "destructive" };
    case "expired":
      return { label: resolve(msg("Disclosure expired")), variant: "warning" };
  }
}

export function RuleDetailsRow({
  item,
  groupGrantId,
  groupObj,
  handlers,
}: {
  readonly item: ProjectedAutomationRule;
  readonly groupGrantId: AutomationGrantId | null;
  readonly groupObj?: BotAutomationGroup | undefined;
  readonly handlers: AutomationSectionHandlers;
}) {
  const t = useMessages();
  const isHighlighted = handlers.highlightedRuleId === item.ruleId;
  const lifecycle = lifecycleBadge(item.lifecycleState, t);
  const grantBadge = continuousGrantLabel(item.continuousGrantStatus, t);
  const disclosureBadge = disclosureLabel(item.disclosureStatus, t);
  const approvableGrantId = item.matchingActiveGrants[0]?.grantId ?? groupGrantId;
  const isBusy = handlers.pendingKeys.has(item.ruleId);

  const targetOptions = [
    { value: SECTION_SENTINEL_NONE, label: t(msg("No report target")) },
    ...handlers.reportTargets.map((target) => ({
      value: target.conversationId,
      label: target.label,
    })),
  ];

  return (
    <div
      data-slot="connected-automations-row-shell"
      data-rule-id={item.ruleId}
      data-lifecycle-state={item.lifecycleState}
      data-highlighted={isHighlighted ? "true" : undefined}
    >
      <AutomationRow
        rule={item.summary}
        showOwner={false}
        togglePending={isBusy}
        onToggleEnabled={(_, enabled) => handlers.onToggleRule(item, enabled)}
        onReviewApproval={
          item.lifecycleState === "awaiting_approval" && approvableGrantId
            ? () => handlers.onApproveProposal(item, approvableGrantId)
            : undefined
        }
        onInspectRule={() => handlers.onEditRule(item)}
      />

      <div data-slot="connected-automations-row-tags">
        <Badge variant={lifecycle.variant} size="sm" data-testid={`rule-status-${item.ruleId}`}>
          {lifecycle.label}
        </Badge>
        <Badge variant="outline" size="sm">
          {item.executorKind === "bot_worker" ? <T>Bot Worker</T> : <T>Deterministic</T>}
        </Badge>
        {grantBadge ? (
          <Badge variant={grantBadge.variant} size="sm">
            {grantBadge.label}
          </Badge>
        ) : null}
        {disclosureBadge ? (
          <Badge variant={disclosureBadge.variant} size="sm">
            {item.disclosureStatus === "granted" ? <LockOpen size={10} /> : <Lock size={10} />}
            {disclosureBadge.label}
          </Badge>
        ) : null}
        {item.historyGap ? (
          <Badge variant="warning" size="sm" data-testid={`history-gap-${item.subscriptionId}`}>
            <Warning size={10} />
            {item.historyGapReason
              ? t(msg("History gap: {reason}"), { reason: item.historyGapReason })
              : t(msg("History gap"))}
          </Badge>
        ) : null}

        {item.lifecycleState !== "revoked" && item.lifecycleState !== "unbound" ? (
          <div data-slot="connected-automations-target-select">
            <Select<string>
              value={item.reportTarget?.conversationId ?? SECTION_SENTINEL_NONE}
              onValueChange={(next) => {
                if (next === null) return;
                handlers.onChangeReportTarget(
                  item,
                  next === SECTION_SENTINEL_NONE ? null : (next as ConversationId),
                );
              }}
              items={targetOptions}
              disabled={isBusy}
            >
              <SelectTrigger
                size="sm"
                aria-label={t(msg("Report delivery target for {name}"), { name: item.title })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {targetOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}

        {item.lifecycleState === "awaiting_approval" ? (
          <>
            {approvableGrantId ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={isBusy}
                onClick={() => handlers.onApproveProposal(item, approvableGrantId)}
              >
                <CheckCircle size={12} />
                <T>Approve rule</T>
              </Button>
            ) : groupObj ? (
              <Button
                type="button"
                variant="warning-outline"
                size="xs"
                disabled={
                  !groupObj.botActive || handlers.pendingKeys.has(`grant:${groupObj.botId}`)
                }
                onClick={() => handlers.onApproveContinuousGrant(groupObj)}
              >
                <ShieldCheck size={12} />
                <T>Approve grant first</T>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={isBusy}
              onClick={() => handlers.onRejectProposal(item)}
            >
              <XCircle size={12} />
              <T>Reject</T>
            </Button>
          </>
        ) : null}

        {item.subscription?.ownerKind === "user_private" &&
        item.responsibleBotId !== null &&
        item.disclosureStatus !== "granted" ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isBusy}
            onClick={() => {
              if (item.subscription && item.responsibleBotId) {
                handlers.onGrantDisclosure(item.subscription, item.responsibleBotId, item.ruleId);
              }
            }}
          >
            <LockOpen size={12} />
            <T>Grant disclosure</T>
          </Button>
        ) : null}

        {item.disclosureGrant && item.disclosureGrant.revokedAt === null ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            disabled={handlers.pendingKeys.has(item.disclosureGrant.disclosureId)}
            onClick={() => {
              if (item.disclosureGrant) {
                handlers.onRevokeDisclosure(item.disclosureGrant.disclosureId);
              }
            }}
          >
            <Lock size={12} />
            <T>Revoke disclosure</T>
          </Button>
        ) : null}

        {item.lifecycleState !== "revoked" ? (
          <>
            {item.lifecycleState !== "unbound" ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={isBusy}
                onClick={() => handlers.onEditRule(item)}
              >
                <PencilSimple size={12} />
                <T>Edit</T>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="destructive-outline"
              size="xs"
              disabled={isBusy}
              onClick={() => handlers.onDeleteRule(item)}
            >
              <Trash size={12} />
              <T>Revoke</T>
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
