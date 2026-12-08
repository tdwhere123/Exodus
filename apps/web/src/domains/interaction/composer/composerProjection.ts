import {
  selectActiveBots,
  selectAvailableSkillsForBot,
  selectBotById,
} from "@exodus/client-runtime/bot";
import {
  selectForkById,
  selectForkEffectiveModel,
  selectMainBindingForBot,
  selectRoomById,
} from "@exodus/client-runtime/conversation";
import { isReasoningControl, type EnvironmentThreadState } from "@exodus/client-runtime/execution";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  isPlainTextQueuedMessage,
  queuedMessageForSteer,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type {
  BotId,
  ConversationId,
  ProjectId,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import type { SpaceStore } from "~/space/spaceStore";
import { defaultSpaceStore } from "~/space/spaceStore";
import {
  clampFloatingBounds,
  DEFAULT_COMPOSER_FLOATING_BOUNDS,
  withComposerSlot,
  type ComposerSlotLayout,
  type FloatingBounds,
} from "~/space/spaceLayout";

import type {
  ConversationQueueLoadState,
  ConversationQueueState,
  QueuedConversationItem,
} from "../queue/queueTypes";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { InteractionTarget } from "../target/interactionTargetTypes";
import { createDefaultQueueState } from "./composerEnvelope";
import {
  projectRoomRecipientMembership,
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
  const { recipientBotIds } = resolveEffectiveRoomRecipients(
    {
      ...recipientInput,
      ...(input.mentionedBotIds !== undefined ? { mentionedBotIds: input.mentionedBotIds } : {}),
    },
    input.draftText ?? "",
  );

  const recipientBindings = activeMemberBotIds.flatMap((botId) => {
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
    ...recipientInput,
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
      roomRecipientSelectionInvalid: input.roomRecipientSelectionInvalid,
      mentionedBotIds: input.mentionedBotIds,
      draftText: input.draftText,
    });
  }

  return null;
}

