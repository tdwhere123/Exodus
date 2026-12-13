import { selectBotById } from "@exodus/client-runtime/bot";
import { selectForkById } from "@exodus/client-runtime/conversation";
import type {
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { use, useRef, useState, type RefObject } from "react";

import {
  ConnectedForkLayerView,
  deriveForkModelOptionsFromProviders,
  useForkFromTimelineItem,
} from "~/domains/conversation/fork/connected/ForkLayerView";
import { ConnectedConversationHeader } from "~/domains/conversation/header/ConversationHeader";
import {
  ConversationBranchHistory,
  useConversationChapterMarkState,
} from "~/domains/conversation/history/ConversationBranchHistory";
import {
  ConversationSearchBar,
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
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";

import { usePendingWorkspaceHistoryJump } from "./workspace/historyWorkspaceNavigation";
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
  openWorkspaceForkLayer,
  popWorkspaceForkLayer,
} from "./workspace/useExodusWorkspaceActions";
import { useTimelineNavigation } from "./workspace/useTimelineNavigation";
import { WorkspaceContactActions } from "./workspace/WorkspaceCreationDialogs";

type DomainState = ReturnType<typeof useExodusDomainProjection>["state"];
type ConversationRecord = DomainState["conversations"][string];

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
    controls.openAnchor({ bindingId: request.bindingId, turnItemId: request.turnItemId });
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
  | "onForkFromHere"
  | "renderWorkerDelegationSlot"
  | "renderRichContentSlot"
> & { readonly onOpenForkLayer: (id: ConversationId) => boolean } {
  const gt = useGT();
  const openFork = (forkId: ConversationId) =>
    openWorkspaceForkLayer(
      forkId,
      selectForkById(input.domainState, forkId)?.title ?? gt("Fork branch"),
    );
  const { onJumpToSource, onOpenArtifactPreview, ...navigation } = useTimelineNavigation(input);
  const richViews = useConversationRichViews(input.environmentId, input.conversationId);
  const onForkFromHere = useForkFromTimelineItem({
    environmentId: input.environmentId,
    conversationId: input.conversationId,
    domainState: input.domainState,
    enabled: input.allowForkFromHere,
    captureFocus: captureWorkspaceFocus,
    onFocusConversation: openFork,
  });

  return {
    ...navigation,
    onOpenForkLayer: openFork,
    onForkFromHere,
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
        conversationId: input.conversationId,
        persistedViewsById: richViews.viewsById,
        persistedViewsStatus: richViews.status,
        actionReceipts: richViews.actionReceipts,
        onReconcileActionReceipts: richViews.reloadActionReceipts,
        replayingViewIds: richViews.replayingViewIds,
        failedViewIds: richViews.failedViewIds,
        onRequestViewReplay: richViews.requestReplay,
        onSaveView: richViews.saveView,
        htmlFrameOptions,
        onJumpToSource,
        onOpenArtifactPreview,
      }),
  };
}

function TimelineComposerMount({
  environmentId,
  conversationId,
  notifyUserSent,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly notifyUserSent: () => void;
}) {
  const contactActions = use(WorkspaceContactActions);
  return (
    <ConnectedExodusComposer
      environmentId={environmentId}
      conversationId={conversationId}
      onSendAccepted={notifyUserSent}
      onManageModels={contactActions?.onOpenModelSettings}
    />
  );
}

