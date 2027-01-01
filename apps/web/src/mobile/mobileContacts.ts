import { selectActiveBots, selectBotById } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectMainBindingForBot,
  selectRoomContactSummaries,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { isPiDefaultModel } from "@exodus/shared/exodusModelReadiness";
import { useGT } from "gt-react";

import { useExodusDomainProjection } from "~/environments/exodus";
import { resolveBoundProjectName } from "./mobileProjections";
import type {
  MobileBotSummary,
  MobilePendingCard,
  MobileRoomSummary,
  MobileRunningTask,
} from "./mobileState";

const MOBILE_CONTACTS_FIELDS = [
  "bots",
  "bindings",
  "currentBindings",
  "conversations",
  "rooms",
  "roomMembers",
  "roomMessages",
  "recipientDeliveries",
] as const;

export interface MobileProjectEntry {
  readonly id: ProjectId;
  readonly title: string;
  readonly isScratch?: boolean | undefined;
}

export interface MobileContactsLabels {
  readonly waitingOnUser: string;
  readonly running: string;
  readonly idle: string;
  readonly runningTaskSummary: string;
  readonly waitingForPrompt: string;
  readonly defaultModel: string;
  readonly online: string;
  readonly roomSubtitleEmpty: string;
  readonly formatRoomSubtitle: (names: string) => string;
}

export function projectMobileBots(input: {
  readonly domainState: DomainProjectionState;
  readonly projects: readonly MobileProjectEntry[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningTasks: readonly MobileRunningTask[];
  readonly labels: MobileContactsLabels;
}): readonly MobileBotSummary[] {
  const scratchIds = new Set(
    input.projects.filter((project) => project.isScratch === true).map((project) => project.id),
  );
  const isScratch = (projectId: ProjectId) => scratchIds.has(projectId);

  return selectActiveBots(input.domainState).map((bot) => {
    const botPending = input.pendingCards.filter(
      (item) => item.botId === bot.botId && item.roomId == null,
    );
    const botRunning = input.runningTasks.some((task) => task.botId === bot.botId);
    const binding = selectMainBindingForBot(input.domainState, bot.botId, isScratch);
    const boundProjectName = resolveBoundProjectName(binding?.projectId, input.projects);

    return {
      id: bot.botId,
      name: bot.name,
      avatar: bot.avatar ?? null,
      statusLabel:
        botPending.length > 0
          ? input.labels.waitingOnUser
          : botRunning
            ? input.labels.running
            : input.labels.idle,
      statusTone: botPending.length > 0 ? "accent" : "muted",
      summary:
        botPending[0]?.title ??
        (botRunning ? input.labels.runningTaskSummary : input.labels.waitingForPrompt),
      modelLabel:
        bot.defaultModel && !isPiDefaultModel(bot.defaultModel.model)
          ? bot.defaultModel.model
          : input.labels.defaultModel,
      timestampLabel:
        botPending[0]?.timestampLabel ?? (botRunning ? input.labels.running : input.labels.online),
      projectName: boundProjectName,
      pendingCount: botPending.length,
      isRunning: botRunning,
    };
  });
}

export function projectMobileRooms(input: {
  readonly domainState: DomainProjectionState;
  readonly projects: readonly MobileProjectEntry[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningThreadIds?: ReadonlySet<string> | undefined;
  readonly labels: MobileContactsLabels;
}): readonly MobileRoomSummary[] {
  const summaries = selectRoomContactSummaries(
    input.domainState,
    input.runningThreadIds ?? new Set<string>(),
  );

  return summaries.map(({ room, latestMessage, running }) => {
    const members = selectActiveRoomMembers(input.domainState, room.roomId)
      .map((member) => selectBotById(input.domainState, member.botId))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const roomPendingCount = input.pendingCards.filter(
      (card) => card.roomId === room.roomId,
    ).length;
    const memberNames = members.map((member) => member.name);
    const subtitle = latestMessage?.bodyText.trim()
      ? latestMessage.bodyText.trim()
      : memberNames.length > 0
        ? input.labels.formatRoomSubtitle(memberNames.join("、"))
        : input.labels.roomSubtitleEmpty;

    return {
      id: room.roomId,
      conversationId: room.conversationId,
      name: room.name,
      subtitle,
      memberNames,
      memberAvatars: members.map((member) => ({
        id: member.botId,
        name: member.name,
        avatar: member.avatar ?? null,
      })),
      projectName: resolveBoundProjectName(room.projectId, input.projects),
      pendingCount: roomPendingCount,
      isRunning: running,
    };
  });
}

export function useMobileContactsData(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projects: readonly MobileProjectEntry[];
  readonly pendingCards: readonly MobilePendingCard[];
  readonly runningTasks: readonly MobileRunningTask[];
  readonly runningThreadIds?: ReadonlySet<string> | undefined;
}) {
  const gt = useGT();
  const domain = useExodusDomainProjection(input.environmentId, MOBILE_CONTACTS_FIELDS);

  const labels: MobileContactsLabels = {
    waitingOnUser: gt("Awaiting your confirmation"),
    running: gt("Running"),
    idle: gt("Idle"),
    runningTaskSummary: gt("Running a workspace task"),
    waitingForPrompt: gt("Waiting for instructions"),
    defaultModel: gt("No default model"),
    online: gt("Online"),
    roomSubtitleEmpty: gt("Collaboration rooms"),
    formatRoomSubtitle: (names) => gt("{names} · Collaboration room", { names }),
  };

  const bots = projectMobileBots({
    domainState: domain.state,
    projects: input.projects,
    pendingCards: input.pendingCards,
    runningTasks: input.runningTasks,
    labels,
  });

  const rooms = projectMobileRooms({
    domainState: domain.state,
    projects: input.projects,
    pendingCards: input.pendingCards,
    runningThreadIds: input.runningThreadIds,
    labels,
  });

  return {
    bots,
    rooms,
    directoryStatus: domain.status,
  };
}
