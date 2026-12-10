import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import type * as React from "react";
import { useState } from "react";

import { RoomCompanionCard } from "~/domains/relations/companion/RoomCompanionCard";
import { useProjects, useQuietThreadShells } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Warning, WarningCircle } from "~/ui/icons";
import { FloatingDetailsCard } from "~/ui/overlays/FloatingDetailsCard";
import { Button } from "~/ui/primitives/button";

import { RoomManageDialog } from "./RoomManageDialog";
export { RoomManageDialog };
import {
  buildAddRoomMemberPlan,
  buildChangeRoomCoordinatorPlan,
  buildSetRoomProjectPlan,
  buildStopRoomMemberRunPlan,
  classifyRoomCommandDispatchResult,
  projectRoomManagementState,
} from "./roomManagementController";
import { deriveRoomMemberThreadsFromShells } from "./roomManagementProjection";
import type {
  AnyRoomManagementEnvelope,
  RoomManageIntent,
  RoomMemberThreadInput,
  RoomProjectInput,
} from "./roomManagementTypes";
import "../room.css";

export interface ConnectedRoomCompanionCardProps {
  readonly roomId: RoomId;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly anchorRef?: React.RefObject<HTMLElement | null>;
  readonly environmentId?: EnvironmentId | null;
  readonly state?: DomainProjectionState | null;
  readonly projects?: ReadonlyArray<RoomProjectInput>;
  readonly memberThreads?: Readonly<Record<string, RoomMemberThreadInput>>;
  readonly onDispatchCommand?: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onConfigureMember?: (botId: BotId) => void;
  readonly onSelectMember?: (botId: BotId) => void;
  readonly onOpenWorker?: (workerId: string) => void;
  readonly onOpenManageDialog?: (intent: RoomManageIntent, targetBotId?: BotId | null) => void;
}