function ConversationFind({
  conversationId,
  controls,
  highlightRef,
  visible,
}: {
  readonly conversationId: ConversationId;
  readonly controls: TimelineSlotControls;
  readonly highlightRef: RefObject<HTMLElement | null>;
  readonly visible: boolean;
}) {
  return (
    <ConversationSearchBar
      conversationId={conversationId}
      loadedItems={controls.items}
      {...(controls.roomId === undefined ? {} : { roomId: controls.roomId })}
      {...(controls.roomMessages === undefined ? {} : { roomMessages: controls.roomMessages })}
      {...(controls.resolveRoomBotName === undefined
        ? {}
        : { resolveRoomBotName: controls.resolveRoomBotName })}
      searchTransport={controls.searchTransport}
      highlightContainerRef={highlightRef}
      enableKeyboardShortcut={visible}
      {...conversationSearchOpenAnchor(controls.openAnchor)}
    />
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

function useWorkspaceBranchRail({
  environmentId,
  conversationId,
  domainState,
  enabled,
  bodyRef,
  assistantAuthorLabel,
  onForkFromHere,
  onOpenForkLayer,
}: Pick<WorkspaceProps, "environmentId" | "conversationId"> & {
  readonly domainState: DomainState;
  readonly enabled: boolean;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly assistantAuthorLabel?: string | undefined;
  readonly onForkFromHere: TimelineSlotProps["onForkFromHere"];
  readonly onOpenForkLayer: (id: ConversationId) => boolean;
}): Pick<TimelineSlotProps, "onMarkChapterHere" | "selectedCommittedTurn" | "renderBranchRail"> {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const chapterMarks = useConversationChapterMarkState(enabled);
  const [selectedTurn, setSelectedTurn] = useState<TimelineWindowItem | null>(null);

  return {
    onMarkChapterHere: chapterMarks.onMarkChapterHere,
    selectedCommittedTurn: selectedTurn,
    renderBranchRail: enabled
      ? (controls) => (
          <ConversationBranchHistory
            conversationId={conversationId}
            ruler={controls.ruler}
            loadedItems={controls.items}
            projectionState={domainState}
            isViewingHistory={controls.isViewingHistory}
            visibleDisplayOrderRange={controls.visibleDisplayOrderRange}
            {...(assistantAuthorLabel ? { assistantAuthorLabel } : {})}
            chapterTarget={chapterMarks.chapterTarget}
            popoverOpen={chapterMarks.popoverOpen}
            onPopoverOpenChange={chapterMarks.onPopoverOpenChange}
            timelineRef={bodyRef}
            onJumpToAnchor={(request) => openAnchorForRequest(controls, request)}
            onJumpToTurnItem={(request) => openAnchorForRequest(controls, request)}
            onBackToLatest={controls.returnToLatest}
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

function ForkWorkspace({
  conversationId,
  environmentId,
  visible,
  domainState,
}: WorkspaceProps & { readonly domainState: DomainState }) {
  const providersByEnv = useEnvironmentProviders();
  const contactActions = use(WorkspaceContactActions);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const fork = selectForkById(domainState, conversationId);
  const sharedSlots = useSharedTimelineSlotProps({
    environmentId,
    conversationId,
    domainState,
    allowForkFromHere: true,
  });
  const branchRail = useWorkspaceBranchRail({
    onForkFromHere: sharedSlots.onForkFromHere,
    onOpenForkLayer: sharedSlots.onOpenForkLayer,
    environmentId,
    conversationId,
    domainState,
    enabled: true,
    bodyRef,
    assistantAuthorLabel: fork ? selectBotById(domainState, fork.botId)?.name : undefined,
  });
  const modelOptions = deriveForkModelOptionsFromProviders(providersByEnv.get(environmentId) ?? []);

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
          modelOptions={modelOptions}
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
            <TimelineComposerMount
              environmentId={environmentId}
              conversationId={conversationId}
              notifyUserSent={controls.notifyUserSent}
            />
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
  domainState,
}: WorkspaceProps & {
  readonly conversation: ConversationRecord | null;
  readonly domainState: DomainState;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const isMain = conversation?.kind === "main";
  const mainBot =
    conversation?.kind === "main" ? selectBotById(domainState, conversation.botId) : undefined;
  const sharedSlots = useSharedTimelineSlotProps({
    environmentId,
    conversationId,
    domainState,
    allowForkFromHere: isMain,
  });
  const branchRail = useWorkspaceBranchRail({
    onForkFromHere: sharedSlots.onForkFromHere,
    onOpenForkLayer: sharedSlots.onOpenForkLayer,
    environmentId,
    conversationId,
    domainState,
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
        <TimelineComposerMount
          environmentId={environmentId}
          conversationId={conversationId}
          notifyUserSent={controls.notifyUserSent}
        />
      )}
    />
  );
}

function ConversationWorkspace(props: WorkspaceProps) {
  const projection = useExodusDomainProjection(props.environmentId);
  const conversation = projection.state.conversations[props.conversationId] ?? null;
  if (conversation?.kind === "fork") {
    return <ForkWorkspace {...props} domainState={projection.state} />;
  }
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
