import { MobileNoConversation } from "../components/MobileNoConversation";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { useEnvironmentScope } from "~/environments/access";
import {
  displayRowContainsItem,
  timelineItemKey,
  type TimelineAnchorTarget,
  TimelineRow,
  TimelineMessageAttachments,
  useTimelineRuntimeRequestResponder,
  useSmoothedStreamText,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ConversationEmptyState } from "~/domains/conversation/timeline/ConversationEmptyState";
import { environmentThreadDetails } from "~/environments/threads";
import { Button } from "~/ui/primitives/button";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";
import { ApprovalChoices } from "~/domains/interaction/approval/ApprovalPrompt";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  MobileDynamicComposer,
  MobilePureTextResourceBar,
} from "../components/MobileComposerChrome";
import { MobileOverlayStage } from "../components/MobileMotion";
import {
  MobileCompanionIslandBar,
  MobileUnframedBottomNav,
} from "../components/MobileNavigationChrome";
import type {
  MobileAutomationGrantOption,
  MobileBotSummary,
  MobileComposerSendPhase,
  MobileOverlay,
  MobileTab,
  MobileWorkspaceViewData,
} from "../mobileState";
import { MobileArtifactSheet } from "./MobileArtifactSheet";
import { MobileDiffStageScreen } from "./MobileDiffStageScreen";
import { MobileExpandedIslandOverlay } from "./MobileExpandedIslandOverlay";
import { MobileModelPickerSheet, useMobileEffortOptions } from "./MobileModelPickerSheet";

export interface MobileChatScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly onOpenConnections?: (() => void) | undefined;
  readonly onRetryConnection?: (() => void) | undefined;
  readonly controls?: MobileWorkspaceActions["composerControls"];
  readonly activeBot: MobileBotSummary | null;
  readonly overlay: MobileOverlay;
  readonly composerDraft: string;
  readonly sendPhase?: MobileComposerSendPhase | undefined;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend?: boolean | undefined;
  readonly canRetryUnknown?: boolean | undefined;
  readonly roomCoordinatorHint?: string | null | undefined;
  readonly selectedArtifactId: string | null;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectRoom?: ((roomId: string) => void) | undefined;
  readonly onSelectArtifact: (artifactId: string) => void;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
  readonly onRetryUnknownSend?: (() => void) | undefined;
  readonly onDismissSendRecovery?: (() => void) | undefined;
  readonly onApproveDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort: (effort: string | null) => void;
}

