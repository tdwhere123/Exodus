import { T, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { CaretRight, GitBranch } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

import type { WorkerIdentity, WorkerStackItem } from "./workerTypes";
import "./worker.css";

export function WorkerStatus({ status }: Pick<WorkerIdentity, "status">) {
  let label;
  switch (status) {
    case "running":
      label = <T>Running</T>;
      break;
    case "waiting_approval":
      label = <T>Waiting for approval</T>;
      break;
    case "waiting_question":
      label = <T>Waiting for an answer</T>;
      break;
    case "waiting_resource":
      label = <T>Waiting for host resources</T>;
      break;
    case "completed":
      label = <T>Completed</T>;
      break;
    case "failed":
      label = <T>Failed</T>;
      break;
    case "cancelled":
      label = <T>Cancelled</T>;
      break;
    case "unknown":
      label = <T>Checking status…</T>;
      break;
  }
  return (
    <span data-slot="worker-status" data-status={status}>
      {label}
    </span>
  );
}

export function WorkerWorkspaceCopy({
  workspaceCopyLabel,
  onOpenWorkspaceCopy,
}: Pick<WorkerIdentity, "workspaceCopyLabel" | "onOpenWorkspaceCopy">) {
  const gt = useGT();
  if (!workspaceCopyLabel) return null;

  const content = (
    <>
      <GitBranch aria-hidden="true" size={11} />
      <span>{workspaceCopyLabel}</span>
    </>
  );

  return onOpenWorkspaceCopy ? (
    <InlineButton
      data-slot="worker-copy"
      tone="muted"
      onClick={(event) => {
        event.stopPropagation();
        onOpenWorkspaceCopy();
      }}
      aria-label={gt("Open workspace copy: {copy}", { copy: workspaceCopyLabel })}
    >
      {content}
    </InlineButton>
  ) : (
    <span data-slot="worker-copy">{content}</span>
  );
}

export function WorkerDelegationCard({
  title,
  status,
  dispatchedByName,
  responsibleBotName,
  responsibleBotPortraitSrc,
  workspaceCopyLabel,
  onOpenWorkspaceCopy,
  onOpenWorker,
  detail,
  elapsedLabel,
}: Omit<WorkerStackItem, "id">) {
  const gt = useGT();
  return (
    <div data-slot="worker-delegation">
      <WorkerAvatar
        size="sm"
        running={status === "running"}
        responsibleBotName={responsibleBotName}
        {...(responsibleBotPortraitSrc ? { responsibleBotPortraitSrc } : {})}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <button
            data-slot="worker-open"
            type="button"
            aria-label={gt("Open Worker: {title}", { title })}
            onClick={onOpenWorker}
          >
            {title}
          </button>
          {dispatchedByName && (
            <span className="truncate text-2xs">{gt("by {name}", { name: dispatchedByName })}</span>
          )}
        </div>
        {workspaceCopyLabel ? (
          <WorkerWorkspaceCopy
            workspaceCopyLabel={workspaceCopyLabel}
            onOpenWorkspaceCopy={onOpenWorkspaceCopy}
          />
        ) : detail ? (
          <div className="truncate text-2xs">{detail}</div>
        ) : null}
      </div>
      <WorkerStatus status={status} />
      {elapsedLabel && <span className="shrink-0 tabular-nums">{elapsedLabel}</span>}
      <CaretRight data-slot="worker-open-caret" size={14} aria-hidden="true" />
    </div>
  );
}
