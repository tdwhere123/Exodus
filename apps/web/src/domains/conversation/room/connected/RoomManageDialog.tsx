import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT } from "gt-react";
import { useState } from "react";

import { RoomAvatarStack } from "~/domains/relations/avatar/RoomAvatarStack";
import { m } from "~/i18n/messages";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import { RoomMemberManagementSection } from "./RoomMemberManagementSection";
import { ROOM_NO_PROJECT_VALUE, RoomProjectSection } from "./RoomProjectSection";
import {
  buildAddRoomMemberPlan,
  buildChangeRoomCoordinatorPlan,
  buildGrantMemberProjectEnvelopes,
  buildRemoveRoomMemberPlan,
  buildRenameRoomPlan,
  buildSetRoomProjectPlan,
  classifyRoomCommandDispatchResult,
  projectRoomManagementState,
} from "./roomManagementController";
import type {
  AnyRoomManagementEnvelope,
  RoomManageIntent,
  RoomMemberThreadInput,
  RoomProjectedState,
  RoomProjectGrantBlocker,
  RoomProjectInput,
} from "./roomManagementTypes";
import "../room.css";

export interface RoomManageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly roomId: RoomId;
  readonly initialIntent?: RoomManageIntent;
  readonly initialTargetBotId?: BotId | null;
  readonly environmentId?: EnvironmentId | null;
  readonly state?: DomainProjectionState | null;
  readonly projects?: ReadonlyArray<RoomProjectInput>;
  readonly memberThreads?: Readonly<Record<string, RoomMemberThreadInput>>;
  readonly onDispatchCommand?: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onConfigureMember?: (botId: BotId) => void;
}

interface RoomManageDialogBodyProps {
  readonly state: DomainProjectionState;
  readonly projected: RoomProjectedState;
  readonly projects: ReadonlyArray<RoomProjectInput>;
  readonly memberThreads: Readonly<Record<string, RoomMemberThreadInput>>;
  readonly initialIntent: RoomManageIntent;
  readonly initialTargetBotId: BotId | null;
  readonly dispatchCommand: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onConfigureMember?: ((botId: BotId) => void) | undefined;
  readonly onClose: () => void;
}

type RoomDispatchStep =
  | { readonly kind: "accepted" }
  | { readonly kind: "error"; readonly message: string };

async function dispatchRoomEnvelopes(
  dispatchCommand: RoomManageDialogBodyProps["dispatchCommand"],
  envelopes: readonly AnyRoomManagementEnvelope[],
  failureMessage: string,
): Promise<RoomDispatchStep> {
  try {
    for (const envelope of envelopes) {
      const outcome = classifyRoomCommandDispatchResult(await dispatchCommand(envelope));
      if (outcome.kind !== "accepted") return { kind: "error", message: outcome.message };
    }
    return { kind: "accepted" };
  } catch (error) {
    return { kind: "error", message: errorDisplayMessage(error, m) ?? failureMessage };
  }
}

function renderDialogHeadingTitle(intent: RoomManageIntent) {
  switch (intent) {
    case "remove_member":
      return <T>Remove Room member</T>;
    case "rename":
      return <T>Rename Room</T>;
    case "mount_project":
      return <T>Room project</T>;
    case "change_coordinator":
      return <T>Change Coordinator</T>;
    default:
      return <T>Manage Room</T>;
  }
}

