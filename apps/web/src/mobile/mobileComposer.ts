import { useAtomValue } from "@effect/atom-react";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  selectMainBindingForBot,
  selectMainPointerForBot,
} from "@exodus/client-runtime/conversation";
import {
  getComposerSendScope,
  retryComposerSend,
  resolveComposerAttachments,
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
import { useGT, useLocale } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import {
  resolveComposerSubmitEligibility,
  buildComposerModelUpdateEnvelope,
  executeComposerSend,
  roomDraftRecipients,
  roomProjectRecipients,
  roomRecordConflict,
  toggleRoomDraftRecipient,
  resolveEffectiveRoomRecipients,
} from "~/domains/interaction/composer/composerSendState";
import type {
  ComposerTargetBinding,
  MainComposerTargetBinding,
  RoomComposerTargetBinding,
} from "~/domains/interaction/composer/composerTypes";
import {
  retryDraftAttachment,
  stagePreviewSelection,
} from "~/domains/interaction/target/useInteractionTarget";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand } from "~/environments/exodus";
import { primaryServerConfigAtom } from "~/environments/server";
import { randomUUID } from "~/host/identity/clientIds";
import type { ProviderMarkId } from "~/ui/brand/ProviderMark";
import { useMobileComposerControl } from "./components/mobileComposerControl";
import { useMobileQueues } from "./mobileConversation";
import type { ResolvedMobileConversationTarget } from "./conversation/target";
import type { MobileEffortLevel } from "./mobileProjections";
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
    const explicitRecipientBotIds = roomDraftRecipients(draft);
    const recipientInput = {
      activeMemberBotIds: target.roomMemberBotIds,
      coordinatorBotId: target.roomCoordinatorBotId,
      explicitRecipientBotIds,
      ...(draft?.roomRecipientSelectionInvalid === true
        ? { roomRecipientSelectionInvalid: true as const }
        : {}),
    };
    const { recipientBotIds } = resolveEffectiveRoomRecipients(recipientInput, draft?.text ?? "");
    const recipientBindings = recipientInput.activeMemberBotIds.flatMap((botId) => {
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
      projectMemberBotIds: roomProjectRecipients(
        domainState,
        target.roomMemberBotIds,
        target.projectId,
      ),
      recipientBotIds,
      recipientBindings,
    };
    return roomBinding;
  }

  if (target.botId === null) return null;
  const binding = selectMainBindingForBot(domainState, target.botId);
  if (!binding && selectMainPointerForBot(domainState, target.botId)) return null;
  const mainBinding: MainComposerTargetBinding = {
    kind: "main",
    conversationId: target.conversationId,
    botId: target.botId,
    targetLabel: target.activeConversation?.title ?? target.botId,
    projectId: target.projectId,
    projectName: target.projectName,
    expectedVersion: target.bindingVersion,
    currentMatterId: binding?.matterId ?? null,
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
  readonly queues: Pick<ReturnType<typeof useMobileQueues>, "queueState" | "roomRecipientQueues">;
  readonly submittedDraft?: ConversationDraft | undefined;
  readonly requestId?: RequestId | undefined;
}): Promise<ComposerSubmissionResult> {
  const requestId = input.requestId ?? RequestId.make(randomUUID());
  const { queueState, roomRecipientQueues } = input.queues;

  const botLabelsById = new Map<BotId, string>();
  for (const bot of Object.values(input.domainState.bots)) {
    botLabelsById.set(bot.botId, bot.name);
  }
  const knownBotIds = [...botLabelsById.keys()];

  return executeComposerSend({
    store: input.store,
    environmentId: input.environmentId,
    target: input.target,
    submittedDraft: input.submittedDraft,
    requestId,
    dispatchEnvelope: input.dispatchEnvelope,
    queueState,
    roomRecipientQueues,
    knownBotIds,
    botLabelsById,
  });
}

