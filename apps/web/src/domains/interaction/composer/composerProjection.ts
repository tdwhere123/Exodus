import {
  selectActiveBots,
  selectAvailableSkillsForBot,
  selectBotById,
  selectBotModelReadiness,
} from "@exodus/client-runtime/bot";
import {
  selectForkById,
  selectForkEffectiveModel,
  selectMainBindingForBot,
  selectMainSendEligibility,
  selectRoomById,
} from "@exodus/client-runtime/conversation";
import {
  deriveThreadQueue,
  isReasoningSelect,
  selectableProviderOptionChoices,
  resolveActiveThreadRun,
  selectActiveContextUsage,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  selectRoomQueuePointer,
  selectThreadQueueRuns,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import type { ModelPreferences, ServerProvider } from "@exodus/contracts/host";
import type {
  BotId,
  ConversationId,
  ProjectId,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";

import { isForkInteractionAvailable } from "./composerSendState";
import type {
  ConversationQueueLoadState,
  ConversationQueueState,
  QueuedConversationItem,
} from "../queue/queueTypes";
import type { InteractionTarget } from "../target/interactionTargetTypes";
import { createDefaultQueueState } from "./composerEnvelope";
import {
  projectRoomRecipientMembership,
  roomProjectRecipients,
  resolveEffectiveRoomRecipients,
} from "./composerRoomRecipients";
import type { ComposerSkillSource } from "./composerTriggers";
import type {
  ComposerModelEffortOption,
  ComposerModelOption,
  ComposerModelSummary,
  ComposerTargetBinding,
  RoomComposerTargetBinding,
} from "./composerTypes";

export type ComposerProjectLike = Pick<EnvironmentProject, "id" | "title"> & {
  readonly isScratch?: boolean | undefined;
};

export function resolveComposerSkillTargets(
  state: DomainProjectionState,
  target: ComposerTargetBinding | null,
  roomRecipientBotIds: readonly BotId[],
) {
  if (target === null) return [];
  const botIds = target.kind === "room" ? roomRecipientBotIds : [target.botId];
  return botIds.map((botId) => ({
    botId,
    modelSelection:
      target.kind === "fork"
        ? selectForkEffectiveModel(state, target.forkConversationId)
        : (selectBotById(state, botId)?.defaultModel ?? null),
  }));
}

export function deriveComposerSkills(input: {
  readonly state: DomainProjectionState;
  readonly target: ComposerTargetBinding | null;
  readonly providers: readonly ServerProvider[];
  readonly cwd: string | null;
  readonly roomRecipientBotIds: readonly BotId[];
}): readonly ComposerSkillSource[] {
  const { state, target, providers, cwd, roomRecipientBotIds } = input;
  if (target === null) return [];
  const catalogs = resolveComposerSkillTargets(state, target, roomRecipientBotIds).map(
    ({ botId, modelSelection }) => {
      const catalog = selectAvailableSkillsForBot({
        state,
        botId,
        providers,
        projectId: target.projectId,
        cwd,
        modelSelection,
      });
      return catalog.freshness === "fresh"
        ? catalog.entries.filter((entry) => entry.effective && entry.userInvocable !== false)
        : [];
    },
  );
  const [first = [], ...others] = catalogs;
  // One inline skill token is sent to every Room recipient. Offer only the shared effective skill.
  return first
    .filter((entry) =>
      others.every((entries) => entries.some((other) => other.skillId === entry.skillId)),
    )
    .map((entry) => ({
      name: entry.name,
      label: entry.displayName,
      description: entry.shortDescription ?? entry.description,
    }));
}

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
  readonly roomRecipientSelectionInvalid?: true | undefined;
  readonly mentionedBotIds?: readonly BotId[] | undefined;
  readonly draftText?: string | undefined;
}): RoomComposerTargetBinding {
  const room = selectRoomById(input.domainState, input.roomId);
  const { activeMemberBotIds, coordinatorBotId } = projectRoomRecipientMembership(
    input.domainState,
    input.roomId,
  );
  const rawProjectId = room?.projectId ?? null;
  const projectId = rawProjectId !== null && input.isScratch?.(rawProjectId) ? null : rawProjectId;

  const explicitRecipientBotIds = input.roomRecipientBotIds ?? [];
  const recipientInput = {
    activeMemberBotIds,
    coordinatorBotId,
    explicitRecipientBotIds,
    ...(input.roomRecipientSelectionInvalid === true
      ? { roomRecipientSelectionInvalid: true as const }
      : {}),
  };
  const { recipientBotIds, unavailableBotIds } = resolveEffectiveRoomRecipients(
    {
      ...recipientInput,
      ...(input.mentionedBotIds !== undefined ? { mentionedBotIds: input.mentionedBotIds } : {}),
    },
    input.draftText ?? "",
  );

  const recipientBindings = activeMemberBotIds.flatMap((botId) => {
    const pointer = selectRoomQueuePointer(input.domainState, input.roomId, botId);
    return pointer ? [{ botId, bindingId: pointer.bindingId }] : [];
  });

  return {
    kind: "room",
    conversationId: input.conversationId,
    roomId: input.roomId,
    targetLabel: room?.name ?? input.roomId,
    projectId,
    projectName: resolveProjectName(input.projects, projectId),
    projectMemberBotIds: roomProjectRecipients(input.domainState, activeMemberBotIds, projectId),
    ...recipientInput,
    recipientBotIds,
    ...(unavailableBotIds.length
      ? {
          unavailableNames: new Map(
            unavailableBotIds.flatMap((id) => {
              const bot = input.domainState.bots[id];
              return bot ? [[id, bot.name] as const] : [];
            }),
          ),
        }
      : {}),
    recipientBindings,
  };
}

