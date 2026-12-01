import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { detectComposerTrigger } from "@exodus/shared/composerTrigger";
import { T, useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import { useClientSettings } from "~/state/settings/clientSettings";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResourceWaitSummary,
} from "~/state/exodus";
import { useComposerPathSearch } from "~/state/queries";
import { useEnvironmentThread } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { WarningCircle } from "~/ui/icons";
import { ComposerBanner, type ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import { extractStructuredMentions } from "../controls/composerMentions";
import { uploadComposerAttachment } from "../controls/attachments/uploadComposerAttachment";
import { isOrchestrationQueueCommand } from "../queue/queueController";
import type { QueueDispatchAction, QueueReceiptOutcome } from "../queue/queueTypes";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import { useBrowserVoiceControl } from "../voice/useBrowserVoiceControl";
import { ExodusComposer } from "./ExodusComposerView";
import {
  deriveComposerModelSummary,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread,
  deriveMentionBotsFromProjection,
  resolveComposerThreadId,
} from "./composerProjection";
import {
  projectRoomRecipientMembership,
  resolveEffectiveRoomRecipients,
  toggleRoomDraftRecipient,
} from "./composerRoomRecipients";
import {
  deriveComposerSkillsFromProviders,
  deriveComposerSlashCommandsFromProviders,
} from "./composerTriggers";
import type { ComposerDispatchResult, ConnectedExodusComposerProps } from "./composerTypes";

const dispatchQueueOrchestrationCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "composer.dispatchQueueOrchestrationCommand",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

interface ParsedRoomDraftRouting {
  readonly roomRecipientBotIds: readonly BotId[] | undefined;
  readonly roomRecipientSelectionInvalid: true | undefined;
  readonly mentionedBotIds: readonly BotId[];
}

const EMPTY_ROOM_DRAFT_ROUTING: ParsedRoomDraftRouting = {
  roomRecipientBotIds: undefined,
  roomRecipientSelectionInvalid: undefined,
  mentionedBotIds: [],
};

function parseRoomDraftRoutingKey(key: string): ParsedRoomDraftRouting {
  if (key === "") return EMPTY_ROOM_DRAFT_ROUTING;
  const [explicitIds, invalid, mentionedIds] = JSON.parse(key) as readonly [
    readonly BotId[] | null,
    boolean,
    readonly BotId[],
  ];
  return {
    roomRecipientBotIds: explicitIds ?? undefined,
    roomRecipientSelectionInvalid: invalid ? true : undefined,
    mentionedBotIds: mentionedIds,
  };
}

export function ConnectedExodusComposer({
  environmentId: environmentIdProp,
  conversationId,
  store = defaultInteractionTargetStore,
  targetOverride,
  roomRecipientBotIds,
  showTargetStrip,
  topSlot,
  extraBanners = [],
  leftToolbarSlot,
  modelPickerSlot,
  mentionPaths,
  slashCommands,
  skills,
  pullRequests,
  voiceControl: voiceControlOverride,
  onAttachFiles,
  onSelectMentionFile,
  onSendAccepted,
  className,
}: ConnectedExodusComposerProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const allProjects = useProjects();
  const providersByEnvironment = useEnvironmentProviders();
  const domainProjection = useExodusDomainProjection(resolvedEnvironmentId);
  const domainState = domainProjection.state;
  const resourceWaitSummary = useExodusPhysicalResourceWaitSummary(resolvedEnvironmentId);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(dispatchQueueOrchestrationCommand, {
    reportFailure: false,
  });
  const effortDisplay = useClientSettings((settings) => settings.effortDisplay);
  const activeTarget = useActiveInteractionTarget(store);

  const resolvedActiveTarget =
    conversationId !== undefined
      ? conversationId === null
        ? null
        : { conversationId }
      : activeTarget;

  const envProjects =
    resolvedEnvironmentId === null
      ? []
      : allProjects.filter(
          (project) =>
            project.environmentId === resolvedEnvironmentId && project.isScratch !== true,
        );
  const scratchIds = new Set(
    resolvedEnvironmentId === null
      ? []
      : allProjects
          .filter(
            (project) =>
              project.environmentId === resolvedEnvironmentId && project.isScratch === true,
          )
          .map((project) => project.id),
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
  const readPathTriggerQuery = () => {
    if (draftConversationId === null) return null;
    const text = store.getDraft(draftConversationId)?.text ?? "";
    if (text.length === 0) return null;
    const trigger = detectComposerTrigger(text, text.length);
    return trigger?.kind === "path" ? trigger.query : null;
  };
  const pathTriggerQuery = useSyncExternalStore(
    store.subscribe,
    readPathTriggerQuery,
    readPathTriggerQuery,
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
          isInternalScratchProject: (projectId) => scratchIds.has(projectId),
          mentionedBotIds: roomDraftRouting.mentionedBotIds,
          roomRecipientSelectionInvalid: roomDraftRouting.roomRecipientSelectionInvalid,
          ...(resolvedRoomRecipientBotIds === undefined
            ? {}
            : { roomRecipientBotIds: resolvedRoomRecipientBotIds }),
        });

  const roomMembership =
    topSlot === undefined && target?.kind === "room"
      ? projectRoomRecipientMembership(domainState, target.roomId)
      : null;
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
      <ConnectedRoomRecipientBar
        members={roomMembership.members}
        coordinator={roomMembership.coordinator}
        selectedBotIds={roomRouting.explicitBotIds}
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
    ) : undefined;

  const targetConversationId = target?.conversationId ?? null;
  const boundProject =
    target?.projectId != null
      ? (envProjects.find((project) => project.id === target.projectId) ?? null)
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
  const { queueState, openQuestionCount, threadLoadState } = deriveConversationQueueStateFromThread(
    {
      target,
      threadId,
      threadState,
      resourceWait: resourceWaitSummary,
    },
  );
  const serverProviders =
    resolvedEnvironmentId === null ? [] : (providersByEnvironment.get(resolvedEnvironmentId) ?? []);
  const modelSummary = deriveComposerModelSummary(
    domainState,
    target,
    serverProviders,
    gt("Choose model"),
    effortDisplay,
  );
  const mentionBots = deriveMentionBotsFromProjection(domainState, target);
  const derivedSkills = skills ?? deriveComposerSkillsFromProviders(serverProviders);
  const derivedSlashCommands =
    slashCommands ?? deriveComposerSlashCommandsFromProviders(serverProviders);

  const browserVoiceControl = useBrowserVoiceControl({
    environmentId: resolvedEnvironmentId,
    conversationId: targetConversationId,
    store,
  });
  const effectiveVoiceControl = voiceControlOverride ?? browserVoiceControl;

  const threadBanners: ComposerBannerStackItem[] =
    threadLoadState.status === "error"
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
                      {threadLoadState.message ? (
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
    if (resolvedEnvironmentId === null) {
      return { kind: "error" };
    }
    if (isOrchestrationQueueCommand(action)) {
      const result = await dispatchOrchestration({
        environmentId: resolvedEnvironmentId,
        input: action,
      });
      return result._tag === "Success" ? { kind: "success" } : { kind: "error" };
    }
    return dispatchCommand(resolvedEnvironmentId, action);
  };

  return (
    <ExodusComposer
      target={target}
      environmentId={resolvedEnvironmentId}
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
      resourceWait={resourceWaitSummary}
      {...(modelSummary === undefined ? {} : { modelSummary })}
      effortDisplay={effortDisplay}
      {...(modelPickerSlot === undefined ? {} : { modelPickerSlot })}
      {...(showTargetStrip === undefined ? {} : { showTargetStrip })}
      {...(resolvedTopSlot === undefined ? {} : { topSlot: resolvedTopSlot })}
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
      onUpdateModel={(_selection, envelope) => {
        if (envelope !== null && resolvedEnvironmentId !== null) {
          return dispatchCommand(resolvedEnvironmentId, envelope);
        }
        return undefined;
      }}
      {...(onAttachFiles === undefined ? {} : { onAttachFiles })}
      {...(onSelectMentionFile === undefined ? {} : { onSelectMentionFile })}
      {...(onSendAccepted === undefined ? {} : { onSendAccepted })}
      createRequestId={() => newExodusRequestId()}
      {...(className === undefined ? {} : { className })}
    />
  );
}
