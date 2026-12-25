import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { CaretDown, DotsThree } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { InlineButton } from "~/ui/primitives/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";

import type { RoomDelivery } from "./roomTypes";
import "./room.css";

interface RoomDeliveryStripProps {
  readonly deliveries: readonly RoomDelivery[];
  readonly defaultExpanded?: boolean;
  readonly onStopMember?: (botId: string) => void;
  readonly onRetryMember?: (botId: string) => void;
  readonly recipientDetail?: ((botId: string) => ReactNode) | undefined;
}

type DeliverySummaryTone = "danger" | "info" | "muted";

function deliveryStatusLabel(status: RoomDelivery["status"], gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "accepted":
      return gt("Accepted");
    case "dispatching":
      return gt("Dispatching");
    case "queued":
      return gt("Queued");
    case "running":
      return gt("Working");
    case "using_tool":
      return gt("Using a tool");
    case "replying":
      return gt("Replying");
    case "waiting":
      return gt("Waiting");
    case "awaiting_approval":
      return gt("Waiting for approval");
    case "completed":
      return gt("Completed");
    case "stopped":
      return gt("Stopped");
    case "failed":
      return gt("Failed");
    case "unknown":
      return gt("Checking status…");
    case "cancelled":
      return gt("Cancelled");
  }
}

export function namedDeliveryStatus(delivery: RoomDelivery, gt: ReturnType<typeof useGT>) {
  const { name, status } = delivery;
  if (status === "replying") return gt("{name} replying", { name });
  if (status === "queued") return gt("{name} queued", { name });
  return gt("{name}: {status}", { name, status: deliveryStatusLabel(status, gt) });
}

export function DeliveryRow({
  delivery,
  onStopMember,
  onRetryMember,
  detail,
}: {
  readonly delivery: RoomDelivery;
  readonly onStopMember?: ((botId: string) => void) | undefined;
  readonly onRetryMember?: ((botId: string) => void) | undefined;
  readonly detail?: ReactNode;
}) {
  const gt = useGT();
  const { botId, name, status } = delivery;

  return (
    <li data-slot="room-delivery" data-status={status}>
      <span data-slot="room-delivery-name">{name}</span>
      <span data-slot="room-delivery-status" data-target-status={status}>
        {deliveryStatusLabel(status, gt)}
      </span>
      {(status === "running" || status === "using_tool" || status === "replying") &&
        onStopMember && (
          <InlineButton
            data-slot="room-delivery-action"
            tone="destructive"
            aria-label={gt("Stop {name}", { name })}
            onClick={() => onStopMember(botId)}
          >
            <T>Stop</T>
          </InlineButton>
        )}
      {status === "failed" && onRetryMember && (
        <InlineButton
          data-slot="room-delivery-action"
          tone="muted"
          aria-label={gt("Retry delivery to {name}", { name })}
          onClick={() => onRetryMember(botId)}
        >
          <T>Retry</T>
        </InlineButton>
      )}
      {detail}
    </li>
  );
}

function summarizeDeliveries(
  deliveries: readonly RoomDelivery[],
  gt: ReturnType<typeof useGT>,
): {
  readonly countLabel: string | null;
  readonly statusLabel: string;
  readonly tone: DeliverySummaryTone;
} {
  let activeCount = 0;
  let dispatchingCount = 0;
  let acceptedCount = 0;
  let toolCount = 0;
  let replyingCount = 0;
  let waitingCount = 0;
  let queuedCount = 0;
  let approvalCount = 0;
  let failedCount = 0;
  let unknownCount = 0;
  let stoppedCount = 0;
  let cancelledCount = 0;

  for (const delivery of deliveries) {
    switch (delivery.status) {
      case "dispatching":
        dispatchingCount++;
        break;
      case "running":
        activeCount += 1;
        break;
      case "using_tool":
        toolCount += 1;
        break;
      case "replying":
        replyingCount += 1;
        break;
      case "waiting":
        waitingCount += 1;
        break;
      case "queued":
        queuedCount += 1;
        break;
      case "awaiting_approval":
        approvalCount += 1;
        break;
      case "failed":
        failedCount += 1;
        break;
      case "unknown":
        unknownCount += 1;
        break;
      case "completed":
        break;
      case "cancelled":
        cancelledCount += 1;
        break;
      case "stopped":
        stoppedCount += 1;
        break;
      case "accepted":
        acceptedCount++;
        break;
    }
  }

  const tone: DeliverySummaryTone =
    failedCount > 0 ? "danger" : activeCount + toolCount + replyingCount > 0 ? "info" : "muted";
  const countLabel = gt("{count} members", { count: deliveries.length });

  const attentionParts: string[] = [];
  if (acceptedCount) attentionParts.push(gt("{count} accepted", { count: acceptedCount }));
  if (dispatchingCount) attentionParts.push(gt("{count} dispatching", { count: dispatchingCount }));
  if (activeCount > 0) attentionParts.push(gt("{count} running", { count: activeCount }));
  if (toolCount > 0) attentionParts.push(gt("{count} using tools", { count: toolCount }));
  if (replyingCount > 0) attentionParts.push(gt("{count} replying", { count: replyingCount }));
  if (waitingCount > 0) attentionParts.push(gt("{count} waiting", { count: waitingCount }));
  if (queuedCount > 0) attentionParts.push(gt("{count} queued", { count: queuedCount }));
  if (approvalCount > 0)
    attentionParts.push(gt("{count} waiting for approval", { count: approvalCount }));
  if (failedCount > 0) attentionParts.push(gt("{count} failed", { count: failedCount }));
  if (unknownCount > 0) attentionParts.push(gt("{count} checking", { count: unknownCount }));

  if (stoppedCount) attentionParts.push(gt("{count} stopped", { count: stoppedCount }));
  if (cancelledCount) attentionParts.push(gt("{count} cancelled", { count: cancelledCount }));

  // Name actionable recipients, never paint successful peers as failed.
  const pending = deliveries.filter(({ status }) => status !== "completed");
  if (
    deliveries.length === 2 &&
    ((pending.length === 1 && (failedCount || unknownCount || approvalCount)) ||
      (pending.length === 2 && pending[0]?.status !== pending[1]?.status))
  ) {
    return {
      countLabel: null,
      statusLabel: pending.map((entry) => namedDeliveryStatus(entry, gt)).join(" · "),
      tone,
    };
  }
  return {
    countLabel,
    statusLabel: attentionParts.join(" · "),
    tone,
  };
}

