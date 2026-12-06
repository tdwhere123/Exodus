import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { CaretDown } from "~/ui/icons";
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { InlineButton } from "~/ui/primitives/button";

import { RoomPortrait } from "./RoomHeader";
import type { RoomDelivery } from "./roomTypes";
import "./room.css";

interface RoomDeliveryStripProps {
  readonly deliveries: readonly RoomDelivery[];
  readonly defaultExpanded?: boolean;
  readonly onStopMember?: (botId: string) => void;
  readonly onRetryMember?: (botId: string) => void;
}

type DeliverySummaryTone = "danger" | "info" | "muted";

function DeliveryStatus({ status }: Pick<RoomDelivery, "status">) {
  switch (status) {
    case "accepted":
      return <T>Accepted</T>;
    case "dispatching":
      return <T>Dispatching</T>;
    case "running":
      return <T>Running</T>;
    case "awaiting_approval":
      return <T>Waiting for approval</T>;
    case "completed":
      return <T>Completed</T>;
    case "stopped":
      return <T>Stopped</T>;
    case "failed":
      return <T>Failed</T>;
    case "unknown":
      return <T>Checking status…</T>;
    case "cancelled":
      return <T>Cancelled</T>;
  }
}

function DeliveryRow({
  delivery,
  portraitSize,
  onStopMember,
  onRetryMember,
}: {
  readonly delivery: RoomDelivery;
  readonly portraitSize: number;
  readonly onStopMember?: ((botId: string) => void) | undefined;
  readonly onRetryMember?: ((botId: string) => void) | undefined;
}) {
  const gt = useGT();
  const { botId, name, portraitSrc, opticalCenter, status } = delivery;

  return (
    <li data-slot="room-delivery" data-status={status}>
      <RoomPortrait
        portraitSrc={portraitSrc}
        name={name}
        opticalCenter={opticalCenter}
        size={portraitSize}
      />
      <span data-slot="room-delivery-name">{name}</span>
      <span data-slot="room-delivery-status">
        <DeliveryStatus status={status} />
      </span>
      {status === "running" && onStopMember && (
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
    </li>
  );
}

function summarizeDeliveries(
  deliveries: readonly RoomDelivery[],
  gt: ReturnType<typeof useGT>,
): {
  readonly countLabel: string;
  readonly statusLabel: string;
  readonly tone: DeliverySummaryTone;
} {
  let activeCount = 0;
  let approvalCount = 0;
  let failedCount = 0;
  let unknownCount = 0;
  let completedCount = 0;
  let stoppedCount = 0;

  for (const delivery of deliveries) {
    switch (delivery.status) {
      case "running":
      case "dispatching":
        activeCount += 1;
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
        completedCount += 1;
        break;
      case "stopped":
      case "cancelled":
        stoppedCount += 1;
        break;
      case "accepted":
        break;
    }
  }

  const tone: DeliverySummaryTone = failedCount > 0 ? "danger" : activeCount > 0 ? "info" : "muted";
  const countLabel = gt("{count} members", { count: deliveries.length });

  const attentionParts: string[] = [];
  if (activeCount > 0) attentionParts.push(gt("{count} running", { count: activeCount }));
  if (approvalCount > 0)
    attentionParts.push(gt("{count} waiting for approval", { count: approvalCount }));
  if (failedCount > 0) attentionParts.push(gt("{count} failed", { count: failedCount }));
  if (unknownCount > 0) attentionParts.push(gt("{count} checking", { count: unknownCount }));

  if (attentionParts.length > 0) {
    return { countLabel, statusLabel: attentionParts.join(" · "), tone };
  }

  if (completedCount === deliveries.length) {
    return { countLabel, statusLabel: gt("All completed"), tone };
  }

  if (stoppedCount === deliveries.length) {
    return { countLabel, statusLabel: gt("Stopped"), tone };
  }

  if (completedCount > 0 && stoppedCount > 0) {
    return {
      countLabel,
      statusLabel: [
        gt("{count} completed", { count: completedCount }),
        gt("{count} stopped", { count: stoppedCount }),
      ].join(" · "),
      tone,
    };
  }

  return { countLabel, statusLabel: gt("Delivered"), tone };
}

export function RoomDeliveryStrip({
  deliveries,
  defaultExpanded = false,
  onStopMember,
  onRetryMember,
}: RoomDeliveryStripProps) {
  const gt = useGT();
  const panelId = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (deliveries.length === 0) return null;

  const singleDelivery = deliveries.length === 1 ? deliveries[0] : undefined;
  if (singleDelivery) {
    return (
      <ul data-slot="room-delivery-strip" aria-label={gt("Delivery by recipient")} role="list">
        <DeliveryRow
          delivery={singleDelivery}
          portraitSize={18}
          onStopMember={onStopMember}
          onRetryMember={onRetryMember}
        />
      </ul>
    );
  }

  const { countLabel, statusLabel, tone } = summarizeDeliveries(deliveries, gt);
  const avatarItems = deliveries.map((delivery) => (
    <span key={delivery.botId} data-slot="room-delivery-stack-avatar" aria-hidden="true">
      <PortraitStage
        src={delivery.portraitSrc ?? null}
        size={22}
        shape="soft-round"
        {...(delivery.opticalCenter ? { opticalCenter: delivery.opticalCenter } : {})}
        fallbackLabel={delivery.name}
      />
    </span>
  ));

  return (
    <div data-slot="room-delivery-strip" data-expanded={expanded || undefined}>
      <button
        type="button"
        data-slot="room-delivery-trigger"
        data-tone={tone}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((open) => !open)}
      >
        <HoverScatterStack items={avatarItems} overlapPx={7} scatterGapPx={3} maxVisible={4} />
        <span data-slot="room-delivery-summary" data-tone={tone}>
          {tone !== "muted" && <span data-slot="room-delivery-dot" aria-hidden="true" />}
          <span>{countLabel}</span>
          <span aria-hidden="true">·</span>
          <span data-slot="room-delivery-summary-status">{statusLabel}</span>
        </span>
        <CaretDown size={12} data-slot="room-delivery-caret" aria-hidden="true" />
      </button>
      <RevealDisclosure id={panelId} open={expanded}>
        <ul data-slot="room-delivery-list" aria-label={gt("Delivery by recipient")} role="list">
          {deliveries.map((delivery) => (
            <DeliveryRow
              key={delivery.botId}
              delivery={delivery}
              portraitSize={20}
              onStopMember={onStopMember}
              onRetryMember={onRetryMember}
            />
          ))}
        </ul>
      </RevealDisclosure>
    </div>
  );
}