function resolveThreadLoadState(input: {
  readonly target: ComposerTargetBinding | null;
  readonly threadId?: ThreadId | null | undefined;
  readonly threadState?: EnvironmentThreadState | undefined;
  readonly thread?: OrchestrationV2ThreadProjection | undefined;
}): {
  readonly loadState: ConversationQueueLoadState;
  readonly thread: OrchestrationV2ThreadProjection | undefined;
} {
  if (input.target === null) {
    return { loadState: { status: "unbound" }, thread: undefined };
  }
  if (input.thread !== undefined) {
    return { loadState: { status: "ready" }, thread: input.thread };
  }
  if (input.threadId === null) {
    if (input.target.kind === "room" && input.target.recipientBotIds.length === 0) {
      return { loadState: { status: "unbound" }, thread: undefined };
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
    if (input.threadState.status === "absent") {
      return { loadState: { status: "no_thread" }, thread: undefined };
    }
    // The Room timeline has its own stream and can be ahead of a cached member queue.
    // Wait for that native member stream before exposing queue controls or choices.
    if (input.target.kind === "room" && input.threadState.status !== "live") {
      return { loadState: { status: "loading" }, thread: undefined };
    }
    if (Option.isSome(input.threadState.data)) {
      return { loadState: { status: "ready" }, thread: input.threadState.data.value };
    }
    return { loadState: { status: "loading" }, thread: undefined };
  }
  return { loadState: { status: "loading" }, thread: undefined };
}

export function deriveConversationQueueStateFromThread(input: {
  readonly target: ComposerTargetBinding | null;
  readonly threadId?: ThreadId | null | undefined;
  readonly threadState?: EnvironmentThreadState | undefined;
  readonly thread?: OrchestrationV2ThreadProjection | undefined;
  readonly resourceWait: PhysicalResourceWaitSummary | null;
}): {
  readonly queueState: ConversationQueueState;
  readonly openQuestionCount: number | null;
  readonly threadLoadState: ConversationQueueLoadState;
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

  const activeRunRecord = thread.runs.find(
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

  const messageById = new Map(thread.messages.map((message) => [message.id, message]));
  const queuedItems: QueuedConversationItem[] = thread.runs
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
        hasEditableText: run.startedAt === null && isPlainTextQueuedMessage(message),
        hasOutputSchema: run.outputSchema !== undefined,
        canSteer: queuedMessageForSteer(run, message)?.role === "user",
        attachmentsCount: message?.attachments?.length ?? 0,
      };
    });

  const pause = thread.thread.queuePause;
  const openQuestionCount = thread.runtimeRequests.filter(
    (request) => request.status === "pending" && request.kind === "user_input",
  ).length;

  return {
    openQuestionCount,
    threadLoadState: loadState,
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
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  for (const descriptor of descriptors) {
    if (
      descriptor.type === "select" &&
      (isReasoningControl(descriptor) ||
        descriptor.id === "reasoningEffort" ||
        descriptor.id === "effort")
    ) {
      return descriptor.options.map((option) => ({
        id: option.id,
        label: option.label,
      }));
    }
  }
  return [];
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
): readonly ComposerModelOption[] {
  if (!providers || providers.length === 0) return [];
  const options: ComposerModelOption[] = [];
  for (const provider of providers) {
    if (!isProviderSelectableForComposer(provider)) continue;
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      const effortLevels = extractEffortLevels(model);
      const supportsFastMode = modelSupportsFastMode(model);
      options.push({
        instanceId: provider.instanceId,
        model: model.slug,
        label: model.shortName ?? model.name,
        ...(provider.displayName ? { providerLabel: provider.displayName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        ...(supportsFastMode ? { supportsFastMode: true } : {}),
        ...(effortLevels.length > 0 ? { effortLevels } : {}),
      });
    }
  }
  return options;
}

export function deriveComposerModelSummary(
  domainState: DomainProjectionState,
  target: ComposerTargetBinding | null,
  providers?: ReadonlyArray<ServerProvider>,
  fallbackModelLabel?: string,
  effortDisplay?: ComposerModelSummary["effortDisplay"],
): ComposerModelSummary | undefined {
  if (target === null || target.kind === "room") return undefined;
  const selection =
    target.kind === "main"
      ? (selectBotById(domainState, target.botId)?.defaultModel ?? null)
      : selectForkEffectiveModel(domainState, target.forkConversationId);
  const options = buildComposerModelOptions(providers);
  if (selection === null) {
    if (options.length === 0 && fallbackModelLabel === undefined) return undefined;
    return {
      selection: null,
      modelLabel: fallbackModelLabel ?? options[0]?.label ?? "",
      ...(effortDisplay === undefined ? {} : { effortDisplay }),
      ...(options.length > 0 ? { options } : {}),
    };
  }
  const matched = options.find(
    (option) => option.instanceId === selection.instanceId && option.model === selection.model,
  );
  return {
    selection,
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
  const room = selectRoomById(domainState, target.roomId);
  const pointer =
    domainState.currentBindings[
      currentBindingKey({
        kind: "room_member",
        roomId: target.roomId,
        botId: primaryRecipient,
        scopeProjectId: room?.projectId ?? target.projectId,
      })
    ];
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

export type ComposerPlacement = "dock" | "float";
export type ComposerSurfaceVisibility = "editor" | "restore" | "hidden";

export function composerSurfaceVisibility(input: {
  readonly placement: ComposerPlacement;
  readonly mode: ComposerSlotLayout["mode"];
  readonly followsExplicitTarget: boolean;
}): ComposerSurfaceVisibility {
  if (input.placement === "float") return input.mode === "floating" ? "editor" : "hidden";
  if (input.mode === "floating" && input.followsExplicitTarget) return "restore";
  return "editor";
}

const SERVER_COMPOSER: ComposerSlotLayout = { mode: "docked" };

export function readSavedComposer(store: SpaceStore = defaultSpaceStore): ComposerSlotLayout {
  return store.getSnapshot().activeSpace.saved.composer;
}

export function useSavedComposer(store: SpaceStore = defaultSpaceStore): ComposerSlotLayout {
  return useSyncExternalStore(
    store.subscribe,
    () => readSavedComposer(store),
    () => SERVER_COMPOSER,
  );
}

export function useComposerMode(store: SpaceStore = defaultSpaceStore) {
  return useSavedComposer(store).mode;
}

export function commitComposerSlot(
  composer: ComposerSlotLayout,
  store: SpaceStore = defaultSpaceStore,
) {
  store.updateSavedLayout((layout) => withComposerSlot(layout, composer));
}

/** The first floating editor belongs over the conversation, not over navigation. */
export function initialComposerFloatingBounds(viewportWidth: number): FloatingBounds {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return DEFAULT_COMPOSER_FLOATING_BOUNDS;
  }
  const width = Math.min(DEFAULT_COMPOSER_FLOATING_BOUNDS.width, Math.max(1, viewportWidth - 16));
  return {
    ...DEFAULT_COMPOSER_FLOATING_BOUNDS,
    width,
    x: Math.max(8, Math.round((viewportWidth - width) / 2)),
  };
}

export function setComposerMode(
  mode: ComposerSlotLayout["mode"],
  store: SpaceStore = defaultSpaceStore,
) {
  const current = readSavedComposer(store);
  if (current.mode === mode) return;
  const floatingBounds =
    current.floatingBounds ??
    (mode === "floating"
      ? initialComposerFloatingBounds(typeof window === "undefined" ? 0 : window.innerWidth)
      : undefined);
  commitComposerSlot(
    {
      mode,
      ...(floatingBounds ? { floatingBounds } : {}),
    },
    store,
  );
}

export function moveComposer(
  bounds: FloatingBounds,
  viewport: { readonly width: number; readonly height: number },
  store: SpaceStore = defaultSpaceStore,
) {
  commitComposerSlot(
    {
      mode: "floating",
      floatingBounds: clampFloatingBounds(bounds, viewport),
    },
    store,
  );
}

let pendingComposerFocus = false;

export function composerWantsFocus() {
  return pendingComposerFocus;
}

export function consumeComposerFocus() {
  pendingComposerFocus = false;
}

function focusComposerInput(placement: ComposerPlacement) {
  if (typeof document === "undefined") return false;
  const input = document.querySelector<HTMLTextAreaElement>(
    `[data-composer-placement="${placement}"] [data-slot="composer-input"]`,
  );
  input?.focus();
  return input !== null && document.activeElement === input;
}

/** Focus the visible composer. Summon the floating one only when the docked editor is not mounted. */
export function requestComposerFocus(
  store: SpaceStore = defaultSpaceStore,
  conversationId?: ConversationId,
) {
  if (conversationId !== undefined && typeof document !== "undefined") {
    const composers = document.querySelectorAll<HTMLElement>("[data-composer-conversation]");
    for (const composer of composers) {
      if (composer.dataset.composerConversation !== conversationId) continue;
      const input = composer.querySelector<HTMLElement>("[data-slot='composer-input']");
      if (!input || input.getClientRects().length === 0) continue;
      input.focus();
      if (document.activeElement === input) return;
    }
    if (conversationId !== defaultInteractionTargetStore.getActiveTarget()?.conversationId) return;
  }
  pendingComposerFocus = true;
  if (readSavedComposer(store).mode !== "floating" && focusComposerInput("dock")) {
    pendingComposerFocus = false;
    return;
  }
  if (readSavedComposer(store).mode !== "floating") setComposerMode("floating", store);
  if (focusComposerInput("float")) pendingComposerFocus = false;
}
