import { selectPendingProjectGrantRequests } from "@exodus/client-runtime/access";
import { selectActiveBots, selectBotById } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectMainActiveProjectGrant,
  selectRoomById,
  selectRoomDeliveriesByMember,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { selectWorkItemsByOriginConversation } from "@exodus/client-runtime/work";
import type {
  BotId,
  ConversationId,
  ProjectId,
  RoomId,
  RunAttemptId,
} from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import type { RoomMember as RoomHeaderMember } from "~/domains/conversation/room/roomTypes";
import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import type { RoomAvatarMember } from "~/domains/relations/avatar/RoomAvatarStack";
import type { ContactIdentity } from "~/domains/relations/contacts/contactsTypes";
import { m } from "~/i18n/messages";

import type {
  DomainBot,
  DomainRoomDelivery,
  RoomActiveRunWarning,
  RoomCompanionMember,
  RoomCreateCandidateBot,
  RoomCreateCandidates,
  RoomMemberProjection,
  RoomMemberStopTarget,
  RoomMemberThreadInput,
  RoomMissingProjectGrantMember,
  RoomProjectedState,
  RoomProjectGrantBlocker,
  RoomProjectInput,
  RoomProjectLike,
  RoomProjectOption,
} from "./roomManagementTypes";

const ACTIVE_DELIVERY_STATUSES = new Set(["accepted", "dispatching", "native_accepted"]);
const ACTIVE_WORK_ITEM_STATUSES = new Set(["open", "running", "waiting"]);
const RUNNING_THREAD_STATUSES = new Set(["preparing", "starting", "running"]);

export function deriveRoomMemberThreadsFromShells(
  state: DomainProjectionState | null,
  roomId: RoomId,
  threadShells: ReadonlyArray<EnvironmentThreadShell>,
): Readonly<Record<string, RoomMemberThreadInput>> {
  if (!state || threadShells.length === 0) return {};
  const room = selectRoomById(state, roomId);
  if (!room) return {};
  const threadById = new Map(threadShells.map((shell) => [shell.id, shell]));
  const result: Record<string, RoomMemberThreadInput> = {};

  for (const binding of Object.values(state.bindings)) {
    if (binding.kind !== "room_member" || binding.conversationId !== room.conversationId) {
      continue;
    }
    const shell = threadById.get(binding.threadId);
    if (!shell) continue;
    const isRunning =
      shell.source.activeRunId !== null ||
      shell.runtime?.activeRunId != null ||
      RUNNING_THREAD_STATUSES.has(shell.source.status) ||
      (shell.runtime?.status !== undefined && RUNNING_THREAD_STATUSES.has(shell.runtime.status));
    const previous = result[binding.botId];
    if (!previous || isRunning) {
      result[binding.botId] = {
        threadId: shell.id,
        isRunning,
        latestRunId: shell.source.activeRunId ?? shell.source.latestRunId,
        lastError: shell.source.lastError ?? shell.runtime?.lastError ?? null,
      };
    }
  }

  return result;
}

