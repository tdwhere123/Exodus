import { T, useGT } from "gt-react";

import { ChatCircle, Warning, X } from "~/ui/icons";

import type { RoomMember } from "./roomTypes";
import "./room.css";

interface RoomRecipientBarProps {
  readonly hideMemberOptions?: boolean;
  readonly members: readonly RoomMember[];
  readonly coordinator?: RoomMember;
  readonly coordinatorMissing?: boolean;
  readonly selectedBotIds: readonly string[];
  readonly onToggleMember: (botId: string) => void;
}

export function RoomRecipientBar({
  members,
  hideMemberOptions = false,
  coordinator,
  coordinatorMissing: coordinatorMissingProp,
  selectedBotIds,
  onToggleMember,
}: RoomRecipientBarProps) {
  const gt = useGT();
  const coordinatorMissing = coordinatorMissingProp ?? coordinator === undefined;
  const selected = new Set(selectedBotIds);
  const membersById = new Map(members.map((member) => [member.botId, member]));
  const unselectedMembers = members.filter((member) => !selected.has(member.botId));
  return (
    <div data-slot="room-recipient-bar">
      <div data-slot="room-recipient-line" role="group" aria-label={gt("Recipients")}>
        <span>
          <T>To</T>:
        </span>
        {selected.size > 0 ? (
          Array.from(selected, (botId) => {
            const member = membersById.get(botId);
            return (
              <button
                key={botId}
                type="button"
                data-slot="room-recipient-chip"
                {...(member ? { "aria-pressed": true } : {})}
                aria-label={
                  member
                    ? gt("Remove {name} from recipients", { name: member.name })
                    : gt("Remove unavailable recipient")
                }
                onClick={() => onToggleMember(botId)}
              >
                {member ? <span>@{member.name}</span> : <T>Unavailable recipient</T>}
                <X size={11} aria-hidden="true" />
              </button>
            );
          })
        ) : coordinatorMissing || !coordinator ? (
          <span data-slot="room-recipient-warning">
            <Warning size={13} aria-hidden="true" />
            <T>No coordinator. Choose a recipient.</T>
          </span>
        ) : (
          <span
            role="group"
            data-slot="room-recipient-chip"
            aria-label={gt("Coordinator: {name}", { name: coordinator.name })}
          >
            <ChatCircle size={13} aria-hidden="true" />
            {coordinator.name}
          </span>
        )}
      </div>

      {!hideMemberOptions && unselectedMembers.length > 0 && (
        <div
          data-slot="room-recipient-line"
          data-options=""
          role="group"
          aria-label={gt("Choose Room recipients")}
        >
          {unselectedMembers.map((member) => (
            <button
              key={member.botId}
              type="button"
              data-slot="room-recipient-toggle"
              aria-pressed={false}
              onClick={() => onToggleMember(member.botId)}
            >
              @{member.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