export function deriveComposerTargetBinding(input: {
  readonly domainState: DomainProjectionState;
  readonly activeTarget: InteractionTarget | null;
  readonly projects: readonly ComposerProjectLike[];
  readonly roomRecipientBotIds?: readonly BotId[] | undefined;
  readonly roomRecipientSelectionInvalid?: true | undefined;
  readonly mentionedBotIds?: readonly BotId[] | undefined;
  readonly draftText?: string | undefined;
}): ComposerTargetBinding | null {
  if (input.activeTarget === null) return null;
  const conversation = input.domainState.conversations[input.activeTarget.conversationId];
  if (conversation === undefined) return null;

  const scratchIds = new Set<ProjectId>(
    input.projects.filter((project) => project.isScratch === true).map((project) => project.id),
  );
  const isScratch = (projectId: ProjectId) => scratchIds.has(projectId);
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
      canUpdateModelOverride: isForkInteractionAvailable(fork, bot ?? null),
      ...(fork
        ? ({ modelSource: fork.modelOverride === null ? "inherited" : "override" } as const)
        : {}),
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
      roomRecipientSelectionInvalid: input.roomRecipientSelectionInvalid,
      mentionedBotIds: input.mentionedBotIds,
      draftText: input.draftText,
    });
  }

  return null;
}

export function deriveComposerContextUsage(
  threadId: ThreadId | null,
  state: EnvironmentThreadState,
) {
  if (state.status !== "live" || Option.isSome(state.error) || Option.isNone(state.data))
    return null;
  const projection = state.data.value;
  return projection.thread.id === threadId ? selectActiveContextUsage(projection) : null;
}

/** Compaction consumes an existing provider session. Never infer a binding from cached usage. */
export function deriveComposerContextCompaction(
  domainState: DomainProjectionState,
  target: ComposerTargetBinding | null,
  state: EnvironmentThreadState,
  projects: readonly ComposerProjectLike[],
) {
  if (
    target?.kind !== "main" ||
    target.expectedVersion == null ||
    state.status !== "live" ||
    Option.isSome(state.error) ||
    Option.isNone(state.data)
  ) {
    return undefined;
  }
  const { eligible, binding } = selectMainSendEligibility(domainState, target.botId, (id) =>
    projects.some((project) => project.id === id && project.isScratch),
  );
  const projection = state.data.value;
  const { thread } = projection;
  const runs = selectThreadQueueRuns(domainState, thread.id);
  if (
    runs === null ||
    !eligible ||
    !binding ||
    binding.version !== target.expectedVersion ||
    binding.conversationId !== target.conversationId ||
    binding.threadId !== thread.id ||
    thread.activeProviderThreadId == null
  )
    return undefined;
  return {
    busy:
      thread.queuePause?.hold != null ||
      runs.length > 0 ||
      projection.visibleTurnItems.some(
        ({ item }) =>
          item.type === "compaction" &&
          item.providerThreadId === thread.activeProviderThreadId &&
          (item.status === "pending" || item.status === "running" || item.status === "waiting"),
      ),
    hasRun: (messageId: string) =>
      runs.some((run) => run.userMessageId === messageId) ||
      projection.runs.some((run) => run.status !== "queued" && run.userMessageId === messageId),
  };
}

