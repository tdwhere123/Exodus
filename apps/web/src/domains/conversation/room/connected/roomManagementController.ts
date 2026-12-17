import { makeGrantBotProjectEnvelope } from "@exodus/client-runtime/access";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  makeAddRoomMemberEnvelope,
  makeChangeRoomCoordinatorEnvelope,
  makeCreateRoomEnvelope,
  makeRemoveRoomMemberEnvelope,
  makeRenameRoomEnvelope,
  makeSetRoomProjectEnvelope,
  makeStopRoomMemberRunEnvelope,
  selectActiveRoomMembers,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import { grantKey, type DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import {
  buildRoomProjectGrantBlocker,
  filterVisibleRoomProjects,
  findRoomProjectById,
  isInternalScratchProject,
  projectRoomCreateCandidates,
  projectRoomManagementState,
} from "./roomManagementProjection";
import type {
  DomainRoom,
  GrantBotProjectEnvelope,
  RoomAddMemberPlan,
  RoomChangeCoordinatorPlan,
  RoomCommandDispatchOutcome,
  RoomCreatePlan,
  RoomMemberThreadInput,
  RoomProjectedState,
  RoomProjectGrantBlocker,
  RoomProjectInput,
  RoomProjectOption,
  RoomRemoveMemberPlan,
  RoomRenamePlan,
  RoomSetProjectPlan,
  RoomStopMemberRunPlan,
} from "./roomManagementTypes";

export { filterVisibleRoomProjects, projectRoomCreateCandidates, projectRoomManagementState };

function invalidCreate(
  reason: Extract<RoomCreatePlan, { readonly kind: "invalid" }>["reason"],
  message: string,
): RoomCreatePlan {
  return { kind: "invalid", reason, message };
}

export function buildCreateRoomPlan(
  state: DomainProjectionState,
  projects: ReadonlyArray<RoomProjectInput>,
  input: {
    readonly requestId: string;
    readonly name: string;
    readonly memberBotIds: ReadonlyArray<BotId>;
    readonly coordinatorBotId: BotId | null;
    readonly projectId?: ProjectId | null;
  },
): RoomCreatePlan {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0) {
    return invalidCreate("empty_name", m(msg("Enter a Room name.")));
  }

  const dedupedMemberIds = Array.from(new Set(input.memberBotIds));
  if (dedupedMemberIds.length === 0) {
    return invalidCreate("no_members", m(msg("Select at least one active Bot for the Room.")));
  }

  for (const botId of dedupedMemberIds) {
    const bot = selectBotById(state, botId);
    if (!bot || bot.lifecycle !== "active") {
      return invalidCreate("inactive_bot", m(msg("Only active Bots can join a new Room.")));
    }
  }

  if (!input.coordinatorBotId || !dedupedMemberIds.includes(input.coordinatorBotId)) {
    return invalidCreate(
      "coordinator_not_selected",
      m(msg("Choose an active member as the Room Coordinator.")),
    );
  }

  let resolvedProjectId: ProjectId | null = null;
  if (input.projectId) {
    const project = findRoomProjectById(projects, input.projectId);
    if (!project) {
      return invalidCreate("unknown_project", m(msg("Selected project is unavailable.")));
    }
    if (isInternalScratchProject(project)) {
      return invalidCreate(
        "scratch_project_forbidden",
        m(msg("Internal scratch folders cannot be mounted to a Room.")),
      );
    }
    resolvedProjectId = project.id;
  }

  return {
    kind: "ready",
    envelope: makeCreateRoomEnvelope({
      requestId: input.requestId,
      name: trimmedName,
      memberBotIds: dedupedMemberIds,
      coordinatorBotId: input.coordinatorBotId,
      projectId: resolvedProjectId,
    }),
  };
}

export function buildRenameRoomPlan(
  room: DomainRoom,
  input: { readonly requestId: string; readonly name: string },
): RoomRenamePlan {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0) {
    return { kind: "invalid", reason: "empty_name", message: m(msg("Enter a Room name.")) };
  }
  if (trimmedName === room.name) {
    return { kind: "unchanged", message: m(msg("Room name is unchanged.")) };
  }
  return {
    kind: "ready",
    expectedRevision: room.revision,
    name: trimmedName,
    envelope: makeRenameRoomEnvelope({
      requestId: input.requestId,
      roomId: room.roomId,
      name: trimmedName,
      expectedRevision: room.revision,
    }),
  };
}

