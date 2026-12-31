import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { X } from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { Button } from "~/ui/primitives/button";
import type { ActivityFeedPresentation, ActivityStreamEntry } from "./activityTypes";

interface ActivityFeedWidgetProps extends ActivityFeedPresentation {
  readonly emptyAction: string;
  readonly onRecover: (() => void) | undefined;
  readonly filteredEntries: readonly ActivityStreamEntry[];
  readonly showInProgress: boolean;
  readonly showHistoryGaps: boolean;
  readonly historicalWork?: ReactNode | undefined;
}

export function ActivityFeedWidget({
  projection,
  status,
  inspectNotice,
  onDismissInspectNotice,
  onRetry,
  emptyDescription,
  emptyAction,
  onRecover,
  onInspectTarget,
  filteredEntries,
  showInProgress,
  showHistoryGaps,
  historicalWork,
}: ActivityFeedWidgetProps) {
  const gt = useGT();
  // Keep an outstanding gap visible even after newer events push it down the timeline.
  const gap = showHistoryGaps ? projection.historyGaps[0] : undefined;
  const rows = [
    ...(gap ? [{ ...gap, title: gt("History gap"), statusLabel: gap.gapWindowLabel }] : []),
    ...filteredEntries.slice(0, 4).filter((entry) => entry.id !== gap?.id),
    ...(showInProgress ? projection.inProgress.slice(0, 4) : []),
  ].slice(0, 4);
  return (
    <section data-slot="activity-widget" aria-label={gt("Activity feed")} data-status={status}>
      {inspectNotice ? (
        <div role="status">
          {inspectNotice}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Dismiss notice")}
            onClick={onDismissInspectNotice}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {status === "loading" ? (
        <div aria-busy="true">
          <Skeleton className="h-10 w-full" />
        </div>
      ) : status === "error" ? (
        <div role="alert">
          {gt("Unable to load activity")}
          {onRetry ? (
            <Button size="sm" variant="ghost-muted" onClick={onRetry}>
              {gt("Retry")}
            </Button>
          ) : null}
        </div>
      ) : status === "offline" || status === "unbound" || rows.length === 0 ? (
        <div role="status">
          {projection.activeScopeLabel}{" "}
          {emptyDescription ?? (historicalWork ? gt("No live activity") : gt("No activity yet"))}
          {onRecover && (
            <Button size="compact" variant="ghost-muted" onClick={onRecover}>
              {emptyAction}
            </Button>
          )}
        </div>
      ) : (
        rows.map((row) => {
          const { target, sourceLabel, title, timestampLabel } = row;
          const statusLabel =
            "hasHistoryGap" in row &&
            row.hasHistoryGap &&
            row.entryKind !== "history_gap" &&
            row.subscriptionId !== gap?.subscriptionId
              ? gt("History gap")
              : row.statusLabel;
          const content = (
            <>
              <span className="truncate font-medium">{sourceLabel}</span>
              <span>{timestampLabel}</span>
              <span className="col-span-2 truncate">
                {title} · {statusLabel}
              </span>
            </>
          );
          return target && onInspectTarget ? (
            <button
              key={row.id}
              data-slot="activity-widget-row"
              type="button"
              onClick={() => onInspectTarget(target, { sourceLabel, title })}
            >
              {content}
            </button>
          ) : (
            <div key={row.id} data-slot="activity-widget-row">
              {content}
            </div>
          );
        })
      )}
      {status === "ready" ? historicalWork : null}
    </section>
  );
}