export function ConnectedRoomCompanionCard({
  roomId,
  open = true,
  onOpenChange,
  anchorRef,
  environmentId,
  state: stateOverride,
  projects: projectsOverride,
  memberThreads: memberThreadsOverride,
  onDispatchCommand,
  onConfigureMember,
  onSelectMember,
  onOpenWorker,
  onOpenManageDialog,
}: ConnectedRoomCompanionCardProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;
  const domainStatus = useExodusDomainProjection(resolvedEnvironmentId);
  const storeProjects = useProjects();
  const allThreadShells = useQuietThreadShells();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });

  const [manageDialogOpen, setManageDialogOpen] = useState(false);
  const [manageIntent, setManageIntent] = useState<RoomManageIntent>("manage");
  const [manageTargetBotId, setManageTargetBotId] = useState<BotId | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const resolvedProjects = projectsOverride ?? storeProjects;
  const envThreadShells =
    resolvedEnvironmentId === null
      ? []
      : allThreadShells.filter((shell) => shell.environmentId === resolvedEnvironmentId);
  const memberThreads =
    memberThreadsOverride ??
    deriveRoomMemberThreadsFromShells(resolvedState, roomId, envThreadShells);
  const defaultDispatch = (envelope: AnyRoomManagementEnvelope) =>
    resolvedEnvironmentId
      ? dispatchCommand(resolvedEnvironmentId, envelope)
      : Promise.resolve(undefined);
  const handleDispatch = onDispatchCommand ?? defaultDispatch;
  const projected = resolvedState
    ? projectRoomManagementState(resolvedState, roomId, resolvedProjects, memberThreads)
    : null;

  if ((!open && !anchorRef) || !resolvedState || !projected) {
    return null;
  }

  function openManage(intent: RoomManageIntent, targetBotId: BotId | null = null) {
    setInlineError(null);
    if (onOpenManageDialog) {
      onOpenManageDialog(intent, targetBotId);
      return;
    }
    setManageIntent(intent);
    setManageTargetBotId(targetBotId);
    setManageDialogOpen(true);
  }

  async function dispatchInlineEnvelope(envelope: AnyRoomManagementEnvelope): Promise<boolean> {
    setInlineError(null);
    try {
      const outcome = classifyRoomCommandDispatchResult(await handleDispatch(envelope));
      if (outcome.kind === "accepted") {
        return true;
      }
      setInlineError(outcome.message);
      return false;
    } catch (error) {
      setInlineError(errorDisplayMessage(error, resolveMessage) ?? gt("Room update failed."));
      return false;
    }
  }

  async function handleAddMember(botId: string) {
    if (!resolvedState || !projected) {
      return;
    }
    const plan = buildAddRoomMemberPlan(resolvedState, projected.room, {
      requestId: newExodusRequestId(),
      botId: botId as BotId,
    });
    if (plan.kind !== "ready") {
      setInlineError(plan.message);
      return;
    }
    await dispatchInlineEnvelope(plan.envelope);
  }

  async function handleSetCoordinator(botId: string | null) {
    if (!resolvedState || !projected) {
      return;
    }
    if (!botId) {
      openManage("change_coordinator");
      return;
    }
    const plan = buildChangeRoomCoordinatorPlan(resolvedState, projected.room, {
      requestId: newExodusRequestId(),
      coordinatorBotId: botId as BotId,
    });
    if (plan.kind === "unchanged") {
      return;
    }
    if (plan.kind !== "ready") {
      setInlineError(plan.message);
      return;
    }
    await dispatchInlineEnvelope(plan.envelope);
  }

  async function handleStopMember(botId: string) {
    if (!projected) {
      return;
    }
    const plan = buildStopRoomMemberRunPlan(projected, {
      requestId: newExodusRequestId(),
      botId: botId as BotId,
    });
    if (plan.kind !== "ready") {
      setInlineError(plan.message);
      return;
    }
    await dispatchInlineEnvelope(plan.envelope);
  }

  async function handleUnmountProject() {
    if (!resolvedState || !projected) {
      return;
    }
    const plan = buildSetRoomProjectPlan(resolvedState, projected.room, resolvedProjects, {
      requestId: newExodusRequestId(),
      projectId: null,
    });
    if (plan.kind !== "ready") {
      if (plan.kind === "grantRequired") {
        openManage("mount_project");
        return;
      }
      setInlineError(plan.message);
      return;
    }
    await dispatchInlineEnvelope(plan.envelope);
  }

  const content = (
    <div data-slot="connected-room-companion">
      <RoomCompanionCard
        room={projected.companionModel}
        availableBots={projected.availableBots}
        onManageRoom={() => openManage("manage")}
        onRenameRoom={() => openManage("rename")}
        onSelectProject={() => openManage("mount_project")}
        onMountProject={() => openManage("mount_project")}
        {...(projected.projectId !== null
          ? { onUnmountProject: () => void handleUnmountProject() }
          : {})}
        onChangeCoordinator={() => openManage("change_coordinator")}
        {...(onSelectMember
          ? { onSelectMember: (botId: string) => onSelectMember(botId as BotId) }
          : {})}
        onStopMember={(botId) => void handleStopMember(botId)}
        onAddMember={(botId) => void handleAddMember(botId)}
        onRemoveMember={(botId) => openManage("remove_member", botId as BotId)}
        onSetCoordinator={(botId) => void handleSetCoordinator(botId)}
        {...(onConfigureMember
          ? { onConfigureMember: (botId: string) => onConfigureMember(botId as BotId) }
          : {})}
        {...(onOpenWorker ? { onOpenWorker } : {})}
      />

      {projected.projectGrantBlocker || inlineError ? (
        <div data-slot="connected-room-companion-footer">
          {projected.projectGrantBlocker ? (
            <div data-slot="connected-room-callout" data-tone="warning" role="alert">
              <Warning size={14} aria-hidden="true" />
              <div data-slot="connected-room-callout-body">
                <span>{projected.projectGrantBlocker.message}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => openManage("mount_project")}
                >
                  <T>Review project access</T>
                </Button>
              </div>
            </div>
          ) : null}

          {inlineError ? (
            <div data-slot="connected-room-callout" data-tone="error" role="alert">
              <WarningCircle size={14} aria-hidden="true" />
              <div data-slot="connected-room-callout-body">{inlineError}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {!onOpenManageDialog ? (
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
      ) : null}
    </div>
  );

  if (anchorRef) {
    return (
      <FloatingDetailsCard
        open={open}
        onOpenChange={onOpenChange ?? (() => {})}
        anchor={anchorRef}
        ariaLabel={gt("Room companion card for {name}", { name: projected.name })}
      >
        {content}
      </FloatingDetailsCard>
    );
  }

  return content;
}
