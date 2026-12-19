import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import type * as React from "react";
import { useRef, useState } from "react";

import { RoomHeader } from "~/domains/conversation/room/RoomHeader";
import { RoomAvatarStack } from "~/domains/relations/avatar/RoomAvatarStack";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";

import { ConnectedRoomCompanionCard } from "./ConnectedRoomCompanionCard";
import { RoomManageDialog } from "./RoomManageDialog";
import { projectRoomHeader } from "./roomManagementProjection";
import { useRoomMemberThreads } from "./useRoomMemberThreads";
import type {
  AnyRoomManagementEnvelope,
  RoomManageIntent,
  RoomMemberThreadInput,
  RoomProjectInput,
} from "./roomManagementTypes";

export interface ConnectedRoomHeaderProps {
  readonly roomId: RoomId;
  readonly environmentId?: EnvironmentId | null;
  readonly state?: DomainProjectionState | null;
  readonly projects?: ReadonlyArray<RoomProjectInput>;
  readonly memberThreads?: Readonly<Record<string, RoomMemberThreadInput>>;
  readonly onDispatchCommand?: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly companionOpen?: boolean;
  readonly onCompanionOpenChange?: (open: boolean) => void;
  readonly onConfigureMember?: (botId: BotId) => void;
  readonly onSelectMember?: (botId: BotId) => void;
  readonly onOpenWorker?: (workerId: string) => void;
  readonly trailingActions?: React.ReactNode;
  readonly renderInlineCompanion?: boolean;
}

export function ConnectedRoomHeader({
  roomId,
  environmentId,
  state: stateOverride,
  projects: projectsOverride,
  memberThreads: memberThreadsOverride,
  onDispatchCommand,
  companionOpen: controlledCompanionOpen,
  onCompanionOpenChange,
  onConfigureMember,
  onSelectMember,
  onOpenWorker,
  trailingActions,
  renderInlineCompanion = true,
}: ConnectedRoomHeaderProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;
  const storeProjects = useProjects(projectsOverride === undefined);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [manageDialogOpen, setManageDialogOpen] = useState(false);
  const [manageIntent, setManageIntent] = useState<RoomManageIntent>("manage");
  const [manageTargetBotId, setManageTargetBotId] = useState<BotId | null>(null);

  const companionAnchorRef = useRef<HTMLButtonElement | null>(null);
  const isCompanionOpen = controlledCompanionOpen ?? uncontrolledOpen;
  const needsManagement = manageDialogOpen || (renderInlineCompanion && isCompanionOpen);
  const domainStatus = useExodusDomainProjection(
    stateOverride === undefined ? resolvedEnvironmentId : null,
    needsManagement ? undefined : ["rooms", "roomMembers", "bots"],
  );

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const resolvedProjects = projectsOverride ?? storeProjects;
  const memberThreads = useRoomMemberThreads(
    resolvedEnvironmentId,
    needsManagement ? resolvedState : null,
    roomId,
    memberThreadsOverride,
  );
  const defaultDispatch = (envelope: AnyRoomManagementEnvelope) =>
    resolvedEnvironmentId
      ? dispatchCommand(resolvedEnvironmentId, envelope)
      : Promise.resolve(undefined);
  const handleDispatch = onDispatchCommand ?? defaultDispatch;
  const projected = resolvedState
    ? projectRoomHeader(resolvedState, roomId, resolvedProjects)
    : null;

  if (!resolvedState || !projected) {
    return null;
  }

  function setCompanionOpen(nextOpen: boolean) {
    if (controlledCompanionOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onCompanionOpenChange?.(nextOpen);
  }

  function handleToggleCompanion() {
    setCompanionOpen(!isCompanionOpen);
  }

  function openManage(intent: RoomManageIntent, targetBotId: BotId | null = null) {
    setManageIntent(intent);
    setManageTargetBotId(targetBotId);
    setManageDialogOpen(true);
  }

  return (
    <>
      <RoomHeader
        title={projected.name}
        members={projected.headerMembers}
        coordinatorId={projected.coordinatorBotId}
        {...(projected.projectName ? { projectName: projected.projectName } : {})}
        avatarStack={
          <RoomAvatarStack
            members={projected.avatarStackMembers}
            coordinatorId={projected.coordinatorBotId}
            size={24}
            interactive
          />
        }
        companionSlot={
          renderInlineCompanion ? (
            <ConnectedRoomCompanionCard
              roomId={roomId}
              open={isCompanionOpen}
              onOpenChange={setCompanionOpen}
              anchorRef={companionAnchorRef}
              environmentId={resolvedEnvironmentId}
              state={resolvedState}
              projects={resolvedProjects}
              memberThreads={memberThreads}
              onDispatchCommand={handleDispatch}
              {...(onConfigureMember ? { onConfigureMember } : {})}
              {...(onSelectMember ? { onSelectMember } : {})}
              {...(onOpenWorker ? { onOpenWorker } : {})}
              onOpenManageDialog={openManage}
            />
          ) : null
        }
        onSelectProject={() => openManage("mount_project")}
        companionOpen={isCompanionOpen}
        companionAnchorRef={companionAnchorRef}
        {...(renderInlineCompanion
          ? { onToggleCompanion: handleToggleCompanion }
          : { onOpenCompanion: handleToggleCompanion })}
        trailingActions={trailingActions}
      />

      <RoomManageDialog
        open={manageDialogOpen}
        onOpenChange={setManageDialogOpen}
        roomId={roomId}
        initialIntent={manageIntent}
        initialTargetBotId={manageTargetBotId}
        environmentId={resolvedEnvironmentId}
        state={resolvedState}
        projects={resolvedProjects}
        memberThreads={memberThreads}
        onDispatchCommand={handleDispatch}
        {...(onConfigureMember ? { onConfigureMember } : {})}
      />
    </>
  );
}
