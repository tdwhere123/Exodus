import { T, Var, useGT } from "gt-react";
import { useId, useState } from "react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { CaretDown } from "~/ui/icons";
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";

import { WorkerDelegationCard } from "./WorkerDelegationCard";
import type { WorkerStackItem, WorkerStatus } from "./workerTypes";
import "./worker.css";
import "./worker-delegation.css";

export interface WorkerDelegationStackProps {
  readonly workers: readonly WorkerStackItem[];
  readonly defaultExpanded?: boolean;
  readonly elapsedLabel?: string;
  readonly feedback?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
}

const MAX_STACK_AVATARS = 3;

function needsResponse(status: WorkerStatus) {
  return status === "waiting_approval" || status === "waiting_question";
}

export function WorkerDelegationStack({
  workers,
  defaultExpanded = false,
  elapsedLabel,
  feedback,
  errorMessage,
}: WorkerDelegationStackProps) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultExpanded);
  const panelId = useId();

  if (errorMessage) {
    return (
      <p data-slot="worker-delegation-feedback" role="alert">
        {errorMessage}
      </p>
    );
  }
  if (workers.length === 0) {
    return feedback ? (
      <p data-slot="worker-delegation-feedback" role="status">
        {feedback}
      </p>
    ) : null;
  }
  if (workers.length === 1) {
    return (
      <div data-slot="worker-delegation-group">
        <WorkerDelegationCard {...workers[0]!} />
        {feedback && (
          <p data-slot="worker-delegation-feedback" role="status">
            {feedback}
          </p>
        )}
      </div>
    );
  }

  const first = workers[0]!;
  const dispatcher =
    first.dispatcherBotId &&
    workers.every((worker) => worker.dispatcherBotId === first.dispatcherBotId)
      ? first.dispatchedByName
      : undefined;
  const ordered = workers.toSorted(
    (a, b) => Number(needsResponse(b.status)) - Number(needsResponse(a.status)),
  );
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
        : counts.running
          ? "info"
          : undefined;
  const labels = {
    waiting_approval: (count) => gt("{count} waiting for approval", { count }),
    waiting_question: (count) => gt("{count} waiting for an answer", { count }),
    failed: (count) => gt("{count} failed", { count }),
    waiting_resource: (count) => gt("{count} waiting for host resources", { count }),
    running: (count) => gt("{count} running", { count }),
    queued: (count) => gt("{count} queued", { count }),
    unknown: (count) => gt("{count} checking status", { count }),
    completed: (count) => gt("{count} completed", { count }),
    cancelled: (count) => gt("{count} cancelled", { count }),
  } satisfies Record<WorkerStatus, (count: number) => string>;
  const statuses = (Object.keys(labels) as WorkerStatus[]).filter((status) => counts[status]);
  const describe = (status: WorkerStatus) => labels[status](counts[status]!);
  const summary = statuses.map(describe).join(" · ");
  const important = statuses.filter((status) => needsResponse(status) || status === "failed");

  const avatarItems = ordered.map((worker) => (
    <WorkerAvatar
      key={worker.id}
      size="md"
      shape="circle"
      running={worker.status === "running"}
      model={worker.modelLabel}
      responsibleBotName={worker.responsibleBotName}
    />
  ));

  return (
    <div data-slot="worker-stack">
      <div
        data-slot="worker-stack-trigger"
        data-settled={settled || undefined}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((current) => !current);
          }
        }}
      >
        <div data-slot="worker-stack-avatars" aria-hidden="true">
          <HoverScatterStack
            items={avatarItems}
            overlapPx={3}
            scatterGapPx={4}
            maxVisible={MAX_STACK_AVATARS}
          />
        </div>
        <div data-slot="worker-stack-copy">
          <span data-slot="worker-stack-title">
            {dispatcher ? (
              gt("{name} delegated {count} workers", { name: dispatcher, count: workers.length })
            ) : (
              <T>
                <Var>{workers.length}</Var> workers
              </T>
            )}
          </span>
          <span data-slot="worker-stack-summary" data-tone={tone} aria-hidden="true">
            {important.length ? important.map(describe).join(" · ") : summary}
          </span>
          <span className="sr-only">{summary}</span>
        </div>
        {elapsedLabel && <span data-slot="worker-stack-elapsed">{elapsedLabel}</span>}
        <CaretDown data-slot="worker-stack-caret" size={14} aria-hidden="true" />
      </div>
      <RevealDisclosure id={panelId} open={open}>
        <div data-slot="worker-stack-panel">
          {ordered.map((worker) => (
            <WorkerDelegationCard
              key={worker.id}
              {...worker}
              dispatchedByName={dispatcher ? "" : worker.dispatchedByName}
            />
          ))}
        </div>
      </RevealDisclosure>
      {feedback ? (
        <p data-slot="worker-delegation-feedback" role="status">
          {feedback}
        </p>
      ) : null}
    </div>
  );
}
