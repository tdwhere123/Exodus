import { selectMainBot } from "@exodus/client-runtime/bot";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { m, type MessageResolver } from "~/i18n/messages";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Check, WarningCircle } from "~/ui/icons";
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
  readonly onDispatchCommand?: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onCreated?: (
    outcome: Extract<RoomCommandDispatchOutcome, { readonly kind: "accepted" }>,
  ) => void;
}

interface CreateRoomModalBodyProps {
  readonly state: DomainProjectionState | null;
  readonly onDispatchCommand: (envelope: AnyRoomManagementEnvelope) => Promise<unknown>;
  readonly onCreated?:
    | ((outcome: Extract<RoomCommandDispatchOutcome, { readonly kind: "accepted" }>) => void)
    | undefined;
  readonly onClose: () => void;
}

function CreateRoomModalBody({
  state,
  onDispatchCommand,
  onCreated,
  onClose,
}: CreateRoomModalBodyProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const activeBots = state ? projectRoomCreateCandidates(state) : [];

  const [name, setName] = useState("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<ReadonlyArray<BotId>>([]);
  const [coordinatorBotId, setCoordinatorBotId] = useState<BotId | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedBots = activeBots.filter((bot) => selectedMemberIds.includes(bot.botId));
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

  const responder = selectedBots.find((bot) => bot.botId === effectiveCoordinatorId);
  const coordinatorItems = selectedBots.map((bot) => ({
    label: bot.name,
    value: bot.botId,
  }));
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
    const result = await submitCreateRoomPlan({
      state,
      projects: [],
      requestId: newExodusRequestId(),
      name,
      memberBotIds: selectedMemberIds,
      coordinatorBotId: effectiveCoordinatorId,
      projectId: null,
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
    <DialogPopup bottomStickOnMobile={false} data-room-create="">
      <DialogHeader className="shrink-0">
        <DialogTitle>
          <T>Create Room</T>
        </DialogTitle>
        <DialogDescription className="sr-only">
          <T>Choose who to invite and who replies when no one is mentioned.</T>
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
              placeholder={gt("For example, Weekend book club")}
              value={name}
              disabled={isSubmitting}
              onChange={(event) => {
                setName(event.target.value);
                setErrorMessage(null);
              }}
            />
          </div>

          <div data-slot="connected-room-field">
            <span id="connected-create-room-members" data-slot="connected-room-field-label">
              <T>Room members</T>
            </span>
            {activeBots.length === 0 ? (
              <p data-slot="connected-room-field-hint">
                <T>No active Bots are available to add right now.</T>
              </p>
            ) : (
              <div
                data-slot="room-create-members"
                role="group"
                aria-labelledby="connected-create-room-members"
              >
                {activeBots.map((bot) => {
                  const isSelected = selectedMemberIds.includes(bot.botId);
                  return (
                    <button
                      key={bot.botId}
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={gt("Include {name} in Room", { name: bot.name })}
                      disabled={isSubmitting}
                      onClick={() => toggleMember(bot.botId)}
                    >
                      <span data-slot="room-create-portrait">
                        <NeighborAvatar
                          variant="headshot"
                          size={56}
                          shape="soft-round"
                          avatar={bot.avatar}
                          name={bot.name}
                          decorative
                        />
                        {isSelected && (
                          <span data-slot="room-create-check">
                            <Check size={11} weight="bold" aria-hidden="true" />
                          </span>
                        )}
                      </span>
                      <span data-slot="room-create-name">{bot.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {responder && (
            <div data-slot="room-default-reply">
              <Select
                items={coordinatorItems}
                value={effectiveCoordinatorId ?? ""}
                disabled={isSubmitting}
                onValueChange={(value) => {
                  if (typeof value === "string" && value.length > 0) {
                    setCoordinatorBotId(value as BotId);
                    setErrorMessage(null);
                  }
                }}
              >
                <SelectTrigger size="compact" variant="ghost" aria-label={gt("Room Coordinator")}>
                  <SelectValue>
                    {gt("{name} replies by default", { name: responder.name })}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {selectedBots.map((bot) => (
                    <SelectItem key={bot.botId} value={bot.botId}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}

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
  onDispatchCommand,
  onCreated,
}: CreateRoomModalProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;
  const domainStatus = useExodusDomainProjection(resolvedEnvironmentId, [
    "bots",
    "grants",
    "rooms",
    "roomMembers",
  ]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSessionGeneration((gen) => gen + 1);
  }

  const resolvedState =
    stateOverride !== undefined ? stateOverride : resolvedEnvironmentId ? domainStatus.state : null;
  const defaultDispatch = (envelope: AnyRoomManagementEnvelope) =>
    resolvedEnvironmentId
      ? dispatchCommand(resolvedEnvironmentId, envelope)
      : Promise.resolve(undefined);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CreateRoomModalBody
        key={`create-room-body-${sessionGeneration}`}
        state={resolvedState}
        onDispatchCommand={onDispatchCommand ?? defaultDispatch}
        onCreated={onCreated}
        onClose={() => onOpenChange(false)}
      />
    </Dialog>
  );
}
