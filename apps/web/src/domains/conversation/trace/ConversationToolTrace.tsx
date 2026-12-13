import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import {
  Brain,
  CaretRight,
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

function resolveLiveTraceSnippet(
  summary: string,
  steps: readonly ToolTraceStep[],
): string | undefined {
  const trimmedSummary = summary.trim();
  const activeStep =
    steps.findLast((step) => step.status === "running") ??
    steps.findLast((step) => step.kind === "thinking" && Boolean(step.detail));
  if (!activeStep) return undefined;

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
  const detail = step.detail;
  const Icon = stepIcons[step.kind];
  const hasLongOrMultilineDetail =
    detail !== undefined &&
    detail.length > 0 &&
    (step.kind === "thinking" || detail.includes("\n") || detail.length > 80);
  const expandable = hasSeparateDetails || hasLongOrMultilineDetail;
  const showInlineDetail =
    detail !== undefined &&
    detail.length > 0 &&
    step.kind !== "thinking" &&
    !detail.includes("\n") &&
    detail.length <= 80 &&
    !hasSeparateDetails;

  return (
    <div data-slot="tool-trace-step" data-kind={step.kind} data-status={step.status}>
      <WorkLogRow
        icon={
          <span data-slot="tool-trace-step-node" data-kind={step.kind} data-status={step.status}>
            {step.status !== "error" && <Icon size={13} aria-hidden />}
          </span>
        }
        label={
          <span data-slot="tool-trace-step-label">
            <span data-slot="tool-trace-step-title">
              <ActivityShimmer active={step.status === "running"}>{step.label}</ActivityShimmer>
            </span>
            {showInlineDetail && <span data-slot="tool-trace-inline-detail">{step.detail}</span>}
          </span>
        }
        trailing={
          <>
            {step.status === "error" && (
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
            <WorkLogDetails followLive={step.status === "running"}>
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
  const liveSnippet =
    status === "running" && !open ? resolveLiveTraceSnippet(summary, steps) : undefined;
  const failedSteps =
    status === "error" ? steps.filter((step) => step.status === "error").length : 0;
  const showFailureCount = failedSteps > 0 && steps.length > 1;
  const current = steps.findLast((step) => step.status === "running");
  const Icon = current
    ? stepIcons[current.kind]
    : steps.every((step) => step.kind === "thinking")
      ? Brain
      : Hammer;

  return (
    <WorkLogBlock>
      <div data-slot="tool-trace" data-separator={separator || undefined}>
        <WorkLogButton
          data-slot="tool-trace-trigger"
          data-status={status}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          icon={
            <span
              data-slot="tool-trace-node"
              data-status={status ?? "done"}
              role={status === "running" ? "img" : undefined}
              aria-label={status === "running" ? gt("Running") : undefined}
              aria-hidden={status !== "running" || undefined}
            >
              <Icon size={15} aria-hidden />
            </span>
          }
          label={
            <span data-slot="tool-trace-header-label">
              <span data-slot="tool-trace-summary">
                <ActivityShimmer active={status === "running"}>{summary}</ActivityShimmer>
              </span>
              {liveSnippet && <span data-slot="tool-trace-live-preview">{liveSnippet}</span>}
            </span>
          }
          trailing={
            <span data-slot="tool-trace-trailing">
              {status === "error" && (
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
