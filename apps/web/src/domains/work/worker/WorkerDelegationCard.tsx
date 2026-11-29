import { T, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { GitBranch } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import type { WorkerIdentity } from "./workerTypes";
import "./worker.css";

interface WorkerDelegationCardProps extends WorkerIdentity {
  readonly onOpenWorker: () => void;
}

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
      <GitBranch aria-hidden="true" size={14} />
      <span>{workspaceCopyLabel}</span>
    </>
  );

  return onOpenWorkspaceCopy ? (
    <Button
      variant="secondary"
      size="sm-multiline"
      onClick={onOpenWorkspaceCopy}
      aria-label={gt("Open workspace copy: {copy}", { copy: workspaceCopyLabel })}
    >
      {content}
    </Button>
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
}: WorkerDelegationCardProps) {
  const gt = useGT();
  return (
    <div data-slot="worker-delegation">
      <WorkerAvatar
        size="sm"
        running={status === "running"}
        responsibleBotName={responsibleBotName}
        {...(responsibleBotPortraitSrc ? { responsibleBotPortraitSrc } : {})}
      />
      <div data-slot="worker-delegation-body">
        <div data-slot="worker-identity-line">
          <p data-slot="worker-title">{title}</p>
          <WorkerStatus status={status} />
        </div>
        <p data-slot="worker-meta">
          {gt("Temporary Worker · Dispatched by {name}", { name: dispatchedByName })}
        </p>
        {workspaceCopyLabel && (
          <div data-slot="worker-copy-row">
            <WorkerWorkspaceCopy
              workspaceCopyLabel={workspaceCopyLabel}
              onOpenWorkspaceCopy={onOpenWorkspaceCopy}
            />
          </div>
        )}
      </div>
      <Button variant="ghost-muted" size="compact" onClick={onOpenWorker}>
        <T>Inspect</T>
      </Button>
    </div>
  );
}
