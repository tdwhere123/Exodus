import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import { makeSetRoomInvitationGrantEnvelope } from "@exodus/client-runtime/conversation";
import { grantKey, type DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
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
  roomProjectAccessBlocker,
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
  readonly syncing?: boolean | undefined;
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
  syncing = false,
  dispatchCommand,
  onConfigureMember,
  onClose,
}: RoomManageDialogBodyProps) {
  const gt = useGT();
  const [nameInput, setNameInput] = useState(projected.name);
  const [selectedProjectValue, setSelectedProjectValue] = useState<string>(
    projected.projectId ?? ROOM_NO_PROJECT_VALUE,
  );
  const [replacement, setReplacement] = useState<BotId | null>(null);
  const selectedCoordinatorId =
    projected.eligibleCoordinatorSuccessors.find((member) => member.botId === replacement)?.botId ??
    projected.coordinatorBotId;
  const coordinatorOptions = projected.members.filter(
    (member) => member.isCoordinator || member.canSetAsCoordinator,
  );
  const [selectedAddBotId, setSelectedAddBotId] = useState("");
  const [pendingRemoveBotId, setPendingRemoveBotId] = useState<BotId | null>(
    initialIntent === "remove_member" ? initialTargetBotId : null,
  );
  const [successorBotId, setSuccessorBotId] = useState<string>("");
  const chosenProject = projected.projectOptions.find(
    (project) => project.id === selectedProjectValue,
  );
  const grantBlocker =
    selectedProjectValue === projected.projectId
      ? projected.projectGrantBlocker
      : chosenProject
        ? roomProjectAccessBlocker(state, projected.room, chosenProject)
        : null;
  const [confirmedGrants, setConfirmedGrants] = useState<
    ReturnType<typeof buildGrantMemberProjectEnvelopes>
  >([]);
  const awaitingGrants = confirmedGrants.some(
    ({ payload, expectedVersion }) =>
      payload.projectId === grantBlocker?.projectId &&
      (state.grants[grantKey(payload.botId, payload.projectId)]?.revision ?? null) ===
        expectedVersion,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isBusy = isSubmitting || syncing;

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
    onAccepted?: () => void,
  ): Promise<void> {
    if (syncing) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    const step = await dispatchRoomEnvelopes(
      dispatchCommand,
      [envelope],
      m(msg("Room update failed.")),
    );
    setIsSubmitting(false);
    if (step.kind === "accepted") onAccepted?.();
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
    await runEnvelope(plan.envelope);
  }

  async function handleApplyProject(targetProjectId: ProjectId | null) {
    if (isBusy) return;
    const plan = buildSetRoomProjectPlan(state, projected.room, projects, {
      requestId: newExodusRequestId(),
      projectId: targetProjectId,
    });
    if (plan.kind === "unchanged") {
      return;
    }
    if (plan.kind !== "ready") {
      setErrorMessage(plan.message);
      return;
    }
    await runEnvelope(plan.envelope, () => {
      setSelectedProjectValue(targetProjectId ?? ROOM_NO_PROJECT_VALUE);
      if (initialIntent === "mount_project") onClose();
    });
  }

  async function handleGrantAccess(blocker: RoomProjectGrantBlocker) {
    if (isBusy || awaitingGrants) return;
    const grantEnvelopes = buildGrantMemberProjectEnvelopes(state, {
      blocker,
      nextRequestId: newExodusRequestId,
    });
    if (grantEnvelopes.length === 0) {
      setErrorMessage(gt("Unable to prepare project access for missing members."));
      return;
    }
    setIsSubmitting(true);
    setErrorMessage(null);
    const failureMessage = m(msg("Failed to grant project access."));
    const granted = await dispatchRoomEnvelopes(dispatchCommand, grantEnvelopes, failureMessage);
    setIsSubmitting(false);
    if (granted.kind === "error") setErrorMessage(granted.message);
    else setConfirmedGrants(grantEnvelopes);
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
      setReplacement(null);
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

  const showRename = initialIntent === "manage";
  const showProject = initialIntent === "manage" || initialIntent === "mount_project";
  const showCoordinator = initialIntent === "manage" || initialIntent === "change_coordinator";
  const showMembers = initialIntent === "manage" || initialIntent === "remove_member";
  const sectionActionVariant = initialIntent === "manage" ? "secondary" : "default";

  return (
    <DialogPopup>
      <DialogHeader>
        <div data-slot="connected-room-summary-head">
          <RoomAvatarStack
            members={projected.avatarStackMembers}
            coordinatorId={projected.coordinatorBotId}
            size={26}
            decorative
          />
          <DialogTitle>{renderDialogHeadingTitle(initialIntent)}</DialogTitle>
        </div>
        <DialogDescription className={showRename ? "sr-only" : undefined}>
          {projected.name}
        </DialogDescription>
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
              {nameInput.trim() !== projected.name && (
                <Button
                  type="button"
                  size="sm"
                  variant={sectionActionVariant}
                  disabled={isBusy}
                  onClick={() => void handleRenameSubmit()}
                >
                  <T>Save name</T>
                </Button>
              )}
            </div>
          </div>
        ) : null}

        {showProject ? (
          <RoomProjectSection
            projected={projected}
            selectedProjectValue={selectedProjectValue}
            onSelectedProjectValueChange={(value) => {
              setSelectedProjectValue(value);
              setErrorMessage(null);
            }}
            grantBlocker={grantBlocker}
            isBusy={isBusy}
            primaryActionVariant={sectionActionVariant}
            onApplyProject={(projectId) => void handleApplyProject(projectId)}
            awaitingGrants={awaitingGrants}
            onGrantAccess={(blocker) => void handleGrantAccess(blocker)}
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
                  items={coordinatorOptions.map((member) => ({
                    label: member.name,
                    value: member.botId,
                  }))}
                  value={selectedCoordinatorId}
                  disabled={isBusy}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      setReplacement(value as BotId);
                      setErrorMessage(null);
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt("Room Coordinator")}>
                    <SelectValue placeholder={gt("Select active member")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {coordinatorOptions.map((member) => (
                      <SelectItem key={member.botId} value={member.botId}>
                        {member.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {selectedCoordinatorId !== projected.coordinatorBotId && (
                  <Button
                    type="button"
                    size="sm"
                    variant={sectionActionVariant}
                    disabled={isBusy}
                    onClick={() => void handleChangeCoordinator(selectedCoordinatorId)}
                  >
                    <T>Change Coordinator</T>
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : null}

        {showMembers ? (
          <RoomMemberManagementSection
            projected={projected}
            onSetInvitationGrant={(botId, allowance) =>
              void runEnvelope(
                makeSetRoomInvitationGrantEnvelope({
                  requestId: newExodusRequestId(),
                  roomId: projected.roomId,
                  expectedRevision: projected.revision,
                  botId,
                  allowance,
                }),
              )
            }
            selectedAddBotId={selectedAddBotId}
            onSelectedAddBotIdChange={(value) => {
              setSelectedAddBotId(value);
              setErrorMessage(null);
            }}
            onAddMember={() => void handleAddMember()}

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

        {syncing ? (
          <p role="status" data-slot="connected-room-field-hint">
            <T>Syncing latest Room state…</T>
          </p>
        ) : null}

        {errorMessage ? (
          <div data-slot="connected-room-callout" data-tone="error" role="alert">
            <WarningCircle size={16} aria-hidden="true" />
            <div data-slot="connected-room-callout-body">{errorMessage}</div>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        {isSubmitting ? <Spinner size="xs" /> : null}
        <DialogClose
          render={
            <Button
              type="button"
              variant={initialIntent === "manage" ? "default" : "ghost-muted"}
              disabled={isSubmitting}
            >
              {initialIntent === "manage" ? <T>Done</T> : <T>Cancel</T>}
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
  const domainStatus = useExodusDomainProjection(
    open && stateOverride === undefined ? resolvedEnvironmentId : null,
  );
  const storeProjects = useProjects(open && projectsOverride === undefined);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const syncing =
    stateOverride !== undefined
      ? stateOverride === null ||
        stateOverride.replaying ||
        stateOverride.resync !== null ||
        stateOverride.pendingSnapshot !== null
      : domainStatus.status !== "ready";
  const resolvedProjects = projectsOverride ?? storeProjects;
  const projected =
    open && resolvedState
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
          syncing={syncing}
          dispatchCommand={onDispatchCommand ?? defaultDispatch}
          onConfigureMember={onConfigureMember}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}
