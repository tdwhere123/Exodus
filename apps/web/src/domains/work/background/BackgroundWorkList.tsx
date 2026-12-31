import type { WorkItemId } from "@exodus/contracts/protocol/identity";
import { T, Var, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { Button } from "~/ui/primitives/button";

import { WorkerStatus } from "../worker/WorkerDelegationCard";
import type {
  GroupedBackgroundWork,
  ProjectedWorkerDelegation,
} from "../worker/connected/workerProjection";
import type { WorkHistoryView } from "../history/workHistoryQuery";
import "./background-work.css";

function BackgroundWorkRowCard({
  item,
  onInspect,
  onBringIntoConversation,
  onCancel,
  onRetry,
}: {
  readonly item: ProjectedWorkerDelegation;
  readonly onInspect: () => void;
  readonly onBringIntoConversation: () => void;
  readonly onCancel?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  const gt = useGT();
  const distinctResponsible = item.dispatchedByName !== item.responsibleBotName;

  return (
    <li
      data-slot="background-work-row"
      data-status={item.status}
      data-new-outcome={item.hasNewOutcome ? "true" : undefined}
    >
      <div data-slot="background-work-row-top">
        <div data-slot="background-work-row-identity">
          <WorkerAvatar
            size="sm"
            shape="circle"
            running={item.status === "running"}
            model={item.modelLabel}
            responsibleBotName={item.responsibleBotName}
          />
          <div data-slot="background-work-row-copy">
            <button
              type="button"
              data-slot="background-work-row-open"
              aria-label={gt("Open Worker: {title}", { title: item.row.title })}
              onClick={onInspect}
            >
              {item.row.title}
            </button>
            <div data-slot="background-work-row-meta">
              <span>
                {distinctResponsible ? (
                  <T>
                    Dispatched by <Var>{item.dispatchedByName}</Var> · Responsible:{" "}
                    <Var>{item.responsibleBotName}</Var>
                  </T>
                ) : (
                  <T>
                    Dispatched by <Var>{item.dispatchedByName}</Var>
                  </T>
                )}
              </span>
              {item.elapsedLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{item.elapsedLabel}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <div data-slot="background-work-row-badges">
          {item.hasNewOutcome && (
            <span data-slot="background-work-new-outcome">
              <T>New outcome</T>
            </span>
          )}
          <WorkerStatus status={item.status} />
        </div>
      </div>

      {item.status === "unknown" && (
        <p data-slot="background-work-notice" data-notice="unknown-outcome">
          <span aria-hidden="true" data-slot="background-work-notice-dot" />
          <span>
            <T>Verifying outcome...</T>
          </span>
        </p>
      )}

      {item.waitingResourceNotice && (
        <p data-slot="background-work-notice" data-tone="warning" data-notice="waiting-resource">
          <span aria-hidden="true" data-slot="background-work-notice-dot" />
          <span>{item.waitingResourceNotice}</span>
        </p>
      )}

      <div data-slot="background-work-row-actions">
        <Button size="compact" variant="ghost-muted" onClick={onInspect}>
          <T>Inspect Worker</T>
        </Button>
        {item.status === "completed" && (
          <Button size="compact" variant="secondary" onClick={onBringIntoConversation}>
            <T>Bring into conversation</T>
          </Button>
        )}
        {item.canCancel && onCancel && (
          <Button size="compact" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        )}
        {item.canRetry && item.status !== "unknown" && onRetry && (
          <Button size="compact" variant="secondary" onClick={onRetry}>
            <T>Retry</T>
          </Button>
        )}
      </div>
    </li>
  );
}

export function BackgroundWorkSection({
  sectionKey,
  title,
  items,
  onInspect,
  onBringIntoConversation,
  onCancel,
  onRetry,
}: {
  readonly sectionKey: "needs-you" | "running" | "completed";
  readonly title: string;
  readonly items: ReadonlyArray<ProjectedWorkerDelegation>;
  readonly onInspect: (workItemId: WorkItemId) => void;
  readonly onBringIntoConversation: (item: ProjectedWorkerDelegation) => void;
  readonly onCancel?: ((item: ProjectedWorkerDelegation) => void) | undefined;
  readonly onRetry?: ((item: ProjectedWorkerDelegation) => void) | undefined;
}) {
  if (items.length === 0) return null;
  return (
    <section data-slot="background-work-section" data-section={sectionKey}>
      <div data-slot="background-work-section-header">
        <h3 data-slot="background-work-section-title">{title}</h3>
        {sectionKey !== "completed" ? (
          <span data-ex-tabular="" data-slot="background-work-section-count">
            {items.length}
          </span>
        ) : null}
      </div>
      <ul data-slot="background-work-list" role="list">
        {items.map((item) => (
          <BackgroundWorkRowCard
            key={item.id}
            item={item}
            onInspect={() => onInspect(item.id)}
            onBringIntoConversation={() => onBringIntoConversation(item)}
            onCancel={onCancel ? () => onCancel(item) : undefined}
            onRetry={onRetry ? () => onRetry(item) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

export function BackgroundWorkHistoryFooter({
  history,
  compact = false,
}: {
  readonly history: WorkHistoryView | null;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  if (history === null) return null;
  const page = history.page;
  const partial = page !== null && page.items.length < page.completedCount;
  if (history.phase === "ready" && !partial) return null;
  return (
    <div
      data-slot="background-work-history-footer"
      className="flex flex-wrap items-center gap-2 px-2 text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
      aria-busy={history.phase === "loading" || history.phase === "loading_more"}
    >
      {partial && (
        <p data-slot="background-work-history-count">
          {gt("Showing {shown} of {total} completed", {
            shown: page.items.length,
            total: page.completedCount,
          })}
        </p>
      )}
      {history.phase === "loading" && (
        <p role="status">
          <T>Loading completed work…</T>
        </p>
      )}
      {history.phase === "loading_more" && (
        <p role="status">
          <T>Loading more completed work…</T>
        </p>
      )}
      {history.phase === "error" && (
        <>
          <p role="alert">
            <T>Unable to load completed work.</T>
          </p>
          {history.canRetry && (
            <Button size="compact" variant="ghost-muted" onClick={history.retry}>
              <T>Retry</T>
            </Button>
          )}
        </>
      )}
      {!compact && history.phase === "ready" && page?.nextCursor != null && (
        <Button size="compact" variant="ghost-muted" onClick={history.loadMore}>
          <T>Load more completed work</T>
        </Button>
      )}
    </div>
  );
}

export function BackgroundWorkWidget({
  grouped,
  history = null,
  status,
  errorMessage,
  onInspect,
}: {
  readonly grouped: GroupedBackgroundWork;
  readonly history?: WorkHistoryView | null;
  readonly status: "loading" | "error" | "ready";
  readonly errorMessage: string | undefined;
  readonly onInspect: (id: WorkItemId) => void;
}) {
  const gt = useGT();
  const recent =
    history === null
      ? grouped.completed
          .toSorted((a, b) => b.workItem.updatedAt.localeCompare(a.workItem.updatedAt))
          .slice(0, 3)
      : grouped.completed;
  const confirmedCounts = history === null || history.page !== null;
  const hasRows = grouped.needsYou.length > 0 || grouped.running.length > 0 || recent.length > 0;
  return (
    <div data-slot="background-work-widget" aria-busy={status === "loading"}>
      {status === "loading" && (
        <p role="status">
          <T>Loading background work…</T>
        </p>
      )}
      {status === "error" && (
        <p role="alert">{errorMessage ?? gt("Unable to load background work.")}</p>
      )}
      {status === "ready" && confirmedCounts && grouped.filteredCount === 0 && !hasRows && (
        <p>
          {grouped.totalCount === 0
            ? gt("No background work yet")
            : gt("No matching background work")}
        </p>
      )}
      {status === "ready" &&
        (
          [
            ["needs-you", gt("Needs You"), grouped.needsYou],
            ["running", gt("Running"), grouped.running],
            ["completed", history === null ? gt("Completed") : gt("Recent completed"), recent],
          ] as const
        ).map(
          ([key, title, items]) =>
            items.length > 0 && (
              <section key={key} data-section={key}>
                <h3 data-slot="background-work-section-title">{title}</h3>
                {items.map((item) => (
                  <button key={item.id} type="button" onClick={() => onInspect(item.id)}>
                    <span data-slot="background-work-widget-title">{item.row.title}</span>
                    <span data-slot="background-work-widget-bot">{item.responsibleBotName}</span>
                    <WorkerStatus status={item.status} />
                  </button>
                ))}
              </section>
            ),
        )}
      {status === "ready" && <BackgroundWorkHistoryFooter history={history} compact />}
    </div>
  );
}
