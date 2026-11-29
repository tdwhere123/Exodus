import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  Brain,
  CaretRight,
  Cpu,
  FileText,
  MagnifyingGlass,
  PencilSimple,
  TerminalWindow,
} from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Spinner } from "~/ui/layout/spinner";
import { InlineButton } from "~/ui/primitives/button";

import {
  WorkLogBlock,
  WorkLogButton,
  WorkLogDetails,
  WorkLogList,
  WorkLogRow,
} from "../rows/WorkLog";
import "./trace.css";

type ToolTraceStatus = "running" | "done" | "error";

interface ToolTraceStep {
  readonly id: string;
  readonly kind: "thinking" | "read" | "edit" | "command" | "search" | "delegate";
  readonly label: string;
  readonly detail?: string;
  readonly monoOutput?: string;
  readonly status?: ToolTraceStatus;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

interface ConversationToolTraceProps {
  readonly summary: string;
  readonly durationLabel?: string;
  readonly status?: ToolTraceStatus;
  readonly steps: readonly ToolTraceStep[];
  readonly defaultExpanded?: boolean;
}

const stepIcons = {
  thinking: Brain,
  read: FileText,
  edit: PencilSimple,
  command: TerminalWindow,
  search: MagnifyingGlass,
  delegate: Cpu,
} satisfies Record<ToolTraceStep["kind"], typeof FileText>;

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

function TraceStep({ step }: { readonly step: ToolTraceStep }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const Icon = stepIcons[step.kind];
  const expandable = step.monoOutput !== undefined || Boolean(step.detail);
  return (
    <div data-slot="tool-trace-step" data-status={step.status}>
      <WorkLogRow
        icon={
          step.status === "running" ? (
            <Spinner size="xs" aria-label={gt("Running")} />
          ) : (
            <Icon size={15} aria-hidden="true" />
          )
        }
        label={
          <span data-slot="tool-trace-step-label">
            {step.label}
            {step.detail && !expanded && (
              <span data-slot="tool-trace-inline-detail">{step.detail}</span>
            )}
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
                onClick: () => setExpanded(!expanded),
                onKeyDown: (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setExpanded(!expanded);
                  }
                },
              }
            : undefined
        }
      >
        {expandable && expanded && (
          <WorkLogDetails followLive={step.status === "running"}>
            <div data-slot="tool-trace-detail">
              {step.detail && <p>{step.detail}</p>}
              {step.monoOutput !== undefined && (
                <pre>
                  <code>{step.monoOutput}</code>
                </pre>
              )}
            </div>
          </WorkLogDetails>
        )}
      </WorkLogRow>
      {step.actionLabel && step.onAction && (
        <InlineButton tone="muted" onClick={step.onAction}>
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
  defaultExpanded = false,
}: ConversationToolTraceProps) {
  const gt = useGT();
  const Icon = stepIcons[dominantKind(steps)];
  return (
    <WorkLogBlock>
      <Collapsible defaultOpen={defaultExpanded} data-slot="tool-trace">
        <CollapsibleTrigger
          data-slot="tool-trace-trigger"
          data-status={status}
          render={
            <WorkLogButton
              icon={
                status === "running" ? (
                  <Spinner size="xs" aria-label={gt("Running")} />
                ) : (
                  <Icon size={15} aria-hidden="true" />
                )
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
          }
        />
        <CollapsiblePanel animate={false}>
          <div data-slot="tool-trace-body">
            <WorkLogList>
              {steps.length ? (
                steps.map((step) => <TraceStep key={step.id} step={step} />)
              ) : (
                <WorkLogRow label={<T>No steps recorded</T>} />
              )}
            </WorkLogList>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </WorkLogBlock>
  );
}
