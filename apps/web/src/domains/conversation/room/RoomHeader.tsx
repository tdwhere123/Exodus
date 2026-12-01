import { T, useGT } from "gt-react";
import { useState, type MouseEvent, type ReactNode, type Ref } from "react";

import { Crown, FolderSimple, Gear, IdentificationCard, MinusCircle, Plus } from "~/ui/icons";
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import type { RoomMember } from "./roomTypes";
import "./room.css";

export interface RoomHeaderProps {
  readonly title: string;
  readonly members: readonly RoomMember[];
  readonly coordinatorId?: string | null;
  readonly coordinatorName?: string;
  readonly projectName?: string;
  readonly avatarStack?: ReactNode;
  readonly errorMessage?: string | null | undefined;
  readonly companionSlot?: ReactNode;
  readonly onSelectProject?: () => void;
  readonly companionOpen?: boolean;
  readonly companionAnchorRef?: Ref<HTMLButtonElement>;
  readonly onOpenCompanion?: () => void;
  readonly onToggleCompanion?: () => void;
  readonly onSetCoordinator?: (botId: string | null) => void;
  readonly onRemoveMember?: (botId: string) => void;
  readonly onConfigureMember?: (botId: string) => void;
  readonly availableBots?: readonly RoomMember[];
  readonly onAddMember?: (botId: string) => void;
  readonly trailingActions?: ReactNode;
}

export interface RoomHeaderMemberActions {
  readonly coordinatorAction: "set" | "clear" | null;
  readonly canConfigure: boolean;
  readonly canRemove: boolean;
  readonly hasAnyAction: boolean;
}