export function buildAddRoomMemberPlan(
  state: DomainProjectionState,
  room: DomainRoom,
  input: { readonly requestId: string; readonly botId: BotId },
): RoomAddMemberPlan {
  const activeMembers = selectActiveRoomMembers(state, room.roomId);
  if (activeMembers.some((member) => member.botId === input.botId)) {
    return {
      kind: "unavailable",
      reason: "already_member",
      message: m(msg("That Bot is already in this Room.")),
    };
  }
  const bot = selectBotById(state, input.botId);
  if (!bot) {
    return {
      kind: "invalid",
      reason: "bot_not_found",
      message: m(msg("Bot is not registered.")),
    };
  }
  if (bot.lifecycle !== "active") {
    return {
      kind: "unavailable",
      reason: "bot_not_active",
      message: m(msg("Only active Bots can be added to a Room.")),
    };
  }
  return {
    kind: "ready",
    expectedRevision: room.revision,
    botId: input.botId,
    envelope: makeAddRoomMemberEnvelope({
      requestId: input.requestId,
      roomId: room.roomId,
      botId: input.botId,
      expectedRevision: room.revision,
    }),
  };
}

export function buildRemoveRoomMemberPlan(
  state: DomainProjectionState,
  room: DomainRoom,
  input: {
    readonly requestId: string;
    readonly botId: BotId;
    readonly successorCoordinatorBotId?: BotId | null;
    readonly projects?: ReadonlyArray<RoomProjectInput>;
    readonly memberThreads?: Readonly<Record<string, RoomMemberThreadInput>>;
  },
): RoomRemoveMemberPlan {
  const projected = projectRoomManagementState(
    state,
    room.roomId,
    input.projects ?? [],
    input.memberThreads ?? {},
  );
  const member = projected?.members.find((entry) => entry.botId === input.botId);
  if (!projected || !member) {
    return {
      kind: "unavailable",
      botId: input.botId,
      reason: "not_member",
      message: m(msg("That Bot is not an active member of this Room.")),
    };
  }
  if (projected.members.length <= 1) {
    return {
      kind: "unavailable",
      botId: input.botId,
      reason: "last_member",
      message: m(msg("A Room must keep at least one active member.")),
    };
  }

  if (member.isCoordinator) {
    if (projected.eligibleCoordinatorSuccessors.length === 0) {
      return {
        kind: "unavailable",
        botId: input.botId,
        reason: "no_eligible_successor",
        message: m(
          msg("No remaining active member can take over as Room Coordinator before removing them."),
        ),
      };
    }
    if (!input.successorCoordinatorBotId) {
      return {
        kind: "successorRequired",
        botId: member.botId,
        botName: member.name,
        eligibleSuccessors: projected.eligibleCoordinatorSuccessors,
        warning: member.interruptWarning,
        message: m(msg("Choose a successor Coordinator before removing the current Coordinator.")),
      };
    }
    const validSuccessor = projected.eligibleCoordinatorSuccessors.find(
      (entry) => entry.botId === input.successorCoordinatorBotId,
    );
    if (!validSuccessor) {
      return {
        kind: "unavailable",
        botId: input.botId,
        reason: "invalid_successor",
        message: m(msg("Selected successor Coordinator must be another active Bot in this Room.")),
      };
    }
    return {
      kind: "ready",
      expectedRevision: room.revision,
      botId: input.botId,
      successorCoordinatorBotId: validSuccessor.botId,
      warning: member.interruptWarning,
      envelope: makeRemoveRoomMemberEnvelope({
        requestId: input.requestId,
        roomId: room.roomId,
        botId: input.botId,
        expectedRevision: room.revision,
        successorCoordinatorBotId: validSuccessor.botId,
      }),
    };
  }

  return {
    kind: "ready",
    expectedRevision: room.revision,
    botId: input.botId,
    warning: member.interruptWarning,
    envelope: makeRemoveRoomMemberEnvelope({
      requestId: input.requestId,
      roomId: room.roomId,
      botId: input.botId,
      expectedRevision: room.revision,
    }),
  };
}

