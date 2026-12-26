import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { GitFork } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

import { isRetryableFailedTurnRow } from "../timelineState";
import { ConnectedForkConclusionSource } from "../../fork/connected/ForkConclusionSource";

type Failure = Extract<TimelineWindowItem["item"], { type: "error" }>["failure"];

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

function notice(label: string, detail: string, action?: ReactNode, feedback?: ReactNode) {
  const body =
    !detail || label === detail ? (
      <p data-slot="conversation-timeline-notice">{label}</p>
    ) : (
      <details data-slot="conversation-timeline-notice">
        <summary>{label}</summary>
        <span className="whitespace-pre-wrap wrap-anywhere">{detail}</span>
      </details>
    );
  if (!action && !feedback) return body;
  return (
    <div data-slot="conversation-timeline-notice-row" className="grid gap-1">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">{body}</div>
        {action}
      </div>
      {feedback}
    </div>
  );
}

export function TimelineRunNotice({
  row,
  onRetryRun,
  canRetry = false,
  environmentId,
}: {
  readonly row: TimelineWindowItem;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly onRetryRun?:
    | ((item: TimelineWindowItem) => Promise<boolean> | boolean | void)
    | undefined;
  readonly canRetry?: boolean | undefined;
}) {
  const gt = useGT();
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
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
            setRetryFailed(false);
            void Promise.resolve()
              .then(() => onRetryRun(row))
              .then(
                (outcome) => {
                  if (outcome === false) setRetryFailed(true);
                },
                () => {
                  setRetryFailed(true);
                },
              )
              .finally(() => setRetrying(false));
          }}
        >
          <T>Retry</T>
        </InlineButton>
      ) : undefined;
      const retryFeedback =
        showRetry && retryFailed ? (
          <p
            role="alert"
            data-slot="conversation-timeline-retry-error"
            className="text-xs text-(color:--ex-text-muted)"
          >
            <T>Could not retry this turn. Try sending your message again.</T>
          </p>
        ) : undefined;
      return notice(
        failureLabel(item.failure.class, gt),
        item.failure.message,
        retryAction,
        retryFeedback,
      );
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
            {environmentId &&
              (item.forkBringBackId || row.turnItemId.startsWith("bring-back-item:")) && (
                <ConnectedForkConclusionSource
                  environmentId={environmentId}
                  bringBackId={
                    item.forkBringBackId ?? row.turnItemId.slice("bring-back-item:".length)
                  }
                />
              )}
          </figure>
        );
      }
      break;
  }
  return row.textPreview ? <p data-slot="conversation-timeline-notice">{row.textPreview}</p> : null;
}
