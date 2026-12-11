import { selectMainBot } from "@exodus/client-runtime/bot";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";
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
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import {
  buildCreateRoomPlan,
  classifyRoomCommandDispatchResult,
  projectRoomCreateCandidates,
} from "./roomManagementController";
import type {
  AnyRoomManagementEnvelope,
  RoomCommandDispatchOutcome,
  RoomProjectInput,
} from "./roomManagementTypes";
import "../room.css";

const NO_PROJECT_VALUE = "__no_project__";

export interface SubmitCreateRoomInput {
  readonly state: DomainProjectionState;
  readonly projects: ReadonlyArray<RoomProjectInput>;
  readonly requestId: string;
  readonly name: string;
  readonly memberBotIds: ReadonlyArray<BotId>;
  readonly coordinatorBotId: BotId | null;
  readonly projectId: ProjectId | null;
  readonly dispatchCommand: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly resolve?: MessageResolver;
}

export type SubmitCreateRoomResult =
  | {
      readonly ok: true;
      readonly shouldClose: true;
      readonly outcome: Extract<RoomCommandDispatchOutcome, { readonly kind: "accepted" }>;
    }
  | {
      readonly ok: false;
      readonly shouldClose: false;
      readonly message: string;
      readonly outcome?: Extract<RoomCommandDispatchOutcome, { readonly kind: "error" }>;
    };

export async function submitCreateRoomPlan(
  input: SubmitCreateRoomInput,
): Promise<SubmitCreateRoomResult> {
  const plan = buildCreateRoomPlan(input.state, input.projects, {
    requestId: input.requestId,
    name: input.name,
    memberBotIds: input.memberBotIds,
    coordinatorBotId: input.coordinatorBotId,
    projectId: input.projectId,
  });

  if (plan.kind !== "ready") {
    return {
      ok: false,
      shouldClose: false,
      message: plan.message,
    };
  }

  try {
    const rawResult = await input.dispatchCommand(plan.envelope);
    const outcome = classifyRoomCommandDispatchResult(rawResult);
    if (outcome.kind === "accepted") {
      return {
        ok: true,
        shouldClose: true,
        outcome,
      };
    }
    return {
      ok: false,
      shouldClose: false,
      message: outcome.message,
      outcome,
    };
  } catch (error) {
    const resolve = input.resolve ?? m;
    return {
      ok: false,
      shouldClose: false,
      message: errorDisplayMessage(error, resolve) ?? resolve(msg("Failed to create Room.")),
    };
  }
}

export interface CreateRoomModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId?: EnvironmentId | null;
  readonly state?: DomainProjectionState | null;
  readonly projects?: ReadonlyArray<RoomProjectInput>;
  readonly onDispatchCommand?: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onCreated?: (
    outcome: Extract<RoomCommandDispatchOutcome, { readonly kind: "accepted" }>,
  ) => void;
}

interface CreateRoomModalBodyProps {
  readonly state: DomainProjectionState | null;
  readonly projects: ReadonlyArray<RoomProjectInput>;
  readonly onDispatchCommand: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onCreated?:
    | ((outcome: Extract<RoomCommandDispatchOutcome, { readonly kind: "accepted" }>) => void)
    | undefined;
  readonly onClose: () => void;
}

