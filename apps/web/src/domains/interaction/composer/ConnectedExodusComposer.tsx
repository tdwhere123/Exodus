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
import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { ConversationWorkLocation } from "~/domains/conversation/header/ConversationHeader";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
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
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { toastManager } from "~/ui/layout/toast";
import { ComposerBanner, type ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import { extractStructuredMentions } from "../controls/composerMentions";
import { uploadComposerAttachment } from "../controls/attachments/uploadComposerAttachment";
import { isOrchestrationQueueCommand } from "../queue/queueController";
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
import { useComposerLookupTrigger } from "./useComposerLookupTrigger";
import { composerSurfaceVisibility, useComposerMode } from "./placement/composerPlacement";
import {
  deriveComposerContextUsage,
  isMainThinking,
  deriveComposerContextCompaction,
  deriveComposerModelSummary,
  deriveComposerSkills,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread,
  deriveMentionBotsFromProjection,
  hasLiveComposerResourceDemand,
  resolveComposerSkillTargets,
  resolveComposerThreadId,
} from "./composerProjection";
import {
  projectRoomRecipientMembership,
  resolveEffectiveRoomRecipients,
  toggleRoomDraftRecipient,
} from "./composerRoomRecipients";
import { deriveComposerSlashCommandsFromProviders } from "./composerTriggers";
import type { ComposerDispatchResult, ConnectedExodusComposerProps } from "./composerTypes";
import { useProviderSkillCatalogs } from "~/environments/server";

interface ParsedRoomDraftRouting {
  readonly composing: boolean;
  readonly roomRecipientBotIds: readonly BotId[] | undefined;
  readonly roomRecipientSelectionInvalid: true | undefined;
  readonly mentionedBotIds: readonly BotId[];
}

const EMPTY_ROOM_DRAFT_ROUTING: ParsedRoomDraftRouting = {
  composing: false,
  roomRecipientBotIds: undefined,
  roomRecipientSelectionInvalid: undefined,
  mentionedBotIds: [],
};

function parseRoomDraftRoutingKey(key: string): ParsedRoomDraftRouting {
  if (key === "") return EMPTY_ROOM_DRAFT_ROUTING;
  const [explicitIds, invalid, mentionedIds, composing] = JSON.parse(key) as readonly [
    readonly BotId[] | null,
    boolean,
    readonly BotId[],
    boolean,
  ];
  return {
    composing,
    roomRecipientBotIds: explicitIds ?? undefined,
    roomRecipientSelectionInvalid: invalid ? true : undefined,
    mentionedBotIds: mentionedIds,
  };
}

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
  const visibility = composerSurfaceVisibility({ placement, mode, followsExplicitTarget });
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
  const domainProjection = useExodusDomainProjection(resolvedEnvironmentId, [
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
    "roomMessages",
    "recipientDeliveries",
  ]);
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
  const activeTarget = useActiveInteractionTarget(store);

  const resolvedActiveTarget =
    conversationId !== undefined
      ? conversationId === null
        ? null
        : { conversationId }
      : activeTarget;

  const envProjects = allProjects.filter(
    (project) => project.environmentId === resolvedEnvironmentId,
  );

  const draftConversationId =
    targetOverride !== undefined
      ? (targetOverride?.conversationId ?? null)
      : (resolvedActiveTarget?.conversationId ?? null);
  const isRoomConversation =
    targetOverride !== undefined
      ? targetOverride?.kind === "room"
      : draftConversationId !== null &&
        domainState.conversations[draftConversationId]?.kind === "room";
  const { pathTriggerQuery, skillTriggerOpen, onCursorOffsetChange } = useComposerLookupTrigger(
    store,
    draftConversationId,
  );
  const readRoomDraftRoutingKey = () => {
    if (!isRoomConversation || draftConversationId === null) return "";
    const current = store.getDraft(draftConversationId);
    if (!current) return "";
    const mentionedBotIds = extractStructuredMentions(current.text ?? "", "room").mentionedBotIds;
    return JSON.stringify([
      current.roomRecipientBotIds ?? null,
      current.roomRecipientSelectionInvalid === true,
      mentionedBotIds,
      !!current.text?.trim() || current.attachments.length > 0,
    ]);
  };
  const roomDraftRoutingKey = useSyncExternalStore(
    store.subscribe,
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

  const roomMembership =
    target?.kind === "room" ? projectRoomRecipientMembership(domainState, target.roomId) : null;
  const roomRecipientIds =
    roomRecipientBotIds ??
    roomDraftRouting.roomRecipientBotIds ??
    (target?.kind === "room" ? target.explicitRecipientBotIds : []);
  const roomRouting =
    roomMembership === null
      ? null
      : resolveEffectiveRoomRecipients(
          {
            ...roomMembership,
            explicitRecipientBotIds: roomRecipientIds,
            mentionedBotIds: roomDraftRouting.mentionedBotIds,
            roomRecipientSelectionInvalid: roomDraftRouting.roomRecipientSelectionInvalid,
          },
          "",
        );
  const resolvedTopSlot =
    topSlot !== undefined ? (
      topSlot
    ) : target?.kind === "room" && roomMembership !== null && roomRouting !== null ? (
      <>
        {resolvedEnvironmentId && (
          <RoomComposerActivity environmentId={resolvedEnvironmentId} roomId={target.roomId} />
        )}
        <ConnectedRoomRecipientBar
          composing={roomDraftRouting.composing}
          members={roomMembership.members}
          coordinator={roomMembership.coordinator}
          selectedBotIds={roomRouting.explicitBotIds}
          inlineMentionBotIds={roomDraftRouting.mentionedBotIds}
          unavailableRecipientLabels={roomRouting.unavailableBotIds.map(
            (id) => domainState.bots[id]?.name ?? id,
          )}
          {...(roomRouting.blockedReason === "blocked_invalid_recipient_selection"
            ? {
                onRemoveInvalidRecipients: () => {
                  const current = store.getDraft(target.conversationId);
                  if (current?.roomRecipientSelectionInvalid === true) {
                    store.setDraftRoomRecipientBotIds(
                      target.conversationId,
                      current.roomRecipientBotIds ?? [],
                    );
                  }
                },
              }
            : {})}
          onToggleMember={(id) =>
            toggleRoomDraftRecipient(store, target.conversationId, roomMembership, id)
          }
        />
      </>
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
  const { queueState, openQuestionCount, threadLoadState } = deriveConversationQueueStateFromThread(
    {
      target,
      threadId: online ? threadId : undefined,
      threadState: online ? threadState : undefined,
      bindingError:
        online && mainBinding?.status === "invalidated"
          ? gt("This conversation segment is no longer valid.")
          : undefined,
      queueRuns,
      resourceWait: resourceWaitSummary,
    },
  );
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
  const skillRecipientIds = roomRouting?.recipientBotIds ?? [];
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
    environmentId: resolvedEnvironmentId,
    conversationId: targetConversationId,
    voiceScope,
    voicePause,
    store,
  });
  const effectiveVoiceControl = voiceControlOverride ?? browserVoice.control;

  const threadBanners: ComposerBannerStackItem[] =
    threadLoadState.status === "error" ||
    roomRecipientQueues?.some(({ queueState }) => queueState.loadState?.status === "error")
      ? [
          {
            id: "composer-thread-load-error",
            content: (
              <ComposerBanner.Attachment>
                <ComposerBanner.Root variant="warning">
                  <ComposerBanner.Row>
                    <ComposerBanner.Icon>
                      <WarningCircle />
                    </ComposerBanner.Icon>
                    <ComposerBanner.Content role="status">
                      {threadLoadState.status === "error" && threadLoadState.message ? (
                        threadLoadState.message
                      ) : (
                        <T>Conversation state unavailable. Queue actions are paused.</T>
                      )}
                    </ComposerBanner.Content>
                  </ComposerBanner.Row>
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
            ),
          },
          ...extraBanners,
        ]
      : [...extraBanners];

  const handleDispatchEnvelope = (
    envelope: Parameters<typeof dispatchCommand>[1],
  ): Promise<ComposerDispatchResult> => {
    if (resolvedEnvironmentId === null) {
      return Promise.resolve({
        kind: "error",
        accepted: false,
        reason: "no_environment",
      });
    }
    return dispatchCommand(resolvedEnvironmentId, envelope);
  };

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

  const handleUpdateModel = async (
    _selection: Parameters<NonNullable<Parameters<typeof ExodusComposer>[0]["onUpdateModel"]>>[0],
    envelope: Parameters<NonNullable<Parameters<typeof ExodusComposer>[0]["onUpdateModel"]>>[1],
  ) => {
    if (envelope === null || resolvedEnvironmentId === null) {
      return undefined;
    }
    try {
      const result = await dispatchCommand(resolvedEnvironmentId, envelope);
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt("Could not update model"),
          description:
            errorDisplayMessage(result.cause, resolveMessage) ??
            gt("Could not update model. Try again."),
        });
      } else if (result.value.outcome.kind === "error") {
        const err = result.value.outcome.error;
        toastManager.add({
          type: "error",
          title: gt("Could not update model"),
          description:
            "message" in err && typeof err.message === "string" && err.message.trim().length > 0
              ? err.message
              : gt("Could not update model. Try again."),
        });
      }
      return result;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Could not update model"),
        description:
          errorDisplayMessage(error, resolveMessage) ?? gt("Could not update model. Try again."),
      });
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
            <ConversationWorkLocation
              key={target.conversationId}
              domainState={domainState}
              projects={envProjects}
              botId={target.kind === "main" ? target.botId : null}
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
                  : (environment?.label ?? resolvedEnvironmentId)
              }
              online={online}
              display={workLocationDisplay}
              onDispatchEnvelope={(envelope) => dispatchCommand(resolvedEnvironmentId, envelope)}
            />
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
        {...(resolvedTopSlot !== undefined
          ? { topSlot: resolvedTopSlot }
          : target?.kind === "main" && isMainThinking(threadState, queueState)
            ? {
                topSlot: (
                  <div data-slot="main-thinking" role="status">
                    <ThinkingDots floating />
                    {gt("Thinking")}…
                  </div>
                ),
              }
            : {})}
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
        {...(onAttachFiles === undefined ? {} : { onAttachFiles })}
        {...(onSelectMentionFile === undefined ? {} : { onSelectMentionFile })}
        {...(onSendAccepted === undefined ? {} : { onSendAccepted })}
        createRequestId={() => newExodusRequestId()}
        {...(className === undefined ? {} : { className })}
      />
    </div>
  );
}
