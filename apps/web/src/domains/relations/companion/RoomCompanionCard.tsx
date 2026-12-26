import { T, useGT } from "gt-react";
import { useId, useState, type MouseEvent } from "react";
import {
  ChatCircle,
  DotsThree,
  FolderSimple,
  Gear,
  MinusCircle,
  CaretRight,
  Plus,
  Stop,
} from "~/ui/icons";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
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
import { HoverScatterStack } from "~/ui/motion/HoverScatterStack";
import { ContactPortrait } from "../contacts/ContactsRail";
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
        <ContactPortrait contact={member} size={30} shape="soft-round" />
        <span data-slot="companion-row-label">{member.displayName}</span>
        {isCoordinator && <ChatCircle size={13} weight="fill" aria-label={gt("Coordinator")} />}
        {member.state !== "idle" && <span data-slot="companion-meta">{stateLabel}</span>}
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
                <ChatCircle size={14} aria-hidden="true" />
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
  onSelectProject,
  onMountProject,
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
  const responder = room.members.find((member) => member.id === room.coordinatorId);
  const replyLabel = responder
    ? gt("{name} replies by default", { name: responder.displayName })
    : gt("Choose a default responder");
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
      <div data-slot="room-profile">
        {onManageRoom && (
          <div data-slot="companion-actions">
            <FloatingDetailsControl
              part="icon"
              data-slot="companion-configure-btn"
              aria-label={gt("Configure Room")}
              onClick={onManageRoom}
            >
              <Gear size={17} aria-hidden="true" />
            </FloatingDetailsControl>
          </div>
        )}
        <HoverScatterStack
          items={room.members.slice(0, 4).map((member) => (
            <ContactPortrait key={member.id} contact={member} size={44} shape="soft-round" />
          ))}
          overlapPx={12}
          scatterGapPx={2}
          maxVisible={4}
        />
        <strong>{room.displayName}</strong>
        {onChangeCoordinator && room.members.length > 1 ? (
          <FloatingDetailsControl
            part="meta"
            onClick={onChangeCoordinator}
            aria-label={gt("Change default responder, currently {name}", {
              name: responder?.displayName ?? gt("Unknown"),
            })}
          >
            <span data-slot="companion-row-label">{replyLabel}</span>
            <CaretRight size={11} aria-hidden="true" />
          </FloatingDetailsControl>
        ) : (
          <span data-slot="companion-byline">{replyLabel}</span>
        )}
      </div>
      <FloatingDetailsSection aria-labelledby={membersHeadingId}>
        <div data-slot="room-members-header">
          <span id={membersHeadingId} data-slot="room-members-heading">
            {room.members.length === 1
              ? gt("1 member")
              : gt("{count} members", { count: room.members.length })}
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
                <MenuGroup>
                  <MenuGroupLabel>
                    <T>New members can read earlier Room messages. Attachments require access.</T>
                  </MenuGroupLabel>
                  {availableBots.map((bot) => (
                    <MenuItem key={bot.id} onClick={() => onAddMember(bot.id)}>
                      <ContactPortrait contact={bot} size={20} shape="soft-round" />
                      <MenuItemLabel>{bot.displayName}</MenuItemLabel>
                    </MenuItem>
                  ))}
                </MenuGroup>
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
      <FloatingDetailsDivider />
      <FloatingDetailsSection aria-label={gt("Discussion project")}>
        <FloatingDetailsControl
          part="row"
          onClick={projectAction}
          render={projectAction ? undefined : <div />}
        >
          <FolderSimple size={15} />
          <span data-slot="companion-row-label">
            {room.project?.name ??
              (projectAction ? <T>Link project</T> : <T>No project mounted</T>)}
          </span>
          {projectAction && <CaretRight size={13} aria-hidden="true" />}
        </FloatingDetailsControl>
      </FloatingDetailsSection>
    </div>
  );
}
