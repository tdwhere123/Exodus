import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { ConnectorIcon } from "~/ui/brand/ConnectorIcon";
import {
  Brain,
  CaretRight,
  Clock,
  FileText,
  Hammer,
  MagnifyingGlass,
  PencilSimple,
  TerminalWindow,
  UsersThree,
  Wrench,
} from "~/ui/icons";
import { ActivityShimmer } from "~/ui/motion/ActivityShimmer";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { InlineButton } from "~/ui/primitives/button";

import {
  WorkLogBlock,
  WorkLogButton,
  WorkLogDetails,
  WorkLogList,
  WorkLogRow,
} from "../rows/WorkLog";
import { FetchedTraceStepDetail, TraceStepDetail } from "./TraceStepDetail";
import type { ToolTraceStatus, ToolTraceStep } from "./traceTypes";
import "./trace.css";

export type { ConversationToolTraceProps, ToolTraceStatus, ToolTraceStep };
export { TraceStepDetail };

const stepIcons = {
  thinking: Brain,
  tool: Wrench,
  read: FileText,
  edit: PencilSimple,
  search: MagnifyingGlass,
  command: TerminalWindow,
  delegate: UsersThree,
};

interface ConversationToolTraceProps {
  readonly summary: string;
  readonly summaryStep?: ToolTraceStep | undefined;
  readonly durationLabel?: string;
  readonly status?: ToolTraceStatus | "neutral";
  readonly steps: readonly ToolTraceStep[];
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly defaultExpanded?: boolean;
  readonly separator?: boolean;
}

function TracePhase({ phase }: { readonly phase: NonNullable<ToolTraceStep["phase"]> }) {
  return (
    <span data-slot="tool-trace-phase" data-phase={phase}>
      {phase === "waiting" ? (
        <T>Waiting</T>
      ) : phase === "pending" ? (
        <T>Pending</T>
      ) : phase === "cancelled" ? (
        <T>Cancelled</T>
      ) : (
        <T>Interrupted</T>
      )}
    </span>
  );
}

function resolveLiveTraceSnippet(summary: string, activeStep: ToolTraceStep): string | undefined {
  const trimmedSummary = summary.trim();

  const detailLine = activeStep.detail
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (detailLine && detailLine !== trimmedSummary) {
    return detailLine;
  }

  const stepLabel = activeStep.label.trim();
  return stepLabel && stepLabel !== trimmedSummary ? stepLabel : undefined;
}

function StepIcon({ step, size }: { step: ToolTraceStep; size: number }) {
  if (step.phase === "waiting" || step.phase === "pending")
    return <Clock size={size} aria-hidden />;
  if (step.call?.service)
    return <ConnectorIcon service={step.call.service} fallback={Wrench} size={size} aria-hidden />;
  const Icon = stepIcons[step.kind];
  return <Icon size={size} aria-hidden />;
}

function TraceLabel({
  step,
  label,
  active,
}: {
  step?: ToolTraceStep | undefined;
  label: string;
  active: boolean;
}) {
  const call = step?.call;
  if (!call) return <ActivityShimmer active={active}>{label}</ActivityShimmer>;
  return (
    <span data-slot="tool-trace-call" dir="ltr">
      {call.service && <bdi data-slot="tool-trace-service">{call.service} · </bdi>}
      <bdi data-slot="tool-trace-function">
        <ActivityShimmer active={active}>{call.name}</ActivityShimmer>
      </bdi>
      {call.target && <bdi data-slot="tool-trace-target"> {call.target}</bdi>}
    </span>
  );
}

function TraceStep({
  step,
  environmentId,
}: {
  readonly step: ToolTraceStep;
  readonly environmentId: ConversationToolTraceProps["environmentId"];
}) {
  const [expanded, setExpanded] = useState(false);
  const request = environmentId ? step.detailRequest : undefined;
  const hasSeparateDetails = Boolean(
    request ||
    (step.call && (step.detail || step.call.qualifiedName || step.durationLabel)) ||
    step.historyCitations !== undefined ||
    step.monoOutput !== undefined,
  );
  const { detail, lineStats } = step;
  const active = step.status === "running" && !step.phase;
  const hasLongOrMultilineDetail =
    detail !== undefined &&
    detail.length > 0 &&
    (step.kind === "thinking" || detail.includes("\n") || detail.length > 80);
  const expandable =
    (!step.call && step.kind === "command") || hasSeparateDetails || hasLongOrMultilineDetail;
  const showInlineDetail =
    detail !== undefined &&
    detail.length > 0 &&
    step.kind !== "thinking" &&
    !detail.includes("\n") &&
    detail.length <= 80 &&
    !hasSeparateDetails;

  return (
    <div
      data-slot="tool-trace-step"
      data-kind={step.kind}
      data-status={step.status}
      data-phase={step.phase}
    >
      <WorkLogRow
        icon={
          <span data-slot="tool-trace-step-node" data-kind={step.kind} data-status={step.status}>
            {step.status !== "error" && <StepIcon step={step} size={13} />}
          </span>
        }
        label={
          <span data-slot="tool-trace-step-label">
            <span data-slot="tool-trace-step-title">
              <TraceLabel label={step.label} step={step} active={active} />
            </span>
            {showInlineDetail && <span data-slot="tool-trace-inline-detail">{step.detail}</span>}
            {lineStats && (
              <span data-slot="tool-trace-line-stats" dir="ltr">
                {lineStats.additions !== undefined && (
                  <span data-lines="added">+{lineStats.additions}</span>
                )}
                {lineStats.deletions !== undefined && (
                  <span data-lines="removed">−{lineStats.deletions}</span>
                )}
              </span>
            )}
          </span>
        }
        trailing={
          <>
            {step.phase && <TracePhase phase={step.phase} />}
            {step.status === "error" && !step.phase && (
              <span data-slot="tool-trace-error">
                <T>Failed</T>
              </span>
            )}
            {expandable && <CaretRight data-slot="tool-trace-caret" size={11} aria-hidden="true" />}
          </>
        }
        toggle={
          expandable
            ? {
                role: "button",
                tabIndex: 0,
                "aria-expanded": expanded,
                onClick: () => setExpanded((current) => !current),
                onKeyDown: (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setExpanded((current) => !current);
                  }
                },
              }
            : undefined
        }
      >
        {expandable ? (
          <RevealDisclosure open={expanded}>
            <WorkLogDetails followLive={active}>
              <div data-slot="tool-trace-detail" data-kind={step.kind} data-status={step.status}>
                {environmentId && request ? (
                  <FetchedTraceStepDetail
                    step={step}
                    environmentId={environmentId}
                    request={request}
                  />
                ) : (
                  <TraceStepDetail step={step} />
                )}
              </div>
            </WorkLogDetails>
          </RevealDisclosure>
        ) : null}
      </WorkLogRow>
      {step.actionLabel && step.onAction && (
        <InlineButton data-slot="tool-trace-step-action" tone="muted" onClick={step.onAction}>
          {step.actionLabel}
        </InlineButton>
      )}
    </div>
  );
}

