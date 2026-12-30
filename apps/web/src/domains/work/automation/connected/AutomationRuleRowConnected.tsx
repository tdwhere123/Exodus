import type { ObservationRule } from "@exodus/contracts/observation";
import type {
  AutomationGrantId,
  BotId,
  ConversationId,
  ObservationRuleId,
  SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";

import {
  CheckCircle,
  CaretDown,
  FlowArrow,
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
import { proposalGrant } from "./automationDisplayHelpers";
import type {
  AutomationBotOption,
  AutomationReportTargetOption,
  BotAutomationGroup,
  ContinuousExecutionGrantStatus,
  DisclosureGrantStatus,
  ProjectedAutomationRule,
  ProjectedObservationSubscription,
} from "./automationProjection";
import "../automation.css";

export const SECTION_SENTINEL_NONE = "__none__";

export interface AutomationSectionHandlers {
  readonly onGrantWorkflow: (item: ProjectedAutomationRule) => void;
  readonly openWorkflow?: ((tag: string) => void) | undefined;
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
  readonly variant: "success" | "warning" | "secondary" | "destructive";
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
      return { label: resolve(msg("Unbound")), variant: "secondary" };
  }
}

function continuousGrantLabel(
  status: ContinuousExecutionGrantStatus,
  resolve: ReturnType<typeof useMessages>,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "destructive" | "secondary";
} | null {
  switch (status) {
    case "not_applicable":
      return null;
    case "granted":
      return { label: resolve(msg("Grant active")), variant: "success" };
    case "available_unapproved":
      return { label: resolve(msg("Grant available")), variant: "secondary" };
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
  const [expanded, setExpanded] = useState(false);
  const lifecycle = lifecycleBadge(item.lifecycleState, t);
  const grantBadge = continuousGrantLabel(item.continuousGrantStatus, t);
  const disclosureBadge = disclosureLabel(item.disclosureStatus, t);
  const approvableGrantId =
    proposalGrant(item.rule, item.matchingActiveGrants)?.grantId ??
    (item.executorKind === "bot_worker" && !item.rule.grantId ? groupGrantId : null);
  const isBusy = handlers.pendingKeys.has(item.ruleId);
  const workflowTag =
    item.rule.workflowName && item.rule.action.workflowVersion
      ? `${item.rule.workflowName}@${item.rule.action.workflowVersion}`
      : null;

  const targetOptions = [
    { value: SECTION_SENTINEL_NONE, label: t(msg("No report target")) },
    ...handlers.reportTargets.map((target) => ({
      value: target.conversationId,
      label: target.label,
    })),
  ];
  const compact =
    workflowTag &&
    !item.pendingApprovalId &&
    (item.lifecycleState === "active" || item.lifecycleState === "paused") &&
    !item.historyGap &&
    !isHighlighted &&
    item.continuousGrantStatus === "granted" &&
    (item.disclosureStatus === "not_required" || item.disclosureStatus === "granted");

  return (
    <div
      data-slot="automation-row-shell"
      data-rule-id={item.ruleId}
      data-lifecycle-state={item.lifecycleState}
      data-highlighted={isHighlighted ? "true" : undefined}
    >
      <div className="flex min-w-0 items-center gap-1">
        <AutomationRow
          className="flex-1"
          rule={item.summary}
          showOwner={false}
          togglePending={isBusy}
          onToggleEnabled={(_, enabled) => handlers.onToggleRule(item, enabled)}
          onReviewApproval={
            item.pendingApprovalId && approvableGrantId
              ? () => handlers.onApproveProposal(item, approvableGrantId)
              : undefined
          }
          onInspectRule={() =>
            workflowTag && handlers.openWorkflow
              ? handlers.openWorkflow(workflowTag)
              : handlers.onEditRule(item)
          }
        />
        {workflowTag && handlers.openWorkflow ? (
          <Button
            size="xs"
            type="button"
            variant="ghost-muted"
            onClick={() => handlers.openWorkflow?.(workflowTag)}
          >
            <FlowArrow size={13} />
            <span className="max-w-28 truncate">{workflowTag}</span>
          </Button>
        ) : (
          (workflowTag ?? item.rule.workflowName)
        )}
        {compact && (
          <Button
            size="icon-xs"
            type="button"
            variant="ghost-muted"
            aria-label={t(msg("Rule settings for {name}"), { name: item.title })}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <CaretDown size={13} className={expanded ? "rotate-180" : undefined} />
          </Button>
        )}
      </div>
      {(!compact || expanded) && (
        <div data-slot="automation-row-tags">
          <Badge variant={lifecycle.variant} size="sm" data-testid={`rule-status-${item.ruleId}`}>
            {lifecycle.label}
          </Badge>
          {!workflowTag && (
            <Badge variant="secondary" size="sm">
              {item.executorKind === "bot_worker" ? <T>Bot Worker</T> : <T>Deterministic</T>}
            </Badge>
          )}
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
            <div data-slot="automation-target-select">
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

          {item.pendingApprovalId ? (
            <>
              {approvableGrantId ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={isBusy}
                  onClick={() => handlers.onApproveProposal(item, approvableGrantId)}
                >
                  <CheckCircle size={12} />
                  <T>Approve rule</T>
                </Button>
              ) : workflowTag && groupObj ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={isBusy || !groupObj.botActive || item.subscription?.status !== "active"}
                  onClick={() => handlers.onGrantWorkflow(item)}
                >
                  <ShieldCheck size={12} />
                  <T>Authorize this workflow version</T>
                </Button>
              ) : groupObj ? (
                <Button
                  type="button"
                  variant="secondary"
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

          {workflowTag &&
            groupObj &&
            item.continuousGrant?.revokedAt === null &&
            item.continuousGrant.ceiling.sourceSelectors.some(
              (source) => source.subscription?.ruleId === item.ruleId,
            ) && (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={handlers.pendingKeys.has(`grant:${groupObj.botId}`)}
                onClick={() => {
                  if (item.continuousGrant)
                    handlers.onRevokeContinuousGrant(item.continuousGrant.grantId, groupObj);
                }}
              >
                <T>Revoke grant</T>
              </Button>
            )}
          {item.subscription?.ownerKind === "user_private" &&
          item.responsibleBotId !== null &&
          item.disclosureStatus !== "granted" ? (
            <Button
              type="button"
              variant="secondary"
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
                  variant="ghost-muted"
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
                variant="ghost-destructive"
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
      )}
    </div>
  );
}
