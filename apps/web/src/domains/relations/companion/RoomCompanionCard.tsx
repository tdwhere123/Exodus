import { T, useGT } from "gt-react";
import { Crown, DotsThree, FolderSimple, Gear, Stop } from "~/ui/icons";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsHeader,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { ContactPortrait, RoomPortrait } from "../contacts/ContactsRail";
import { CompanionWorkers } from "./CompanionCard";
import type { RoomCompanionCardProps } from "./companionTypes";
import "./companion.css";

export function RoomCompanionCard({
  room,
  onManageRoom,
  onSelectProject,
  onMountProject,
  onSelectMember,
  onStopMember,
  onOpenWorker,
}: RoomCompanionCardProps) {
  const gt = useGT();
  const projectAction = room.project ? onSelectProject : onMountProject;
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
                part="icon"
                aria-label={gt("Configure Room")}
                onClick={onManageRoom}
              >
                <Gear size={16} />
              </FloatingDetailsControl>
            )}
            {(onManageRoom || projectAction) && (
              <Menu>
                <MenuTrigger
                  render={
                    <FloatingDetailsControl part="icon" aria-label={gt("More Room actions")} />
                  }
                >
                  <DotsThree size={16} />
                </MenuTrigger>
                <MenuPopup align="end">
                  {onManageRoom && (
                    <MenuItem onClick={onManageRoom}>
                      <T>Manage Room</T>
                    </MenuItem>
                  )}
                  {projectAction && (
                    <MenuItem onClick={projectAction}>
                      {room.project ? <T>Select project</T> : <T>Mount project</T>}
                    </MenuItem>
                  )}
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
      <FloatingDetailsSection label={<T>Members</T>}>
        {room.members.map((member) => (
          <div data-relation="room-member" key={member.id}>
            <FloatingDetailsControl
              part="row"
              render={onSelectMember ? undefined : <div />}
              onClick={onSelectMember ? () => onSelectMember(member.id) : undefined}
            >
              <ContactPortrait contact={member} />
              <span data-slot="companion-row-label">{member.displayName}</span>
              {room.coordinatorId === member.id && (
                <Crown size={13} aria-label={gt("Coordinator")} />
              )}
              <span data-slot="companion-meta">{states[member.state]}</span>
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
          </div>
        ))}
      </FloatingDetailsSection>
      {workers.length > 0 && <CompanionWorkers workers={workers} onOpenWorker={onOpenWorker} />}
    </div>
  );
}
