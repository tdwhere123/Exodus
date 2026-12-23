import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { GitFork } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

type Failure = Extract<TimelineWindowItem["item"], { type: "error" }>["failure"];

function isRetryableFailedTurnRow(row: TimelineWindowItem): boolean {
  if (row.runId === null || row.item.type !== "error") return false;
  const { failure } = row.item;
  if (failure.retryable === false) return false;
  return (
    failure.class === "provider_error" ||
    failure.class === "transport_error" ||
    failure.class === "usage_limit" ||
    failure.class === "unknown"
  );
}

function failureLabel(kind: Failure["class"], gt: ReturnType<typeof useGT>) {
  switch (kind) {
    case "usage_limit":
      return gt("Usage limit reached");
    case "provider_error":
      return gt("Model service error");
    case "transport_error":
      return gt("Connection error");
    case "permission_error":
      return gt("Permission denied");
    case "validation_error":
      return gt("Request validation failed");
    case "unknown":
      return gt("Execution error");
  }
}

function stopLabel(reason: string, gt: ReturnType<typeof useGT>) {
  // Only a result is a receipt. The same reason can occur on a pending request.
  switch (reason) {
    case "Stopped by user":
      return gt("Stopped by user");
    case "Stopped by the provider":
      return gt("Stopped by the provider");
    case "Run interrupted before provider start":
      return gt("Stopped before the provider started");
    default:
      return gt("Stopped");
  }
}

function notice(label: string, detail: string, action?: ReactNode) {
  const body =
    !detail || label === detail ? (
      <p data-slot="conversation-timeline-notice">{label}</p>
    ) : (
      <details data-slot="conversation-timeline-notice">
        <summary>{label}</summary>
        <span className="whitespace-pre-wrap wrap-anywhere">{detail}</span>
      </details>
    );
  if (!action) return body;
  return (
    <div data-slot="conversation-timeline-notice-row" className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">{body}</div>
      {action}
    </div>
  );
}

export function TimelineRunNotice({
  row,
  onRetryRun,
  canRetry = false,
}: {
  readonly row: TimelineWindowItem;
  readonly onRetryRun?:
    | ((item: TimelineWindowItem) => Promise<boolean> | boolean | void)
    | undefined;
  readonly canRetry?: boolean | undefined;
}) {
  const gt = useGT();
  const [retrying, setRetrying] = useState(false);
  const { item } = row;
  switch (item.type) {
    case "run_interrupt_request":
      return notice(
        item.unresponsiveAt ? gt("Stop not confirmed") : gt("Stop requested"),
        item.message,
      );
    case "run_interrupt_result":
      return notice(stopLabel(item.message, gt), item.message);
    case "error": {
      const showRetry = canRetry && onRetryRun !== undefined && isRetryableFailedTurnRow(row);
      const retryAction = showRetry ? (
        <InlineButton
          tone="muted"
          disabled={retrying}
          aria-busy={retrying || undefined}
          onClick={() => {
            if (retrying) return;
            setRetrying(true);
            void Promise.resolve(onRetryRun(row)).finally(() => setRetrying(false));
          }}
        >
          <T>Retry</T>
        </InlineButton>
      ) : undefined;
      return notice(failureLabel(item.failure.class, gt), item.failure.message, retryAction);
    }
    case "system_notice":
      if (item.level === "error") return notice(gt("System error"), item.message);
      if (item.forkConclusion && item.title) {
        return (
          <figure data-slot="timeline-fork-conclusion">
            <blockquote>{item.message}</blockquote>
            <figcaption>
              <GitFork size={14} aria-hidden="true" />
              {gt("From branch · {title}", { title: item.title })}
            </figcaption>
          </figure>
        );
      }
      break;
  }
  return row.textPreview ? <p data-slot="conversation-timeline-notice">{row.textPreview}</p> : null;
}