export function RoomDeliveryStrip({
  deliveries,
  defaultExpanded = false,
  onStopMember,
  onRetryMember,
  recipientDetail,
}: RoomDeliveryStripProps) {
  const gt = useGT();
  const panelId = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (deliveries.length === 0) return null;

  const singleDelivery = deliveries.length === 1 ? deliveries[0] : undefined;
  const settled = deliveries.every((d) => d.status === "completed");
  if (singleDelivery && !settled) {
    return (
      <ul data-slot="room-delivery-strip" aria-label={gt("Delivery by recipient")} role="list">
        <DeliveryRow
          delivery={singleDelivery}
          onStopMember={onStopMember}
          onRetryMember={onRetryMember}
          detail={recipientDetail?.(singleDelivery.botId)}
        />
      </ul>
    );
  }

  const { countLabel, statusLabel, tone } = summarizeDeliveries(deliveries, gt);
  const items = (
    <ul data-slot="room-delivery-list" aria-label={gt("Delivery by recipient")} role="list">
      {deliveries.map((delivery) => (
        <DeliveryRow
          key={delivery.botId}
          delivery={delivery}
          onStopMember={onStopMember}
          onRetryMember={onRetryMember}
          detail={!settled || expanded ? recipientDetail?.(delivery.botId) : undefined}
        />
      ))}
    </ul>
  );

  const trigger = (
    <button
      type="button"
      data-slot="room-delivery-trigger"
      data-tone={tone}
      aria-expanded={expanded}
      aria-controls={panelId}
      aria-label={singleDelivery ? gt("Delivery details") : undefined}
      onClick={() => setExpanded((open) => !open)}
    >
      {singleDelivery ? (
        <DotsThree size={16} aria-hidden="true" />
      ) : (
        <span
          data-slot="room-delivery-summary"
          data-tone={tone}
          data-mixed={
            deliveries.some((d) => d.status !== "failed" && d.status !== "completed") || undefined
          }
        >
          {tone !== "muted" && <span data-slot="room-delivery-dot" aria-hidden="true" />}
          {countLabel !== null && (
            <>
              <span>{countLabel}</span>
              {statusLabel && <span aria-hidden="true">·</span>}
            </>
          )}
          <span data-slot="room-delivery-summary-status">{statusLabel}</span>
        </span>
      )}
      {!singleDelivery && (
        <CaretDown size={12} data-slot="room-delivery-caret" aria-hidden="true" />
      )}
    </button>
  );
  return (
    <div data-slot="room-delivery-strip" data-expanded={expanded || undefined}>
      {singleDelivery ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipPopup>{gt("Delivery details")}</TooltipPopup>
        </Tooltip>
      ) : (
        trigger
      )}
      {recipientDetail === undefined || settled ? (
        <RevealDisclosure id={panelId} open={expanded}>
          {items}
        </RevealDisclosure>
      ) : (
        // Keep the exact existing idempotent action lock alive across collapse/reopen.
        <div id={panelId} data-slot="room-delivery-panel" hidden={!expanded}>
          {items}
        </div>
      )}
    </div>
  );
}
