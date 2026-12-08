import type { BotId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";

import { Warning } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { RoomRecipientBar } from "../RoomRecipientBar";
import type { RoomMember } from "../roomTypes";
import "./roomDelivery.css";

interface ConnectedRoomRecipientBarProps {
  readonly members: readonly RoomMember[];
  readonly coordinator: RoomMember | null;
  readonly inlineMentionBotIds?: readonly BotId[];
  readonly selectedBotIds: readonly BotId[];
  readonly unavailableRecipientLabels: readonly string[];
  readonly onRemoveInvalidRecipients?: () => void;
  readonly onToggleMember: (botId: string) => void;
}

export function ConnectedRoomRecipientBar({
  members,
  coordinator,
  selectedBotIds,
  inlineMentionBotIds = [],
  unavailableRecipientLabels,
  onRemoveInvalidRecipients,
  onToggleMember,
}: ConnectedRoomRecipientBarProps) {
  const inline = new Set(inlineMentionBotIds);
  const savedRecipients = selectedBotIds.filter(
    (id) => !inline.has(id) || !members.some((member) => member.botId === id),
  );
  return (
    <div data-slot="connected-room-recipient-bar">
      {selectedBotIds.length === 0 && coordinator && !onRemoveInvalidRecipients ? (
        <p className="m-0 text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>Without a mention, the coordinator receives your message.</T>
        </p>
      ) : null}
      {savedRecipients.length > 0 || (!coordinator && selectedBotIds.length === 0) ? (
        <RoomRecipientBar
          members={members}
          {...(coordinator === null ? {} : { coordinator })}
          selectedBotIds={savedRecipients}
          onToggleMember={onToggleMember}
          hideMemberOptions
        />
      ) : null}
      {onRemoveInvalidRecipients !== undefined && (
        <div className="flex flex-wrap items-center gap-2">
          <span data-slot="room-recipient-warning" role="status">
            <Warning size={13} aria-hidden="true" />
            <T>Remove invalid saved recipients before sending.</T>
          </span>
          <Button size="xs" variant="ghost-muted" onClick={onRemoveInvalidRecipients}>
            <T>Remove invalid recipients</T>
          </Button>
        </div>
      )}
      {unavailableRecipientLabels.length > 0 && (
        <span data-slot="room-recipient-warning" role="status">
          <Warning size={13} aria-hidden="true" />
          <T>Remove unavailable recipients before sending.</T>{" "}
          {unavailableRecipientLabels.join(", ")}
        </span>
      )}
    </div>
  );
}
