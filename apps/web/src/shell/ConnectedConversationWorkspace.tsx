import { selectBotById } from "@exodus/client-runtime/bot";
import { selectForkById, selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type {
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import {
  Activity,
  use,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type RefObject,
} from "react";

import {
  ConnectedForkLayerView,
  useForkFromTimelineItem,
} from "~/domains/conversation/fork/connected/ForkLayerView";
import { ConnectedConversationHeader } from "~/domains/conversation/header/ConversationHeader";
import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import {
  ConversationSearchBar,
  MainMatterFind,
  conversationSearchOpenAnchor,
} from "~/domains/conversation/history/ConversationSearchBar";
import {
  renderTimelineRichContent,
  useConversationRichViews,
} from "~/domains/conversation/rich-content/registry/RichContentHost";
import { ConnectedRoomHeader } from "~/domains/conversation/room/connected/ConnectedRoomHeader";
import {
  ConnectedConversationTimeline,
  ConversationEmptyState,
  type TimelineSlotControls,
  type TimelineSlotProps,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { ConnectedExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ConnectedWorkerDelegation } from "~/domains/work/worker/connected/ConnectedWorkerDelegation";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { getActivePaneView, resourcePanes } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { useAtomValue } from "@effect/atom-react";
import {
  makeConversationDomainSlice,
  readExodusDomainProjection,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";

import { usePendingWorkspaceHistoryJump } from "./workspace/historyWorkspaceNavigation";
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
  openWorkspaceForkLayer,
  popWorkspaceForkLayer,
} from "./workspace/useExodusWorkspaceActions";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { useTimelineNavigation } from "./workspace/useTimelineNavigation";
import { WorkspaceContactActions } from "./workspace/WorkspaceCreationDialogs";

type ConversationRecord = DomainProjectionState["conversations"][string];

const workspaceDomain = makeConversationDomainSlice(
  "conversation-workspace",
  ({ state }, conversationId) => {
    const conversation = state.conversations[conversationId] ?? null;
    const fork = conversation?.kind === "fork" ? selectForkById(state, conversationId) : null;
    return {
      conversation,
      fork,
      mainBot: conversation?.kind === "main" ? selectBotById(state, conversation.botId) : undefined,
      forkBot: fork ? selectBotById(state, fork.botId) : undefined,
    };
  },
);

interface WorkspaceProps {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}

const EMPTY_PORTRAIT_HEIGHT = 156;

function openAnchorForRequest(
  controls: TimelineSlotControls,
  request: TimelineWindowAroundRequest,
) {
  if ("anchorId" in request) controls.openAnchor({ anchorId: request.anchorId });
  else if ("turnItemId" in request)
    controls.openAnchor(
      { bindingId: request.bindingId, turnItemId: request.turnItemId },
      { revealLoaded: true },
    );
}

function WorkspaceHistoryJump({
  conversationId,
  environmentId,
  controls,
  visible,
}: {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly controls: TimelineSlotControls;
  readonly visible: boolean;
}) {
  usePendingWorkspaceHistoryJump({ environmentId, conversationId, visible, controls });
  return null;
}

const htmlFrameOptions = {
  onOpenLink: (url: string) => {
    if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
  },
};

// Timeline callbacks may supply a Fork anchor as a second argument. Keep the
// workspace store argument private to the navigation implementation.
const openForkFromTimeline = (id: ConversationId) => openWorkspaceForkLayer(id);

function useSharedTimelineSlotProps(input: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
}): Pick<
  TimelineSlotProps,
  | "onJumpToDiff"
  | "onOpenFile"
  | "onOpenHistoryLink"
  | "renderWorkerDelegationSlot"
  | "renderRichContentSlot"
> & { readonly onOpenForkLayer: (id: ConversationId) => boolean } {
  const navigation = useTimelineNavigation(input);
  const richViews = useConversationRichViews(input.environmentId, input.conversationId);
  const onJumpToSource = useStableCallback(navigation.onJumpToSource);
  const onOpenArtifactPreview = useStableCallback(navigation.onOpenArtifactPreview);
  const onReconcileActionReceipts = useStableCallback(richViews.reloadActionReceipts);
  const onRequestViewReplay = useStableCallback(richViews.requestReplay);
  const onSaveView = useStableCallback(richViews.saveView);
  const { viewsById, status, actionReceipts, replayingViewIds, failedViewIds } = richViews;
  const { environmentId, conversationId } = input;
  const renderRichContentSlot = (row: TimelineWindowItem) =>
    renderTimelineRichContent({
      row,
      environmentId,
      conversationId,
      persistedViewsById: viewsById,
      persistedViewsStatus: status,
      actionReceipts,
      onReconcileActionReceipts,
      replayingViewIds,
      failedViewIds,
      onRequestViewReplay,
      onSaveView,
      htmlFrameOptions,
      onJumpToSource,
      onOpenArtifactPreview,
    });
  const renderWorkerDelegationSlot: NonNullable<
    TimelineSlotProps["renderWorkerDelegationSlot"]
  > = ({ bindingId, anchors }) => (
    <ConnectedWorkerDelegation
      anchors={anchors}
      environmentId={environmentId}
      conversationId={conversationId}
      bindingId={bindingId}
    />
  );
  return {
    onJumpToDiff: useStableCallback(navigation.onJumpToDiff),
    onOpenFile: useStableCallback(navigation.onOpenFile),
    onOpenHistoryLink: useStableCallback(navigation.onOpenHistoryLink),
    onOpenForkLayer: openForkFromTimeline,
    renderWorkerDelegationSlot,
    renderRichContentSlot,
  };
}

function TimelineComposerMount({
  environmentId,
  conversationId,
  notifyUserSent,
  showTargetStrip,
}: {
  readonly showTargetStrip?: boolean;
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly notifyUserSent: () => void;
}) {
  const contactActions = use(WorkspaceContactActions);
  return (
    <ConnectedExodusComposer
      showTargetStrip={showTargetStrip}
      environmentId={environmentId}
      conversationId={conversationId}
      onSendAccepted={notifyUserSent}
      onManageModels={contactActions?.onOpenModelSettings}
    />
  );
}

const searchFocus = makeConversationDomainSlice("conversation-search", ({ state }, id) => {
  const conversation = state.conversations[id];
  const binding =
    conversation?.kind === "main" ? selectMainBindingForBot(state, conversation.botId) : null;
  return { matterId: binding?.conversationId === id ? binding.matterId : null };
});

function ConversationFind({
  environmentId,
  conversationId,
  controls,
  highlightRef,
  visible,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly controls: TimelineSlotControls;
  readonly highlightRef: RefObject<HTMLElement | null>;
  readonly visible: boolean;
}) {
  const { matterId } = useAtomValue(searchFocus(environmentId, conversationId));
  const search = {
    conversationId,
    loadedItems: controls.items,
    roomId: controls.roomId,
    roomMessages: controls.roomMessages,
    resolveRoomBotName: controls.resolveRoomBotName,
    searchTransport: controls.searchTransport,
    highlightContainerRef: highlightRef,
    enableKeyboardShortcut: visible,
    ...conversationSearchOpenAnchor(controls.openAnchor),
  };
  return visible && matterId ? (
    <MainMatterFind environmentId={environmentId} matterId={matterId} {...search} />
  ) : (
    <ConversationSearchBar {...search} />
  );
}

function TimelineHeaderMount({
  environmentId,
  conversationId,
  conversation,
  controls,
  visible,
  highlightRef,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly conversation: ConversationRecord | null;
  readonly controls: TimelineSlotControls;
  readonly visible: boolean;
  readonly highlightRef: RefObject<HTMLElement | null>;
}) {
  return (
    <>
      <WorkspaceHeader
        environmentId={environmentId}
        conversation={conversation}
        visible={visible}
      />
      <ConversationFind
        environmentId={environmentId}
        conversationId={conversationId}
        controls={controls}
        highlightRef={highlightRef}
        visible={visible}
      />
      <WorkspaceHistoryJump
        conversationId={conversationId}
        environmentId={environmentId}
        controls={controls}
        visible={visible}
      />
    </>
  );
}

// The rail draws chapters and forks from the live projection, so it subscribes on its own
// instead of rerendering the whole timeline for every projection delta.
function LiveConversationBranchHistory({
  environmentId,
  ...props
}: Omit<ComponentProps<typeof ConversationBranchHistory>, "projectionState"> & {
  readonly environmentId: EnvironmentId;
}) {
  const projection = useExodusDomainProjection(environmentId, [
    "conversations",
    "bindings",
    "chapterAnchors",
    "forks",
  ]);
  return <ConversationBranchHistory {...props} projectionState={projection.state} />;
}

function useWorkspaceBranchRail({
  environmentId,
  conversationId,
  enabled,
  bodyRef,
  assistantAuthorLabel,
  onOpenForkLayer,
}: Pick<WorkspaceProps, "environmentId" | "conversationId"> & {
  readonly enabled: boolean;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly assistantAuthorLabel?: string | undefined;
  readonly onOpenForkLayer: (id: ConversationId) => boolean;
}): Pick<TimelineSlotProps, "selectedCommittedTurn" | "renderBranchRail"> {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const onForkFromHere = useForkFromTimelineItem({
    environmentId,
    conversationId,
    readDomainState: () => readExodusDomainProjection(environmentId),
    enabled,
    captureFocus: captureWorkspaceFocus,
    onFocusConversation: onOpenForkLayer,
  });
  const [selectedTurn, setSelectedTurn] = useState<TimelineWindowItem | null>(null);

  return {
    selectedCommittedTurn: selectedTurn,
    renderBranchRail: enabled
      ? (controls) => (
          <LiveConversationBranchHistory
            environmentId={environmentId}
            conversationId={conversationId}
            ruler={controls.ruler}
            loadedItems={controls.items}
            visibleDisplayOrderRange={controls.visibleDisplayOrderRange}
            {...(assistantAuthorLabel ? { assistantAuthorLabel } : {})}
            timelineRef={bodyRef}
            page={controls.railPage}
            atLatest={!controls.isViewingHistory}
            onJumpToAnchor={(request) => openAnchorForRequest(controls, request)}
            onJumpToTurnItem={(request) => openAnchorForRequest(controls, request)}
            onForkFromHere={onForkFromHere}
            selectedTurn={selectedTurn}
            onSelectCommittedTurn={setSelectedTurn}
            onSwitchForkLayer={onOpenForkLayer}
            onChapterCommand={(envelope) => dispatch(environmentId, envelope)}
          />
        )
      : undefined,
  };
}

function hasSecondaryConversation() {
  const { resources, floating } = defaultSpaceStore.getSnapshot().effectiveLayout;
  return (
    (!resources.collapsed &&
      resourcePanes(resources).some(
        (pane) => getActivePaneView(pane)?.resource.kind === "conversation",
      )) ||
    floating.some(
      (pane) =>
        !pane.minimized && getActivePaneView(pane.viewGroup)?.resource.kind === "conversation",
    )
  );
}

function ForkWorkspace({
  conversationId,
  environmentId,
  visible,
  fork,
  forkBot,
}: WorkspaceProps & {
  readonly fork: ReturnType<typeof selectForkById>;
  readonly forkBot: ReturnType<typeof selectBotById> | undefined;
}) {
  const multipleConversations = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    hasSecondaryConversation,
    hasSecondaryConversation,
  );
  const contactActions = use(WorkspaceContactActions);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const sharedSlots = useSharedTimelineSlotProps({ environmentId, conversationId });
  const branchRail = useWorkspaceBranchRail({
    onOpenForkLayer: sharedSlots.onOpenForkLayer,
    environmentId,
    conversationId,
    enabled: true,
    bodyRef,
    assistantAuthorLabel: forkBot?.name,
  });

  return (
    <ConnectedConversationTimeline
      {...sharedSlots}
      {...branchRail}
      conversationId={conversationId}
      environmentId={environmentId}
      visible={visible}
      bodyRef={bodyRef}
      renderHeader={(controls) => (
        <>
          <ConversationFind
            environmentId={environmentId}
            conversationId={conversationId}
            controls={controls}
            highlightRef={bodyRef}
            visible={visible}
          />
          <WorkspaceHistoryJump
            conversationId={conversationId}
            environmentId={environmentId}
            controls={controls}
            visible={visible}
          />
        </>
      )}
      renderContainer={({ timeline, controls }) => (
        <ConnectedForkLayerView
          environmentId={environmentId}
          forkConversationId={conversationId}
          forkTimelineItems={controls.items}
          onBack={() => {
            if (!popWorkspaceForkLayer(conversationId) && fork !== null) {
              focusWorkspaceConversation(fork.originConversationId);
            }
          }}
          companionOpen={contactActions?.companionOpen ?? false}
          onToggleCompanion={
            contactActions?.onToggleCompanion
              ? () => contactActions.onToggleCompanion?.()
              : undefined
          }
          onContinuationCreated={(result) =>
            sharedSlots.onOpenForkLayer(result.fork.forkConversationId)
          }
          timelineSlot={timeline}
          composerSlot={
            <Activity mode={visible ? "visible" : "hidden"}>
              <TimelineComposerMount
                showTargetStrip={multipleConversations}
                environmentId={environmentId}
                conversationId={conversationId}
                notifyUserSent={controls.notifyUserSent}
              />
            </Activity>
          }
        />
      )}
    />
  );
}

function WorkspaceHeader({
  environmentId,
  conversation,
  visible,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: ConversationRecord | null;
  readonly visible: boolean;
}) {
  const contactActions = use(WorkspaceContactActions);
  if (conversation?.kind === "room") {
    return (
      <ConnectedRoomHeader
        roomId={conversation.roomId}
        environmentId={environmentId}
        renderInlineCompanion={false}
        companionOpen={contactActions?.companionOpen ?? false}
        onCompanionOpenChange={(open) => {
          const isOpen = contactActions?.companionOpen ?? false;
          if (open === isOpen) return;
          if (contactActions?.onToggleCompanion) {
            contactActions.onToggleCompanion();
          } else if (open) {
            contactActions?.onOpenRoomCompanion(conversation.roomId);
          }
        }}
      />
    );
  }
  if (conversation?.kind !== "main") return null;
  return (
    <ConnectedConversationHeader
      showProjectMenu={false}
      environmentId={environmentId}
      botId={conversation.botId}
      visible={visible}
      companionHandle={
        visible && contactActions?.island?.botId === conversation.botId
          ? contactActions.island.handle
          : undefined
      }
      companionOpen={
        contactActions?.island
          ? contactActions.island.botId === conversation.botId && contactActions.companionOpen
          : contactActions?.companionOpen
      }
      onOpenCompanion={
        !contactActions?.island && contactActions?.onToggleCompanion
          ? () => contactActions.onToggleCompanion?.()
          : contactActions
            ? () => contactActions.onOpenBotCompanion(conversation.botId)
            : undefined
      }
    />
  );
}

function TimelineWorkspace({
  conversationId,
  environmentId,
  visible,
  conversation,
  mainBot,
}: WorkspaceProps & {
  readonly conversation: ConversationRecord | null;
  readonly mainBot: ReturnType<typeof selectBotById> | undefined;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const isMain = conversation?.kind === "main";
  const multipleConversations = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    hasSecondaryConversation,
    hasSecondaryConversation,
  );
  const sharedSlots = useSharedTimelineSlotProps({ environmentId, conversationId });
  const branchRail = useWorkspaceBranchRail({
    onOpenForkLayer: sharedSlots.onOpenForkLayer,
    environmentId,
    conversationId,
    enabled: isMain,
    bodyRef,
    assistantAuthorLabel: mainBot?.name,
  });

  return (
    <ConnectedConversationTimeline
      {...sharedSlots}
      {...branchRail}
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
                    surface="welcome"
                    avatar={mainBot.avatar ?? null}
                    name={mainBot.name}
                    decorative
                  />
                }
              />
            ),
          }
        : {})}
      renderHeader={(controls) => (
        <TimelineHeaderMount
          environmentId={environmentId}
          conversationId={conversationId}
          conversation={conversation}
          controls={controls}
          visible={visible}
          highlightRef={bodyRef}
        />
      )}
      renderComposer={(controls) => (
        <Activity mode={visible ? "visible" : "hidden"}>
          <TimelineComposerMount
            {...(conversation?.kind === "room" ? { showTargetStrip: multipleConversations } : {})}
            environmentId={environmentId}
            conversationId={conversationId}
            notifyUserSent={controls.notifyUserSent}
          />
        </Activity>
      )}
    />
  );
}

function ConversationWorkspace(props: WorkspaceProps) {
  const { conversation, fork, mainBot, forkBot } = useAtomValue(
    workspaceDomain(props.environmentId, props.conversationId),
  );
  if (conversation?.kind === "fork") {
    return <ForkWorkspace {...props} fork={fork} forkBot={forkBot} />;
  }
  return <TimelineWorkspace {...props} conversation={conversation} mainBot={mainBot} />;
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
