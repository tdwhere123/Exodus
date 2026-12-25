import { useAtomValue } from "@effect/atom-react";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  executeComposerSubmission,
  getComposerSendScope,
  retryComposerSend,
  type ComposerDispatchHandler,
  type ComposerSendState,
  type ComposerSubmissionResult,
  type ConversationDraft,
  type InteractionTargetStore,
} from "@exodus/client-runtime/conversation/composer";
import {
  selectRoomQueuePointer,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  RequestId,
  type BotId,
  type ConversationId,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import {
  buildComposerSendEnvelope,
  createDefaultQueueState,
  resolveEffectiveRoomRecipients,
} from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerTargetBinding,
  MainComposerTargetBinding,
  RoomComposerTargetBinding,
  RoomRecipientQueue,
} from "~/domains/interaction/composer/composerTypes";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand } from "~/environments/exodus";
import { primaryServerConfigAtom } from "~/environments/server";
import { randomUUID } from "~/host/identity/clientIds";
import type { ProviderMarkId } from "~/ui/brand/ProviderMark";
import type { ResolvedMobileConversationTarget } from "./mobileConversation";
import {
  buildMobileModelUpdateEnvelope,
  resolveMobileEffortFromSelection,
  type MobileEffortLevel,
} from "./mobileProjections";
import type { MobileComposerState, MobileModelOption } from "./mobileState";

const IDLE_SEND_STATE: ComposerSendState = { phase: "idle" };

function resolveProviderMark(providerKind: string): ProviderMarkId {
  const normalized = providerKind.toLowerCase();
  if (normalized.includes("anthropic") || normalized.includes("claude")) return "anthropic";
  if (normalized.includes("openai") || normalized.includes("codex") || normalized.includes("gpt")) {
    return "openai";
  }
  if (normalized.includes("google") || normalized.includes("gemini")) return "google";
  if (normalized.includes("xai") || normalized.includes("grok")) return "grok";
  return "anthropic";
}

function useNullableConversationDraft(
  conversationId: ConversationId | null,
  store: InteractionTargetStore,
): ConversationDraft | undefined {
  return useSyncExternalStore(
    (listener) => {
      if (conversationId === null) return () => {};
      return store.subscribeDraft
        ? store.subscribeDraft(conversationId, listener)
        : store.subscribe(listener);
    },
    () => (conversationId === null ? undefined : store.getDraft(conversationId)),
    () => undefined,
  );
}

function useMobileSendState(
  sendScope: string | null,
  store: InteractionTargetStore,
): ComposerSendState {
  return useSyncExternalStore(
    (listener) => (sendScope === null ? () => {} : store.subscribe(listener)),
    () =>
      sendScope === null
        ? IDLE_SEND_STATE
        : (store.getComposerSendState(sendScope) ?? IDLE_SEND_STATE),
    () => IDLE_SEND_STATE,
  );
}

/**
 * Pure builder translating ResolvedMobileConversationTarget into a ComposerTargetBinding
 * compatible with buildComposerSendEnvelope & executeComposerSubmission.
 */
export function buildMobileComposerTargetBinding(input: {
  readonly target: ResolvedMobileConversationTarget;
  readonly domainState: DomainProjectionState;
  readonly draft?: ConversationDraft | undefined;
}): ComposerTargetBinding | null {
  const { target, domainState, draft } = input;
  if (target.conversationId === null) return null;

  if (target.kind === "room" && target.roomId !== null) {
    const explicitRecipientBotIds = draft?.roomRecipientBotIds ?? [];
    const recipientInput = {
      activeMemberBotIds: target.roomMemberBotIds,
      coordinatorBotId: target.roomCoordinatorBotId,
      explicitRecipientBotIds,
      ...(draft?.roomRecipientSelectionInvalid === true
        ? { roomRecipientSelectionInvalid: true as const }
        : {}),
    };
    const { recipientBotIds } = resolveEffectiveRoomRecipients(recipientInput, draft?.text ?? "");
    const recipientBindings = target.roomMemberBotIds.flatMap((botId) => {
      const pointer = selectRoomQueuePointer(domainState, target.roomId!, botId);
      return pointer ? [{ botId, bindingId: pointer.bindingId }] : [];
    });

    const roomBinding: RoomComposerTargetBinding = {
      kind: "room",
      conversationId: target.conversationId,
      roomId: target.roomId,
      targetLabel: target.activeConversation?.title ?? target.roomId,
      projectId: target.projectId,
      projectName: target.projectName,
      ...recipientInput,
      recipientBotIds,
      recipientBindings,
    };
    return roomBinding;
  }

  if (target.botId === null) return null;
  const mainBinding: MainComposerTargetBinding = {
    kind: "main",
    conversationId: target.conversationId,
    botId: target.botId,
    targetLabel: target.activeConversation?.title ?? target.botId,
    projectId: target.projectId,
    projectName: target.projectName,
    expectedVersion: target.bindingVersion,
    botVersion: target.botVersion,
  };
  return mainBinding;
}