export function buildChangeRoomCoordinatorPlan(
  state: DomainProjectionState,
  room: DomainRoom,
  input: { readonly requestId: string; readonly coordinatorBotId: BotId | null },
): RoomChangeCoordinatorPlan {
  if (!input.coordinatorBotId) {
    return {
      kind: "invalid",
      reason: "coordinator_required",
      message: m(msg("Rooms always require an active Coordinator. Choose a replacement member.")),
    };
  }
  if (input.coordinatorBotId === room.coordinatorBotId) {
    return {
      kind: "unchanged",
      coordinatorBotId: input.coordinatorBotId,
      message: m(msg("Selected member is already the Room Coordinator.")),
    };
  }
  const activeMembers = selectActiveRoomMembers(state, room.roomId);
  if (!activeMembers.some((member) => member.botId === input.coordinatorBotId)) {
    return {
      kind: "unavailable",
      reason: "not_member",
      message: m(msg("Coordinator must be an active member of this Room.")),
    };
  }
  const bot = selectBotById(state, input.coordinatorBotId);
  if (!bot || bot.lifecycle !== "active") {
    return {
      kind: "unavailable",
      reason: "bot_not_active",
      message: m(msg("Coordinator Bot must be active.")),
    };
  }
  return {
    kind: "ready",
    expectedRevision: room.revision,
    coordinatorBotId: input.coordinatorBotId,
    envelope: makeChangeRoomCoordinatorEnvelope({
      requestId: input.requestId,
      roomId: room.roomId,
      coordinatorBotId: input.coordinatorBotId,
      expectedRevision: room.revision,
    }),
  };
}

export function roomProjectAccessBlocker(
  state: DomainProjectionState,
  room: DomainRoom,
  project: Pick<RoomProjectOption, "id" | "title">,
) {
  return buildRoomProjectGrantBlocker(state, {
    roomId: room.roomId,
    conversationId: room.conversationId,
    projectId: project.id,
    projectTitle: project.title,
    memberRecords: selectActiveRoomMembers(state, room.roomId).map(({ botId }) => ({
      botId,
      bot: selectBotById(state, botId),
    })),
  });
}

export function buildSetRoomProjectPlan(
  state: DomainProjectionState,
  room: DomainRoom,
  projects: ReadonlyArray<RoomProjectInput>,
  input: { readonly requestId: string; readonly projectId: ProjectId | null },
): RoomSetProjectPlan {
  if (input.projectId === room.projectId) {
    return {
      kind: "unchanged",
      projectId: input.projectId,
      message: m(msg("Room project selection is unchanged.")),
    };
  }
  if (input.projectId === null) {
    return {
      kind: "ready",
      expectedRevision: room.revision,
      projectId: null,
      projectTitle: null,
      envelope: makeSetRoomProjectEnvelope({
        requestId: input.requestId,
        roomId: room.roomId,
        projectId: null,
        expectedRevision: room.revision,
      }),
    };
  }

  const project = findRoomProjectById(projects, input.projectId);
  if (!project) {
    return {
      kind: "invalid",
      reason: "unknown_project",
      message: m(msg("Selected project is unavailable.")),
    };
  }
  if (isInternalScratchProject(project)) {
    return {
      kind: "invalid",
      reason: "scratch_project_forbidden",
      message: m(msg("Internal scratch folders cannot be mounted to a Room.")),
    };
  }

  const grantBlocker = roomProjectAccessBlocker(state, room, project);
  if (grantBlocker) {
    return grantBlocker;
  }

  return {
    kind: "ready",
    expectedRevision: room.revision,
    projectId: project.id,
    projectTitle: project.title,
    envelope: makeSetRoomProjectEnvelope({
      requestId: input.requestId,
      roomId: room.roomId,
      projectId: project.id,
      expectedRevision: room.revision,
    }),
  };
}