export function resolveRoomHeaderMemberActions({
  isCoordinator,
  memberCount,
  hasSetCoordinator,
  hasConfigureMember,
  hasRemoveMember,
}: {
  readonly isCoordinator: boolean;
  readonly memberCount: number;
  readonly hasSetCoordinator: boolean;
  readonly hasConfigureMember: boolean;
  readonly hasRemoveMember: boolean;
}): RoomHeaderMemberActions {
  const coordinatorAction = hasSetCoordinator ? (isCoordinator ? "clear" : "set") : null;
  const canConfigure = hasConfigureMember;
  const canRemove = hasRemoveMember && memberCount > 1;
  return {
    coordinatorAction,
    canConfigure,
    canRemove,
    hasAnyAction: Boolean(coordinatorAction || canConfigure || canRemove),
  };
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

function RoomHeaderMemberBadge({
  member,
  isCoordinator,
}: {
  readonly member: RoomMember;
  readonly isCoordinator: boolean;
}) {
  return (
    <span data-slot="room-header-member-avatar">
      <PortraitStage
        src={member.portraitSrc ?? null}
        size={28}
        shape="soft-round"
        {...(member.opticalCenter ? { opticalCenter: member.opticalCenter } : {})}
        fallbackLabel={member.name}
      />
      {isCoordinator && (
        <Crown
          data-slot="room-header-coordinator-mark"
          size={10}
          weight="fill"
          aria-hidden="true"
        />
      )}
    </span>
  );
}

function RoomHeaderMemberMenu({
  member,
  isCoordinator,
  memberCount,
  onSetCoordinator,
  onConfigureMember,
  onRemoveMember,
}: {
  readonly member: RoomMember;
  readonly isCoordinator: boolean;
  readonly memberCount: number;
  readonly onSetCoordinator?: ((botId: string | null) => void) | undefined;
  readonly onConfigureMember?: ((botId: string) => void) | undefined;
  readonly onRemoveMember?: ((botId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const actions = resolveRoomHeaderMemberActions({
    isCoordinator,
    memberCount,
    hasSetCoordinator: Boolean(onSetCoordinator),
    hasConfigureMember: Boolean(onConfigureMember),
    hasRemoveMember: Boolean(onRemoveMember),
  });

  if (!actions.hasAnyAction) {
    return (
      <span
        data-slot="room-header-member"
        data-coordinator={isCoordinator ? "" : undefined}
        aria-hidden="true"
      >
        <RoomHeaderMemberBadge member={member} isCoordinator={isCoordinator} />
      </span>
    );
  }

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setOpen(true);
  };

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        render={
          <button
            type="button"
            data-slot="room-header-member-trigger"
            data-coordinator={isCoordinator ? "" : undefined}
            aria-label={
              isCoordinator
                ? gt("{name} (Coordinator) actions", { name: member.name })
                : gt("{name} actions", { name: member.name })
            }
            onContextMenu={handleContextMenu}
          />
        }
      >
        <RoomHeaderMemberBadge member={member} isCoordinator={isCoordinator} />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom">
        <MenuGroup>
          <MenuGroupLabel>{member.name}</MenuGroupLabel>
          {actions.coordinatorAction && onSetCoordinator && (
            <MenuItem
              onClick={() =>
                onSetCoordinator(actions.coordinatorAction === "clear" ? null : member.botId)
              }
            >
              <Crown size={14} aria-hidden="true" />
              <MenuItemLabel>
                {actions.coordinatorAction === "clear" ? (
                  <T>Clear coordinator</T>
                ) : (
                  <T>Set as coordinator</T>
                )}
              </MenuItemLabel>
            </MenuItem>
          )}
          {actions.canConfigure && onConfigureMember && (
            <MenuItem onClick={() => onConfigureMember(member.botId)}>
              <Gear size={14} aria-hidden="true" />
              <MenuItemLabel>
                <T>Bot settings</T>
              </MenuItemLabel>
            </MenuItem>
          )}
        </MenuGroup>
        {actions.canRemove && onRemoveMember && (
          <>
            {(actions.coordinatorAction || actions.canConfigure) && <MenuSeparator />}
            <MenuItem variant="destructive" onClick={() => onRemoveMember(member.botId)}>
              <MinusCircle size={14} aria-hidden="true" />
              <MenuItemLabel>
                <T>Remove from Room</T>
              </MenuItemLabel>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function RoomHeader({
  title,
  members,
  coordinatorId,
  coordinatorName,
  projectName,
  avatarStack,
  errorMessage,
  companionSlot,
  onSelectProject,
  companionOpen,
  companionAnchorRef,
  onOpenCompanion,
  onToggleCompanion,
  onSetCoordinator,
  onRemoveMember,
  onConfigureMember,
  availableBots,
  onAddMember,
  trailingActions,
}: RoomHeaderProps) {
  const gt = useGT();
  const companionLabel = gt("Room companion card");
  const handleTitleClick = onOpenCompanion ?? onToggleCompanion;
  const memberCount =
    members.length === 1 ? gt("1 member") : gt("{count} members", { count: members.length });
  const resolvedCoordinatorName =
    coordinatorName ??
    (coordinatorId ? members.find((member) => member.botId === coordinatorId)?.name : undefined);
  const canAddMember = Boolean(onAddMember && availableBots && availableBots.length > 0);
  const avatarItems = avatarStack
    ? []
    : members.map((member) => {
        const isCoordinator =
          coordinatorId !== undefined
            ? member.botId === coordinatorId
            : Boolean(coordinatorName && member.name === coordinatorName);
        return (
          <RoomHeaderMemberMenu
            key={member.botId}
            member={member}
            isCoordinator={isCoordinator}
            memberCount={members.length}
            onSetCoordinator={onSetCoordinator}
            onConfigureMember={onConfigureMember}
            onRemoveMember={onRemoveMember}
          />
        );
      });

  const headerElement = (
    <header data-slot="room-header">
      <div data-slot="room-header-main">
        {(members.length > 0 || Boolean(avatarStack) || canAddMember) && (
          <div data-slot="room-header-members">
            {avatarStack ? (
              handleTitleClick ? (
                <button
                  type="button"
                  data-slot="room-header-avatar-trigger"
                  aria-expanded={Boolean(companionOpen)}
                  aria-label={gt("Toggle Room companion for {name}", { name: title })}
                  onClick={handleTitleClick}
                >
                  {avatarStack}
                </button>
              ) : (
                <span data-slot="room-header-avatar-trigger">{avatarStack}</span>
              )
            ) : (
              members.length > 0 && (
                <HoverScatterStack
                  items={avatarItems}
                  overlapPx={8}
                  scatterGapPx={4}
                  maxVisible={4}
                />
              )
            )}
            {canAddMember && availableBots && onAddMember && (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-slot="room-header-add-member"
                      aria-label={gt("Add member to Room")}
                    />
                  }
                >
                  <Plus size={13} aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="start" side="bottom">
                  {availableBots.map((bot) => (
                    <MenuItem key={bot.botId} onClick={() => onAddMember(bot.botId)}>
                      <PortraitStage
                        src={bot.portraitSrc ?? null}
                        size={20}
                        shape="soft-round"
                        {...(bot.opticalCenter ? { opticalCenter: bot.opticalCenter } : {})}
                        fallbackLabel={bot.name}
                      />
                      <MenuItemLabel>{bot.name}</MenuItemLabel>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
          </div>
        )}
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
          <div data-slot="room-header-meta">
            <span data-slot="room-member-count">{memberCount}</span>
            {resolvedCoordinatorName && (
              <>
                <span aria-hidden="true">·</span>
                <span>{gt("Coordinator: {name}", { name: resolvedCoordinatorName })}</span>
              </>
            )}
          </div>
        </div>
        {projectName &&
          (onSelectProject ? (
            <Button
              variant="secondary"
              size="compact"
              className="min-w-0 shrink"
              onClick={onSelectProject}
            >
              <FolderSimple aria-hidden="true" />
              <span className="truncate">{projectName}</span>
            </Button>
          ) : (
            <span data-slot="room-project">
              <FolderSimple size={14} aria-hidden="true" />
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