/**
 * Executes a mobile composer send through the unified client-runtime frozen submission
 * state machine. Clears drafts strictly on accepted receipt and preserves frozen submission
 * on unknown_outcome for honest retry/recovery.
 */
export function submitMobileComposerMessage(input: {
  readonly store: InteractionTargetStore;
  readonly environmentId: EnvironmentId | null;
  readonly target: ComposerTargetBinding;
  readonly domainState: DomainProjectionState;
  readonly dispatchEnvelope: ComposerDispatchHandler;
  readonly requestId?: RequestId | undefined;
}): Promise<ComposerSubmissionResult> {
  const requestId = input.requestId ?? RequestId.make(randomUUID());
  const queueState = createDefaultQueueState(input.target, null, { status: "ready" });

  const botLabelsById = new Map<BotId, string>();
  for (const bot of Object.values(input.domainState.bots)) {
    botLabelsById.set(bot.botId, bot.name);
  }
  const knownBotIds = [...botLabelsById.keys()];

  return executeComposerSubmission({
    store: input.store,
    environmentId: input.environmentId,
    conversationId: input.target.conversationId,
    requestId,
    dispatchEnvelope: input.dispatchEnvelope,
    activeRunPresent: false,
    pausedQueue: queueState.pausedQueue,
    steered: false,
    buildEnvelope: ({ currentDraft, submittedDraft, attachments }) => {
      let submitTarget = input.target;
      let roomRecipientQueues: readonly RoomRecipientQueue[] | undefined;

      if (input.target.kind === "room") {
        const roomTarget = input.target;
        const text = submittedDraft?.text ?? "";
        const explicitRecipientBotIds = submittedDraft?.roomRecipientBotIds ?? [];
        const recipientInput = {
          activeMemberBotIds: roomTarget.activeMemberBotIds,
          coordinatorBotId: roomTarget.coordinatorBotId,
          explicitRecipientBotIds,
          ...(currentDraft?.roomRecipientSelectionInvalid ||
          submittedDraft?.roomRecipientSelectionInvalid ||
          roomTarget.roomRecipientSelectionInvalid
            ? { roomRecipientSelectionInvalid: true as const }
            : {}),
        };
        const { recipientBotIds } = resolveEffectiveRoomRecipients(recipientInput, text);
        submitTarget = {
          ...roomTarget,
          ...recipientInput,
          recipientBotIds,
        };
        roomRecipientQueues = recipientBotIds.map((botId) => {
          const bindingId =
            roomTarget.recipientBindings?.find((entry) => entry.botId === botId)?.bindingId ?? null;
          return {
            botId,
            bindingId,
            queueState: {
              scope: { kind: "room_member", roomId: roomTarget.roomId, botId },
              loadState: { status: "ready" },
              activeRun: null,
              queuedItems: [],
              pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
              resourceWait: null,
            },
          };
        });
      }

      const effectiveQueueState =
        submitTarget.kind === "room"
          ? createDefaultQueueState(submitTarget, null, { status: "ready" })
          : queueState;

      return buildComposerSendEnvelope({
        target: submitTarget,
        requestId,
        text: submittedDraft?.text ?? "",
        attachments,
        selection: submittedDraft?.selection ?? null,
        queueState: effectiveQueueState,
        ...(roomRecipientQueues !== undefined ? { roomRecipientQueues } : {}),
        knownBotIds,
        botLabelsById,
      });
    },
  });
}

export interface SessionModelSelection {
  readonly providerId: string;
  readonly modelId: string;
}

/**
 * Pure helper resolving effective session model/effort without mutating Bot defaultModel.
 * In-chat overrides are keyed per conversationId so each chat keeps its own session choice.
 */
