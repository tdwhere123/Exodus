import { T, useGT } from "gt-react";

import { InlineButton } from "~/ui/primitives/button";

import { RoomPortrait } from "./RoomHeader";
import type { RoomDelivery } from "./roomTypes";
import "./room.css";

interface RoomDeliveryStripProps {
  readonly deliveries: readonly RoomDelivery[];
  readonly onStopMember: (botId: string) => void;
  readonly onRetryMember: (botId: string) => void;
}

function DeliveryStatus({ status }: Pick<RoomDelivery, "status">) {
  switch (status) {
    case "accepted":
      return <T>Accepted</T>;
    case "dispatching":
      return <T>Dispatching</T>;
    case "running":
      return <T>Running</T>;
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

export function RoomDeliveryStrip({
  deliveries,
  onStopMember,
  onRetryMember,
}: RoomDeliveryStripProps) {
  const gt = useGT();
  if (deliveries.length === 0) return null;

  return (
    <ul data-slot="room-delivery-strip" aria-label={gt("Delivery by recipient")} role="list">
      {deliveries.map(({ botId, name, portraitSrc, opticalCenter, status }) => (
        <li key={botId} data-slot="room-delivery" data-status={status}>
          <RoomPortrait
            portraitSrc={portraitSrc}
            name={name}
            opticalCenter={opticalCenter}
            size={16}
          />
          <span data-slot="room-delivery-name">{name}</span>
          <span data-slot="room-delivery-status">
            <DeliveryStatus status={status} />
          </span>
          {status === "running" && (
            <InlineButton
              data-slot="room-delivery-action"
              tone="destructive"
              aria-label={gt("Stop {name}", { name })}
              onClick={() => onStopMember(botId)}
            >
              <T>Stop</T>
            </InlineButton>
          )}
          {status === "failed" && (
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
      ))}
    </ul>
  );
}
