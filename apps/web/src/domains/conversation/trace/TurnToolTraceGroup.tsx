import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import type { ToolCallVisibility } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { ConversationToolTrace } from "./ConversationToolTrace";
import {
  projectTurnItemsToToolTrace,
  type ProjectedToolTraceGroup,
  type TraceDiffTarget,
} from "./traceProjection";

export { projectTurnItemsToToolTrace, type ProjectedToolTraceGroup };

export interface TurnToolTraceGroupProps {
  readonly visibility?: ToolCallVisibility;
  readonly items: readonly OrchestrationV2TurnItem[];
  readonly renderTrace?: (trace: ProjectedToolTraceGroup) => ReactNode;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly summary?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly separator?: boolean | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenDiff?: ((target: TraceDiffTarget) => void) | undefined;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
}

export function TurnToolTraceGroup({
  items,
  visibility = "showAll",
  renderTrace,
  environmentId,
  workspaceRoot,
  summary: summaryOverride,
  nowMs,
  defaultExpanded = false,
  separator = false,
  onOpenFile,
  onOpenDiff,
  onOpenHistoryLink,
}: TurnToolTraceGroupProps) {
  const gt = useGT();
  const messages = useMessages();
  const projection = projectTurnItemsToToolTrace(items, {
    workspaceRoot,
    nowMs,
    resolve: messages,
    onOpenFile,
    onOpenDiff,
    onOpenHistoryLink,
  });

  if (projection === null) return null;
  // A failure may precede another still-running step in the same group.
  if (
    !projection.hasFailure &&
    visibility !== "showAll" &&
    !(visibility === "hideSuccessful" && projection.isStreaming)
  )
    return null;

  return (
    <section
      data-slot="turn-tool-trace-group"
      data-status={projection.status}
      aria-label={gt("Tool activity")}
    >
      {renderTrace ? (
        renderTrace(projection)
      ) : (
        <ConversationToolTrace
          summary={summaryOverride ?? projection.summary}
          summaryStep={summaryOverride === undefined ? projection.summaryStep : undefined}
          {...(projection.durationLabel ? { durationLabel: projection.durationLabel } : {})}
          status={projection.status}
          steps={projection.steps}
          environmentId={environmentId}
          defaultExpanded={defaultExpanded}
          separator={separator}
        />
      )}
    </section>
  );
}
