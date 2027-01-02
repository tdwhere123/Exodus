import { MobileNoConversation } from "../components/MobileNoConversation";
import { MobileChatEmptyState, useMobileChatWelcome } from "../components/MobileChatEmptyState";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { MobileTimeline } from "../conversation/MobileTimeline";
import { useGT } from "gt-react";

import { Button } from "~/ui/primitives/button";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";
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
    : !isRoom && data.mainFeedback
      ? data.mainFeedback.statusText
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
    ? gt("Message {roomName}...", { roomName: targetTitle })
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

  const { stageRef, missingHandoffs, emptyTimeline, historyPending, showWelcome } =
    useMobileChatWelcome(data, overlay);

  const timelineOwnsThinking = !isRoom && !emptyTimeline && isHostConnected;
  const timelineThinking =
    timelineOwnsThinking && (controls?.queues.some((entry) => entry.thinking) ?? false);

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
        data-welcome-portrait-target=""
        aria-hidden={overlay === "island-expanded" || undefined}
        data-mobile-part={overlay === "island-expanded" ? "island-hidden" : undefined}
      >
        <MobileCompanionIslandBar
          botName={targetTitle}
          botAvatar={targetAvatar}
          clusterBots={clusterBots}
          statusText={statusText}
          statusDot={isHostConnected && !data.mainFeedback}
          portraitActivity={isHostConnected ? data.mainFeedback?.activity : "static"}
          portraitReactionSource={
            isHostConnected && overlay === null && !data.readContext?.isViewingHistory
              ? data.mainFeedback?.reactionSource
              : null
          }
          hidePortrait={showWelcome}
          presenceState={isHostConnected ? data.mainFeedback?.state : "offline"}
          replying={isHostConnected && Boolean(data.mainFeedback?.replying)}
          leftIcon="back"
          rightIcon="settings"
          onLeftClick={() => onSelectTab("inbox")}
          onIslandClick={() => onOpenOverlay("island-expanded")}
          onRightClick={() => onOpenOverlay(isRoom ? "island-expanded" : "model-picker")}
        />
      </div>

      <main ref={stageRef} data-mobile-slot="scroll" data-mobile-part="chat-scroll">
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
        {isHostConnected && data.history?.loading ? (
          <p role="status">{gt("Loading history…")}</p>
        ) : null}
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
        {emptyTimeline ? (
          <MobileChatEmptyState
            hostConnectionState={hostConnectionState}
            historyPending={historyPending}
            kind={isRoom ? "room" : "main"}
            botName={targetTitle}
            avatar={targetAvatar}
          />
        ) : (
          <MobileTimeline
            key={JSON.stringify([
              data.environmentId,
              activeConversation.conversationId,
              controls?.scope,
            ])}
            conversationId={ConversationId.make(activeConversation.conversationId)}
            readContext={data.readContext}
            thinking={timelineThinking}
            visible={isHostConnected && overlay === null}
            items={data.timelineItems}
            canonicalRows={data.timelineRows}
            missingHandoffs={missingHandoffs}
            isMainConversation={!isRoom}
            resolveRoomBotName={data.resolveRoomBotName}
            renderRichContentSlot={data.renderRichContentSlot}
            onOpenTimelineAnchor={data.onOpenTimelineAnchor}
            requestArrival={data.requestArrival}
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
        timelineOwnsThinking={timelineOwnsThinking}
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
