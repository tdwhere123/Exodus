import { T, Var, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { CaretDown } from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";

import { WorkerDelegationCard } from "./WorkerDelegationCard";
import type { WorkerStackItem, WorkerStatus } from "./workerTypes";

interface WorkerDelegationStackProps {
  readonly workers: readonly WorkerStackItem[];
  readonly defaultExpanded?: boolean;
  readonly elapsedLabel?: string;
}

export function WorkerDelegationStack({
  workers,
  defaultExpanded = false,
  elapsedLabel,
}: WorkerDelegationStackProps) {
  const gt = useGT();
  if (workers.length === 0) return null;
  if (workers.length === 1) return <WorkerDelegationCard {...workers[0]!} />;

  const counts: Partial<Record<WorkerStatus, number>> = {};
  for (const { status } of workers) counts[status] = (counts[status] ?? 0) + 1;
  const settled = workers.every(
    ({ status }) => status === "completed" || status === "cancelled" || status === "failed",
  );
  const tone =
    counts.waiting_approval || counts.waiting_question
      ? "warning"
      : counts.failed
        ? "danger"
        : undefined;
  const labels = {
    waiting_approval: (count) => gt("{count} waiting for approval", { count }),
    waiting_question: (count) => gt("{count} waiting for an answer", { count }),
    failed: (count) => gt("{count} failed", { count }),
    waiting_resource: (count) => gt("{count} waiting for host resources", { count }),
    running: (count) => gt("{count} running", { count }),
    unknown: (count) => gt("{count} checking status", { count }),
    completed: (count) => gt("{count} completed", { count }),
    cancelled: (count) => gt("{count} cancelled", { count }),
  } satisfies Record<WorkerStatus, (count: number) => string>;
  const summary = (Object.keys(labels) as WorkerStatus[])
    .flatMap((status) => {
      const count = counts[status];
      return count ? [labels[status](count)] : [];
    })
    .join(" · ");

  return (
    <Collapsible defaultOpen={defaultExpanded} data-slot="worker-stack">
      <CollapsibleTrigger data-slot="worker-stack-trigger" data-settled={settled || undefined}>
        <span data-slot="worker-stack-avatars" aria-hidden="true">
          {workers.slice(0, 3).map((worker, index, stackedWorkers) => (
            <WorkerAvatar
              key={worker.id}
              size="sm"
              running={worker.status === "running"}
              responsibleBotName={worker.responsibleBotName}
              {...(index === stackedWorkers.length - 1 && worker.responsibleBotPortraitSrc
                ? { responsibleBotPortraitSrc: worker.responsibleBotPortraitSrc }
                : {})}
            />
          ))}
          {workers.length > 3 && (
            <span data-slot="worker-stack-overflow">
              {gt("+{count}", { count: workers.length - 3 })}
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-(--ex-text)">
            <T>
              <Var>{workers.length}</Var> workers
            </T>
          </span>
          <span data-slot="worker-stack-summary" data-tone={tone}>
            {summary}
          </span>
        </span>
        {elapsedLabel && <span className="shrink-0 tabular-nums">{elapsedLabel}</span>}
        <CaretDown data-slot="worker-stack-caret" size={14} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="mt-1 rounded-lg border border-(--ex-border) bg-(--ex-surface-subtle)/40 p-1">
          {workers.map((worker) => (
            <WorkerDelegationCard key={worker.id} {...worker} />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