function CreateRoomModalBody({
  state,
  projects,
  onDispatchCommand,
  onCreated,
  onClose,
}: CreateRoomModalBodyProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const candidates = state
    ? projectRoomCreateCandidates(state, projects)
    : { activeBots: [], projectOptions: [] };

  const [name, setName] = useState("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<ReadonlyArray<BotId>>([]);
  const [coordinatorBotId, setCoordinatorBotId] = useState<BotId | null>(null);
  const [selectedProjectValue, setSelectedProjectValue] = useState<string>(NO_PROJECT_VALUE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedBots = candidates.activeBots.filter((bot) => selectedMemberIds.includes(bot.botId));
  const activeMemberIds = new Set(selectedBots.map((bot) => bot.botId));
  const mainBotId = state ? selectMainBot(state)?.botId : undefined;
  const defaultCoordinatorId =
    mainBotId !== undefined && activeMemberIds.has(mainBotId)
      ? mainBotId
      : (selectedMemberIds.find((id) => activeMemberIds.has(id)) ?? null);
  const effectiveCoordinatorId =
    coordinatorBotId !== null && activeMemberIds.has(coordinatorBotId)
      ? coordinatorBotId
      : defaultCoordinatorId;

  const coordinatorItems = selectedBots.map((bot) => ({
    label: bot.name,
    value: bot.botId,
  }));
  const projectItems = [
    { label: gt("No project mounted"), value: NO_PROJECT_VALUE },
    ...candidates.projectOptions.map((project) => ({
      label: project.title,
      value: project.id,
    })),
  ];

  function toggleMember(botId: BotId) {
    if (isSubmitting) {
      return;
    }
    setErrorMessage(null);
    if (selectedMemberIds.includes(botId)) {
      const nextMembers = selectedMemberIds.filter((id) => id !== botId);
      setSelectedMemberIds(nextMembers);
      if (coordinatorBotId === botId) {
        setCoordinatorBotId(null);
      }
      return;
    }
    setSelectedMemberIds([...selectedMemberIds, botId]);
  }

  const canSubmit =
    state !== null &&
    name.trim().length > 0 &&
    selectedMemberIds.length > 0 &&
    effectiveCoordinatorId !== null;

  async function handleSubmit() {
    if (isSubmitting || !canSubmit) {
      return;
    }
    if (!state) {
      setErrorMessage(gt("Connect an environment before creating a Room."));
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    const projectId =
      selectedProjectValue === NO_PROJECT_VALUE ? null : (selectedProjectValue as ProjectId);
    const result = await submitCreateRoomPlan({
      state,
      projects,
      requestId: newExodusRequestId(),
      name,
      memberBotIds: selectedMemberIds,
      coordinatorBotId: effectiveCoordinatorId,
      projectId,
      dispatchCommand: onDispatchCommand,
      resolve: resolveMessage,
    });
    setIsSubmitting(false);

    if (result.ok && result.shouldClose) {
      onCreated?.(result.outcome);
      onClose();
      return;
    }

    setErrorMessage(result.message);
  }

  return (
    <DialogPopup bottomStickOnMobile={false} data-ex-glass="dropdown">
      <DialogHeader className="shrink-0">
        <DialogTitle>
          <T>Create Room</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Assemble active Bots in a shared Room, assign a Coordinator, and optionally mount a
            project.
          </T>
        </DialogDescription>
      </DialogHeader>

      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <DialogPanel data-slot="connected-room-dialog-section">
          <div data-slot="connected-room-field">
            <label data-slot="connected-room-field-label" htmlFor="connected-create-room-name">
              <T>Room name</T>
            </label>
            <Input
              id="connected-create-room-name"
              placeholder={gt("For example, Release triage")}
              value={name}
              disabled={isSubmitting}
              onChange={(event) => {
                setName(event.target.value);
                setErrorMessage(null);
              }}
            />
          </div>

          <div data-slot="connected-room-field">
            <span data-slot="connected-room-field-label">
              <T>Room members</T>
            </span>
            {candidates.activeBots.length === 0 ? (
              <p data-slot="connected-room-field-hint">
                <T>No active Bots are available to add right now.</T>
              </p>
            ) : (
              <div data-slot="connected-room-member-picker">
                {candidates.activeBots.map((bot) => {
                  const isSelected = selectedMemberIds.includes(bot.botId);
                  const isCoordinator = effectiveCoordinatorId === bot.botId;
                  return (
                    <div
                      key={bot.botId}
                      data-slot="connected-room-member-row"
                      data-selected={isSelected ? "true" : "false"}
                    >
                      <label data-slot="connected-room-member-identity">
                        <Checkbox
                          checked={isSelected}
                          disabled={isSubmitting}
                          aria-label={gt("Include {name} in Room", { name: bot.name })}
                          onCheckedChange={() => toggleMember(bot.botId)}
                        />
                        <NeighborAvatar
                          variant="headshot"
                          size={20}
                          avatar={bot.avatar}
                          name={bot.name}
                          decorative
                        />
                        <span data-slot="connected-room-member-name">{bot.name}</span>
                      </label>
                      {isCoordinator ? (
                        <Badge variant="secondary" size="sm">
                          <T>Coordinator</T>
                        </Badge>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div data-slot="connected-room-field">
            <span data-slot="connected-room-field-label">
              <T>Coordinator</T>
            </span>
            <Select
              items={coordinatorItems}
              value={effectiveCoordinatorId ?? ""}
              disabled={isSubmitting || selectedBots.length === 0}
              onValueChange={(value) => {
                if (typeof value === "string" && value.length > 0) {
                  setCoordinatorBotId(value as BotId);
                  setErrorMessage(null);
                }
              }}
            >
              <SelectTrigger aria-label={gt("Room Coordinator")}>
                <SelectValue placeholder={gt("Select active member")} />
              </SelectTrigger>
              <SelectPopup>
                {selectedBots.map((bot) => (
                  <SelectItem key={bot.botId} value={bot.botId}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <p data-slot="connected-room-field-hint">
              {gt(
                "Defaults to the Main Bot if included, otherwise the first selected member. You can choose another Coordinator.",
              )}
            </p>
          </div>

          <div data-slot="connected-room-field">
            <span data-slot="connected-room-field-label">
              <T>Project (optional)</T>
            </span>
            <Select
              items={projectItems}
              value={selectedProjectValue}
              disabled={isSubmitting}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  setSelectedProjectValue(value);
                  setErrorMessage(null);
                }
              }}
            >
              <SelectTrigger aria-label={gt("Optional project to mount")}>
                <SelectValue placeholder={gt("No project mounted")} />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={NO_PROJECT_VALUE}>
                  <T>No project mounted</T>
                </SelectItem>
                {candidates.projectOptions.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {errorMessage ? (
            <div data-slot="connected-room-callout" data-tone="error" role="alert">
              <WarningCircle size={16} aria-hidden="true" />
              <div data-slot="connected-room-callout-body">{errorMessage}</div>
            </div>
          ) : null}
        </DialogPanel>

        <DialogFooter className="shrink-0">
          <DialogClose
            render={
              <Button type="button" variant="ghost-muted" disabled={isSubmitting}>
                <T>Cancel</T>
              </Button>
            }
          />
          <Button type="submit" disabled={isSubmitting || !canSubmit}>
            {isSubmitting ? <Spinner size="xs" /> : null}
            <T>Create Room</T>
          </Button>
        </DialogFooter>
      </form>
    </DialogPopup>
  );
}

export function CreateRoomModal({
  open,
  onOpenChange,
  environmentId,
  state: stateOverride,
  projects: projectsOverride,
  onDispatchCommand,
  onCreated,
}: CreateRoomModalProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;
  const domainStatus = useExodusDomainProjection(resolvedEnvironmentId);
  const storeProjects = useProjects();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSessionGeneration((gen) => gen + 1);
  }

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const resolvedProjects = projectsOverride ?? storeProjects;
  const defaultDispatch = (envelope: AnyRoomManagementEnvelope) =>
    resolvedEnvironmentId
      ? dispatchCommand(resolvedEnvironmentId, envelope)
      : Promise.resolve(undefined);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CreateRoomModalBody
        key={`create-room-body-${sessionGeneration}`}
        state={resolvedState}
        projects={resolvedProjects}
        onDispatchCommand={onDispatchCommand ?? defaultDispatch}
        onCreated={onCreated}
        onClose={() => onOpenChange(false)}
      />
    </Dialog>
  );
}