function resolveThreadLoadState(input: {
  readonly bindingError?: string | undefined;
  readonly target: ComposerTargetBinding | null;
  readonly threadId?: ThreadId | null | undefined;
  readonly threadState?: EnvironmentThreadState | undefined;
  readonly thread?: ExecutionThreadProjection | undefined;
}): {
  readonly loadState: ConversationQueueLoadState;
  readonly thread: ExecutionThreadProjection | undefined;
} {
  if (input.target === null) {
    return { loadState: { status: "unbound" }, thread: undefined };
  }
  if (input.bindingError !== undefined) {
    return { loadState: { status: "error", message: input.bindingError }, thread: undefined };
  }
  if (input.thread !== undefined) {
    return { loadState: { status: "ready" }, thread: input.thread };
  }
  if (input.threadId === null) {
    if (input.target.kind === "room") {
      const [primary] = input.target.recipientBotIds;
      if (primary === undefined) return { loadState: { status: "unbound" }, thread: undefined };
      if (input.target.recipientBindings?.some(({ botId }) => botId === primary))
        return { loadState: { status: "loading" }, thread: undefined };
    }
    return { loadState: { status: "no_thread" }, thread: undefined };
  }
  if (input.threadState !== undefined) {
    if (Option.isSome(input.threadState.error)) {
      return {
        loadState: { status: "error", message: input.threadState.error.value },
        thread: undefined,
      };
    }
    if (input.threadState.status === "deleted") {
      return { loadState: { status: "error" }, thread: undefined };
    }
    // A pre-turn segment binding can reference a thread before its first message creates it.
    if (input.threadState.status === "absent") {
      return { loadState: { status: "no_thread" }, thread: undefined };
    }
    // A cached thread cannot establish queue readiness after a disconnect.
    if (input.threadState.status !== "live") {
      return { loadState: { status: "loading" }, thread: undefined };
    }
    if (Option.isSome(input.threadState.data)) {
      return { loadState: { status: "ready" }, thread: input.threadState.data.value };
    }
    return { loadState: { status: "loading" }, thread: undefined };
  }
  return { loadState: { status: "loading" }, thread: undefined };
}

// Host admission already samples when work requires it. Merely reading a conversation
// (including a cached run from a disconnected Host) must not hold a sampler open.
export function hasLiveComposerResourceDemand(
  target: ComposerTargetBinding | null,
  threadState: EnvironmentThreadState,
  runs: Parameters<typeof deriveThreadQueue>[0]["runs"] | null,
): boolean {
  if (
    runs === null ||
    target === null ||
    threadState.status !== "live" ||
    Option.isSome(threadState.error) ||
    Option.isNone(threadState.data)
  ) {
    return false;
  }
  const thread = threadState.data.value;
  return (
    resolveActiveThreadRun({ runs }) !== null ||
    runs.some((run) => run.status === "queued" && thread.thread.queuePause?.hold == null)
  );
}

export function isMainThinking(state: EnvironmentThreadState, queue: ConversationQueueState) {
  const active = queue.activeRun;
  if (
    !active?.canSteer ||
    queue.scope?.kind !== "main" ||
    state.status !== "live" ||
    Option.isNone(state.data) ||
    Option.isSome(state.error)
  )
    return false;
  const thread = state.data.value;
  if (
    thread.thread.id !== queue.threadId ||
    thread.runtimeRequests.some((request) => request.status === "pending")
  )
    return false;
  let turn: (typeof thread.providerTurns)[number] | undefined;
  for (const candidate of thread.providerTurns) {
    if (
      candidate.runAttemptId === active.attemptVersion &&
      (!turn || candidate.ordinal > turn.ordinal)
    )
      turn = candidate;
  }
  if (
    turn?.status !== "running" ||
    thread.nodes.some(
      (node) =>
        node.providerTurnId === turn.id && node.kind === "tool_call" && node.status === "running",
    )
  )
    return false;
  return !thread.visibleTurnItems.some(
    ({ item }) =>
      item.runId === active.runId && item.type === "assistant_message" && item.text.trim(),
  );
}

