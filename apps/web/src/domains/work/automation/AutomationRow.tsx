import { T, useGT } from "gt-react";

import { Switch } from "~/ui/primitives/switch";
import type { AutomationLastRunStatus, AutomationRuleSummary } from "./automationTypes";
import "./automation.css";

export interface AutomationRowProps {
  readonly rule: AutomationRuleSummary;
  readonly density?: "compact" | "regular";
  readonly togglePending?: boolean | undefined;
  readonly showOwner?: boolean;
  readonly onToggleEnabled?: ((ruleId: string, enabled: boolean) => void) | undefined;
  readonly onReviewApproval?: ((approvalId: string, ruleId: string) => void) | undefined;
  readonly onInspectRule?: ((ruleId: string) => void) | undefined;
  readonly className?: string;
}

// oxlint-disable-next-line exodus/no-em-dash-copy -- placeholder for unknown last-run status
const UNKNOWN_STATUS_PLACEHOLDER = "—";

function resolveLastRunDisplay(
  status: AutomationLastRunStatus,
  label: string | null | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  if (label?.trim()) return label;
  switch (status) {
    case "failed":
      return gt("Last run failed");
    case "running":
      return gt("Running");
    case "skipped":
      return gt("Skipped");
    case "succeeded":
      return gt("Succeeded");
    case "never":
      return gt("Not run yet");
    case "unknown":
      return UNKNOWN_STATUS_PLACEHOLDER;
  }
}

export function AutomationRow({
  rule,
  density = "compact",
  showOwner = false,
  onInspectRule,
  className,
  ...controls
}: AutomationRowProps) {
  const content = (
    <>
      <AutomationTitle rule={rule} showOwner={showOwner} />
      <AutomationSchedule rule={rule} />
    </>
  );
  return (
    <div
      className={className}
      data-density={density}
      data-enabled={rule.enabled}
      data-has-approval={rule.pendingApprovalId ? "true" : undefined}
      data-slot="automation-row"
    >
      {onInspectRule ? (
        <button
          data-slot="automation-row-main"
          onClick={() => onInspectRule(rule.id)}
          type="button"
        >
          {content}
        </button>
      ) : (
        <div data-slot="automation-row-main">{content}</div>
      )}
      <AutomationRowControls {...controls} rule={rule} />
    </div>
  );
}

export function AutomationTitle({
  rule,
  showOwner,
}: Pick<AutomationRowProps, "rule" | "showOwner">) {
  return (
    <span data-slot="automation-row-title-line">
      <span data-enabled={rule.enabled} data-slot="automation-row-title">
        {rule.title}
      </span>
      {showOwner && rule.responsibleBotName ? (
        <span data-slot="automation-row-owner">· {rule.responsibleBotName}</span>
      ) : null}
    </span>
  );
}

export function AutomationSchedule({ rule }: Pick<AutomationRowProps, "rule">) {
  const gt = useGT();
  return (
    <span data-slot="automation-row-meta">
      {rule.matterId && (
        <span data-slot="automation-row-schedule">
          <T>Primary matter</T> · <bdi>{rule.matterId}</bdi>
        </span>
      )}
      {rule.proposedMatterId !== undefined && rule.proposedMatterId !== (rule.matterId ?? null) && (
        <span data-slot="automation-row-schedule">
          <T>Proposed matter</T> · <bdi>{rule.proposedMatterId ?? <T>None</T>}</bdi>
        </span>
      )}
      {rule.proposedEventHandlingLabel && (
        <span data-slot="automation-row-schedule">
          <T>Proposed event handling</T> · {rule.proposedEventHandlingLabel}
        </span>
      )}
      {rule.scheduleSummary ? (
        <>
          <span data-slot="automation-row-schedule">{rule.scheduleSummary}</span>
          <span aria-hidden="true" data-slot="automation-row-sep">
            ·
          </span>
        </>
      ) : null}
      <span data-ex-tabular="" data-slot="automation-last-run" data-status={rule.lastRunStatus}>
        {resolveLastRunDisplay(rule.lastRunStatus, rule.lastRunLabel, gt)}
      </span>
      {rule.kind === "subscription" && rule.historyGap && (
        <span data-slot="automation-status-tag">
          <T>History gap</T>
        </span>
      )}
    </span>
  );
}

export function AutomationRowControls({
  rule,
  togglePending = false,
  onToggleEnabled,
  onReviewApproval,
}: Pick<AutomationRowProps, "rule" | "togglePending" | "onToggleEnabled" | "onReviewApproval">) {
  const gt = useGT();
  const approvalId = rule.pendingApprovalId;
  const lifecycleState = rule.lifecycleState;
  const toggleUnavailable = lifecycleState === "revoked" || lifecycleState === "unbound";
  return (
    <div data-slot="automation-row-controls">
      {toggleUnavailable && (
        <span data-slot="automation-status-tag">
          {lifecycleState === "revoked" ? <T>Revoked</T> : <T>Unbound</T>}
        </span>
      )}
      {approvalId && onReviewApproval ? (
        <button
          aria-label={gt("Review {title}", { title: rule.title })}
          data-slot="automation-review-action"
          onClick={() => onReviewApproval(approvalId, rule.id)}
          type="button"
        >
          <T>Review</T>
        </button>
      ) : null}
      <Switch
        aria-label={gt("Enable {title}", { title: rule.title })}
        checked={rule.enabled}
        disabled={toggleUnavailable || togglePending || !onToggleEnabled}
        onCheckedChange={(checked) => onToggleEnabled?.(rule.id, checked)}
        size="sm"
      />
    </div>
  );
}