export function MobileChatScreen({
  data,
  controls,
  onOpenConnections,
  onRetryConnection,
  activeBot,
  overlay,
  composerDraft,
  sendPhase = "idle",
  sendErrorReason,
  canSend = true,
  canRetryUnknown = false,
  roomCoordinatorHint,
  selectedArtifactId,
  onSelectTab,
  onOpenOverlay,
  onCloseOverlay,
  onSelectBot,
  onSelectRoom,
  onSelectArtifact,
  onChangeDraft,
  onSendMessage,
  onRetryUnknownSend,
  onDismissSendRecovery,
  onApproveDecision,
  onSelectModel,
  onSelectEffort,
}: MobileChatScreenProps) {
  const gt = useGT();
  const { effortOptions, activeEffort } = useMobileEffortOptions(
    data.reasoningEffort,
    data.models.find((model) => model.isCurrent),
  );
  const activeConversation = data.activeConversation ?? null;
  const isRoom = activeConversation?.kind === "room";
  const targetTitle = activeConversation?.title ?? activeBot?.name ?? "Exodus";
  const targetAvatar =
    activeConversation?.kind === "main"
      ? activeConversation.avatar
      : activeConversation?.kind === "room"
        ? (activeConversation.memberAvatars[0]?.avatar ?? null)
        : (activeBot?.avatar ?? null);
  const clusterBots =
    activeConversation?.kind === "room" ? activeConversation.memberAvatars : undefined;
  const targetProject =
    activeConversation !== null
      ? activeConversation.projectName
      : (activeBot?.projectName ?? data.activeProjectName);
  const conversationPendingCount =
    activeConversation !== null ? activeConversation.pendingCount : data.pendingCards.length;
  const isRunning = activeConversation?.isRunning ?? activeBot?.isRunning ?? false;

  const hostConnectionState = data.hostConnectionState ?? "connected";
  const isHostConnected = hostConnectionState === "connected";

  const statusText = !isHostConnected
    ? data.hostStatusLabel
    : conversationPendingCount > 0
      ? gt("Approval 1/{count}", { count: conversationPendingCount })
      : isRunning
        ? gt("Running")
        : isRoom && activeConversation?.kind === "room"
          ? gt("{count} members", { count: activeConversation.memberAvatars.length })
          : data.artifacts.length > 0
            ? gt("Deliverables ready")
            : gt("Online");

  const isTyping = composerDraft.trim().length > 0 || composerDraft.includes("\n");
  const currentModel = data.models.find((m) => m.isCurrent) ?? null;
  const [diffArtifactId, setDiffArtifactId] = useState<string | null>(null);
  if (overlay !== "diff-stage" && diffArtifactId !== null) setDiffArtifactId(null);
  const diffArtifact = data.artifacts.find((artifact) => artifact.id === diffArtifactId) ?? null;
  const activeArtifact =
    selectedArtifactId === null
      ? (data.artifacts[0] ?? null)
      : (data.artifacts.find((artifact) => artifact.id === selectedArtifactId) ?? null);

  const resourceSummary =
    data.artifacts.length > 0
      ? gt("Artifacts · {title}", {
          title: data.artifacts[0]?.title ?? "",
        })
      : data.diffFiles.length > 0
        ? gt("Changes: {count} · {path}", {
            count: data.diffFiles.length,
            path: data.diffFiles[0]?.path ?? "",
          })
        : gt("Deliverables and changes in this conversation");
  const showResourceBar =
    data.artifacts.length > 0 ||
    data.diffFiles.length > 0 ||
    data.artifactHistory?.hasMore === true ||
    (data.artifactHistory?.phase === "error" && data.artifactHistory.canRetry) ||
    overlay === "artifact-sheet";

  const composerPlaceholder = isRoom
    ? activeConversation?.kind === "room" && activeConversation.coordinatorName
      ? gt("Reply to {roomName} ({coordinator} replies by default)...", {
          roomName: targetTitle,
          coordinator: activeConversation.coordinatorName,
        })
      : gt("Message {roomName}...", { roomName: targetTitle })
    : gt("Reply to {botName}...", { botName: targetTitle });

  const screenTag =
    overlay === "island-expanded"
      ? "04-companion-island-expanded"
      : overlay === "model-picker"
        ? "05-model-picker-sheet"
        : overlay === "artifact-sheet"
          ? "06-artifact-sheet"
          : isTyping
            ? "03-chat-composer-typing"
            : "02-chat-composer-idle";

  if (activeConversation?.conversationId == null) {
    return (
      <MobileNoConversation
        data={data}
        composerDraft={composerDraft}
        onSelectTab={onSelectTab}
        onRetryConnection={onRetryConnection}
        onOpenConnections={onOpenConnections}
      />
    );
  }

  return (
    <div
      data-mobile-slot="screen"
      data-stage="paper"
      data-mobile-screen={screenTag}
      data-conversation-kind={isRoom ? "room" : "main"}
    >
      <div
        aria-hidden={overlay === "island-expanded" || undefined}
        data-mobile-part={overlay === "island-expanded" ? "island-hidden" : undefined}
      >
        <MobileCompanionIslandBar
          botName={targetTitle}
          botAvatar={targetAvatar}
          clusterBots={clusterBots}
          statusText={statusText}
          statusDot={isHostConnected}
          leftIcon="back"
          rightIcon="settings"
          onLeftClick={() => onSelectTab("inbox")}
          onIslandClick={() => onOpenOverlay("island-expanded")}
          onRightClick={() => onOpenOverlay(isRoom ? "island-expanded" : "model-picker")}
        />
      </div>

      <main data-mobile-slot="scroll" data-mobile-part="chat-scroll">
        {isHostConnected &&
        data.composer &&
        data.composer.conversationId === null &&
        data.composer.draftText.trim().length > 0 ? (
          <p role="status">
            {gt(
              "The original conversation target is unavailable or unselected. Choose again; your draft is preserved.",
            )}
          </p>
        ) : null}
        {data.history?.loading ? <p role="status">{gt("Loading history…")}</p> : null}
        {data.history?.failed ? (
          <Button variant="outline" onClick={data.history.retry}>
            {gt("History failed to load, retry")}
          </Button>
        ) : data.history?.hasOlder ? (
          <Button
            variant="outline"
            disabled={data.history.loading}
            onClick={data.history.loadOlder}
          >
            {gt("Load earlier messages")}
          </Button>
        ) : null}
        {(data.timelineRows?.length ?? data.timelineItems.length) === 0 &&
        data.timelineItems.length === 0 ? (
          isHostConnected &&
          !data.history?.loading &&
          !data.history?.failed &&
          !data.history?.hasOlder ? (
            <ConversationEmptyState
              kind={isRoom ? "room" : "main"}
              botName={targetTitle}
              portrait={
                isRoom ? undefined : (
                  <NeighborAvatar
                    name={targetTitle}
                    avatar={targetAvatar}
                    variant="half-body"
                    surface="welcome"
                    size={132}
                    decorative
                  />
                )
              }
            />
          ) : !isHostConnected ? (
            <div data-mobile-slot="paper-card" data-mobile-part="mt-md">
              <div data-mobile-slot="title" data-mobile-part="mb-sm">
                {hostConnectionState === "unpaired"
                  ? gt("Primary host not paired")
                  : hostConnectionState === "connecting"
                    ? gt("Connecting to the primary host")
                    : gt("Primary host is offline")}
              </div>
              <div data-mobile-slot="body" data-mobile-part="body-compact">
                {hostConnectionState === "unpaired"
                  ? gt(
                      "Connect to the desktop primary host from Menu → Settings → Devices & connection by scanning or entering a pairing key.",
                    )
                  : hostConnectionState === "connecting"
                    ? gt(
                        "Connecting securely to the primary host. Assistants and messages will sync when connected.",
                      )
                    : gt(
                        "The desktop primary host is unreachable. Conversations will sync after it reconnects.",
                      )}
              </div>
            </div>
          ) : null
        ) : (
          <MobileTimeline
            key={controls?.scope ?? activeConversation?.conversationId ?? targetTitle}
            items={data.timelineItems}
            canonicalRows={data.timelineRows}
            isMainConversation={!isRoom}
            resolveRoomBotName={data.resolveRoomBotName}
            renderRichContentSlot={data.renderRichContentSlot}
            onOpenTimelineAnchor={data.onOpenTimelineAnchor}
            runtimeRequestStatusById={data.runtimeRequestStatusById}
            environmentId={
              data.timelineEnvironmentId === undefined
                ? (data.environmentId ?? null)
                : data.timelineEnvironmentId
            }
            renderRoomContent={data.renderRoomContent}
            onApproveDecision={onApproveDecision}
          />
        )}
      </main>

      {showResourceBar && (
        <MobilePureTextResourceBar
          text={resourceSummary}
          expanded={overlay === "artifact-sheet"}
          onClick={() =>
            overlay === "artifact-sheet" ? onCloseOverlay() : onOpenOverlay("artifact-sheet")
          }
        />
      )}

      <MobileDynamicComposer
        key={controls?.scope}
        controls={controls}
        value={composerDraft}
        placeholder={composerPlaceholder}
        sendPhase={sendPhase}
        sendErrorReason={sendErrorReason}
        canSend={canSend}
        canRetryUnknown={canRetryUnknown}
        roomCoordinatorHint={roomCoordinatorHint}
        onChange={onChangeDraft}
        onSend={onSendMessage}
        onRetryUnknown={onRetryUnknownSend}
        onDismissRecovery={onDismissSendRecovery}
      />

      <MobileUnframedBottomNav
        activeTab="chat"
        activeBot={activeBot}
        activeRoom={isRoom && clusterBots ? { name: targetTitle, members: clusterBots } : null}
        hasPending={data.pendingCards.length > 0}
        onSelectTab={onSelectTab}
      />

      <AnimatePresence initial={false}>
        {overlay === "island-expanded" ? (
          <MobileExpandedIslandOverlay
            key="island-expanded"
            data={data}
            title={targetTitle}
            avatar={targetAvatar}
            projectName={targetProject}
            statusText={statusText}
            currentModel={currentModel}
            activeEffortLabel={activeEffort.label}
            showModelCard={!isRoom}
            onSelectTab={onSelectTab}
            onOpenOverlay={onOpenOverlay}
            onCloseOverlay={onCloseOverlay}
            onSelectBot={onSelectBot}
            onSelectRoom={onSelectRoom}
          />
        ) : null}

        {overlay === "model-picker" && !isRoom ? (
          <MobileModelPickerSheet
            key="model-picker"
            models={data.models}
            catalogStatus={data.modelCatalogStatus}
            defaultModelLabel={data.defaultModelLabel}
            reasoningEffort={data.reasoningEffort}
            targetName={targetTitle}
            disabled={controls ? !controls.model?.enabled : false}
            effortOptions={effortOptions}
            activeEffort={activeEffort}
            onCloseOverlay={onCloseOverlay}
            onSelectModel={onSelectModel}
            onSelectEffort={onSelectEffort}
          />
        ) : null}

        {overlay === "artifact-sheet" ? (
          <MobileArtifactSheet
            key="artifact-sheet"
            controls={controls}
            data={data}
            targetName={targetTitle}
            activeArtifact={activeArtifact}
            composerDraft={composerDraft}
            sendPhase={sendPhase}
            sendErrorReason={sendErrorReason}
            canSend={canSend}
            canRetryUnknown={canRetryUnknown}
            onSelectArtifact={onSelectArtifact}
            onOpenArtifactDiff={(artifact) => {
              setDiffArtifactId(artifact.id);
              onOpenOverlay("diff-stage");
            }}
            onCloseOverlay={onCloseOverlay}
            onChangeDraft={onChangeDraft}
            onSendMessage={onSendMessage}
            onRetryUnknown={onRetryUnknownSend}
            onDismissRecovery={onDismissSendRecovery}
          />
        ) : null}

        {overlay === "diff-stage" ? (
          <MobileOverlayStage key="diff-stage" direction="right">
            <MobileDiffStageScreen
              data={data}
              botName={targetTitle}
              botProject={targetProject}
              artifact={diffArtifact}
              selectedArtifactOnly={diffArtifactId !== null}
              onOpenOverlay={onOpenOverlay}
              onCloseOverlay={onCloseOverlay}
            />
          </MobileOverlayStage>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function MobileAutomationApprovalControls({
  requestId,
  grants,
  canDeny,
  onDecision,
}: {
  readonly requestId: string;
  readonly grants: readonly MobileAutomationGrantOption[];
  readonly canDeny: boolean;
  readonly onDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState("");
  const grant =
    grants.length === 1 ? grants[0] : grants.find((candidate) => candidate.grantId === selectedId);

  return (
    <div data-mobile-part="approval-controls">
      {grants.length > 1 ? (
        <select
          aria-label={gt("Automation grant")}
          value={selectedId}
          data-mobile-part="grant-select"
          onChange={(event) => setSelectedId(event.currentTarget.value)}
        >
          <option value="">{gt("Choose an automation grant")}</option>
          {grants.map((candidate) => (
            <option key={candidate.grantId} value={candidate.grantId}>
              {candidate.grantId}
            </option>
          ))}
        </select>
      ) : null}
      {grants.length === 0 ? (
        <div data-mobile-part="grant-empty">
          {gt("An automation grant is required to approve this proposal")}
        </div>
      ) : null}
      <div data-mobile-part="approval-btn-row">
        {canDeny ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => onDecision(requestId, "decline")}
          >
            {gt("Deny")}
          </button>
        ) : null}
        <button
          type="button"
          data-mobile-slot="text-action"
          data-primary="true"
          disabled={!grant}
          onClick={() => {
            if (grant) onDecision(requestId, "accept", grant);
          }}
        >
          {gt("Allow & continue")}
        </button>
      </div>
    </div>
  );
}

function MobileTimeline({
  items,
  canonicalRows,
  isMainConversation,
  resolveRoomBotName,
  renderRichContentSlot,
  onOpenTimelineAnchor,
  runtimeRequestStatusById,
  environmentId,
  renderRoomContent,
  onApproveDecision,
}: {
  readonly items: MobileWorkspaceViewData["timelineItems"];
  readonly canonicalRows: MobileWorkspaceViewData["timelineRows"];
  readonly isMainConversation: boolean;
  readonly resolveRoomBotName: MobileWorkspaceViewData["resolveRoomBotName"];
  readonly renderRichContentSlot: MobileWorkspaceViewData["renderRichContentSlot"];
  readonly onOpenTimelineAnchor: MobileWorkspaceViewData["onOpenTimelineAnchor"];
  readonly runtimeRequestStatusById: MobileWorkspaceViewData["runtimeRequestStatusById"];
  readonly environmentId: import("@exodus/contracts/protocol/identity").EnvironmentId | null;
  readonly renderRoomContent: MobileWorkspaceViewData["renderRoomContent"];
  readonly onApproveDecision: MobileChatScreenProps["onApproveDecision"];
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const responder = useTimelineRuntimeRequestResponder(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const listRef = useRef<LegendListRef>(null);
  const [following, setFollowing] = useState(true);
  const [pendingAnchor, setPendingAnchor] = useState<TimelineAnchorTarget | null>(null);
  const indexFor = (target: TimelineAnchorTarget) =>
    canonicalRows?.findIndex((row) =>
      "roomMessageKey" in target
        ? row.kind === "room" && row.key === target.roomMessageKey
        : "anchorId" in target
          ? row.kind === "fork-anchor" && row.anchor.anchorId === target.anchorId
          : displayRowContainsItem(row, timelineItemKey(target)),
    ) ?? -1;
  const jumpTo = (index: number) => {
    setFollowing(false);
    listRef.current?.scrollToIndex({ index, viewPosition: 0.25, animated: !reduced });
  };
  const openAnchor = (target: TimelineAnchorTarget) => {
    const index = indexFor(target);
    if (index >= 0) {
      setPendingAnchor(null);
      jumpTo(index);
    } else if (onOpenTimelineAnchor) {
      setPendingAnchor(target);
      onOpenTimelineAnchor(target);
    }
  };
  const pendingIndex = pendingAnchor ? indexFor(pendingAnchor) : -1;
  const finishJump = useEffectEvent((index: number) => {
    jumpTo(index);
    setPendingAnchor(null);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scroll the existing virtualized list only when a requested history anchor arrives.
  useEffect(() => {
    if (pendingIndex < 0) return;
    const frame = requestAnimationFrame(() => finishJump(pendingIndex));
    return () => cancelAnimationFrame(frame);
  }, [pendingIndex]);

  const syncFollowing = () => {
    const viewport = listRef.current?.getScrollableNode();
    if (viewport && viewport.scrollHeight > viewport.clientHeight)
      setFollowing(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 24);
  };
  const renderRow = (item: (typeof items)[number]) => {
    if (item.kind === "user") {
      return (
        <div data-mobile-part="user-row">
          {item.text ? <div data-mobile-part="user-bubble">{item.text}</div> : null}
          <TimelineMessageAttachments
            attachments={item.attachments}
            environmentId={environmentId}
          />
        </div>
      );
    }

    if (item.kind === "system") {
      return <p data-mobile-part="system-note">{item.text}</p>;
    }

    if (item.kind === "approval" && item.approval) {
      const req = item.approval;
      return (
        <div data-request-kind="approval">
          <div data-slot="timeline-request-surface">
            <div data-mobile-part="row-between">
              <span data-slot="timeline-runtime-request-title">{req.title}</span>
              <span data-slot="timeline-runtime-request-app">{req.badge}</span>
            </div>
            <div data-slot="timeline-runtime-request-detail">
              <div data-slot="timeline-runtime-request-command" data-grant-kind={req.grantKind}>
                {req.command}
              </div>
            </div>
            {req.grantKind === "read" || req.grantKind === "work" ? (
              <p data-mobile-slot="meta" data-mobile-part="card-body-reset">
                {req.grantKind === "read"
                  ? gt("Allow the Bot to read and search files in this project.")
                  : gt(
                      "Allow the Bot to read and edit files in this project. Some actions still need separate approval.",
                    )}
              </p>
            ) : null}
            <div data-slot="timeline-runtime-request-actions">
              {req.grantKind ? (
                <div data-mobile-part="approval-btn-row">
                  <button
                    type="button"
                    disabled={!req.canApprove}
                    data-mobile-slot="text-action"
                    onClick={() => onApproveDecision(req.id, "decline")}
                  >
                    {gt("Deny")}
                  </button>
                  {req.allowOnce && (
                    <button
                      type="button"
                      disabled={!req.canApprove}
                      data-mobile-slot="text-action"
                      onClick={() => onApproveDecision(req.id, "accept")}
                    >
                      {gt("Allow only this time")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!req.canApprove}
                    data-mobile-slot="text-action"
                    data-primary="true"
                    onClick={() => onApproveDecision(req.id, "acceptAlways")}
                  >
                    {req.grantKind === "work"
                      ? gt("Allow edits and commands")
                      : req.grantKind === "read"
                        ? gt("Allow read-only access")
                        : gt("Allow host access")}
                  </button>
                </div>
              ) : req.automationGrants !== undefined ? (
                <MobileAutomationApprovalControls
                  requestId={req.id}
                  grants={req.automationGrants}
                  canDeny={req.canDeny ?? true}
                  onDecision={onApproveDecision}
                />
              ) : (
                <ApprovalChoices
                  request={{
                    options: [
                      { decision: "decline", label: gt("Deny") },
                      { decision: "accept", label: gt("Allow once") },
                    ],
                  }}
                  disabled={!req.canApprove}
                  onChoose={(decision) => onApproveDecision(req.id, decision)}
                />
              )}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div data-mobile-part="assistant-block">
        {item.authorName ? (
          <div data-mobile-part="assistant-author">
            <NeighborAvatar
              name={item.authorName}
              avatar={item.authorAvatar ?? null}
              variant="headshot"
              size={20}
              decorative
            />
            <span>{item.authorName}</span>
            {item.publicationStatus === "publishing" ? <span>· {gt("Replying…")}</span> : null}
          </div>
        ) : null}
        <MobileAssistantText item={item} />
        <TimelineMessageAttachments
          attachments={item.attachments}
          environmentId={environmentId}
          revealImages
        />
      </div>
    );
  };
  return (
    <>
      <LegendList<
        | import("~/domains/conversation/timeline/ConversationTimelineView").TimelineDisplayRow
        | MobileWorkspaceViewData["timelineItems"][number]
      >
        ref={listRef}
        data-mobile-part="timeline-list"
        aria-label={gt("Conversation timeline")}
        data={canonicalRows ?? items}
        estimatedItemSize={100}
        drawDistance={250}
        keyExtractor={(item) => ("key" in item ? item.key : item.id)}
        recycleItems={false}
        initialScrollAtEnd
        maintainVisibleContentPosition
        maintainScrollAtEnd={following}
        maintainScrollAtEndThreshold={0}
        onScrollCapture={syncFollowing}
        renderItem={({ item }) => (
          <div data-mobile-part="timeline-row">
            {"key" in item ? (
              <TimelineRow
                row={item}
                environmentId={environmentId}
                isMainConversation={isMainConversation}
                resolveRoomBotName={resolveRoomBotName}
                renderRoomContent={renderRoomContent}
                runtimeRequestStatusById={runtimeRequestStatusById}
                renderRichContentSlot={renderRichContentSlot}
                onOpenAnchor={openAnchor}
                onRespondRuntimeRequest={canOperate ? responder.respondToRuntimeRequest : undefined}
                onRespondApproval={canOperate ? responder.respondApproval : undefined}
                onRespondUserInput={canOperate ? responder.respondUserInput : undefined}
              />
            ) : (
              renderRow(item)
            )}
          </div>
        )}
      />
      {canonicalRows && items.length > 0 ? (
        <section aria-label={gt("Pending requests")} data-mobile-part="pending-requests">
          {items.map((item) => (
            <div key={item.id} data-mobile-part="timeline-row">
              {renderRow(item)}
            </div>
          ))}
        </section>
      ) : null}
      <AnimatePresence initial={false}>
        {!following ? (
          <motion.button
            key="jump-latest"
            type="button"
            data-mobile-part="jump-latest"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
            transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            onClick={() => {
              listRef.current?.scrollToEnd({ animated: false });
              setFollowing(true);
            }}
          >
            {gt("Jump to latest")}
          </motion.button>
        ) : null}
      </AnimatePresence>
    </>
  );
}

const IDLE_TEXT = Atom.make<string | null>(null);

function MobileAssistantText({
  item,
}: {
  readonly item: MobileWorkspaceViewData["timelineItems"][number];
}) {
  const text = useAtomValue(
    item.liveText
      ? environmentThreadDetails.assistantMessageTextAtom(item.liveText, item.liveText.itemId)
      : IDLE_TEXT,
  );
  const streaming = item.publicationStatus === "publishing";
  const stream = useSmoothedStreamText(text ?? item.text ?? "", streaming, true);
  return (
    <div data-mobile-part="assistant-text">
      <ChatMarkdown
        text={stream.text}
        rootRef={stream.rootRef}
        cwd={undefined}
        parseRawHtml={false}
        isStreaming={streaming}
      />
    </div>
  );
}
