import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";

import { FolderSimple, IdentificationCard, User } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import type { RoomMember } from "./roomTypes";
import "./room.css";

interface RoomHeaderProps {
  readonly title: string;
  readonly members: readonly RoomMember[];
  readonly coordinatorName?: string;
  readonly projectName?: string;
  readonly onSelectProject?: () => void;
  readonly companionOpen: boolean;
  readonly companionAnchorRef?: Ref<HTMLButtonElement>;
  readonly onToggleCompanion: () => void;
  readonly trailingActions?: ReactNode;
}

export function RoomPortrait({ portraitSrc }: Pick<RoomMember, "portraitSrc">) {
  return (
    <span data-slot="room-portrait" aria-hidden="true">
      {portraitSrc ? <img src={portraitSrc} alt="" /> : <User size="68%" />}
    </span>
  );
}

export function RoomHeader({
  title,
  members,
  coordinatorName,
  projectName,
  onSelectProject,
  companionOpen,
  companionAnchorRef,
  onToggleCompanion,
  trailingActions,
}: RoomHeaderProps) {
  const gt = useGT();
  const companionLabel = gt("Room companion card");
  const memberCount =
    members.length === 1 ? gt("1 member") : gt("{count} members", { count: members.length });

  return (
    <header data-slot="room-header">
      <div data-slot="room-header-main">
        {members.length > 0 && (
          <div data-slot="room-portrait-stack" aria-hidden="true">
            {members.slice(0, 4).map((member) => (
              <RoomPortrait key={member.botId} portraitSrc={member.portraitSrc} />
            ))}
          </div>
        )}
        <div data-slot="room-header-identity">
          <h2>
            <button
              type="button"
              data-slot="room-title"
              onClick={onToggleCompanion}
              aria-pressed={companionOpen}
            >
              {title}
            </button>
          </h2>
          <div data-slot="room-header-meta">
            <span data-slot="room-member-count">{memberCount}</span>
            {coordinatorName && (
              <>
                <span aria-hidden="true">·</span>
                <span>{gt("Coordinator: {name}", { name: coordinatorName })}</span>
              </>
            )}
          </div>
        </div>
        {projectName &&
          (onSelectProject ? (
            <Button variant="secondary" size="sm-multiline" onClick={onSelectProject}>
              <FolderSimple aria-hidden="true" />
              {projectName}
            </Button>
          ) : (
            <span data-slot="room-project">
              <FolderSimple size={14} aria-hidden="true" />
              {projectName}
            </span>
          ))}
      </div>
      <div data-slot="room-header-actions">
        {trailingActions}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={companionAnchorRef}
                variant={companionOpen ? "secondary" : "ghost-muted"}
                size="icon-sm"
              />
            }
            onClick={onToggleCompanion}
            aria-pressed={companionOpen}
            aria-label={companionLabel}
          >
            <IdentificationCard aria-hidden="true" />
          </TooltipTrigger>
          <TooltipPopup>{companionLabel}</TooltipPopup>
        </Tooltip>
      </div>
    </header>
  );
}
