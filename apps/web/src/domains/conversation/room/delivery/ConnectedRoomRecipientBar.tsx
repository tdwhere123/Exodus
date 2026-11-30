import type { BotId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";

import { useExodusDomainProjection } from "~/state/exodus";
import { Warning } from "~/ui/icons";

import { RoomRecipientBar } from "../RoomRecipientBar";
import { resolveRoomRecipientsState } from "./roomDeliveryController";
import "./roomDelivery.css";

interface ConnectedRoomRecipientBarProps {
  readonly environmentId: EnvironmentId;
  readonly roomId: RoomId;
  readonly selectedBotIds: readonly BotId[];
  readonly onSelectedBotIdsChange: (botIds: readonly BotId[]) => void;
}

export function ConnectedRoomRecipientBar({
  environmentId,
  roomId,
  selectedBotIds,
  onSelectedBotIdsChange,
}: ConnectedRoomRecipientBarProps) {
  const { state } = useExodusDomainProjection(environmentId);
  const { coordinator, members, explicitBotIds, blockedReason } = resolveRoomRecipientsState(
    state,
    roomId,
    selectedBotIds,
  );

  return (
    <div data-slot="connected-room-recipient-bar">
      <RoomRecipientBar
        members={members}
        {...(coordinator === null ? {} : { coordinator })}
        selectedBotIds={explicitBotIds}
        onToggleMember={(id) => {
          const selected = explicitBotIds.find((botId) => botId === id);
          if (selected !== undefined) {
            onSelectedBotIdsChange(explicitBotIds.filter((botId) => botId !== selected));
          } else {
            const member = members.find((bot) => bot.botId === id);
            if (member !== undefined) onSelectedBotIdsChange([...explicitBotIds, member.botId]);
          }
        }}
      />
      {blockedReason === "no_active_recipients" && (
        <span data-slot="room-recipient-warning" role="status">
          <Warning size={13} aria-hidden="true" />
          <T>Choose an active recipient to send.</T>
        </span>
      )}
    </div>
  );
}