function RoomManageDialogBody({
  state,
  projected,
  projects,
  memberThreads,
  initialIntent,
  initialTargetBotId,
  dispatchCommand,
  onConfigureMember,
  onClose,
}: RoomManageDialogBodyProps) {
  const gt = useGT();
  const [nameInput, setNameInput] = useState(projected.name);
  const [selectedProjectValue, setSelectedProjectValue] = useState<string>(
    projected.projectId ?? ROOM_NO_PROJECT_VALUE,
  );
  const [selectedCoordinatorId, setSelectedCoordinatorId] = useState<string>(
    projected.eligibleCoordinatorSuccessors[0]?.botId ?? "",
  );
  const [selectedAddBotId, setSelectedAddBotId] = useState<string>(
    projected.availableBots[0]?.id ?? "",
  );
  const [pendingRemoveBotId, setPendingRemoveBotId] = useState<BotId | null>(
    initialIntent === "remove_member" ? initialTargetBotId : null,
  );
  const [successorBotId, setSuccessorBotId] = useState<string>("");
  const [grantBlocker, setGrantBlocker] = useState<RoomProjectGrantBlocker | null>(
    projected.projectGrantBlocker,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const pendingRemoveMember = pendingRemoveBotId
    ? (projected.members.find((member) => member.botId === pendingRemoveBotId) ?? null)
    : null;

  const removePlan = pendingRemoveMember
    ? buildRemoveRoomMemberPlan(state, projected.room, {
        requestId: newExodusRequestId(),
        botId: pendingRemoveMember.botId,
        successorCoordinatorBotId: successorBotId ? (successorBotId as BotId) : null,
        projects,
        memberThreads,
      })
    : null;

  async function runEnvelope(
    envelope: AnyRoomManagementEnvelope,
    onAccepted: () => void,
  ): Promise<void> {
    setIsBusy(true);
    setErrorMessage(null);
    const step = await dispatchRoomEnvelopes(
      dispatchCommand,
      [envelope],
      m(msg("Room update failed.")),
    );
    setIsBusy(false);
    if (step.kind === "accepted") onAccepted();
    else setErrorMessage(step.message);
  }

  async function handleRenameSubmit() {
    if (isBusy) return;
    const plan = buildRenameRoomPlan(projected.room, {
      requestId: newExodusRequestId(),
      name: nameInput,
    });
    if (plan.kind === "unchanged") {
      onClose();
      return;
    }
    if (plan.kind !== "ready") {
      setErrorMessage(plan.message);
      return;
    }
    await runEnvelope(plan.envelope, () => {
      if (initialIntent === "rename") onClose();
    });
  }

  async function handleApplyProject(targetProjectId: ProjectId | null) {
    if (isBusy) return;
    const plan = buildSetRoomProjectPlan(state, projected.room, projects, {
      requestId: newExodusRequestId(),
      projectId: targetProjectId,
    });
    if (plan.kind === "unchanged") {
      setGrantBlocker(null);
      return;
    }
    if (plan.kind === "grantRequired") {
      setGrantBlocker(plan);
      setErrorMessage(null);
      return;
    }
    if (plan.kind !== "ready") {
      setErrorMessage(plan.message);
      return;
    }
    setGrantBlocker(null);
    await runEnvelope(plan.envelope, () => {
      setSelectedProjectValue(targetProjectId ?? ROOM_NO_PROJECT_VALUE);
      if (initialIntent === "mount_project") onClose();
    });
  }

  async function handleGrantAndMount(blocker: RoomProjectGrantBlocker) {
    if (isBusy) return;
    const grantEnvelopes = buildGrantMemberProjectEnvelopes(state, {
      blocker,
      nextRequestId: newExodusRequestId,
    });
    if (grantEnvelopes.length === 0) {
      setErrorMessage(gt("Unable to prepare project access for missing members."));
      return;
    }
    setIsBusy(true);
    setErrorMessage(null);
    const failureMessage = m(msg("Failed to grant project access."));
    const granted = await dispatchRoomEnvelopes(dispatchCommand, grantEnvelopes, failureMessage);
    const mountPlan =
      granted.kind === "accepted"
        ? buildSetRoomProjectPlan(state, projected.room, projects, {
            requestId: newExodusRequestId(),
            projectId: blocker.projectId,
          })
        : null;
    const mounted: RoomDispatchStep =
      granted.kind !== "accepted"
        ? granted
        : mountPlan?.kind !== "ready"
          ? { kind: "error", message: mountPlan?.message ?? failureMessage }
          : await dispatchRoomEnvelopes(dispatchCommand, [mountPlan.envelope], failureMessage);
    setIsBusy(false);
    if (mounted.kind !== "accepted") {
      setErrorMessage(mounted.message);
      return;
    }
    setGrantBlocker(null);
    setSelectedProjectValue(blocker.projectId);
    if (initialIntent === "mount_project") onClose();
  }

  async function handleChangeCoordinator(targetBotId: BotId) {
    if (isBusy) return;
    const plan = buildChangeRoomCoordinatorPlan(state, projected.room, {
      requestId: newExodusRequestId(),
      coordinatorBotId: targetBotId,
    });
    if (plan.kind === "unchanged") return;
    if (plan.kind !== "ready") {
      setErrorMessage(plan.message);
      return;
    }
    await runEnvelope(plan.envelope, () => {
      if (initialIntent === "change_coordinator") onClose();
    });
  }

  async function handleAddMember() {
    if (isBusy || !selectedAddBotId) return;
    const plan = buildAddRoomMemberPlan(state, projected.room, {
      requestId: newExodusRequestId(),
      botId: selectedAddBotId as BotId,
    });
    if (plan.kind !== "ready") {
      setErrorMessage(plan.message);
      return;
    }
    await runEnvelope(plan.envelope, () => setSelectedAddBotId(""));
  }

  async function handleConfirmRemoveMember() {
    if (isBusy || !pendingRemoveMember) return;
    if (!removePlan || removePlan.kind !== "ready") {
      if (removePlan) setErrorMessage(removePlan.message);
      return;
    }
    await runEnvelope(removePlan.envelope, () => {
      setPendingRemoveBotId(null);
      setSuccessorBotId("");
      if (initialIntent === "remove_member") onClose();
    });
  }

  const showRename = initialIntent === "manage" || initialIntent === "rename";
  const showProject = initialIntent === "manage" || initialIntent === "mount_project";
  const showCoordinator = initialIntent === "manage" || initialIntent === "change_coordinator";
  const showMembers = initialIntent === "manage" || initialIntent === "remove_member";
  const sectionActionVariant = initialIntent === "manage" ? "secondary" : "default";

  return (
    <DialogPopup>
      <DialogHeader>
        <div data-slot="connected-room-summary-head">
          <DialogTitle>{renderDialogHeadingTitle(initialIntent)}</DialogTitle>
          <RoomAvatarStack
            members={projected.avatarStackMembers}
            coordinatorId={projected.coordinatorBotId}
            size={24}
            decorative
          />
        </div>
        <DialogDescription>{projected.name}</DialogDescription>
      </DialogHeader>

      <DialogPanel data-slot="connected-room-dialog-section">
        {showRename ? (
          <div data-slot="connected-room-field">
            <label data-slot="connected-room-field-label" htmlFor="connected-manage-room-name">
              <T>Room name</T>
            </label>
            <div data-slot="connected-room-inline-row">
              <Input
                id="connected-manage-room-name"
                value={nameInput}
                disabled={isBusy}
                onChange={(event) => {
                  setNameInput(event.target.value);
                  setErrorMessage(null);
                }}
              />
              <Button
                type="button"
                size="sm"
                variant={sectionActionVariant}
                disabled={isBusy}
                onClick={() => void handleRenameSubmit()}
              >
                <T>Save name</T>
              </Button>
            </div>
          </div>
        ) : null}

        {showProject ? (
          <RoomProjectSection
            projected={projected}
            selectedProjectValue={selectedProjectValue}
            onSelectedProjectValueChange={(value) => {
              setSelectedProjectValue(value);
              setGrantBlocker(null);
              setErrorMessage(null);
            }}
            grantBlocker={grantBlocker}
            isBusy={isBusy}
            primaryActionVariant={sectionActionVariant}
            onApplyProject={(projectId) => void handleApplyProject(projectId)}
            onGrantAndMount={(blocker) => void handleGrantAndMount(blocker)}
            {...(onConfigureMember ? { onConfigureMember } : {})}
          />
        ) : null}

        {showCoordinator ? (
          <div data-slot="connected-room-field">
            <span data-slot="connected-room-field-label">
              <T>Room Coordinator</T>
            </span>
            {projected.eligibleCoordinatorSuccessors.length === 0 ? (
              <p data-slot="connected-room-field-hint">
                <T>Add another active Bot before reassigning the Coordinator.</T>
              </p>
            ) : (
              <div data-slot="connected-room-inline-row">
                <Select
                  items={projected.eligibleCoordinatorSuccessors.map((member) => ({
                    label: member.name,
                    value: member.botId,
                  }))}
                  value={selectedCoordinatorId}
                  disabled={isBusy}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      setSelectedCoordinatorId(value);
                      setErrorMessage(null);
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt("Replacement Coordinator")}>
                    <SelectValue placeholder={gt("Select active member")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {projected.eligibleCoordinatorSuccessors.map((member) => (
                      <SelectItem key={member.botId} value={member.botId}>
                        {member.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  type="button"
                  size="sm"
                  variant={sectionActionVariant}
                  disabled={isBusy || selectedCoordinatorId.length === 0}
                  onClick={() => void handleChangeCoordinator(selectedCoordinatorId as BotId)}
                >
                  <T>Change Coordinator</T>
                </Button>
              </div>
            )}
          </div>
        ) : null}

        {showMembers ? (
          <RoomMemberManagementSection
            projected={projected}
            selectedAddBotId={selectedAddBotId}
            onSelectedAddBotIdChange={(value) => {
              setSelectedAddBotId(value);
              setErrorMessage(null);
            }}
            onAddMember={() => void handleAddMember()}
            onSetCoordinator={(botId) => void handleChangeCoordinator(botId)}
            {...(onConfigureMember ? { onConfigureMember } : {})}
            onStartRemoveMember={(botId) => {
              setPendingRemoveBotId(botId);
              setSuccessorBotId("");
              setErrorMessage(null);
            }}
            pendingRemoveMember={pendingRemoveMember}
            removePlan={removePlan}
            successorBotId={successorBotId}
            onSuccessorBotIdChange={(value) => {
              setSuccessorBotId(value);
              setErrorMessage(null);
            }}
            onCancelRemoveMember={() => {
              setPendingRemoveBotId(null);
              setSuccessorBotId("");
            }}
            onConfirmRemoveMember={() => void handleConfirmRemoveMember()}
            isBusy={isBusy}
          />
        ) : null}

        {errorMessage ? (
          <div data-slot="connected-room-callout" data-tone="error" role="alert">
            <WarningCircle size={16} aria-hidden="true" />
            <div data-slot="connected-room-callout-body">{errorMessage}</div>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        {isBusy ? <Spinner size="xs" /> : null}
        <DialogClose
          render={
            <Button
              type="button"
              variant={initialIntent === "manage" ? "default" : "ghost-muted"}
              disabled={isBusy}
            >
              <T>Done</T>
            </Button>
          }
        />
      </DialogFooter>
    </DialogPopup>
  );
}

export function RoomManageDialog({
  open,
  onOpenChange,
  roomId,
  initialIntent = "manage",
  initialTargetBotId = null,
  environmentId,
  state: stateOverride,
  projects: projectsOverride,
  memberThreads = {},
  onDispatchCommand,
  onConfigureMember,
}: RoomManageDialogProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;
  const domainStatus = useExodusDomainProjection(resolvedEnvironmentId);
  const storeProjects = useProjects();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const resolvedProjects = projectsOverride ?? storeProjects;
  const projected = resolvedState
    ? projectRoomManagementState(resolvedState, roomId, resolvedProjects, memberThreads)
    : null;

  const defaultDispatch = (envelope: AnyRoomManagementEnvelope) =>
    resolvedEnvironmentId
      ? dispatchCommand(resolvedEnvironmentId, envelope)
      : Promise.resolve(undefined);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && resolvedState && projected ? (
        <RoomManageDialogBody
          key={`${projected.roomId}:${initialIntent}:${initialTargetBotId ?? ""}`}
          state={resolvedState}
          projected={projected}
          projects={resolvedProjects}
          memberThreads={memberThreads}
          initialIntent={initialIntent}
          initialTargetBotId={initialTargetBotId}
          dispatchCommand={onDispatchCommand ?? defaultDispatch}
          onConfigureMember={onConfigureMember}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}
