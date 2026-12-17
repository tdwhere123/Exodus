import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { useGT } from "gt-react";

import { GitFork } from "~/ui/icons";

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

function notice(label: string, detail: string) {
  if (!detail || label === detail) {
    return <p data-slot="conversation-timeline-notice">{label}</p>;
  }
  return (
    <details data-slot="conversation-timeline-notice">
      <summary>{label}</summary>
      <span className="whitespace-pre-wrap wrap-anywhere">{detail}</span>
    </details>
  );
}

export function TimelineRunNotice({ row }: { readonly row: TimelineWindowItem }) {
  const gt = useGT();
  const { item } = row;
  switch (item.type) {
    case "run_interrupt_request":
      return notice(
        item.unresponsiveAt ? gt("Stop not confirmed") : gt("Stop requested"),
        item.message,
      );
    case "run_interrupt_result":
      return notice(stopLabel(item.message, gt), item.message);
    case "error":
      return notice(failureLabel(item.failure.class, gt), item.failure.message);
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
