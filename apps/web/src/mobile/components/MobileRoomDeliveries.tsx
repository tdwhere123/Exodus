import { useGT, useLocale } from "gt-react";

import { RoomDeliveryAction } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import type { MobileChatTimelineItem } from "../mobileState";

export function MobileRoomDeliveries({ item }: { readonly item: MobileChatTimelineItem }) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const scope = item.roomDeliveryScope;
  if (item.recordOnly)
    return <span data-mobile-part="delivery-chip">{zh ? gt("仅记录") : gt("Record only")}</span>;
  if (!item.deliveries?.length) return null;
  const labels = {
    accepted: zh ? gt("已受理") : gt("Accepted"),
    dispatching: zh ? gt("派发中") : gt("Dispatching"),
    native_accepted: zh ? gt("已送达") : gt("Delivered"),
    rejected: zh ? gt("已拒绝") : gt("Rejected"),
    unknown: zh ? gt("状态未知") : gt("Status unknown"),
    cancelled: zh ? gt("已取消") : gt("Cancelled"),
  };
  return (
    <div data-mobile-part="room-deliveries">
      {item.deliveries.map((delivery) => {
        const { deliveryId, version, status, recipientName } = delivery;
        const action = status === "unknown" ? "reconcile" : delivery.canRetry ? "retry" : null;
        return (
          <span
            key={deliveryId}
            data-delivery-id={deliveryId}
            data-delivery-version={version}
            data-status={status}
            data-mobile-part="delivery-chip"
          >
            <span>{recipientName}</span> · <span>{labels[status]}</span>
            {scope && action && (
              <RoomDeliveryAction
                key={JSON.stringify([scope.environmentId, deliveryId, version, action])}
                {...scope}
                action={action}
                delivery={delivery}
                name={recipientName}
              />
            )}
          </span>
        );
      })}
    </div>
  );
}
