import { selectActiveBots, selectBotById } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectForkById,
  selectForkEffectiveModel,
  selectMainBindingForBot,
  selectRoomById,
  selectRoomCoordinator,
} from "@exodus/client-runtime/conversation";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { BotId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";

import type { ConversationQueueState, QueuedConversationItem } from "../queue/queueTypes";
import type { InteractionTarget } from "../target/interactionTargetTypes";
import { createDefaultQueueState } from "./composerSendState";
import type {
  ComposerModelSummary,
  ComposerTargetBinding,
  RoomComposerTargetBinding,
} from "./composerTypes";

export type ComposerProjectLike = Pick<EnvironmentProject, "id" | "title"> & {
  readonly isScratch?: boolean | undefined;
};

function resolveProjectName(
  projects: readonly ComposerProjectLike[],
  projectId: ProjectId | null,
): string | null {
  if (projectId === null) return null;
  return projects.find((project) => project.id === projectId)?.title ?? null;
}

function deriveRoomTargetBinding(input: {
  readonly domainState: DomainProjectionState;
  readonly conversationId: RoomComposerTargetBinding["conversationId"];
  readonly roomId: RoomId;
  readonly projects: readonly ComposerProjectLike[];
  readonly isScratch?: ((projectId: ProjectId) => boolean) | undefined;
  readonly roomRecipientBotIds?: readonly BotId[] | undefined;
}): RoomComposerTargetBinding {
  const room = selectRoomById(input.domainState, input.roomId);
  const members = selectActiveRoomMembers(input.domainState, input.roomId);
  const coordinator = selectRoomCoordinator(input.domainState, input.roomId);
  const rawProjectId = room?.projectId ?? null;
  const projectId = rawProjectId !== null && input.isScratch?.(rawProjectId) ? null : rawProjectId;
  const recipientBotIds =
    input.roomRecipientBotIds && input.roomRecipientBotIds.length > 0
      ? input.roomRecipientBotIds
      : coordinator?.isValid
        ? [coordinator.botId]
        : members.map((member) => member.botId);

  const recipientBindings = recipientBotIds.flatMap((botId) => {
    const pointer =
      input.domainState.currentBindings[
        currentBindingKey({
          kind: "room_member",
          roomId: input.roomId,
          botId,
          scopeProjectId: rawProjectId,
        })
      ];
    return pointer ? [{ botId, bindingId: pointer.bindingId }] : [];
  });

  return {
    kind: "room",
    conversationId: input.conversationId,
    roomId: input.roomId,
    targetLabel: room?.name ?? input.roomId,
    projectId,
    projectName: resolveProjectName(input.projects, projectId),
    recipientBotIds,
    recipientBindings,
  };
}

export function deriveComposerTargetBinding(input: {
  readonly domainState: DomainProjectionState;
  readonly activeTarget: InteractionTarget | null;
  readonly projects: readonly ComposerProjectLike[];
  readonly isInternalScratchProject?: ((projectId: ProjectId) => boolean) | undefined;
  readonly roomRecipientBotIds?: readonly BotId[] | undefined;
}): ComposerTargetBinding | null {
  if (input.activeTarget === null) return null;
  const conversation = input.domainState.conversations[input.activeTarget.conversationId];
  if (conversation === undefined) return null;

  const scratchIds = new Set<ProjectId>(
    input.projects.filter((project) => project.isScratch === true).map((project) => project.id),
  );
  const isScratch = (projectId: ProjectId) =>
    scratchIds.has(projectId) || input.isInternalScratchProject?.(projectId) === true;
  const visibleProjects = input.projects.filter((project) => !isScratch(project.id));

  if (conversation.kind === "main") {
    const bot = selectBotById(input.domainState, conversation.botId);
    const binding = selectMainBindingForBot(input.domainState, conversation.botId, isScratch);
    const projectId = binding?.projectId ?? null;
    return {
      kind: "main",
      conversationId: conversation.conversationId,
      botId: conversation.botId,
      targetLabel: bot?.name ?? conversation.botId,
      projectId,
      projectName: resolveProjectName(visibleProjects, projectId),
      expectedVersion: binding?.version ?? null,
      botVersion: bot?.version ?? null,
    };
  }

  if (conversation.kind === "fork") {
    const fork = selectForkById(input.domainState, conversation.conversationId);
    const bot = selectBotById(input.domainState, conversation.botId);
    const rawProjectId = fork?.projectId ?? null;
    const projectId = rawProjectId !== null && isScratch(rawProjectId) ? null : rawProjectId;
    return {
      kind: "fork",
      conversationId: conversation.conversationId,
      forkConversationId: conversation.conversationId,
      botId: conversation.botId,
      targetLabel: fork?.title ?? bot?.name ?? conversation.conversationId,
      projectId,
      projectName: resolveProjectName(visibleProjects, projectId),
      expectedVersion: fork?.version ?? null,
    };
  }

  if (conversation.kind === "room") {
    return deriveRoomTargetBinding({
      domainState: input.domainState,
      conversationId: conversation.conversationId,
      roomId: conversation.roomId,
      projects: visibleProjects,
      isScratch,
      roomRecipientBotIds: input.roomRecipientBotIds,
    });
  }

  return null;
}

export function deriveConversationQueueStateFromThread(input: {
  readonly target: ComposerTargetBinding | null;
  readonly thread: OrchestrationV2ThreadProjection | undefined;
  readonly resourceWait: PhysicalResourceWaitSummary | null;
}): { readonly queueState: ConversationQueueState; readonly openQuestionCount: number } {
  const base = createDefaultQueueState(input.target, input.resourceWait);
  if (!input.thread) {
    return { queueState: base, openQuestionCount: 0 };
  }

  const activeRunRecord = input.thread.runs.find(
    (run) =>
      run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting",
  );
  const activeRun =
    activeRunRecord && activeRunRecord.activeAttemptId !== null
      ? {
          runId: activeRunRecord.id,
          attemptVersion: activeRunRecord.activeAttemptId,
          canSteer: activeRunRecord.status === "running",
        }
      : null;

  const messageById = new Map(input.thread.messages.map((message) => [message.id, message]));
  const queuedItems: QueuedConversationItem[] = input.thread.runs
    .filter((run) => run.status === "queued")
    .sort(
      (left, right) =>
        (left.queuePosition ?? Number.MAX_SAFE_INTEGER) -
          (right.queuePosition ?? Number.MAX_SAFE_INTEGER) || left.ordinal - right.ordinal,
    )
    .map((run) => {
      const message = messageById.get(run.userMessageId);
      return {
        runId: run.id,
        revision: run.queueRevision ?? 0,
        text: message?.text ?? "",
        status: "queued",
        hasOutputSchema: run.outputSchema !== undefined,
        attachmentsCount: message?.attachments?.length ?? 0,
      };
    });

  const pause = input.thread.thread.queuePause;
  const openQuestionCount = input.thread.runtimeRequests.filter(
    (request) => request.status === "pending" && request.kind === "user_input",
  ).length;

  return {
    openQuestionCount,
    queueState: {
      scope: base.scope,
      activeRun,
      queuedItems,
      pausedQueue: {
        isPaused: pause?.hold != null,
        pauseVersion: pause?.version ?? 1,
        heldCount: queuedItems.length,
      },
      resourceWait: input.resourceWait,
    },
  };
}

export function deriveComposerModelSummary(
  domainState: DomainProjectionState,
  target: ComposerTargetBinding | null,
): ComposerModelSummary | undefined {
  if (target === null || target.kind === "room") return undefined;
  const selection =
    target.kind === "main"
      ? (selectBotById(domainState, target.botId)?.defaultModel ?? null)
      : selectForkEffectiveModel(domainState, target.forkConversationId);
  if (selection === null) return undefined;
  return {
    selection,
    modelLabel: selection.model,
    effortLabel: selection.effort,
  };
}

export function resolveComposerThreadId(
  domainState: DomainProjectionState,
  target: ComposerTargetBinding | null,
) {
  if (target === null) return null;
  if (target.kind === "main") {
    return selectMainBindingForBot(domainState, target.botId)?.threadId ?? null;
  }
  if (target.kind === "fork") {
    return selectForkById(domainState, target.forkConversationId)?.threadId ?? null;
  }
  const primaryRecipient = target.recipientBotIds[0];
  if (primaryRecipient === undefined) return null;
  const pointer =
    domainState.currentBindings[
      currentBindingKey({
        kind: "room_member",
        roomId: target.roomId,
        botId: primaryRecipient,
        scopeProjectId: target.projectId,
      })
    ];
  return pointer ? (domainState.bindings[pointer.bindingId]?.threadId ?? null) : null;
}

export function deriveMentionBotsFromProjection(domainState: DomainProjectionState) {
  return selectActiveBots(domainState).map((bot) => ({
    botId: bot.botId,
    name: bot.name,
    avatar: bot.avatar,
    lifecycle: bot.lifecycle,
    isMain: bot.isMain,
  }));
}
