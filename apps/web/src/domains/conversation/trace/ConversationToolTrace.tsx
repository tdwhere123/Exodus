import { T, useGT } from "gt-react";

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

function TraceStep({ step }: { readonly step: ToolTraceStep }) {
  const Icon = stepIcons[step.kind];
  return (
    <li data-slot="tool-trace-step">
      <Icon size={14} aria-hidden="true" />
      <div data-slot="tool-trace-step-content">
        <div data-slot="tool-trace-step-line">
          <span>{step.label}</span>
          {step.status === "running" && (
            <span>
              <T>Running</T>
            </span>
          )}
          {step.status === "done" && (
            <span>
              <T>Completed</T>
            </span>
          )}
          {step.status === "error" && (
            <span data-error="">
              <T>Failed</T>
            </span>
          )}
          {step.actionLabel && step.onAction && (
            <InlineButton tone="muted" onClick={step.onAction}>
              {step.actionLabel}
            </InlineButton>
          )}
        </div>
        {step.detail && <div data-slot="tool-trace-step-detail">{step.detail}</div>}
        {step.monoOutput !== undefined && (
          <pre data-slot="tool-trace-output">
            <code>{step.monoOutput}</code>
          </pre>
        )}
      </div>
    </li>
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
  return (
    <Collapsible defaultOpen={defaultExpanded} data-slot="tool-trace">
      <CollapsibleTrigger data-slot="tool-trace-trigger">
        <CaretRight data-slot="tool-trace-caret" size={12} aria-hidden="true" />
        <span data-slot="tool-trace-summary">{summary}</span>
        {status === "running" && <Spinner size="xs" aria-label={gt("Running")} />}
        {status === "error" && (
          <span data-error="">
            <T>Failed</T>
          </span>
        )}
        {durationLabel && <span data-slot="tool-trace-duration">{durationLabel}</span>}
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div data-slot="tool-trace-body">
          {steps.length > 0 ? (
            <ol data-slot="tool-trace-steps" role="list">
              {steps.map((step) => (
                <TraceStep key={step.id} step={step} />
              ))}
            </ol>
          ) : (
            <p>
              <T>No steps recorded</T>
            </p>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