export function buildGrantMemberProjectEnvelopes(
  state: DomainProjectionState,
  input: {
    readonly blocker: RoomProjectGrantBlocker;
    readonly nextRequestId: () => string;
    readonly reason?: string;
  },
): ReadonlyArray<GrantBotProjectEnvelope> {
  const envelopes: Array<GrantBotProjectEnvelope> = [];
  for (const member of input.blocker.missingMembers) {
    const bot = selectBotById(state, member.botId);
    if (!bot) {
      continue;
    }
    const existingGrant = state.grants[grantKey(member.botId, input.blocker.projectId)];
    envelopes.push(
      makeGrantBotProjectEnvelope({
        requestId: input.nextRequestId(),
        expectedVersion: existingGrant?.revision ?? null,
        botId: member.botId,
        projectId: input.blocker.projectId,
        access: "read",
        reason: input.reason ?? `Room mount for ${input.blocker.projectTitle}`,
      }),
    );
  }
  return envelopes;
}

export function buildStopRoomMemberRunPlan(
  projected: RoomProjectedState,
  input: { readonly requestId: string; readonly botId: BotId; readonly reason?: string },
): RoomStopMemberRunPlan {
  const member = projected.members.find((entry) => entry.botId === input.botId);
  if (!member?.stopTarget) {
    return {
      kind: "unavailable",
      botId: input.botId,
      message: m(msg("No active Room run target is available to stop for this member.")),
    };
  }
  return {
    kind: "ready",
    botId: member.botId,
    runId: member.stopTarget.runId,
    envelope: makeStopRoomMemberRunEnvelope({
      requestId: input.requestId,
      roomId: projected.roomId,
      botId: member.botId,
      runId: member.stopTarget.runId,
      ...(member.stopTarget.runAttemptVersion
        ? { runAttemptVersion: member.stopTarget.runAttemptVersion }
        : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCommandReceipt(value: unknown): value is CommandReceipt {
  return (
    isRecord(value) &&
    typeof value.command === "string" &&
    typeof value.receiptId === "string" &&
    isRecord(value.outcome) &&
    (value.outcome.kind === "success" || value.outcome.kind === "error")
  );
}

function isFailureResult(
  value: unknown,
): value is { readonly _tag: "Failure"; readonly cause: unknown } {
  return isRecord(value) && value._tag === "Failure" && "cause" in value;
}

function isSuccessResult(
  value: unknown,
): value is { readonly _tag: "Success"; readonly value: unknown } {
  return isRecord(value) && value._tag === "Success" && "value" in value;
}

export function classifyRoomCommandDispatchResult(result: unknown): RoomCommandDispatchOutcome {
  if (isFailureResult(result)) {
    const message = errorDisplayMessage(result.cause, m) ?? m(msg("Room update failed."));
    const normalized = message.toLowerCase();
    return {
      kind: "error",
      reason:
        normalized.includes("revision") || normalized.includes("conflict")
          ? "version_conflict"
          : "dispatch_failure",
      message,
    };
  }

  const candidate = isSuccessResult(result) ? result.value : result;
  if (!isCommandReceipt(candidate)) {
    return {
      kind: "error",
      reason: "unknown_outcome",
      message: m(msg("Room update returned an unconfirmed response.")),
    };
  }

  if (candidate.outcome.kind === "success") {
    return { kind: "accepted", receipt: candidate };
  }

  const receiptError: unknown = candidate.outcome.error;
  const errorTag =
    isRecord(receiptError) && typeof receiptError._tag === "string" ? receiptError._tag : null;
  const displayMessage = errorDisplayMessage(receiptError, m);
  const rawMessage =
    isRecord(receiptError) && typeof receiptError.message === "string"
      ? receiptError.message
      : null;
  const resolvedMessage = displayMessage ?? rawMessage ?? m(msg("Room update was rejected."));
  const normalized = resolvedMessage.toLowerCase();

  let reason: "rejected" | "version_conflict" | "unknown_outcome" = "rejected";
  if (errorTag === "unknown_outcome") {
    reason = "unknown_outcome";
  } else if (
    errorTag === "version_conflict" ||
    normalized.includes("revision") ||
    normalized.includes("conflict")
  ) {
    reason = "version_conflict";
  }

  return { kind: "error", reason, receipt: candidate, message: resolvedMessage };
}
