import { selectBotById } from "@exodus/client-runtime/bot";
import type { RichAnyView, RichArtifactPreviewSelection } from "@exodus/client-runtime/content";
import { selectForkById } from "@exodus/client-runtime/conversation";
import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";
import type {
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import {
  CommandId,
  type ConversationId,
  type EnvironmentId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { FileResourceRef, type ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { use, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import {
  buildNativeForkEnvelope,
  classifyForkCreateOutcome,
  ConnectedForkLayerView,
  deriveForkModelOptionsFromProviders,
} from "~/domains/conversation/fork/connected/ForkLayerView";
import {
  ConnectedConversationHeader,
  ProjectGrantConfirmDialog,
  type ProjectGrantRequiredOutcome,
} from "~/domains/conversation/header/ConversationHeader";
import {
  ConversationBranchHistory,
  type ChapterMarkTargetContext,
} from "~/domains/conversation/history/ConversationBranchHistory";
import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";
import {
  renderTimelineRichContent,
  useConversationRichViews,
} from "~/domains/conversation/rich-content/registry/RichContentHost";
import { ConnectedRoomHeader } from "~/domains/conversation/room/connected/ConnectedRoomHeader";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import {
  ConnectedConversationTimeline,
  ConversationEmptyState,
  type TimelineSlotControls,
  type TimelineSlotProps,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import {
  ConnectedExodusComposer,
  projectRoomRecipientMembership,
  resolveEffectiveRoomRecipients,
  toggleRoomDraftRecipient,
} from "~/domains/interaction/composer/ExodusComposer";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ConnectedWorkerDelegation } from "~/domains/work/worker/connected/ConnectedWorkerDelegation";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";
import { MagnifyingGlass } from "~/ui/icons";
import { toastManager } from "~/ui/layout/toast";
import { Button } from "~/ui/primitives/button";

import {
  useOpenWorkspaceHistory,
  usePendingWorkspaceHistoryJump,
} from "./workspace/historyWorkspaceNavigation";
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
} from "./workspace/useExodusWorkspaceActions";
import { WorkspaceContactActions } from "./workspace/WorkspaceCreationDialogs";

type DomainState = ReturnType<typeof useExodusDomainProjection>["state"];
type ConversationRecord = DomainState["conversations"][string];

interface WorkspaceProps {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}

const EMPTY_PORTRAIT_HEIGHT = 156;
const isFileResourceRef = Schema.is(FileResourceRef);

const dispatchRuntimeRequestResponse = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "conversation.respondRuntimeRequest",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

function selectConversation(conversationId: ConversationId) {
  defaultInteractionTargetStore.setExplicitTarget({ conversationId }, "user-select");
}

function openAnchorForRequest(
  controls: TimelineSlotControls,
  request: TimelineWindowAroundRequest,
) {
  if ("anchorId" in request) controls.openAnchor({ anchorId: request.anchorId });
  else if ("turnItemId" in request)
    controls.openAnchor({ bindingId: request.bindingId, turnItemId: request.turnItemId });
}

function WorkspaceSearchBar({
  conversationId,
  environmentId,
  controls,
  open,
  onOpenChange,
  visible,
  bodyRef,
}: {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly controls: TimelineSlotControls;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly visible: boolean;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
}) {
  usePendingWorkspaceHistoryJump({ environmentId, conversationId, visible, controls });
  return (
    <ConversationSearchBar
      conversationId={conversationId}
      roomId={controls.roomId}
      loadedItems={controls.items}
      roomMessages={controls.roomMessages}
      resolveRoomBotName={controls.resolveRoomBotName}
      searchTransport={controls.searchTransport}
      open={open}
      onOpenChange={onOpenChange}
      enableKeyboardShortcut={visible}
      highlightContainerRef={bodyRef}
      onJumpToRoomHit={(roomMessageKey) => controls.openAnchor({ roomMessageKey })}
      onSelectLoadedHit={(hit) =>
        hit.roomMessageKey !== undefined
          ? controls.openAnchor({ roomMessageKey: hit.roomMessageKey })
          : controls.openAnchor({ bindingId: hit.bindingId, turnItemId: hit.turnItemId })
      }
      onJumpToRemoteHit={(request) => openAnchorForRequest(controls, request)}
    />
  );
}

const openResource = (resource: ResourceRef | null) => {
  if (resource !== null) defaultSpaceStore.addViewToResources(resource);
};

const diffResourceForProject = (projectId: ProjectId | null): ResourceRef | null =>
  projectId === null ? null : { kind: "diff", projectId, scope: { kind: "working_tree" } };

function fileResourceForProject(projectId: ProjectId | null, path: string): ResourceRef | null {
  if (projectId === null) return null;
  const resource = { kind: "file" as const, projectId, path };
  return isFileResourceRef(resource) ? resource : null;
}

function resolveArtifactPreviewResource(
  selection: RichArtifactPreviewSelection,
  row: TimelineWindowItem,
  view: RichAnyView | null,
): ResourceRef | null {
  const component = view?.components.find(
    (entry) => entry.kind === "artifact_preview" && entry.componentId === selection.componentId,
  );
  if (
    component?.kind === "artifact_preview" &&
    component.metadata?.location.kind === "project_relative"
  ) {
    const { projectId, relativePath } = component.metadata.location;
    return selection.previewMode === "diff"
      ? diffResourceForProject(projectId)
      : fileResourceForProject(projectId, relativePath);
  }
  return selection.previewMode === "diff" ? diffResourceForProject(row.projectId) : null;
}

const htmlFrameOptions = {
  onOpenLink: (url: string) => {
    if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
  },
};

function useSharedTimelineSlotProps(input: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly domainState: DomainState;
  readonly allowForkFromHere: boolean;
}): Pick<
  TimelineSlotProps,
  | "onJumpToDiff"
  | "onOpenFile"
  | "onOpenHistoryLink"
  | "onOpenForkLayer"
  | "onForkFromHere"
  | "onRespondApproval"
  | "onRespondUserInput"
  | "renderWorkerDelegationSlot"
  | "renderRichContentSlot"
> {
  const gt = useGT();
  const openHistory = useOpenWorkspaceHistory();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const sendRuntimeCommand = useAtomCommand(dispatchRuntimeRequestResponse, {
    reportFailure: false,
  });
  const richViews = useConversationRichViews(input.environmentId, input.conversationId);
  const forkFromMessageInFlightRef = useRef(false);

  const handleForkFromHere = async (item: TimelineWindowItem) => {
    if (forkFromMessageInFlightRef.current) return;
    const built = buildNativeForkEnvelope({
      domainState: input.domainState,
      originConversationId: input.conversationId,
      originBindingId: item.bindingId,
      item,
      targetProjectId: item.projectId,
      requestId: newExodusRequestId(),
    });
    if (built.kind !== "envelope") {
      toastManager.add({
        type: "error",
        title: gt("Could not fork from this message"),
        description: built.eligibility.disabledMessage,
      });
      return;
    }
    const isFocusCurrent = captureWorkspaceFocus(input.environmentId);
    forkFromMessageInFlightRef.current = true;
    let dispatchResult: Awaited<ReturnType<typeof dispatch>>;
    try {
      dispatchResult = await dispatch(input.environmentId, built.envelope);
    } catch {
      forkFromMessageInFlightRef.current = false;
      toastManager.add({
        type: "error",
        title: gt("Could not fork from this message"),
        description: gt("Could not create Fork. Try again."),
      });
      return;
    }
    forkFromMessageInFlightRef.current = false;
    const outcome = classifyForkCreateOutcome(dispatchResult);
    if (outcome.kind === "created") {
      if (isFocusCurrent()) {
        focusWorkspaceConversation(outcome.result.fork.forkConversationId);
      }
      return;
    }
    toastManager.add({
      type: "error",
      title: gt("Could not fork from this message"),
      description: outcome.message,
    });
  };

  const sendResponse = async (
    threadId: TimelineWindowItem["threadId"],
    requestId: Parameters<NonNullable<TimelineSlotProps["onRespondApproval"]>>[0]["requestId"],
    payload:
      | {
          readonly decision: Parameters<
            NonNullable<TimelineSlotProps["onRespondApproval"]>
          >[0]["decision"];
        }
      | {
          readonly answers: Parameters<
            NonNullable<TimelineSlotProps["onRespondUserInput"]>
          >[0]["answers"];
        },
  ) => {
    const result = await sendRuntimeCommand({
      environmentId: input.environmentId,
      input: {
        type: "runtime-request.respond",
        commandId: CommandId.make(newExodusRequestId()),
        threadId,
        requestId,
        ...payload,
        answeredBy: { kind: "user" },
      },
    });
    return result._tag === "Success";
  };

  return {
    onJumpToDiff: (target) => openResource(diffResourceForProject(target.item.projectId)),
    onOpenFile: (target) =>
      openResource(fileResourceForProject(target.item.projectId, target.path)),
    onOpenHistoryLink: (target, openAnchor) =>
      openHistory({
        target,
        domainState: input.domainState,
        environmentId: input.environmentId,
        current: { conversationId: input.conversationId, openAnchor },
      }),
    onOpenForkLayer: selectConversation,
    onForkFromHere: input.allowForkFromHere ? (item) => void handleForkFromHere(item) : undefined,
    onRespondApproval: ({ item, requestId, decision }) =>
      sendResponse(item.threadId, requestId, { decision }),
    onRespondUserInput: ({ item, requestId, answers }) =>
      sendResponse(item.threadId, requestId, { answers }),
    renderWorkerDelegationSlot: ({ bindingId }) => (
      <ConnectedWorkerDelegation
        environmentId={input.environmentId}
        conversationId={input.conversationId}
        bindingId={bindingId}
      />
    ),
    renderRichContentSlot: (row) =>
      renderTimelineRichContent({
        row,
        environmentId: input.environmentId,
        persistedViewsById: richViews.viewsById,
        persistedViewsStatus: richViews.status,
        replayingViewIds: richViews.replayingViewIds,
        failedViewIds: richViews.failedViewIds,
        onRequestViewReplay: richViews.requestReplay,
        htmlFrameOptions,
        onOpenArtifactPreview: (selection, item, view) =>
          openResource(resolveArtifactPreviewResource(selection, item, view)),
      }),
  };
}

function ForkWorkspace({ conversationId, environmentId, visible }: WorkspaceProps) {
  const projection = useExodusDomainProjection(environmentId);
  const providersByEnv = useEnvironmentProviders();
  const contactActions = use(WorkspaceContactActions);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const fork = selectForkById(projection.state, conversationId);
  const sharedSlots = useSharedTimelineSlotProps({
    environmentId,
    conversationId,
    domainState: projection.state,
    allowForkFromHere: true,
  });
  const modelOptions = deriveForkModelOptionsFromProviders(providersByEnv.get(environmentId) ?? []);

  return (
    <ConnectedConversationTimeline
      {...sharedSlots}
      conversationId={conversationId}
      environmentId={environmentId}
      visible={visible}
      bodyRef={bodyRef}
      renderHeader={(controls) => (
        <WorkspaceSearchBar
          conversationId={conversationId}
          environmentId={environmentId}
          controls={controls}
          open={searchOpen}
          onOpenChange={setSearchOpen}
          visible={visible}
          bodyRef={bodyRef}
        />
      )}
      renderContainer={({ timeline, controls }) => (
        <ConnectedForkLayerView
          environmentId={environmentId}
          forkConversationId={conversationId}
          forkTimelineItems={controls.items}
          modelOptions={modelOptions}
          onBack={() => {
            if (fork !== null) selectConversation(fork.originConversationId);
          }}
          onToggleCompanion={
            contactActions && fork ? () => contactActions.onOpenBotCompanion(fork.botId) : undefined
          }
          onContinuationCreated={(result) => selectConversation(result.fork.forkConversationId)}
          timelineSlot={timeline}
          composerSlot={
            <ConnectedExodusComposer
              environmentId={environmentId}
              conversationId={conversationId}
              onSendAccepted={controls.notifyUserSent}
            />
          }
        />
      )}
    />
  );
}

function WorkspaceComposer({
  environmentId,
  conversationId,
  conversation,
  domainState,
  onSendAccepted,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly conversation: ConversationRecord | null;
  readonly domainState: DomainState;
  readonly onSendAccepted: () => void;
}) {
  const store = defaultInteractionTargetStore;
  const roomId = conversation?.kind === "room" ? conversation.roomId : null;
  const readDraft = () => (roomId === null ? undefined : store.getDraft(conversationId));
  const draft = useSyncExternalStore(store.subscribe, readDraft, readDraft);
  const membership = roomId === null ? null : projectRoomRecipientMembership(domainState, roomId);
  const recipientBotIds = draft?.roomRecipientBotIds ?? [];
  const routing =
    membership === null
      ? null
      : resolveEffectiveRoomRecipients(
          {
            ...membership,
            explicitRecipientBotIds: recipientBotIds,
            roomRecipientSelectionInvalid: draft?.roomRecipientSelectionInvalid,
          },
          draft?.text ?? "",
        );
  return (
    <ConnectedExodusComposer
      environmentId={environmentId}
      conversationId={conversationId}
      onSendAccepted={onSendAccepted}
      {...(routing === null || membership === null
        ? {}
        : {
            roomRecipientBotIds: recipientBotIds,
            topSlot: (
              <ConnectedRoomRecipientBar
                members={membership.members}
                coordinator={membership.coordinator}
                selectedBotIds={routing.explicitBotIds}
                unavailableRecipientLabels={routing.unavailableBotIds.map(
                  (id) => domainState.bots[id]?.name ?? id,
                )}
                {...(routing.blockedReason === "blocked_invalid_recipient_selection"
                  ? {
                      onRemoveInvalidRecipients: () => {
                        const current = store.getDraft(conversationId);
                        if (current?.roomRecipientSelectionInvalid === true) {
                          store.setDraftRoomRecipientBotIds(
                            conversationId,
                            current.roomRecipientBotIds ?? [],
                          );
                        }
                      },
                    }
                  : {})}
                onToggleMember={(id) =>
                  toggleRoomDraftRecipient(store, conversationId, membership, id)
                }
              />
            ),
          })}
    />
  );
}

function WorkspaceHeader({
  environmentId,
  conversation,
  onGrantRequired,
  onOpenSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: ConversationRecord | null;
  readonly onGrantRequired: (blocker: ProjectGrantRequiredOutcome) => void;
  readonly onOpenSearch: () => void;
}) {
  const contactActions = use(WorkspaceContactActions);
  const gt = useGT();
  if (conversation?.kind === "room") {
    return (
      <ConnectedRoomHeader
        roomId={conversation.roomId}
        environmentId={environmentId}
        renderInlineCompanion={false}
        trailingActions={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt("Search in conversation")}
            onClick={onOpenSearch}
          >
            <MagnifyingGlass aria-hidden />
          </Button>
        }
        onCompanionOpenChange={(open) => {
          if (open) contactActions?.onOpenRoomCompanion(conversation.roomId);
        }}
      />
    );
  }
  if (conversation?.kind !== "main") return null;
  return (
    <ConnectedConversationHeader
      environmentId={environmentId}
      botId={conversation.botId}
      onGrantRequired={onGrantRequired}
      onOpenCompanion={
        contactActions ? () => contactActions.onOpenBotCompanion(conversation.botId) : undefined
      }
    />
  );
}

function TimelineWorkspace({
  conversationId,
  environmentId,
  visible,
  conversation,
  domainState,
}: WorkspaceProps & {
  readonly conversation: ConversationRecord | null;
  readonly domainState: DomainState;
}) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chapterTarget, setChapterTarget] = useState<ChapterMarkTargetContext | null>(null);
  const [chapterPopoverOpen, setChapterPopoverOpen] = useState(false);
  const [grantBlocker, setGrantBlocker] = useState<ProjectGrantRequiredOutcome | null>(null);
  const isMain = conversation?.kind === "main";
  const mainBot =
    conversation?.kind === "main" ? selectBotById(domainState, conversation.botId) : undefined;
  const sharedSlots = useSharedTimelineSlotProps({
    environmentId,
    conversationId,
    domainState,
    allowForkFromHere: isMain,
  });
  const openSearch = () => setSearchOpen(true);

  return (
    <>
      <ConnectedConversationTimeline
        {...sharedSlots}
        conversationId={conversationId}
        environmentId={environmentId}
        visible={visible}
        bodyRef={bodyRef}
        {...(mainBot
          ? {
              emptyState: (
                <ConversationEmptyState
                  botName={mainBot.name}
                  portrait={
                    <NeighborAvatar
                      variant="half-body"
                      size={EMPTY_PORTRAIT_HEIGHT}
                      avatar={mainBot.avatar ?? null}
                      name={mainBot.name}
                      decorative
                    />
                  }
                />
              ),
            }
          : {})}
        onMarkChapterHere={
          !isMain
            ? undefined
            : (item) => {
                setChapterTarget({
                  bindingId: item.bindingId,
                  turnItemId: item.turnItemId,
                  anchoredAtIso: item.createdAt,
                  excerptText: item.textPreview,
                });
                setChapterPopoverOpen(true);
              }
        }
        renderHeader={(controls) => (
          <>
            <WorkspaceHeader
              environmentId={environmentId}
              conversation={conversation}
              onGrantRequired={setGrantBlocker}
              onOpenSearch={openSearch}
            />
            <WorkspaceSearchBar
              conversationId={conversationId}
              environmentId={environmentId}
              controls={controls}
              open={searchOpen}
              onOpenChange={setSearchOpen}
              visible={visible}
              bodyRef={bodyRef}
            />
          </>
        )}
        renderBranchRail={
          !isMain
            ? undefined
            : (controls) => (
                <ConversationBranchHistory
                  conversationId={conversationId}
                  ruler={controls.ruler}
                  loadedItems={controls.items}
                  projectionState={domainState}
                  isViewingHistory={controls.isViewingHistory}
                  chapterTarget={chapterTarget}
                  popoverOpen={chapterPopoverOpen}
                  onPopoverOpenChange={setChapterPopoverOpen}
                  timelineRef={bodyRef}
                  onJumpToAnchor={(request) => openAnchorForRequest(controls, request)}
                  onJumpToTurnItem={(request) => openAnchorForRequest(controls, request)}
                  onBackToLatest={controls.returnToLatest}
                  onOpenSearch={openSearch}
                  onSwitchForkLayer={selectConversation}
                  onChapterCommand={(envelope) => dispatch(environmentId, envelope)}
                />
              )
        }
        renderComposer={(controls) => (
          <WorkspaceComposer
            environmentId={environmentId}
            conversationId={conversationId}
            conversation={conversation}
            domainState={domainState}
            onSendAccepted={controls.notifyUserSent}
          />
        )}
      />
      <ProjectGrantConfirmDialog
        blocker={grantBlocker}
        domainState={domainState}
        onClose={() => setGrantBlocker(null)}
        onDispatchEnvelope={(envelope) => dispatch(environmentId, envelope)}
        createRequestId={newExodusRequestId}
      />
    </>
  );
}

function ConversationWorkspace(props: WorkspaceProps) {
  const projection = useExodusDomainProjection(props.environmentId);
  const conversation = projection.state.conversations[props.conversationId] ?? null;
  if (conversation?.kind === "fork") return <ForkWorkspace {...props} />;
  return (
    <TimelineWorkspace {...props} conversation={conversation} domainState={projection.state} />
  );
}

export function ConnectedConversationWorkspace({ resource, visible }: ViewProps<"conversation">) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) {
    return (
      <p data-slot="conversation-timeline-state" role="status">
        <T>Waiting for the environment…</T>
      </p>
    );
  }
  return (
    <ConversationWorkspace
      key={JSON.stringify([environmentId, resource.conversationId])}
      conversationId={resource.conversationId}
      environmentId={environmentId}
      visible={visible}
    />
  );
}
