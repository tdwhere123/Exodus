import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import { useGT, useMessages } from "gt-react";

import { ConversationToolTrace } from "./ConversationToolTrace";
import { projectTurnItemsToToolTrace, type TraceDiffTarget } from "./traceProjection";

export interface TurnToolTraceGroupProps {
  readonly items: readonly OrchestrationV2TurnItem[];
  readonly workspaceRoot?: string | undefined;
  readonly summary?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly separator?: boolean | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenDiff?: ((target: TraceDiffTarget) => void) | undefined;
}

export function TurnToolTraceGroup({
  items,
  workspaceRoot,
  summary: summaryOverride,
  nowMs,
  defaultExpanded = false,
  separator = false,
  onOpenFile,
  onOpenDiff,
}: TurnToolTraceGroupProps) {
  const gt = useGT();
  const messages = useMessages();
  const projection = projectTurnItemsToToolTrace(items, {
    workspaceRoot,
    nowMs,
    resolve: messages,
    onOpenFile,
    onOpenDiff,
  });

  if (projection === null) return null;

  return (
    <section
      data-slot="turn-tool-trace-group"
      data-status={projection.status}
      aria-label={gt("Tool activity")}
    >
      <ConversationToolTrace
        summary={summaryOverride ?? projection.summary}
        {...(projection.durationLabel ? { durationLabel: projection.durationLabel } : {})}
        status={projection.status}
        steps={projection.steps}
        defaultExpanded={defaultExpanded}
        separator={separator}
      />
    </section>
  );
}