export function resolveMobileSessionModelSelection(input: {
  readonly conversationId: string | null;
  readonly botDefaultModelId: string | null;
  readonly botDefaultEffort: MobileEffortLevel;
  readonly sessionModelByConversation: Readonly<Record<string, SessionModelSelection>>;
  readonly sessionEffortByConversation: Readonly<Record<string, MobileEffortLevel>>;
}): {
  readonly activeModelId: string | null;
  readonly activeEffort: MobileEffortLevel;
} {
  const sessionModel =
    input.conversationId !== null ? input.sessionModelByConversation[input.conversationId] : null;
  const sessionEffort =
    input.conversationId !== null ? input.sessionEffortByConversation[input.conversationId] : null;
  return {
    activeModelId: sessionModel?.modelId ?? input.botDefaultModelId,
    activeEffort: sessionEffort ?? input.botDefaultEffort,
  };
}

export function useMobileComposer(input: {
  readonly environmentId: EnvironmentId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly target: ResolvedMobileConversationTarget;
  readonly domainState: DomainProjectionState;
  readonly store?: InteractionTargetStore | undefined;
}) {
  const gt = useGT();
  const store = input.store ?? defaultInteractionTargetStore;
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });

  // Per-conversation session model & effort overrides (DESIGN.md §4: composer owns current session
  // choice; modifying Bot's defaultModel lives explicitly in Settings).
  const [sessionModelByConversation, setSessionModelByConversation] = useState<
    Readonly<Record<string, SessionModelSelection>>
  >({});
  const [sessionEffortByConversation, setSessionEffortByConversation] = useState<
    Readonly<Record<string, MobileEffortLevel>>
  >({});

  const conversationId = input.target.conversationId;
  const draft = useNullableConversationDraft(conversationId, store);
  const draftText = draft?.text ?? "";
  const sendScope =
    conversationId === null ? null : getComposerSendScope(input.environmentId, conversationId);
  const sendState = useMobileSendState(sendScope, store);

  const composerTarget = buildMobileComposerTargetBinding({
    target: input.target,
    domainState: input.domainState,
    draft,
  });

  const dispatchEnvelope: ComposerDispatchHandler = (envelope) => {
    if (!input.environmentId) {
      return Promise.resolve({
        kind: "error" as const,
        accepted: false as const,
        reason: "environment_unavailable",
      });
    }
    return dispatchExodus(input.environmentId, envelope);
  };

  const setComposerDraft = (nextText: string) => {
    if (conversationId === null) return;
    store.setDraftText(conversationId, nextText);
  };

  const selectConversationTarget = (nextConversationId: ConversationId | null) => {
    if (nextConversationId === null) return;
    store.setExplicitTarget({ conversationId: nextConversationId }, "user-select");
  };

  const sendMessage = () => {
    if (composerTarget === null) return;
    void submitMobileComposerMessage({
      store,
      environmentId: input.environmentId,
      target: composerTarget,
      domainState: input.domainState,
      dispatchEnvelope,
    });
  };

  const retryUnknownSend = () => {
    if (sendScope === null) return;
    void retryComposerSend(store, sendScope, dispatchEnvelope);
  };

  const dismissSendRecovery = () => {
    if (sendScope === null) return;
    store.setComposerSendState(sendScope, { phase: "idle" });
  };

  const activeBotRecord = input.target.botId
    ? selectBotById(input.domainState, input.target.botId)
    : null;
  const providers =
    input.primaryEnvironmentId === null && input.environmentId !== null
      ? (providersByEnvironment.get(input.environmentId) ?? [])
      : (serverConfig?.providers ?? []);

  const botDefaultModelId = activeBotRecord?.defaultModel?.model ?? null;
  const botDefaultEffort = resolveMobileEffortFromSelection(activeBotRecord?.defaultModel?.effort);
  const { activeModelId, activeEffort } = resolveMobileSessionModelSelection({
    conversationId,
    botDefaultModelId,
    botDefaultEffort,
    sessionModelByConversation,
    sessionEffortByConversation,
  });

  const buildModelOptions = (selectedModelId: string | null): readonly MobileModelOption[] => {
    const result: MobileModelOption[] = [];
    for (const provider of providers) {
      const driverName = provider.displayName ?? provider.driver;
      for (const model of provider.models) {
        result.push({
          id: model.slug,
          providerId: provider.instanceId,
          providerMark: resolveProviderMark(provider.driver),
          name: model.name || model.slug,
          tag: driverName,
          description: model.slug,
          isCurrent: selectedModelId ? model.slug === selectedModelId : result.length === 0,
        });
      }
    }
    return result;
  };

  const models = buildModelOptions(activeModelId);
  const botDefaultModels = buildModelOptions(botDefaultModelId);

  // In-chat model/effort selection updates current session/composer choice ONLY (never mutates bot.defaultModel).
  const selectModel = (modelId: string, providerId: string) => {
    if (conversationId === null) return;
    setSessionModelByConversation((prev) => ({
      ...prev,
      [conversationId]: { providerId, modelId },
    }));
  };

  const selectEffort = (nextEffort: MobileEffortLevel) => {
    if (conversationId === null) return;
    setSessionEffortByConversation((prev) => ({
      ...prev,
      [conversationId]: nextEffort,
    }));
  };

  // Explicit Bot default model/effort mutation (invoked only from Settings -> Model).
  const dispatchBotDefaultModelUpdate = (
    providerId: ProviderInstanceId,
    modelId: string,
    effort: MobileEffortLevel,
  ) => {
    if (!input.environmentId || !input.target.botId || !conversationId) return;
    const envelope = buildMobileModelUpdateEnvelope({
      botId: input.target.botId,
      botVersion: activeBotRecord?.version ?? null,
      conversationId,
      targetLabel: activeBotRecord?.name ?? "Exodus",
      projectName: input.target.projectName,
      projectId: input.target.projectId,
      providerId,
      modelId,
      effort,
      requestId: randomUUID(),
    });
    if (envelope) {
      void dispatchExodus(input.environmentId, envelope);
    }
  };

  const updateBotDefaultModel = (modelId: string, providerId: string) => {
    const resolvedProviderId =
      (providerId as ProviderInstanceId | undefined) ?? activeBotRecord?.defaultModel?.instanceId;
    if (resolvedProviderId) {
      dispatchBotDefaultModelUpdate(resolvedProviderId, modelId, botDefaultEffort);
    }
  };

  const updateBotDefaultEffort = (nextEffort: MobileEffortLevel) => {
    const currentDefault = botDefaultModels.find((model) => model.isCurrent) ?? botDefaultModels[0];
    const providerId =
      (currentDefault?.providerId as ProviderInstanceId | undefined) ??
      activeBotRecord?.defaultModel?.instanceId;
    const modelId = currentDefault?.id ?? activeBotRecord?.defaultModel?.model;
    if (providerId && modelId) {
      dispatchBotDefaultModelUpdate(providerId, modelId, nextEffort);
    }
  };

  const sendLocked = sendState.phase === "sending" || sendState.phase === "unknown";
  const canSend =
    composerTarget !== null &&
    !sendLocked &&
    store.canSend(input.environmentId) &&
    draftText.trim().length > 0;

  const composer: MobileComposerState = {
    conversationId,
    draftText,
    sendPhase: sendState.phase,
    sendErrorReason:
      sendState.phase === "error"
        ? (sendState.message ?? sendState.reason)
        : sendState.phase === "unknown"
          ? (sendState.retryBlockedReason ?? null)
          : null,
    canSend,
    canRetryUnknown: sendState.phase === "unknown" && store.canSend(input.environmentId),
    roomCoordinatorHint:
      input.target.kind === "room" && input.target.roomCoordinatorName
        ? gt("默认由 {name} 接话，输入 @ 可点名成员", {
            name: input.target.roomCoordinatorName,
          })
        : null,
  };

  return {
    composer,
    models,
    botDefaultModels,
    reasoningEffort: activeEffort,
    botDefaultReasoningEffort: botDefaultEffort,
    defaultModelLabel:
      botDefaultModels.find((model) => model.isCurrent)?.name ??
      models.find((model) => model.isCurrent)?.name ??
      gt("未配置模型"),
    setComposerDraft,
    selectConversationTarget,
    sendMessage,
    retryUnknownSend,
    dismissSendRecovery,
    selectModel,
    selectEffort,
    updateBotDefaultModel,
    updateBotDefaultEffort,
  };
}
