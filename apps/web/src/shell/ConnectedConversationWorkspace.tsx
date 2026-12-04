import { selectBotById } from "@exodus/client-runtime/bot";
import type { RichAnyView, RichArtifactPreviewSelection } from "@exodus/client-runtime/content";
import { selectForkById } from "@exodus/client-runtime/conversation";
import type {
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { FileResourceRef, type ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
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
import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";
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
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ConnectedWorkerDelegation } from "~/domains/work/worker/connected/ConnectedWorkerDelegation";
import { defaultSpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/state/exodus";
import { MagnifyingGlass } from "~/ui/icons";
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
  | "renderWorkerDelegationSlot"
  | "renderRichContentSlot"
> {
  const openHistory = useOpenWorkspaceHistory();
  const richViews = useConversationRichViews(input.environmentId, input.conversationId);
  const onForkFromHere = useForkFromTimelineItem({
    environmentId: input.environmentId,
    conversationId: input.conversationId,
    domainState: input.domainState,
    enabled: input.allowForkFromHere,
    captureFocus: captureWorkspaceFocus,
    onFocusConversation: focusWorkspaceConversation,
  });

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

function TimelineHeaderMount({
  environmentId,
  conversationId,
  conversation,
  openSearch,
  searchOpen,
  onSearchOpenChange,
  controls,
  visible,
  bodyRef,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly conversation: ConversationRecord | null;
  readonly openSearch: () => void;
  readonly searchOpen: boolean;
  readonly onSearchOpenChange: (open: boolean) => void;
  readonly controls: TimelineSlotControls;
  readonly visible: boolean;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <>
      <WorkspaceHeader
        environmentId={environmentId}
        conversation={conversation}
        onOpenSearch={openSearch}
      />
      <WorkspaceSearchBar
        conversationId={conversationId}
        environmentId={environmentId}
        controls={controls}
        open={searchOpen}
        onOpenChange={onSearchOpenChange}
        visible={visible}
        bodyRef={bodyRef}
      />
    </>
  );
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
  const [searchOpen, setSearchOpen] = useState(false);
  const fork = selectForkById(domainState, conversationId);
  const sharedSlots = useSharedTimelineSlotProps({
    environmentId,
    conversationId,
    domainState,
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
          companionOpen={contactActions?.companionOpen ?? false}
          onToggleCompanion={
            contactActions?.onToggleCompanion
              ? () => contactActions.onToggleCompanion?.()
              : undefined
          }
          onContinuationCreated={(result) => selectConversation(result.fork.forkConversationId)}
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
  onOpenSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: ConversationRecord | null;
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
      onOpenCompanion={
        contactActions?.onToggleCompanion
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
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const isMain = conversation?.kind === "main";
  const chapterMarks = useConversationChapterMarkState(isMain);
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
      onMarkChapterHere={chapterMarks.onMarkChapterHere}
      renderHeader={(controls) => (
        <TimelineHeaderMount
          environmentId={environmentId}
          conversationId={conversationId}
          conversation={conversation}
          openSearch={openSearch}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
          controls={controls}
          visible={visible}
          bodyRef={bodyRef}
        />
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
                visibleDisplayOrderRange={controls.visibleDisplayOrderRange}
                {...(mainBot?.name ? { assistantAuthorLabel: mainBot.name } : {})}
                chapterTarget={chapterMarks.chapterTarget}
                popoverOpen={chapterMarks.popoverOpen}
                onPopoverOpenChange={chapterMarks.onPopoverOpenChange}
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
