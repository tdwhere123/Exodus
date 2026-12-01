import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import {
  Brain,
  CaretRight,
  Eye,
  MagnifyingGlass,
  PencilSimple,
  Robot,
  TerminalWindow,
} from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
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

interface ConversationToolTraceProps {
  readonly summary: string;
  readonly durationLabel?: string;
  readonly status?: ToolTraceStatus;
  readonly steps: readonly ToolTraceStep[];
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly defaultExpanded?: boolean;
  readonly separator?: boolean;
}

const stepIcons = {
  thinking: Brain,
  read: Eye,
  edit: PencilSimple,
  command: TerminalWindow,
  search: MagnifyingGlass,
  delegate: Robot,
} satisfies Record<ToolTraceStep["kind"], typeof Eye>;

function dominantKind(steps: readonly ToolTraceStep[]) {
  const counts = new Map<ToolTraceStep["kind"], number>();
  for (const { kind } of steps) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  let dominant: ToolTraceStep["kind"] = "command";
  let highest = 0;
  for (const [kind, count] of counts) {
    if (count > highest) {
      highest = count;
      dominant = kind;
    }
  }
  return dominant;
}

function TraceStep({
  step,
  environmentId,
}: {
  readonly step: ToolTraceStep;
  readonly environmentId: ConversationToolTraceProps["environmentId"];
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const Icon = stepIcons[step.kind];
  const request = environmentId ? step.historyDetailRequest : undefined;
  const hasSeparateDetails = Boolean(
    request || step.historyCitations !== undefined || step.monoOutput !== undefined,
  );
  const expandable = hasSeparateDetails || Boolean(step.detail);
  const showInlineDetail =
    Boolean(step.detail) && !step.detail?.includes("\n") && !hasSeparateDetails && !expanded;

  return (
    <div data-slot="tool-trace-step" data-kind={step.kind} data-status={step.status}>
      <WorkLogRow
        icon={
          <span data-slot="tool-trace-icon" data-kind={step.kind} data-status={step.status}>
            {step.status === "running" ? (
              <Spinner size="xs" aria-label={gt("Running")} />
            ) : (
              <Icon size={15} aria-hidden="true" />
            )}
          </span>
        }
        label={
          <span data-slot="tool-trace-step-label">
            <span data-slot="tool-trace-step-title">{step.label}</span>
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
            {expandable && <CaretRight data-slot="tool-trace-caret" size={12} aria-hidden="true" />}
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
  const Icon = stepIcons[dominantKind(steps)];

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
            <span data-slot="tool-trace-icon" data-trigger="" data-status={status}>
              {status === "running" ? (
                <Spinner size="xs" aria-label={gt("Running")} />
              ) : (
                <Icon size={15} aria-hidden="true" />
              )}
            </span>
          }
          label={<span data-slot="tool-trace-summary">{summary}</span>}
          trailing={
            <>
              {status === "error" && (
                <span data-slot="tool-trace-error">
                  <T>Failed</T>
                </span>
              )}
              {durationLabel && <span data-slot="tool-trace-duration">{durationLabel}</span>}
              <CaretRight data-slot="tool-trace-caret" size={12} aria-hidden="true" />
            </>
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