function formatWorkerElapsedLabel(startedAt: string | null | undefined): string {
  if (!startedAt) return "";
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(elapsedSeconds)) return "";
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h`;
}

function toRoomMemberPortraitFields(avatar: string | null | undefined, name: string) {
  const portrait = resolveNeighborPortrait(avatar, "headshot");
  return {
    name,
    ...(portrait.src ? { portraitSrc: portrait.src } : {}),
    ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
  };
}

export function isInternalScratchProject(project: RoomProjectInput): boolean {
  return (project as RoomProjectLike).isScratch === true;
}

export function filterVisibleRoomProjects(
  projects: ReadonlyArray<RoomProjectInput>,
): ReadonlyArray<RoomProjectOption> {
  const options: Array<RoomProjectOption> = [];
  for (const project of projects) {
    if (isInternalScratchProject(project)) {
      continue;
    }
    const archivedAt = "archivedAt" in project ? (project.archivedAt ?? null) : null;
    if (archivedAt !== null) {
      continue;
    }
    const workspaceRoot = "workspaceRoot" in project ? (project.workspaceRoot ?? null) : null;
    options.push({
      id: project.id,
      title: project.title,
      workspaceRoot,
    });
  }
  return options.sort((left, right) => left.title.localeCompare(right.title));
}

export function findRoomProjectById(
  projects: ReadonlyArray<RoomProjectInput>,
  projectId: ProjectId | null,
): RoomProjectInput | null {
  if (!projectId) {
    return null;
  }
  return projects.find((project) => project.id === projectId) ?? null;
}

function resolveMemberStopTarget(
  deliveries: ReadonlyArray<DomainRoomDelivery>,
  thread: RoomMemberThreadInput | undefined,
): RoomMemberStopTarget | null {
  for (const delivery of deliveries) {
    if (!ACTIVE_DELIVERY_STATUSES.has(delivery.status)) {
      continue;
    }
    if (delivery.nativeAcceptance?.runId) {
      return {
        runId: delivery.nativeAcceptance.runId,
      };
    }
  }
  if (
    thread?.isRunning &&
    typeof thread.latestRunId === "string" &&
    thread.latestRunId.length > 0
  ) {
    return {
      runId: thread.latestRunId as NonNullable<RoomMemberStopTarget["runId"]>,
      ...(thread.latestRunAttemptVersion
        ? { runAttemptVersion: thread.latestRunAttemptVersion as RunAttemptId }
        : {}),
    };
  }
  return null;
}

function countRoomPublishingMessagesForBot(
  state: DomainProjectionState,
  roomId: RoomId,
  botId: BotId,
): number {
  let count = 0;
  for (const roomMessage of Object.values(state.roomMessages)) {
    if (
      roomMessage.roomId === roomId &&
      roomMessage.author.kind === "bot" &&
      roomMessage.author.botId === botId &&
      roomMessage.publicationStatus === "publishing"
    ) {
      count += 1;
    }
  }
  return count;
}

function buildActiveRunWarning(input: {
  readonly botId: BotId;
  readonly botName: string;
  readonly activeDeliveryCount: number;
  readonly activePublishingCount: number;
  readonly activeWorkItemCount: number;
  readonly isThreadRunning: boolean;
}): RoomActiveRunWarning {
  const totalActiveSignals =
    input.activeDeliveryCount +
    input.activePublishingCount +
    input.activeWorkItemCount +
    (input.isThreadRunning ? 1 : 0);
  const hasDetectedActiveRuns = totalActiveSignals > 0;
  const message = hasDetectedActiveRuns
    ? m(
        msg(
          "Removing this member interrupts their active Room runs and stops queued deliveries in this Room.",
        ),
      )
    : m(
        msg(
          "Removing this member stops any in-flight Room runs and excludes them from future turns here.",
        ),
      );
  return {
    botId: input.botId,
    botName: input.botName,
    hasDetectedActiveRuns,
    activeDeliveryCount: input.activeDeliveryCount,
    activePublishingCount: input.activePublishingCount,
    activeWorkItemCount: input.activeWorkItemCount,
    isThreadRunning: input.isThreadRunning,
    totalActiveSignals,
    willInterruptActiveRuns: true,
    message,
  };
}

export function buildRoomProjectGrantBlocker(
  state: DomainProjectionState,
  input: {
    readonly roomId: RoomId;
    readonly conversationId: ConversationId;
    readonly projectId: ProjectId;
    readonly projectTitle: string;
    readonly memberRecords: ReadonlyArray<{
      readonly botId: BotId;
      readonly bot: DomainBot | undefined;
    }>;
  },
): RoomProjectGrantBlocker | null {
  const pendingRequests = selectPendingProjectGrantRequests(state, {
    conversationId: input.conversationId,
    projectId: input.projectId,
  });
  const pendingByBotId = new Map<BotId, string>();
  for (const request of pendingRequests) {
    if (!pendingByBotId.has(request.botId)) {
      pendingByBotId.set(request.botId, request.requestId);
    }
  }
  const missingMembers: Array<RoomMissingProjectGrantMember> = [];
  for (const entry of input.memberRecords) {
    if (selectMainActiveProjectGrant(state, entry.botId, input.projectId)) {
      continue;
    }
    missingMembers.push({
      botId: entry.botId,
      name: entry.bot?.name ?? entry.botId,
      botLifecycle: entry.bot?.lifecycle ?? "missing",
      avatar: entry.bot?.avatar ?? null,
      pendingRequestId: pendingByBotId.get(entry.botId) ?? null,
    });
  }
  if (missingMembers.length === 0) {
    return null;
  }
  const memberNames = missingMembers.map((member) => member.name).join(", ");
  return {
    kind: "grantRequired",
    roomId: input.roomId,
    projectId: input.projectId,
    projectTitle: input.projectTitle,
    missingMembers,
    message: m(
      msg("Every Room member needs project access before mounting. Missing access: {members}.", {
        members: memberNames,
      }),
    ),
  };
}

export function projectRoomCreateCandidates(
  state: DomainProjectionState,
  projects: ReadonlyArray<RoomProjectInput>,
): RoomCreateCandidates {
  const activeBots: Array<RoomCreateCandidateBot> = selectActiveBots(state)
    .map((bot) => ({
      botId: bot.botId,
      name: bot.name,
      avatar: bot.avatar,
      lifecycle: bot.lifecycle,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  return {
    activeBots,
    projectOptions: filterVisibleRoomProjects(projects),
  };
}

export function projectRoomManagementState(
  state: DomainProjectionState,
  roomId: RoomId,
  projects: ReadonlyArray<RoomProjectInput>,
  memberThreads: Readonly<Record<string, RoomMemberThreadInput>> = {},
): RoomProjectedState | null {
  const room = selectRoomById(state, roomId);
  if (!room) {
    return null;
  }

  const activeMemberRecords = selectActiveRoomMembers(state, roomId);
  const workItems = selectWorkItemsByOriginConversation(state, room.conversationId);
  const projectOptions = filterVisibleRoomProjects(projects);
  const mountedProject = findRoomProjectById(projects, room.projectId);
  const mountedProjectName =
    mountedProject && !isInternalScratchProject(mountedProject) ? mountedProject.title : null;

  const activeBotRecords = activeMemberRecords.map((member) => ({
    member,
    botId: member.botId,
    bot: selectBotById(state, member.botId),
  }));

  const eligibleSuccessorsCount = activeBotRecords.filter(
    (record) => record.botId !== room.coordinatorBotId && record.bot?.lifecycle === "active",
  ).length;

  const members: Array<RoomMemberProjection> = activeBotRecords.map((record) => {
    const deliveries = selectRoomDeliveriesByMember(state, roomId, record.botId);
    const activeDeliveries = deliveries.filter((delivery) =>
      ACTIVE_DELIVERY_STATUSES.has(delivery.status),
    );
    const activePublishingCount = countRoomPublishingMessagesForBot(state, roomId, record.botId);
    const botWorkItems = workItems.filter(
      (item) =>
        item.responsibleBotId === record.botId && ACTIVE_WORK_ITEM_STATUSES.has(item.status),
    );
    const thread = memberThreads[record.botId];
    const isThreadRunning = thread?.isRunning === true;
    const activeWorkItemCount = Math.max(botWorkItems.length, thread?.activeWorkItemCount ?? 0);
    const stopTarget = resolveMemberStopTarget(deliveries, thread);
    const isRunning = isThreadRunning || activeDeliveries.length > 0 || activePublishingCount > 0;
    const isCoordinator = record.botId === room.coordinatorBotId;
    const botName = record.bot?.name ?? record.botId;
    const hasProjectGrant =
      room.projectId === null ||
      selectMainActiveProjectGrant(state, record.botId, room.projectId) !== null;

    let removeBlockedReason: RoomMemberProjection["removeBlockedReason"] = null;
    if (activeBotRecords.length <= 1) {
      removeBlockedReason = "last_member";
    } else if (isCoordinator && eligibleSuccessorsCount === 0) {
      removeBlockedReason = "no_eligible_successor";
    }

    return {
      botId: record.botId,
      name: botName,
      avatar: record.bot?.avatar ?? null,
      botLifecycle: record.bot?.lifecycle ?? "missing",
      memberStatus: record.member.status,
      isCoordinator,
      isRunning,
      activeWorkItemCount,
      activeDeliveryCount: activeDeliveries.length,
      pendingDeliveryCount: activeDeliveries.length + activePublishingCount,
      hasProjectGrant,
      stopTarget,
      canSetAsCoordinator: !isCoordinator && record.bot?.lifecycle === "active",
      canRemove: removeBlockedReason === null,
      removeRequiresSuccessor: isCoordinator,
      removeBlockedReason,
      interruptWarning: buildActiveRunWarning({
        botId: record.botId,
        botName,
        activeDeliveryCount: activeDeliveries.length,
        activePublishingCount,
        activeWorkItemCount,
        isThreadRunning,
      }),
    };
  });

  members.sort((left, right) => {
    if (left.isCoordinator !== right.isCoordinator) {
      return left.isCoordinator ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });

  const memberIds = new Set(members.map((member) => member.botId));
  const nonMemberActiveBots = selectActiveBots(state)
    .filter((bot) => !memberIds.has(bot.botId))
    .sort((left, right) => left.name.localeCompare(right.name));

  const availableBots: ReadonlyArray<ContactIdentity> = nonMemberActiveBots.map((bot) => {
    const portrait = resolveNeighborPortrait(bot.avatar, "headshot");
    return {
      id: bot.botId,
      displayName: bot.name,
      ...(portrait.src ? { portraitSrc: portrait.src } : {}),
      ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
    };
  });

  const availableHeaderBots: ReadonlyArray<RoomHeaderMember> = nonMemberActiveBots.map((bot) => ({
    botId: bot.botId,
    ...toRoomMemberPortraitFields(bot.avatar, bot.name),
  }));

  const headerMembers: ReadonlyArray<RoomHeaderMember> = members.map((member) => ({
    botId: member.botId,
    ...toRoomMemberPortraitFields(member.avatar, member.name),
  }));

  const avatarStackMembers: ReadonlyArray<RoomAvatarMember> = members.map((member) => ({
    id: member.botId,
    name: member.name,
    avatar: member.avatar,
  }));

  const companionMembers: ReadonlyArray<RoomCompanionMember> = members.map((member) => {
    const portrait = resolveNeighborPortrait(member.avatar, "headshot");
    return {
      id: member.botId,
      displayName: member.name,
      ...(portrait.src ? { portraitSrc: portrait.src } : {}),
      ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
      state: member.isRunning ? "running" : "idle",
    };
  });

  const coordinator = members.find((member) => member.isCoordinator) ?? null;
  const projectGrantBlocker =
    room.projectId !== null
      ? buildRoomProjectGrantBlocker(state, {
          roomId,
          conversationId: room.conversationId,
          projectId: room.projectId,
          projectTitle: mountedProjectName ?? room.projectId,
          memberRecords: activeBotRecords,
        })
      : null;

  const runningWorkers = selectWorkItemsByOriginConversation(state, room.conversationId)
    .filter((workItem) => ACTIVE_WORK_ITEM_STATUSES.has(workItem.status))
    .map((workItem) => {
      const owner = selectBotById(state, workItem.responsibleBotId);
      const portrait = resolveNeighborPortrait(owner?.avatar, "headshot");
      const currentAttempt =
        workItem.currentAttemptId !== null
          ? state.workAttempts[workItem.currentAttemptId]
          : undefined;
      return {
        id: workItem.workItemId,
        title: workItem.title ?? workItem.goal,
        elapsedLabel: formatWorkerElapsedLabel(currentAttempt?.createdAt ?? workItem.createdAt),
        state: workItem.status === "waiting" ? ("waiting" as const) : ("running" as const),
        responsibleBotId: workItem.responsibleBotId,
        ...(owner ? { responsibleBotName: owner.name } : {}),
        ...(portrait.src ? { responsibleBotPortraitSrc: portrait.src } : {}),
      };
    });

  return {
    room,
    roomId,
    name: room.name,
    revision: room.revision,
    coordinatorBotId: room.coordinatorBotId,
    coordinatorName: coordinator?.name ?? null,
    projectId: room.projectId,
    projectName: mountedProjectName,
    projectGrantBlocker,
    members,
    headerMembers,
    avatarStackMembers,
    availableBots,
    availableHeaderBots,
    eligibleCoordinatorSuccessors: members.filter((member) => member.canSetAsCoordinator),
    projectOptions,
    companionModel: {
      id: room.roomId,
      displayName: room.name,
      coordinatorId: room.coordinatorBotId,
      members: companionMembers,
      project:
        room.projectId !== null && mountedProjectName !== null
          ? {
              id: room.projectId,
              name: mountedProjectName,
              ...(mountedProject &&
              "workspaceRoot" in mountedProject &&
              mountedProject.workspaceRoot
                ? { pathHint: mountedProject.workspaceRoot }
                : {}),
            }
          : null,
      runningWorkers,
    },
  };
}
