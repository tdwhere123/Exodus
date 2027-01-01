import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import {
  selectRoomQueuePointer,
  selectThreadQueueRuns,
} from "@exodus/client-runtime/protocol/projection";
import { PROJECT_FILES_ROOT_PATH } from "~/space/viewRegistry";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { vcsEnvironment } from "~/environments/workspace/sourceControl";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  selectConversationWorkLocation,
  selectForkById,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { SegmentSwitchSuccess } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ConversationDraft } from "../target/interactionTargetTypes";
import { getComposerSendScope } from "../send/composerSubmission";
import { canFollowProjectSwitch } from "./composerEnvelope";

import {
  ConversationWorkLocation,
  classifySegmentDispatchResult,
} from "~/domains/conversation/header/ConversationHeader";
import { RoomComposerActivity } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import {
  useClientSettings,
  useEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/environments/settings/clientSettings";
import { useProjects } from "~/environments/entities";
import { useEnvironmentScope, dispatchOrchestrationCommand } from "~/environments/access";
import {
  useEnvironment,
  useEnvironmentProviders,
  usePrimaryEnvironmentId,
} from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResourceWaitSummary,
} from "~/environments/exodus";
import { useComposerPathSearch } from "~/environments/workspace/filesystem";
import { useEnvironmentThread, useQuietEnvironmentThreads } from "~/environments/threads";
import { useAtomCommand } from "~/rpc/atomHooks";
import { defaultSpaceStore } from "~/space/spaceStore";
import { WarningCircle } from "~/ui/icons";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { toastManager } from "~/ui/layout/toast";
import type { ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import { uploadComposerAttachment } from "../controls/attachments/uploadComposerAttachment";
import { isComposerThinking, isOrchestrationQueueCommand } from "../queue/queueController";
import type { QueueDispatchAction, QueueReceiptOutcome } from "../queue/queueTypes";
import { defaultInteractionTargetStore, draftOwnerKey } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import { useBrowserVoiceControl } from "../voice/useBrowserVoiceControl";
import {
  readExplicitVoiceRunStop,
  makeVoiceRunScope,
  readLiveVoiceRunPause,
} from "../voice/session/voiceRunStop";
import { ExodusComposer } from "./ExodusComposerView";
import { MainMatterMenu } from "../target/MainMatterMenu";
import { useComposerLookupTrigger } from "./useComposerLookupTrigger";
import { changeComposerPlacement } from "./placement/composerFocus";
import { composerSurfaceVisibility, useComposerMode } from "./placement/composerPlacement";
import {
  deriveComposerContextUsage,
  deriveComposerContextCompaction,
  deriveComposerModelSummary,
  deriveComposerSkills,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread,
  deriveMentionBotsFromProjection,
  hasLiveComposerResourceDemand,
  resolveComposerSkillTargets,
  resolveComposerThreadId,
  showFileTaskReview,
} from "./composerProjection";
import { parseRoomDraftRoutingKey, serializeRoomDraftRoutingKey } from "./composerRoomRecipients";
import { deriveComposerSlashCommandsFromProviders } from "./composerTriggers";
import type { ComposerDispatchResult, ConnectedExodusComposerProps } from "./composerTypes";
import { useProviderSkillCatalogs } from "~/environments/server";

const COMPOSER_DOMAIN_FIELDS = [
  "bots",
  "botReadiness",
  "conversations",
  "bindings",
  "currentBindings",
  "executionRuns",
  "grants",
  "projectGrantRequests",
  "rooms",
  "roomMembers",
  "forks",
  "managedSkills",
  "skillConfigs",
] as const;

function ComposerFloatingNotice() {
  return (
    <>
      <div data-slot="composer-dock-restore" data-composer-placement="dock">
        <span>
          <T>Composer is floating</T>
        </span>
      </div>
    </>
  );
}

export function ConnectedExodusComposer({
  placement = "dock",
  conversationId,
  store = defaultInteractionTargetStore,
  ...props
}: ConnectedExodusComposerProps) {
  const mode = useComposerMode();
  const session = useSyncExternalStore(store.subscribe, store.getSession, store.getSession);
  const primary = usePrimaryEnvironmentId();
  const environmentId = props.environmentId === undefined ? primary : props.environmentId;
  const gt = useGT();
  const activeTarget = useActiveInteractionTarget(store);
  const followsExplicitTarget =
    conversationId === undefined ||
    (conversationId !== null && conversationId === activeTarget?.conversationId);
  const visibility =
    placement === "float" && props.ephemeralFloat
      ? "editor"
      : composerSurfaceVisibility({ placement, mode, followsExplicitTarget });
  if (visibility === "hidden") return null;
  if (visibility === "restore") return <ComposerFloatingNotice />;
  if (typeof session === "string" || (session && session.environmentId !== environmentId)) {
    return (
      <div role="status">
        {session === "unauthenticated"
          ? gt("Authentication required")
          : session === "disconnected"
            ? gt("Not connected")
            : gt("Verifying credentials…")}
      </div>
    );
  }
  return (
    <ConnectedExodusComposerLive
      key={session ? draftOwnerKey(session) : undefined}
      {...props}
      placement={placement}
      conversationId={conversationId}
      store={store}
    />
  );
}

function ConnectedExodusComposerLive({
  environmentId: environmentIdProp,
  conversationId,
  placement = "dock",
  store = defaultInteractionTargetStore,
  targetOverride,
  roomRecipientBotIds,
  showTargetStrip,
  topSlot,
  extraBanners = [],
  leftToolbarSlot,
  mentionPaths,
  slashCommands,
  skills,
  pullRequests,
  voiceControl: voiceControlOverride,
  onAttachFiles,
  onSelectMentionFile,
  onSendAccepted,
  onManageModels,
  className,
}: ConnectedExodusComposerProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const allProjects = useProjects();
  const environment = useEnvironment(resolvedEnvironmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const activeTarget = useActiveInteractionTarget(store);
  const resolvedActiveTarget =
    conversationId !== undefined
      ? conversationId === null
        ? null
        : { conversationId }
      : activeTarget;
  const draftConversationId =
    targetOverride !== undefined
      ? (targetOverride?.conversationId ?? null)
      : (resolvedActiveTarget?.conversationId ?? null);
  const domainProjection = useExodusDomainProjection(
    resolvedEnvironmentId,
    COMPOSER_DOMAIN_FIELDS,
    { conversationId: draftConversationId },
  );
  const domainState = domainProjection.state;
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
  });
  const { effortDisplay, sendShortcut, followUpBehavior, workLocationDisplay } = useClientSettings(
    (settings) => ({
      effortDisplay: settings.effortDisplay,
      workLocationDisplay: settings.workLocationDisplay,
      sendShortcut: settings.sendShortcut,
      followUpBehavior: settings.followUpBehavior,
    }),
  );
  const modelPreferences = useEnvironmentModelPreferences(resolvedEnvironmentId);
  const toggleModelFavorite = useToggleEnvironmentModelFavorite(resolvedEnvironmentId);

  const envProjects = allProjects.filter(
    (project) => project.environmentId === resolvedEnvironmentId,
  );
  const isRoomConversation =
    targetOverride !== undefined
      ? targetOverride?.kind === "room"
      : draftConversationId !== null &&
        domainState.conversations[draftConversationId]?.kind === "room";
  const { pathTriggerQuery, skillTriggerOpen, onCursorOffsetChange } = useComposerLookupTrigger(
    store,
    draftConversationId,
  );
  const readRoomDraftRoutingKey = () =>
    serializeRoomDraftRoutingKey(store, draftConversationId, isRoomConversation);
  const roomDraftRoutingKey = useSyncExternalStore(
    (listener) =>
      draftConversationId !== null && store.subscribeDraft
        ? store.subscribeDraft(draftConversationId, listener)
        : store.subscribe(listener),
    readRoomDraftRoutingKey,
    readRoomDraftRoutingKey,
  );
  const roomDraftRouting = parseRoomDraftRoutingKey(roomDraftRoutingKey);
  const resolvedRoomRecipientBotIds =
    roomRecipientBotIds ??
    (isRoomConversation ? (roomDraftRouting.roomRecipientBotIds ?? []) : undefined);
  const target =
    targetOverride !== undefined
      ? targetOverride
      : deriveComposerTargetBinding({
          domainState,
          activeTarget: resolvedActiveTarget,
          projects: envProjects,
          mentionedBotIds: roomDraftRouting.mentionedBotIds,
          roomRecipientSelectionInvalid: roomDraftRouting.roomRecipientSelectionInvalid,
          ...(resolvedRoomRecipientBotIds === undefined
            ? {}
            : { roomRecipientBotIds: resolvedRoomRecipientBotIds }),
        });

  const resolvedTopSlot =
    topSlot !== undefined ? (
      topSlot
    ) : target?.kind === "room" && resolvedEnvironmentId ? (
      <RoomComposerActivity environmentId={resolvedEnvironmentId} roomId={target.roomId} />
    ) : undefined;

  const targetConversationId = target?.conversationId ?? null;
  const boundProject =
    target?.projectId != null
      ? (envProjects.find((project) => project.id === target.projectId && !project.isScratch) ??
        null)
      : null;
  const pathSearch = useComposerPathSearch({
    environmentId:
      pathTriggerQuery !== null && boundProject?.workspaceRoot ? resolvedEnvironmentId : null,
    cwd: boundProject?.workspaceRoot ?? null,
    query: pathTriggerQuery,
  });

  const mergedMentionPaths =
    mentionPaths !== undefined && pathSearch.entries.length > 0
      ? [...mentionPaths, ...pathSearch.entries]
      : (mentionPaths ?? pathSearch.entries);

  const threadId = resolveComposerThreadId(domainState, target);
  const threadState = useEnvironmentThread(resolvedEnvironmentId, threadId, { quiet: true });
  const location =
    target && target.kind !== "room"
      ? selectConversationWorkLocation(
          domainState,
          target.conversationId,
          threadState.data._tag === "Some" ? threadState.data.value.thread : null,
        )
      : null;
  const online =
    domainProjection.status === "ready" &&
    domainState.resync === null &&
    domainState.pendingSnapshot === null &&
    !domainState.replaying &&
    environment?.connection.phase === "connected";
  const canReadFiles = useEnvironmentScope(resolvedEnvironmentId, AuthFilesystemReadScope);
  const cwd =
    location?.kind === "bound" && boundProject?.id === location.projectId && !boundProject.isScratch
      ? location.cwd
      : null;
  const git = useEnvironmentQuery(
    online && canReadFiles && cwd && resolvedEnvironmentId
      ? vcsEnvironment.status({
          environmentId: resolvedEnvironmentId,
          input: { cwd, includeRemote: false },
        })
      : null,
    resolveMessage,
  );
  const queueRuns =
    !online || threadId === null ? null : selectThreadQueueRuns(domainState, threadId);
  const mainBinding =
    target?.kind === "main" ? selectMainBindingForBot(domainState, target.botId) : null;
  const resourceWaitSummary = useExodusPhysicalResourceWaitSummary(
    hasLiveComposerResourceDemand(target, threadState, queueRuns) ? resolvedEnvironmentId : null,
  );
  const { queueState, openQuestionCount, threadLoadState, runningLocation } =
    deriveConversationQueueStateFromThread({
      target,
      threadId: online ? threadId : undefined,
      threadState: online ? threadState : undefined,
      bindingError:
        online && mainBinding?.status === "invalidated"
          ? gt("This conversation segment is no longer valid.")
          : undefined,
      queueRuns,
      resourceWait: resourceWaitSummary,
    });
  const multiRoom = target?.kind === "room" && target.recipientBotIds.length > 1 ? target : null;
  const recipients =
    multiRoom?.recipientBotIds.map((botId) => {
      const bindingId =
        selectRoomQueuePointer(domainState, multiRoom.roomId, botId)?.bindingId ?? null;
      const threadId =
        bindingId === null ? null : (domainState.bindings[bindingId]?.threadId ?? null);
      return { botId, bindingId, threadId };
    }) ?? [];
  const otherThreads = useQuietEnvironmentThreads(
    resolvedEnvironmentId,
    recipients.slice(1).flatMap(({ threadId }) => (threadId === null ? [] : [threadId])),
  );
  const roomRecipientQueues =
    multiRoom === null
      ? undefined
      : recipients.map((recipient, index) => {
          const { botId, bindingId, threadId } = recipient;
          const state =
            index === 0
              ? queueState
              : deriveConversationQueueStateFromThread({
                  target: { ...multiRoom, recipientBotIds: [botId] },
                  queueRuns:
                    !online || threadId === null
                      ? null
                      : selectThreadQueueRuns(domainState, threadId),
                  threadId: online ? threadId : undefined,
                  threadState:
                    !online || threadId === null ? undefined : otherThreads.get(threadId),
                  resourceWait: null,
                }).queueState;
          // An existing binding without its thread projection is not a new conversation.
          return {
            botId,
            bindingId,
            queueState:
              bindingId !== null && threadId === null
                ? { ...state, loadState: { status: "loading" as const } }
                : state,
          };
        });
  const serverProviders =
    resolvedEnvironmentId === null ? undefined : providersByEnvironment.get(resolvedEnvironmentId);
  const modelSummary = deriveComposerModelSummary(
    domainState,
    target,
    online ? serverProviders : undefined,
    gt("Choose model"),
    effortDisplay,
    modelPreferences.providerModelPreferences,
    location?.kind === "bound" ? location.cwd : null,
  );
  const mentionBots = deriveMentionBotsFromProjection(domainState, target);
  const skillCwd =
    target?.projectId == null
      ? null
      : ((threadState.data._tag === "Some" ? threadState.data.value.thread.worktreePath : null) ??
        boundProject?.workspaceRoot ??
        null);
  const skillRecipientIds =
    target?.kind === "room" && !roomDraftRouting.recordOnly ? target.recipientBotIds : [];
  useProviderSkillCatalogs(
    resolvedEnvironmentId,
    skills === undefined && skillTriggerOpen ? skillCwd : null,
    resolveComposerSkillTargets(domainState, target, skillRecipientIds).flatMap(
      ({ modelSelection }) => (modelSelection === null ? [] : [modelSelection.instanceId]),
    ),
  );
  const derivedSkills =
    skills ??
    deriveComposerSkills({
      state: domainState,
      target,
      providers: serverProviders ?? [],
      cwd: skillCwd,
      roomRecipientBotIds: skillRecipientIds,
    });
  const derivedSlashCommands =
    slashCommands ?? deriveComposerSlashCommandsFromProviders(serverProviders ?? []);

  const voiceBindingId =
    target?.kind === "main"
      ? mainBinding?.bindingId
      : target?.kind === "fork"
        ? selectForkById(domainState, target.forkConversationId)?.bindingId
        : target?.kind === "room" && target.recipientBotIds.length === 1
          ? target.recipientBindings?.find(({ botId }) => botId === target.recipientBotIds[0])
              ?.bindingId
          : undefined;
  const voiceScope = makeVoiceRunScope(
    resolvedEnvironmentId,
    targetConversationId,
    voiceBindingId === undefined ? undefined : domainState.bindings[voiceBindingId],
    threadId,
  );
  const voicePause = readLiveVoiceRunPause(voiceScope, threadState);
  const browserVoice = useBrowserVoiceControl({
    mainVersion: target?.kind === "main" ? target.expectedVersion : undefined,
    environmentId: resolvedEnvironmentId,
    conversationId: targetConversationId,
    voiceScope,
    voicePause,
    store,
  });
  const effectiveVoiceControl = voiceControlOverride ?? browserVoice.control;

  const handleDispatchEnvelope = (
    envelope: Parameters<typeof dispatchCommand>[1],
  ): Promise<ComposerDispatchResult> =>
    resolvedEnvironmentId === null
      ? Promise.resolve({ kind: "error", accepted: false, reason: "no_environment" })
      : dispatchCommand(resolvedEnvironmentId, envelope);

  const threadBanners: ComposerBannerStackItem[] = [
    ...(threadLoadState.status === "error" ||
    roomRecipientQueues?.some(({ queueState }) => queueState.loadState?.status === "error")
      ? [
          {
            id: "composer-thread-load-error",
            content: (
              <div data-slot="queue-status">
                <div data-slot="queue-status-line" role="status">
                  <WarningCircle aria-hidden />
                  <span>
                    {threadLoadState.status === "error" && threadLoadState.message ? (
                      threadLoadState.message
                    ) : (
                      <T>Conversation state unavailable. Queue actions are paused.</T>
                    )}
                  </span>
                </div>
              </div>
            ),
          },
        ]
      : []),
    ...extraBanners,
  ];

  const handleDispatchQueueAction = async (
    action: QueueDispatchAction,
  ): Promise<ComposerDispatchResult | QueueReceiptOutcome> => {
    if (resolvedEnvironmentId === null || !online) {
      return { kind: "error" };
    }
    if (isOrchestrationQueueCommand(action)) {
      const result = await dispatchOrchestration({
        environmentId: resolvedEnvironmentId,
        input: action,
      });
      return result._tag === "Success" ? { kind: "success" } : { kind: "error" };
    }
    const voiceStop =
      voicePause === null ? null : readExplicitVoiceRunStop(action, voiceScope, queueState);
    if (voiceStop !== null) {
      try {
        browserVoice.stopForRun(voiceStop, true);
      } catch {
        // An unavailable browser audio device must not prevent the real Run stop.
      }
    }
    return dispatchCommand(resolvedEnvironmentId, action);
  };

  const readOnlyReason = (() => {
    if (!store.canSend(resolvedEnvironmentId)) return gt("Read-only");
    if (target === null) return null;
    if (target.kind === "main") {
      const bot = selectBotById(domainState, target.botId);
      if (bot?.lifecycle === "archived") {
        return gt("This Bot is archived. Restore it in Bot settings to continue.");
      }
      if (bot?.lifecycle === "deleting" || bot?.lifecycle === "deleted") {
        return gt("This Bot is being deleted and is read-only.");
      }
      return null;
    }
    if (target.kind === "fork") {
      const fork = selectForkById(domainState, target.forkConversationId);
      if (fork?.status === "archived") {
        return gt("This Fork is archived and read-only.");
      }
      if (fork?.status === "failed") {
        return gt("This Fork failed and can no longer receive messages.");
      }
      const bot = selectBotById(domainState, target.botId);
      if (bot?.lifecycle === "archived") {
        return gt("This Bot is archived. Restore it in Bot settings to continue.");
      }
      if (bot?.lifecycle === "deleting" || bot?.lifecycle === "deleted") {
        return gt("This Bot is being deleted and is read-only.");
      }
      return null;
    }
    return null;
  })();
  // The work-location menu is remounted on binding changes. Preserve the
  // exact user action and compare the typed receipt against the live projection here.
  const [draftSwitch, setDraftSwitch] = useState<{
    readonly environmentId: EnvironmentId;
    readonly draft: ConversationDraft;
    readonly receipt: SegmentSwitchSuccess;
  } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reconcile the external draft store only when the dispatched switch receipt matches the authoritative live binding projection
  useEffect(() => {
    if (
      !draftSwitch ||
      !online ||
      readOnlyReason ||
      target?.kind !== "main" ||
      draftSwitch.environmentId !== resolvedEnvironmentId ||
      !store.canSend(resolvedEnvironmentId)
    )
      return;
    const { draft, receipt } = draftSwitch;
    const binding = receipt.binding;
    if (
      target.conversationId !== receipt.conversationId ||
      target.botId !== receipt.botId ||
      target.projectId !== binding.projectId ||
      (target.currentMatterId ?? null) !== (binding.matterId ?? null) ||
      mainBinding?.bindingId !== binding.bindingId ||
      target.expectedVersion !== binding.version ||
      store.getDraft(target.conversationId) !== draft
    )
      return;
    const send = store.getComposerSendState(
      getComposerSendScope(resolvedEnvironmentId, target.conversationId),
    );
    // A completed prior send may leave a known accepted receipt in the
    // local store. It does not freeze the following, independently edited draft.
    // Only in-flight/unknown submissions and an outstanding compaction block retargeting.
    if (
      send?.phase === "sending" ||
      send?.phase === "unknown" ||
      send?.phase === "error" ||
      (send?.phase === "accepted_running" && send.compaction)
    )
      return;
    store.setMainDraftTarget(target.conversationId, draft, { expectedVersion: binding.version });
  }, [draftSwitch, online, readOnlyReason, target, mainBinding, store, resolvedEnvironmentId]);
  const dispatchWorkLocation = async (envelope: Parameters<typeof dispatchCommand>[1]) => {
    if (resolvedEnvironmentId === null || readOnlyReason) return undefined;
    const candidate =
      target?.kind === "main" &&
      envelope.command === "segment.switchProject" &&
      envelope.payload.botId === target.botId &&
      envelope.payload.matterId === undefined &&
      envelope.payload.projectId !== target.projectId &&
      envelope.expectedVersion === target.expectedVersion
        ? store.getDraft(target.conversationId)
        : undefined;
    const draft =
      candidate &&
      target?.kind === "main" &&
      canFollowProjectSwitch(candidate, target.expectedVersion)
        ? candidate
        : undefined;
    const origin = mainBinding?.bindingId ?? null;
    const requestedProject =
      envelope.command === "segment.switchProject" ? envelope.payload.projectId : undefined;
    const result = await dispatchCommand(resolvedEnvironmentId, envelope);
    if (draft && target?.kind === "main" && store.canSend(resolvedEnvironmentId)) {
      const outcome = classifySegmentDispatchResult(result);
      if (
        outcome.kind === "switched" &&
        outcome.result.previousBindingId === origin &&
        outcome.result.botId === target.botId &&
        outcome.result.conversationId === target.conversationId &&
        outcome.result.binding.projectId === requestedProject &&
        (outcome.result.binding.matterId ?? null) === (target.currentMatterId ?? null)
      ) {
        setDraftSwitch({ environmentId: resolvedEnvironmentId, draft, receipt: outcome.result });
      }
    }
    return result;
  };

  const handleUpdateModel = async (
    _selection: Parameters<NonNullable<Parameters<typeof ExodusComposer>[0]["onUpdateModel"]>>[0],
    envelope: Parameters<NonNullable<Parameters<typeof ExodusComposer>[0]["onUpdateModel"]>>[1],
  ) => {
    if (envelope === null || resolvedEnvironmentId === null) return undefined;
    const reportModelError = (description: string) =>
      toastManager.add({ type: "error", title: gt("Could not update model"), description });
    try {
      const result = await dispatchCommand(resolvedEnvironmentId, envelope);
      if (result._tag === "Failure") {
        reportModelError(
          errorDisplayMessage(result.cause, resolveMessage) ??
            gt("Could not update model. Try again."),
        );
      } else if (result.value.outcome.kind === "error") {
        const err = result.value.outcome.error;
        reportModelError(
          "message" in err && typeof err.message === "string" && err.message.trim().length > 0
            ? err.message
            : gt("Could not update model. Try again."),
        );
      }
      return result;
    } catch (error) {
      reportModelError(
        errorDisplayMessage(error, resolveMessage) ?? gt("Could not update model. Try again."),
      );
      return undefined;
    }
  };

  return (
    <div
      data-composer-placement={placement === "float" ? "float" : "dock"}
      data-composer-conversation={draftConversationId ?? undefined}
    >
      <ExodusComposer
        target={target}
        canUseFileTaskReview={showFileTaskReview(
          online,
          canReadFiles,
          cwd,
          target,
          domainState.grants,
        )}
        environmentId={resolvedEnvironmentId}
        onOpenSelection={({ resource }) => {
          // Preview the quoted project, never whichever project happens to be active.
          if (
            resolvedEnvironmentId === null ||
            resolvedEnvironmentId !== primaryEnvironmentId ||
            (resource.kind !== "file" &&
              !(resource.kind === "diff" && resource.scope.kind === "commit")) ||
            !envProjects.some((project) => project.id === resource.projectId)
          )
            return false;
          return defaultSpaceStore.openResourceInTemporaryLayer(resource);
        }}
        attachmentUploadTarget={
          resolvedEnvironmentId === null
            ? undefined
            : {
                environmentId: resolvedEnvironmentId,
                upload: (attachment, file) =>
                  uploadComposerAttachment(resolvedEnvironmentId, attachment, file),
              }
        }
        store={store}
        queueState={queueState}
        sendShortcut={sendShortcut}
        followUpBehavior={followUpBehavior}
        contextCompaction={
          domainProjection.status === "ready" && resolvedEnvironmentId !== null
            ? deriveComposerContextCompaction(domainState, target, threadState, envProjects)
            : undefined
        }
        workLocation={
          target && target.kind !== "room" && resolvedEnvironmentId && location ? (
            <>
              {target.kind === "main" && (
                <MainMatterMenu
                  key={JSON.stringify([resolvedEnvironmentId, target.conversationId])}
                  environmentId={resolvedEnvironmentId}
                  target={target}
                  store={store}
                  online={online && !readOnlyReason}
                  paused={queueState.pausedQueue.isPaused}
                />
              )}
              <ConversationWorkLocation
                key={JSON.stringify([target.conversationId, target.expectedVersion])}
                environmentId={resolvedEnvironmentId}
                domainState={domainState}
                projects={envProjects}
                botId={target.kind === "main" ? target.botId : null}
                running={runningLocation}
                location={
                  location.kind === "bound" && git.isSuccess && git.data
                    ? { ...location, branch: git.data.isRepo ? git.data.refName : null }
                    : location
                }
                onOpenFolder={
                  canReadFiles &&
                  online &&
                  cwd &&
                  boundProject &&
                  boundProject.workspaceRoot === cwd &&
                  resolvedEnvironmentId === primaryEnvironmentId
                    ? () =>
                        defaultSpaceStore.openResourceInTemporaryLayer({
                          kind: "file",
                          projectId: boundProject.id,
                          path: PROJECT_FILES_ROOT_PATH,
                        })
                    : undefined
                }
                host={
                  resolvedEnvironmentId === primaryEnvironmentId
                    ? null
                    : (environment?.label ?? gt("Remote"))
                }
                online={online}
                readOnly={Boolean(readOnlyReason)}
                display={workLocationDisplay}
                onDispatchEnvelope={dispatchWorkLocation}
              />
            </>
          ) : null
        }
        contextUsage={
          target?.kind === "main" || target?.kind === "fork"
            ? deriveComposerContextUsage(threadId, threadState)
            : undefined
        }
        roomRecipientQueues={roomRecipientQueues}
        resourceWait={resourceWaitSummary}
        readOnlyReason={readOnlyReason}
        canRecord={online}
        {...(modelSummary === undefined ? {} : { modelSummary })}
        effortDisplay={effortDisplay}
        modelFavorites={modelPreferences.favorites}
        onToggleModelFavorite={
          resolvedEnvironmentId !== null
            ? (instanceId, model) => {
                void toggleModelFavorite(instanceId, model);
              }
            : undefined
        }
        {...(onManageModels === undefined ? {} : { onManageModels })}
        onCursorOffsetChange={onCursorOffsetChange}
        {...(showTargetStrip === undefined ? {} : { showTargetStrip })}
        topSlot={
          resolvedTopSlot !== undefined ? (
            resolvedTopSlot
          ) : target && target.kind !== "room" && isComposerThinking(threadState, queueState) ? (
            <ComposerSurface.Activity />
          ) : null
        }
        extraBanners={threadBanners}
        {...(leftToolbarSlot === undefined ? {} : { leftToolbarSlot })}
        mentionBots={mentionBots}
        mentionPaths={mergedMentionPaths}
        slashCommands={derivedSlashCommands}
        skills={derivedSkills}
        {...(pullRequests === undefined ? {} : { pullRequests })}
        voiceControl={effectiveVoiceControl}
        openQuestionCount={openQuestionCount}
        onDispatchEnvelope={handleDispatchEnvelope}
        onDispatchQueueAction={handleDispatchQueueAction}
        onUpdateModel={handleUpdateModel}
        onDetachToFloat={
          placement === "dock" &&
          (conversationId === undefined || conversationId === activeTarget?.conversationId)
            ? (bounds) => changeComposerPlacement("floating", defaultSpaceStore, store, bounds)
            : undefined
        }
        {...(onAttachFiles === undefined ? {} : { onAttachFiles })}
        {...(onSelectMentionFile === undefined ? {} : { onSelectMentionFile })}
        {...(onSendAccepted === undefined ? {} : { onSendAccepted })}
        createRequestId={() => newExodusRequestId()}
        {...(className === undefined ? {} : { className })}
      />
    </div>
  );
}
