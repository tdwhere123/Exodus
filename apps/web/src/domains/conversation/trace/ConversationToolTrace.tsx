import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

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
import { HistoryTraceStepDetail, TraceStepDetail } from "./HistoryTraceStepDetail";
import type { ToolTraceStatus, ToolTraceStep } from "./traceTypes";
import "./trace.css";

export type { ConversationToolTraceProps, ToolTraceStatus, ToolTraceStep };
export { TraceStepDetail };

const stepIcons = {
  thinking: Brain,
  read: FileText,
  edit: PencilSimple,
  search: MagnifyingGlass,
  command: TerminalWindow,
  delegate: UsersThree,
};

interface ConversationToolTraceProps {
  readonly summary: string;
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

function TraceStep({
  step,
  environmentId,
}: {
  readonly step: ToolTraceStep;
  readonly environmentId: ConversationToolTraceProps["environmentId"];
}) {
  const [expanded, setExpanded] = useState(false);
  const request = environmentId ? step.historyDetailRequest : undefined;
  const hasSeparateDetails = Boolean(
    request || step.historyCitations !== undefined || step.monoOutput !== undefined,
  );
  const { detail, lineStats } = step;
  const active = step.status === "running" && !step.phase;
  const Icon = step.phase === "waiting" || step.phase === "pending" ? Clock : stepIcons[step.kind];
  const hasLongOrMultilineDetail =
    detail !== undefined &&
    detail.length > 0 &&
    (step.kind === "thinking" || detail.includes("\n") || detail.length > 80);
  const expandable = step.kind === "command" || hasSeparateDetails || hasLongOrMultilineDetail;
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
            {step.status !== "error" && <Icon size={13} aria-hidden />}
          </span>
        }
        label={
          <span data-slot="tool-trace-step-label">
            <span data-slot="tool-trace-step-title">
              <ActivityShimmer active={active}>{step.label}</ActivityShimmer>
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
                  <HistoryTraceStepDetail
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
    active && !open && current ? resolveLiveTraceSnippet(summary, current) : undefined;
  const failedSteps = steps.filter((step) => step.status === "error" && !step.phase).length;
  const showFailureCount = failedSteps > 0 && steps.length > 1;
  const showFailure = failedSteps > 0 || (status === "error" && !suspended);
  const Icon = current
    ? stepIcons[current.kind]
    : waiting
      ? Clock
      : steps.every((step) => step.kind === "thinking")
        ? Brain
        : Hammer;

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
              <Icon size={15} aria-hidden />
            </span>
          }
          label={
            <span data-slot="tool-trace-header-label">
              <span data-slot="tool-trace-summary">
                <ActivityShimmer active={active}>{summary}</ActivityShimmer>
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
                    gt("{failed} of {total} failed", { failed: failedSteps, total: steps.length })
                  ) : (
                    <T>Failed</T>
                  )}
                </span>
              )}
              {steps.length > 1 && !showFailureCount && (
                <span data-slot="tool-trace-count">{steps.length}</span>
              )}
              {durationLabel && <span data-slot="tool-trace-duration">{durationLabel}</span>}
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
