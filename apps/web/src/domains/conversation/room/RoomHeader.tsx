import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";

import { IdentificationCard } from "~/ui/icons";
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import type { RoomMember } from "./roomTypes";
import "./room.css";

export interface RoomHeaderProps {
  readonly title: string;
  readonly members: readonly RoomMember[];
  readonly coordinatorId?: string | null;
  readonly projectName?: string;
  readonly avatarStack?: ReactNode;
  readonly errorMessage?: string | null | undefined;
  readonly companionSlot?: ReactNode;
  readonly onSelectProject?: () => void;
  readonly companionOpen?: boolean;
  readonly companionAnchorRef?: Ref<HTMLButtonElement>;
  readonly onOpenCompanion?: () => void;
  readonly onToggleCompanion?: () => void;
  readonly trailingActions?: ReactNode;
}

export function RoomPortrait({
  portraitSrc,
  name,
  opticalCenter,
  size = 24,
  shape = "soft-round",
}: Pick<RoomMember, "portraitSrc" | "opticalCenter"> & {
  readonly name?: string;
  readonly size?: number;
  readonly shape?: "open" | "soft-round";
}) {
  return (
    <span data-slot="room-portrait" aria-hidden="true">
      <PortraitStage
        src={portraitSrc ?? null}
        size={size}
        shape={shape}
        {...(opticalCenter ? { opticalCenter } : {})}
        {...(name ? { fallbackLabel: name } : {})}
      />
    </span>
  );
}

function orderMembersWithCoordinatorFirst(
  members: readonly RoomMember[],
  coordinatorId?: string | null,
): readonly RoomMember[] {
  if (!coordinatorId) return members;
  const coordinator = members.find((member) => member.botId === coordinatorId);
  if (!coordinator) return members;
  return [coordinator, ...members.filter((member) => member !== coordinator)];
}

export function RoomHeader({
  title,
  members,
  coordinatorId,
  projectName,
  avatarStack,
  errorMessage,
  companionSlot,
  onSelectProject,
  companionOpen,
  companionAnchorRef,
  onOpenCompanion,
  onToggleCompanion,
  trailingActions,
}: RoomHeaderProps) {
  const gt = useGT();
  const companionLabel = gt("Room companion card");
  const handleTitleClick = onOpenCompanion ?? onToggleCompanion;
  const memberCount =
    members.length === 1 ? gt("1 member") : gt("{count} members", { count: members.length });
  const orderedMembers = orderMembersWithCoordinatorFirst(members, coordinatorId);
  const avatarItems = avatarStack
    ? []
    : orderedMembers.map((member) => (
        <span key={member.botId} data-slot="room-header-member-avatar" aria-hidden="true">
          <PortraitStage
            src={member.portraitSrc ?? null}
            size={24}
            shape="soft-round"
            {...(member.opticalCenter ? { opticalCenter: member.opticalCenter } : {})}
            fallbackLabel={member.name}
          />
        </span>
      ));
  const renderedAvatarStack =
    avatarStack ??
    (avatarItems.length > 0 ? (
      <HoverScatterStack items={avatarItems} overlapPx={7} scatterGapPx={4} maxVisible={4} />
    ) : null);

  const headerElement = (
    <header data-slot="room-header">
      <div data-slot="room-header-main">
        {renderedAvatarStack &&
          (handleTitleClick ? (
            <button
              type="button"
              data-slot="room-header-avatar-trigger"
              aria-expanded={Boolean(companionOpen)}
              aria-label={gt("Toggle Room companion for {name}", { name: title })}
              onClick={handleTitleClick}
            >
              {renderedAvatarStack}
            </button>
          ) : (
            <span data-slot="room-header-avatar-trigger">{renderedAvatarStack}</span>
          ))}
        <div data-slot="room-header-identity">
          <h2>
            {handleTitleClick ? (
              <button
                type="button"
                data-slot="room-title"
                onClick={handleTitleClick}
                aria-pressed={companionOpen}
              >
                {title}
              </button>
            ) : (
              <span data-slot="room-title">{title}</span>
            )}
          </h2>
          {members.length > 0 && (
            <span data-slot="room-header-meta">
              <span aria-hidden="true">·</span>
              <span data-slot="room-member-count">{memberCount}</span>
            </span>
          )}
        </div>
        {projectName &&
          (onSelectProject ? (
            <Button
              variant="secondary"
              size="compact"
              className="min-w-0 shrink"
              onClick={onSelectProject}
            >
              <span className="truncate">{projectName}</span>
            </Button>
          ) : (
            <span data-slot="room-project">
              <span className="truncate">{projectName}</span>
            </span>
          ))}
      </div>
      {(trailingActions || onToggleCompanion) && (
        <div data-slot="room-header-actions">
          {trailingActions}
          {onToggleCompanion && (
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
          )}
        </div>
      )}
    </header>
  );

  if (!errorMessage && !companionSlot) {
    return headerElement;
  }

  return (
    <>
      {headerElement}
      {errorMessage ? (
        <div data-slot="room-header-error" role="alert">
          {errorMessage}
        </div>
      ) : null}
      {companionSlot}
    </>
  );
}
