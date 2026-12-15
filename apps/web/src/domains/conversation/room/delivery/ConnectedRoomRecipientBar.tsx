import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";

import { Warning } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { RoomRecipientBar } from "../RoomRecipientBar";
import type { RoomMember } from "../roomTypes";
import "./roomDelivery.css";

interface ConnectedRoomRecipientBarProps {
  readonly composing?: boolean;
  readonly members: readonly RoomMember[];
  readonly coordinator: RoomMember | null;
  readonly inlineMentionBotIds?: readonly BotId[];
  readonly selectedBotIds: readonly BotId[];
  readonly unavailableRecipientLabels: readonly string[];
  readonly onRemoveInvalidRecipients?: () => void;
  readonly onToggleMember: (botId: string) => void;
}

export function ConnectedRoomRecipientBar({
  composing,
  members,
  coordinator,
  selectedBotIds,
  inlineMentionBotIds = [],
  unavailableRecipientLabels,
  onRemoveInvalidRecipients,
  onToggleMember,
}: ConnectedRoomRecipientBarProps) {
  const gt = useGT();
  const inline = new Set(inlineMentionBotIds);
  const named = selectedBotIds.flatMap((id) => {
    const member = members.find((m) => m.botId === id);
    return member && inline.has(id) ? [member.name] : [];
  });
  const savedRecipients = selectedBotIds.filter(
    (id) => !inline.has(id) || !members.some((member) => member.botId === id),
  );
  const savedControls =
    savedRecipients.length > 0 || (!coordinator && selectedBotIds.length === 0) ? (
      <RoomRecipientBar
        members={members}
        {...(coordinator === null ? {} : { coordinator })}
        selectedBotIds={savedRecipients}
        onToggleMember={onToggleMember}
        hideMemberOptions
      />
    ) : null;
  const blocked = !!onRemoveInvalidRecipients || unavailableRecipientLabels.length > 0;
  const summarize =
    !blocked && named.length > 0 && (savedRecipients.length > 0 || named.length > 3);
  return (
    <div
      data-slot="connected-room-recipient-bar"
      data-idle-target={
        (!composing && !blocked && selectedBotIds.length === 0 && !!coordinator) || undefined
      }
    >
      {!blocked &&
        (selectedBotIds.length === 0 && coordinator ? (
          <span>{gt("To {name} · Coordinator", { name: coordinator.name })}</span>
        ) : summarize ? (
          <details>
            <summary>{gt("To {count} members", { count: selectedBotIds.length })}</summary>
            {named.join(" · ")}
            {savedControls}
          </details>
        ) : named.length > 0 ? (
          <span>{gt("To {name}", { name: named.join(" · ") })}</span>
        ) : null)}
      {!summarize && savedControls}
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