export function deriveConversationQueueStateFromThread(input: {
  readonly bindingError?: string | undefined;
  readonly queueRuns: Parameters<typeof deriveThreadQueue>[0]["runs"] | null;
  readonly target: ComposerTargetBinding | null;
  readonly threadId?: ThreadId | null | undefined;
  readonly threadState?: EnvironmentThreadState | undefined;
  readonly thread?: ExecutionThreadProjection | undefined;
  readonly resourceWait: PhysicalResourceWaitSummary | null;
}): {
  readonly queueState: ConversationQueueState;
  readonly openQuestionCount: number | null;
  readonly threadLoadState: ConversationQueueLoadState;
  readonly runningLocation?: ExecutionThreadProjection["runs"][number]["executionLocation"] | null;
} {
  const { loadState, thread } = resolveThreadLoadState(input);
  const base = createDefaultQueueState(input.target, input.resourceWait, loadState);
  const queueBase = { ...base, threadId: input.threadId ?? null };
  if (!thread) {
    return {
      queueState: queueBase,
      openQuestionCount: loadState.status === "no_thread" ? 0 : null,
      threadLoadState: loadState,
    };
  }

  const runs = input.queueRuns;
  if (runs === null || (input.threadId != null && thread.thread.id !== input.threadId)) {
    const loading = { status: "loading" as const };
    return {
      queueState: { ...queueBase, loadState: loading },
      openQuestionCount: null,
      threadLoadState: loading,
    };
  }
  const queue = deriveThreadQueue({ ...thread, runs });
  const activeAttemptId = queue.activeRun?.activeAttemptId ?? null;
  const activeRun =
    queue.activeRun && activeAttemptId !== null
      ? {
          runId: queue.activeRun.id,
          attemptVersion: activeAttemptId,
          canSteer:
            queue.activeRunCanSteer &&
            (input.threadState === undefined || input.threadState.status === "live"),
        }
      : null;

  const queuedItems: QueuedConversationItem[] = queue.entries.map(
    ({ run, message, hasEditableText, canSteer }) => ({
      runId: run.id,
      revision: run.queueRevision ?? 0,
      text: message?.text ?? "",
      status: "queued",
      hasEditableText,
      hasOutputSchema: run.outputSchema !== undefined,
      canSteer,
      attachmentsCount: message?.attachments?.length ?? 0,
    }),
  );

  const pause = thread.thread.queuePause;
  const openQuestionCount = thread.runtimeRequests.filter(
    (request) => request.status === "pending" && request.kind === "user_input",
  ).length;

  return {
    openQuestionCount,
    threadLoadState: loadState,
    runningLocation:
      activeRun && input.target?.kind !== "room"
        ? (thread.runs.find(
            (run) =>
              run.id === activeRun.runId &&
              run.threadId === thread.thread.id &&
              run.activeAttemptId === activeRun.attemptVersion,
          )?.executionLocation ?? null)
        : undefined,
    queueState: {
      scope: base.scope,
      threadId: input.threadId ?? thread.thread.id,
      loadState,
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

function extractEffortLevels(
  model: ServerProvider["models"][number],
): readonly ComposerModelEffortOption[] {
  const reasoning = model.capabilities?.optionDescriptors?.find(isReasoningSelect);
  return reasoning
    ? selectableProviderOptionChoices(reasoning).map(({ id, label }) => ({ id, label }))
    : [];
}

function isProviderSelectableForComposer(provider: ServerProvider): boolean {
  if (!provider.enabled || !provider.installed) return false;
  if (provider.availability === "unavailable") return false;
  if (provider.auth.status === "unauthenticated") return false;
  return (
    provider.status === "ready" || provider.status === "warning" || provider.modelsRetained === true
  );
}

function modelSupportsFastMode(model: ServerProvider["models"][number]): boolean {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  return descriptors.some(
    (descriptor) =>
      descriptor.id === "fastMode" || descriptor.id === "serviceTier" || descriptor.id === "fast",
  );
}

function buildComposerModelOptions(
  providers: ReadonlyArray<ServerProvider> | undefined,
  selection: ComposerModelSummary["selection"],
  preferences: ModelPreferences["providerModelPreferences"] | undefined,
) {
  const options: ComposerModelOption[] = [];
  let matched: ComposerModelOption | undefined;
  for (const provider of providers ?? []) {
    if (!isProviderSelectableForComposer(provider)) continue;
    const hidden = new Set(preferences?.[provider.instanceId]?.hiddenModels);
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      // Hiding an item removes it from the picker, not an existing Bot or Fork.
      const selected =
        selection?.instanceId === provider.instanceId && selection.model === model.slug;
      const visible = model.isCustom || !hidden.has(model.slug);
      if (!visible && !selected) continue;
      const effortLevels = extractEffortLevels(model);
      const supportsFastMode = modelSupportsFastMode(model);
      const option: ComposerModelOption = {
        instanceId: provider.instanceId,
        model: model.slug,
        label: model.shortName ?? model.name,
        ...(provider.displayName ? { providerLabel: provider.displayName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        ...(supportsFastMode ? { supportsFastMode: true } : {}),
        ...(effortLevels.length > 0 ? { effortLevels } : {}),
      };
      if (selected) matched = option;
      if (visible) options.push(option);
    }
  }
  return { options, matched };
}

export function deriveComposerModelSummary(
  domainState: DomainProjectionState,
  target: ComposerTargetBinding | null,
  providers?: ReadonlyArray<ServerProvider>,
  fallbackModelLabel?: string,
  effortDisplay?: ComposerModelSummary["effortDisplay"],
  preferences?: ModelPreferences["providerModelPreferences"],
  cwd?: string | null,
): ComposerModelSummary | undefined {
  if (target === null || target.kind === "room") return undefined;
  const bot = selectBotById(domainState, target.botId);
  const selection =
    target.kind === "main"
      ? (bot?.defaultModel ?? null)
      : selectForkEffectiveModel(domainState, target.forkConversationId);
  const { options, matched } = buildComposerModelOptions(providers, selection, preferences);
  if (selection === null) {
    const missingTarget =
      !bot || (target.kind === "fork" && !selectForkById(domainState, target.forkConversationId));
    return {
      selection: null,
      blockedReason: missingTarget ? "unknown" : "unconfigured",
      modelLabel: fallbackModelLabel ?? "",
      ...(effortDisplay === undefined ? {} : { effortDisplay }),
      ...(options.length > 0 ? { options } : {}),
    };
  }
  // A missing catalog differs from a loaded catalog with no usable provider.
  const blockedReason =
    !bot || providers === undefined
      ? "unknown"
      : selectBotModelReadiness({ botId: target.botId, defaultModel: selection }, providers, {
          cwd: cwd ?? null,
        }).reason;
  return {
    selection,
    ...(blockedReason === null ? {} : { blockedReason }),
    modelLabel: matched?.label ?? selection.model,
    effortLabel: selection.effort,
    ...(matched?.effortLevels ? { effortLevels: matched.effortLevels } : {}),
    ...(effortDisplay === undefined ? {} : { effortDisplay }),
    ...(options.length > 0 ? { options } : {}),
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
  const pointer = selectRoomQueuePointer(domainState, target.roomId, primaryRecipient);
  return pointer ? (domainState.bindings[pointer.bindingId]?.threadId ?? null) : null;
}

export function deriveMentionBotsFromProjection(
  domainState: DomainProjectionState,
  target?: ComposerTargetBinding | null,
) {
  if (target !== undefined) {
    if (target?.kind !== "room") return [];
    return projectRoomRecipientMembership(domainState, target.roomId).members;
  }
  return selectActiveBots(domainState).map((bot) => ({
    botId: bot.botId,
    name: bot.name,
    avatar: bot.avatar,
    lifecycle: bot.lifecycle,
    isMain: bot.isMain,
  }));
}

export interface ComposerSwitchTarget {
  readonly conversationId: ConversationId;
  readonly kind: "main" | "fork" | "room";
  readonly label: string;
  readonly avatar: string | null;
}

export function listComposerSwitchTargets(
  state: DomainProjectionState,
): readonly ComposerSwitchTarget[] {
  const options: ComposerSwitchTarget[] = [];
  for (const conversation of Object.values(state.conversations)) {
    if (conversation.kind === "main") {
      const bot = selectBotById(state, conversation.botId);
      options.push({
        conversationId: conversation.conversationId,
        kind: "main",
        label: bot?.name ?? conversation.botId,
        avatar: bot?.avatar ?? null,
      });
      continue;
    }
    if (conversation.kind === "fork") {
      const fork = selectForkById(state, conversation.conversationId);
      const bot = selectBotById(state, conversation.botId);
      options.push({
        conversationId: conversation.conversationId,
        kind: "fork",
        label: fork?.title ?? bot?.name ?? conversation.conversationId,
        avatar: bot?.avatar ?? null,
      });
      continue;
    }
    if (conversation.kind === "room") {
      const room = selectRoomById(state, conversation.roomId);
      options.push({
        conversationId: conversation.conversationId,
        kind: "room",
        label: room?.name ?? conversation.roomId,
        avatar: null,
      });
    }
  }
  return options.sort(
    (left, right) =>
      left.label.localeCompare(right.label) ||
      left.conversationId.localeCompare(right.conversationId),
  );
}