export function ConversationToolTrace({
  summary,
  summaryStep,
  durationLabel,
  status,
  steps,
  environmentId,
  defaultExpanded = false,
  separator = false,
}: ConversationToolTraceProps) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultExpanded);
  const panelId = useId();
  const current = steps.findLast((step) => step.status === "running" && !step.phase);
  const waiting = steps.findLast((step) => step.phase === "waiting" || step.phase === "pending");
  const suspended =
    waiting ?? steps.findLast((step) => step.phase === "cancelled" || step.phase === "interrupted");
  const active = status === "running" && Boolean(current);
  const liveSnippet =
    active && !open && current && !current.call
      ? resolveLiveTraceSnippet(summary, current)
      : undefined;
  const failures = steps.filter((step) => step.status === "error" && !step.phase);
  const callCount = steps.filter((step) => step.call).length;
  const count = callCount && failures.every((step) => step.call) ? callCount : steps.length;
  const showFailureCount = failures.length > 0 && count > 1;
  const showFailure = failures.length > 0 || (status === "error" && !suspended);
  const failure = failures.at(-1);
  const iconStep = summaryStep ?? current ?? waiting ?? failure;
  const GroupIcon = steps.every((step) => step.kind === "thinking") ? Brain : Hammer;

  return (
    <WorkLogBlock>
      <div data-slot="tool-trace" data-separator={separator || undefined}>
        <WorkLogButton
          data-slot="tool-trace-trigger"
          data-status={status}
          data-phase={suspended?.phase}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          icon={
            <span
              data-slot="tool-trace-node"
              data-status={status ?? "done"}
              role={active ? "img" : undefined}
              aria-label={active ? gt("Running") : undefined}
              aria-hidden={!active || undefined}
            >
              {iconStep ? (
                <StepIcon step={iconStep} size={15} />
              ) : (
                <GroupIcon size={15} aria-hidden />
              )}
            </span>
          }
          label={
            <span data-slot="tool-trace-header-label">
              <span data-slot="tool-trace-summary">
                <TraceLabel label={summary} step={summaryStep} active={active} />
              </span>
              {liveSnippet && <span data-slot="tool-trace-live-preview">{liveSnippet}</span>}
            </span>
          }
          trailing={
            <span data-slot="tool-trace-trailing">
              {suspended?.phase && <TracePhase phase={suspended.phase} />}
              {showFailure && (
                <span data-slot="tool-trace-error">
                  {showFailureCount ? (
                    gt("{failed} of {total} failed", {
                      failed: failures.length,
                      total: count,
                    })
                  ) : (
                    <T>Failed</T>
                  )}
                </span>
              )}
              {count > 1 && !showFailureCount && (summaryStep || !callCount) && (
                <span data-slot="tool-trace-count">{count}</span>
              )}
              {active ? (
                <span data-slot="tool-trace-phase" data-phase="running">
                  <T>Running</T>
                </span>
              ) : durationLabel && !steps.some((step) => step.status === "running") ? (
                <span data-slot="tool-trace-duration">{durationLabel}</span>
              ) : null}
              <CaretRight data-slot="tool-trace-caret" size={11} aria-hidden="true" />
            </span>
          }
        />
        <RevealDisclosure id={panelId} open={open}>
          <div data-slot="tool-trace-body">
            <WorkLogList>
              {steps.length ? (
                steps.map((step) => (
                  <TraceStep key={step.id} step={step} environmentId={environmentId} />
                ))
              ) : (
                <WorkLogRow label={<T>No steps recorded</T>} />
              )}
            </WorkLogList>
          </div>
        </RevealDisclosure>
      </div>
    </WorkLogBlock>
  );
}