export function useMobileComposer(
  input: {
    readonly environmentId: EnvironmentId | null;
    readonly primaryEnvironmentId: EnvironmentId | null;
    readonly online: boolean;
    readonly target: ResolvedMobileConversationTarget;
    readonly domainState: DomainProjectionState;
  },
  store: InteractionTargetStore = defaultInteractionTargetStore,
) {
  const gt = useGT();
  const english = useLocale().startsWith("en");
  const session = useSyncExternalStore(
    store.subscribeSession ?? store.subscribe,
    store.getSession,
    store.getSession,
  );
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });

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
  const queues = useMobileQueues(
    input.environmentId,
    composerTarget,
    input.domainState,
    input.online,
  );
  const uploads = useSyncExternalStore(
    store.subscribe,
    store.getDraftAttachmentUploads,
    store.getDraftAttachmentUploads,
  );
  const room = composerTarget?.kind === "room" ? composerTarget : null;
  const routing = room ? resolveEffectiveRoomRecipients(room, draftText) : null;
  const ownerScope =
    sendScope && typeof session === "object"
      ? JSON.stringify([session.localSubjectId, sendScope])
      : null;
  const recordOnly = room !== null && draft?.recordOnly === true;
  const writable =
    input.online &&
    typeof session === "object" &&
    session?.environmentId === input.environmentId &&
    store.canSend(input.environmentId);
  const sendLocked = sendState.phase === "sending" || sendState.phase === "unknown";
  const activeBotRecord =
    input.target.kind === "main" && input.target.botId
      ? selectBotById(input.domainState, input.target.botId)
      : null;
  const controlOwner = {
    store,
    environmentId: input.environmentId,
    conversationId,
    roomId: input.target.roomId,
    dispatch: writable ? dispatchExodus : undefined,
  };
  const modelControl = useMobileComposerControl(
    controlOwner,
    activeBotRecord?.botId ?? null,
    "model",
    activeBotRecord?.version,
  );
  const eligibility = resolveComposerSubmitEligibility({
    target: composerTarget,
    draft,
    sendPhase: sendState.phase,
    queueState: queues.queueState,
    roomRecipientQueues: queues.roomRecipientQueues,
    attachmentsReady:
      resolveComposerAttachments(draft?.attachments ?? [], uploads, input.environmentId) !== null,
  });
  const conflict =
    routing !== null &&
    roomRecordConflict(
      routing,
      Boolean(draft?.attachments.length),
      draft?.selection != null,
      false,
    );
  const canSend =
    writable && !modelControl.pending && (recordOnly || !queues.paused) && eligibility.canSubmit;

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
    store.setDraftText(
      conversationId,
      nextText,
      undefined,
      composerTarget?.kind === "main" ? composerTarget.expectedVersion : undefined,
    );
  };

  const selectConversationTarget = (nextConversationId: ConversationId | null) => {
    if (nextConversationId === null) return;
    store.setExplicitTarget({ conversationId: nextConversationId }, "user-select");
  };

  const sendMessage = () => {
    if (
      composerTarget === null ||
      !canSend ||
      store.getSession() !== session ||
      store.getDraft(composerTarget.conversationId) !== draft
    )
      return;
    void submitMobileComposerMessage({
      store,
      environmentId: input.environmentId,
      target: composerTarget,
      domainState: input.domainState,
      dispatchEnvelope,
      queues,
      submittedDraft: draft,
    });
  };

  const retryUnknownSend = () => {
    if (
      !sendScope ||
      !writable ||
      session !== store.getSession() ||
      store.getComposerSendState(sendScope) !== sendState
    )
      return;
    void retryComposerSend(store, sendScope, dispatchEnvelope);
  };

  const [collapsed, setCollapsed] = useState<ComposerSendState>();
  const editAsNew = () => {
    if (
      !sendScope ||
      session !== store.getSession() ||
      store.getComposerSendState(sendScope) !== sendState
    )
      return;
    store.setComposerSendState(sendScope, { phase: "idle" });
  };
  const dismissSendRecovery = () => {
    if (sendState.phase === "unknown") setCollapsed(sendState);
    else if (sendState.phase === "error") editAsNew();
  };

  const providers =
    input.environmentId !== null && input.environmentId !== input.primaryEnvironmentId
      ? (providersByEnvironment.get(input.environmentId) ?? [])
      : (serverConfig?.providers ?? []);

  const botDefaultModelId = activeBotRecord?.defaultModel?.model ?? null;
  const botDefaultEffort = activeBotRecord?.defaultModel?.effort ?? null;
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
          isCurrent:
            model.slug === selectedModelId &&
            provider.instanceId === activeBotRecord?.defaultModel?.instanceId,
        });
      }
    }
    return result;
  };

  const models = buildModelOptions(botDefaultModelId);
  const dispatchBotDefaultModelUpdate = (
    providerId: ProviderInstanceId,
    modelId: string,
    effort: string | null,
  ) => {
    if (composerTarget?.kind !== "main" || !activeBotRecord || sendLocked) return;
    const envelope = buildComposerModelUpdateEnvelope(
      composerTarget,
      { instanceId: providerId, model: modelId, effort },
      RequestId.make(randomUUID()),
    );
    void modelControl.run?.(envelope);
  };

  const updateBotDefaultModel = (modelId: string, providerId: string) => {
    const provider = providers.find((candidate) => candidate.instanceId === providerId);
    if (provider?.models.some((model) => model.slug === modelId)) {
      dispatchBotDefaultModelUpdate(
        provider.instanceId,
        modelId,
        activeBotRecord?.defaultModel?.effort ?? null,
      );
    }
  };

  const updateBotDefaultEffort = (nextEffort: MobileEffortLevel) => {
    const model = activeBotRecord?.defaultModel;
    if (model) dispatchBotDefaultModelUpdate(model.instanceId, model.model, nextEffort);
  };

  const attachmentEnvironment = writable && !sendLocked && !recordOnly ? input.environmentId : null;
  const controls = {
    main:
      composerTarget?.kind === "main" && input.environmentId
        ? {
            target: composerTarget,
            environmentId: input.environmentId,
            domainState: input.domainState,
            store,
            online: writable,
            paused: queues.paused,
          }
        : null,
    scope: ownerScope,
    controlOwner,
    queueTargets: room ? room.activeMemberBotIds : activeBotRecord ? [activeBotRecord.botId] : [],
    botNames: new Map(Object.values(input.domainState.bots).map((bot) => [bot.botId, bot.name])),
    queues: queues.controls,
    queueUnavailable: !recordOnly && queues.unavailable,
    collapsed: sendState.phase === "unknown" && collapsed === sendState,
    expand: () => setCollapsed(undefined),
    editAsNew,
    model: activeBotRecord
      ? {
          enabled: Boolean(modelControl.run) && !sendLocked,
          selection: activeBotRecord.defaultModel,
          state: modelControl.state,
          retry: modelControl.retry,
        }
      : null,
    room:
      room && routing && ownerScope
        ? {
            target: room,
            recipients: routing.recipientBotIds,
            recordOnly,
            conflict,
            materials: [
              ...routing.extracted.filePaths,
              ...(draft?.attachments.map((file) => file.name) ?? []),
              draft?.selection?.label,
            ].filter(Boolean),
            clearDelivery: () => {
              if (draft && !sendLocked)
                store.keepRoomDraftTextOnly(draft, routing.extracted.plainText);
            },
            invalid: room.roomRecipientSelectionInvalid === true,
            members: [...room.activeMemberBotIds, ...routing.unavailableBotIds].map((id) => ({
              id,
              name: input.domainState.bots[id]?.name ?? id,
              selected: routing.explicitBotIds.includes(id),
              unavailable: routing.unavailableBotIds.includes(id),
            })),
            clearInvalid: () =>
              store.setDraftRoomRecipientBotIds(
                room.conversationId,
                draft?.roomRecipientBotIds ?? [],
              ),
            toggleMember: (id: string) => {
              if (!recordOnly && !sendLocked)
                toggleRoomDraftRecipient(store, room.conversationId, room, id);
            },
            toggleRecordOnly: () => {
              if (
                !sendLocked &&
                (recordOnly || !conflict) &&
                store.getDraft(room.conversationId) === draft
              ) {
                store.setDraftRoomRecordOnly(room.conversationId, !recordOnly);
              }
            },
          }
        : null,
    attachments: (draft?.attachments ?? []).map(({ id, name, mimeType }) => {
      const upload = uploads.get(id);
      const status = !upload
        ? "missing"
        : upload.status === "uploaded" && upload.environmentId === input.environmentId
          ? "ready"
          : upload.status === "pending" || upload.status === "uploading"
            ? "uploading"
            : "failed";
      return {
        id,
        name,
        image: /^image\//i.test(mimeType) ? upload?.file : undefined,
        status,
        retry:
          status === "failed" && conversationId && attachmentEnvironment
            ? () => {
                if (
                  store.getSession() !== session ||
                  store.getDraftAttachmentUploads().get(id) !== upload
                )
                  return;
                void retryDraftAttachment(store, conversationId, attachmentEnvironment, id);
              }
            : undefined,
        remove: () => {
          if (conversationId !== null) store.removeDraftAttachment(conversationId, id);
        },
      };
    }),
    attach:
      attachmentEnvironment && conversationId
        ? (files: readonly File[]) => {
            if (store.getSession() !== session) return;
            store.setExplicitTarget({ conversationId }, "composer-focus");
            const target = store.getActiveTarget();
            if (!target || target.conversationId !== conversationId) return;
            // The public staging entry binds uploads to the captured draft owner and target.
            // Files chosen directly have no preview attribution.
            for (const file of files)
              void stagePreviewSelection(
                target,
                attachmentEnvironment,
                file,
                "",
                store,
                composerTarget?.kind === "main" ? composerTarget.expectedVersion : undefined,
              );
          }
        : undefined,
  };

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
    canRetryUnknown: sendState.phase === "unknown" && writable,
    roomCoordinatorHint:
      room &&
      !recordOnly &&
      routing?.blockedReason === null &&
      !routing.explicitBotIds.length &&
      input.target.roomCoordinatorName
        ? english
          ? gt("{name} replies by default", { name: input.target.roomCoordinatorName })
          : gt("默认由 {name} 接话", {
              name: input.target.roomCoordinatorName,
            })
        : null,
  };

  return {
    controls,
    composer,
    models,
    reasoningEffort: botDefaultEffort,
    defaultModelLabel:
      models.find((model) => model.isCurrent)?.name ?? botDefaultModelId ?? gt("未配置模型"),
    setComposerDraft,
    selectConversationTarget,
    sendMessage,
    retryUnknownSend,
    dismissSendRecovery,
    selectModel: updateBotDefaultModel,
    selectEffort: updateBotDefaultEffort,
  };
}
