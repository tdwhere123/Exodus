import { T, useGT } from "gt-react";
import { useId, useState, type MouseEvent } from "react";
import {
  Crown,
  DotsThree,
  FolderSimple,
  Gear,
  MinusCircle,
  PencilSimple,
  Plus,
  Stop,
} from "~/ui/icons";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsHeader,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { ContactPortrait, RoomPortrait } from "../contacts/ContactsRail";
import { CompanionWorkers } from "./CompanionCard";
import type { RoomCompanionCardProps, RoomCompanionModel } from "./companionTypes";
import "./companion.css";

export interface RoomMemberMenuCapabilities {
  readonly coordinatorAction: "set" | "clear" | null;
  readonly canConfigure: boolean;
  readonly canRemove: boolean;
  readonly hasAnyAction: boolean;
}

export function resolveRoomMemberMenuCapabilities({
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
}): RoomMemberMenuCapabilities {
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

function createPointAnchor(point: { readonly x: number; readonly y: number }) {
  return {
    getBoundingClientRect: () =>
      ({
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        top: point.y,
        right: point.x,
        bottom: point.y,
        left: point.x,
        toJSON: () => ({}),
      }) as DOMRect,
  };
}

function RoomMemberRow({
  member,
  isCoordinator,
  memberCount,
  stateLabel,
  onSelectMember,
  onStopMember,
  onSetCoordinator,
  onConfigureMember,
  onRemoveMember,
}: {
  readonly member: RoomCompanionModel["members"][number];
  readonly isCoordinator: boolean;
  readonly memberCount: number;
  readonly stateLabel: string;
  readonly onSelectMember?: ((botId: string) => void) | undefined;
  readonly onStopMember?: ((botId: string) => void) | undefined;
  readonly onSetCoordinator?: ((botId: string | null) => void) | undefined;
  readonly onConfigureMember?: ((botId: string) => void) | undefined;
  readonly onRemoveMember?: ((botId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextPoint, setContextPoint] = useState<{
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const capabilities = resolveRoomMemberMenuCapabilities({
    isCoordinator,
    memberCount,
    hasSetCoordinator: Boolean(onSetCoordinator),
    hasConfigureMember: Boolean(onConfigureMember),
    hasRemoveMember: Boolean(onRemoveMember),
  });

  const handleContextMenu = capabilities.hasAnyAction
    ? (event: MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        setContextPoint({ x: event.clientX, y: event.clientY });
        setMenuOpen(true);
      }
    : undefined;

  return (
    <div
      data-relation="room-member"
      data-menu-open={menuOpen ? "" : undefined}
      onContextMenu={handleContextMenu}
    >
      <FloatingDetailsControl
        part="row"
        render={onSelectMember ? undefined : <div />}
        onClick={onSelectMember ? () => onSelectMember(member.id) : undefined}
      >
        <ContactPortrait contact={member} size={24} shape="soft-round" />
        <span data-slot="companion-row-label">{member.displayName}</span>
        {isCoordinator && <Crown size={13} weight="fill" aria-label={gt("Coordinator")} />}
        <span data-slot="companion-meta">{stateLabel}</span>
      </FloatingDetailsControl>
      {member.state === "running" && onStopMember && (
        <FloatingDetailsControl
          part="icon"
          aria-label={gt("Stop {name}", { name: member.displayName })}
          onClick={() => onStopMember(member.id)}
        >
          <Stop size={13} />
        </FloatingDetailsControl>
      )}
      {capabilities.hasAnyAction && (
        <Menu
          open={menuOpen}
          onOpenChange={(nextOpen) => {
            setMenuOpen(nextOpen);
            if (!nextOpen) setContextPoint(null);
          }}
        >
          <MenuTrigger
            render={
              <FloatingDetailsControl
                part="icon"
                data-slot="room-member-menu-trigger"
                aria-label={gt("Member actions for {name}", { name: member.displayName })}
                onClick={() => setContextPoint(null)}
              />
            }
          >
            <DotsThree size={15} aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup
            align={contextPoint ? "start" : "end"}
            side="bottom"
            anchor={contextPoint ? createPointAnchor(contextPoint) : undefined}
          >
            {capabilities.coordinatorAction && onSetCoordinator && (
              <MenuItem
                onClick={() =>
                  onSetCoordinator(capabilities.coordinatorAction === "clear" ? null : member.id)
                }
              >
                <Crown size={14} aria-hidden="true" />
                <MenuItemLabel>
                  {capabilities.coordinatorAction === "clear" ? (
                    <T>Change coordinator</T>
                  ) : (
                    <T>Set as coordinator</T>
                  )}
                </MenuItemLabel>
              </MenuItem>
            )}
            {capabilities.canConfigure && onConfigureMember && (
              <MenuItem onClick={() => onConfigureMember(member.id)}>
                <Gear size={14} aria-hidden="true" />
                <MenuItemLabel>
                  <T>Bot settings</T>
                </MenuItemLabel>
              </MenuItem>
            )}
            {capabilities.canRemove && onRemoveMember && (
              <>
                {(capabilities.coordinatorAction || capabilities.canConfigure) && <MenuSeparator />}
                <MenuItem variant="destructive" onClick={() => onRemoveMember(member.id)}>
                  <MinusCircle size={14} aria-hidden="true" />
                  <MenuItemLabel>
                    <T>Remove from Room</T>
                  </MenuItemLabel>
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

export function RoomCompanionCard({
  room,
  availableBots,
  onManageRoom,
  onRenameRoom,
  onSelectProject,
  onMountProject,
  onUnmountProject,
  onChangeCoordinator,
  onSelectMember,
  onStopMember,
  onAddMember,
  onRemoveMember,
  onSetCoordinator,
  onConfigureMember,
  onOpenWorker,
}: RoomCompanionCardProps) {
  const gt = useGT();
  const membersHeadingId = useId();
  const projectAction = room.project ? onSelectProject : onMountProject;
  const hasOverflowMenu = Boolean(
    onRenameRoom || projectAction || onUnmountProject || onChangeCoordinator,
  );
  const states = {
    idle: gt("Idle"),
    running: gt("Running"),
    paused: gt("Paused"),
    needs_you: gt("Waiting for you"),
  };
  const workers = room.runningWorkers.map((worker) => {
    const owner = room.members.find((member) => member.id === worker.responsibleBotId);
    const portrait = worker.responsibleBotPortraitSrc ?? owner?.portraitSrc;
    const name = worker.responsibleBotName ?? owner?.displayName;
    return {
      ...worker,
      ...(portrait && { responsibleBotPortraitSrc: portrait }),
      ...(name && { responsibleBotName: name }),
    };
  });
  const canAddMember = Boolean(onAddMember && availableBots && availableBots.length > 0);
  return (
    <div data-slot="companion-card">
      <FloatingDetailsHeader
        portrait={<RoomPortrait members={room.members} coordinatorId={room.coordinatorId} />}
        title={room.displayName}
        subtitle={
          room.members.length === 1
            ? gt("1 member")
            : gt("{count} members", { count: room.members.length })
        }
        actions={
          <>
            {onManageRoom && (
              <FloatingDetailsControl
                part="meta"
                data-slot="companion-configure-btn"
                aria-label={gt("Configure Room")}
                onClick={onManageRoom}
              >
                <T>Configure</T>
              </FloatingDetailsControl>
            )}
            {hasOverflowMenu && (
              <Menu>
                <MenuTrigger
                  render={
                    <FloatingDetailsControl part="icon" aria-label={gt("More Room actions")} />
                  }
                >
                  <DotsThree size={15} weight="regular" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {onRenameRoom ? (
                    <MenuItem onClick={onRenameRoom}>
                      <PencilSimple size={14} weight="regular" aria-hidden="true" />
                      <MenuItemLabel>
                        <T>Rename Room</T>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {projectAction ? (
                    <MenuItem onClick={projectAction}>
                      <FolderSimple size={14} weight="regular" aria-hidden="true" />
                      <MenuItemLabel>
                        {room.project ? <T>Select project</T> : <T>Mount project</T>}
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {room.project && onUnmountProject ? (
                    <MenuItem onClick={onUnmountProject}>
                      <MinusCircle size={14} weight="regular" aria-hidden="true" />
                      <MenuItemLabel>
                        <T>Unmount project</T>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                  {onChangeCoordinator ? (
                    <MenuItem onClick={onChangeCoordinator}>
                      <Crown size={14} weight="regular" aria-hidden="true" />
                      <MenuItemLabel>
                        <T>Change coordinator</T>
                      </MenuItemLabel>
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            )}
          </>
        }
      />
      <FloatingDetailsDivider />
      <FloatingDetailsSection label={<T>Discussion project</T>}>
        <FloatingDetailsControl
          part="row"
          onClick={projectAction}
          render={projectAction ? undefined : <div />}
        >
          <FolderSimple size={15} />
          <span data-slot="companion-row-label">
            {room.project?.name ?? <T>No project mounted</T>}
          </span>
        </FloatingDetailsControl>
      </FloatingDetailsSection>
      <FloatingDetailsDivider />
      <FloatingDetailsSection aria-labelledby={membersHeadingId}>
        <div data-slot="room-members-header">
          <span id={membersHeadingId} data-slot="room-members-heading">
            <T>Members</T>
          </span>
          {canAddMember && availableBots && onAddMember && (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    data-slot="room-add-member-trigger"
                    aria-label={gt("Add member")}
                  />
                }
              >
                <Plus size={12} aria-hidden="true" />
                <span>
                  <T>Add</T>
                </span>
              </MenuTrigger>
              <MenuPopup align="end" side="bottom">
                {availableBots.map((bot) => (
                  <MenuItem key={bot.id} onClick={() => onAddMember(bot.id)}>
                    <ContactPortrait contact={bot} size={20} shape="soft-round" />
                    <MenuItemLabel>{bot.displayName}</MenuItemLabel>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
        </div>
        {room.members.map((member) => (
          <RoomMemberRow
            key={member.id}
            member={member}
            isCoordinator={room.coordinatorId === member.id}
            memberCount={room.members.length}
            stateLabel={states[member.state]}
            onSelectMember={onSelectMember}
            onStopMember={onStopMember}
            onSetCoordinator={onSetCoordinator}
            onConfigureMember={onConfigureMember}
            onRemoveMember={onRemoveMember}
          />
        ))}
      </FloatingDetailsSection>
      {workers.length > 0 && <CompanionWorkers workers={workers} onOpenWorker={onOpenWorker} />}
    </div>
  );
}
