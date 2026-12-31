import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { CheckCircle, Clock, Wrench } from "@phosphor-icons/react";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { useGT, useLocale } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import {
  TimelineMessageAttachments,
  useSmoothedStreamText,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { environmentThreadDetails } from "~/environments/threads";
import { Button } from "~/ui/primitives/button";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";
import { WorkLogBlock, WorkLogList, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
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
import { MobileRoomDeliveries } from "../components/MobileRoomDeliveries";
import { MobileArtifactSheet } from "./MobileArtifactSheet";
import { MobileDiffStageScreen } from "./MobileDiffStageScreen";
import { MobileExpandedIslandOverlay } from "./MobileExpandedIslandOverlay";
import { MobileModelPickerSheet, useMobileEffortOptions } from "./MobileModelPickerSheet";

export interface MobileChatScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly controls?: MobileWorkspaceActions["composerControls"];
  readonly activeBot: MobileBotSummary | null;
  readonly overlay: MobileOverlay;
  readonly composerDraft: string;
  readonly sendPhase?: MobileComposerSendPhase | undefined;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend?: boolean | undefined;
  readonly canRetryUnknown?: boolean | undefined;
  readonly roomCoordinatorHint?: string | null | undefined;
  readonly selectedArtifactIndex: number;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectRoom?: ((roomId: string) => void) | undefined;
  readonly onSelectArtifact: (index: number) => void;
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
  activeBot,
  overlay,
  composerDraft,
  sendPhase = "idle",
  sendErrorReason,
  canSend = true,
  canRetryUnknown = false,
  roomCoordinatorHint,
  selectedArtifactIndex,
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
  const { effortOptions, activeEffort } = useMobileEffortOptions(data.reasoningEffort);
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
      ? gt("待批 1/{count}", { count: conversationPendingCount })
      : isRunning
        ? gt("运行中")
        : isRoom && activeConversation?.kind === "room"
          ? gt("{count} 位成员", { count: activeConversation.memberAvatars.length })
          : data.artifacts.length > 0
            ? gt("产物就绪")
            : gt("在线");

  const isTyping = composerDraft.trim().length > 0 || composerDraft.includes("\n");
  const currentModel = data.models.find((m) => m.isCurrent) ?? null;
  const activeArtifact = data.artifacts[selectedArtifactIndex] ?? data.artifacts[0] ?? null;

  const resourceSummary =
    data.artifacts.length > 0
      ? gt("{count} 份产物 · {title}", {
          count: data.artifacts.length,
          title: data.artifacts[0]?.title ?? "",
        })
      : data.diffFiles.length > 0
        ? gt("{count} 份变更 · {path}", {
            count: data.diffFiles.length,
            path: data.diffFiles[0]?.path ?? "",
          })
        : gt("当前会话产物与变更");

  const composerPlaceholder = isRoom
    ? activeConversation?.kind === "room" && activeConversation.coordinatorName
      ? gt("回复 {roomName}（默认由 {coordinator} 接话）...", {
          roomName: targetTitle,
          coordinator: activeConversation.coordinatorName,
        })
      : gt("在 {roomName} 中发言...", { roomName: targetTitle })
    : gt("回复 {botName}...", { botName: targetTitle });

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
        !activeConversation &&
        data.composer.draftText.trim().length > 0 ? (
          <p role="status">{gt("原交流对象不可用或尚未选择，请重新选择。草稿仍保留。")}</p>
        ) : null}
        {data.history?.loading ? <p role="status">{gt("正在加载历史…")}</p> : null}
        {data.history?.failed ? (
          <Button variant="outline" onClick={data.history.retry}>
            {gt("历史加载失败，重试")}
          </Button>
        ) : data.history?.hasOlder ? (
          <Button
            variant="outline"
            disabled={data.history.loading}
            onClick={data.history.loadOlder}
          >
            {gt("加载更早的消息")}
          </Button>
        ) : null}
        {data.timelineItems.length === 0 ? (
          <div data-mobile-slot="paper-card" data-mobile-part="mt-md">
            <div data-mobile-slot="title" data-mobile-part="mb-sm">
              {!isHostConnected
                ? hostConnectionState === "unpaired"
                  ? gt("尚未配对主主机")
                  : hostConnectionState === "connecting"
                    ? gt("正在连接主主机")
                    : gt("主主机当前离线")
                : !activeConversation && !activeBot
                  ? gt("尚未选择交流对象")
                  : isRoom
                    ? gt("在 {roomName} 开始协作", { roomName: targetTitle })
                    : gt("与 {botName} 开始对话", { botName: targetTitle })}
            </div>
            <div data-mobile-slot="body" data-mobile-part="body-compact">
              {!isHostConnected
                ? hostConnectionState === "unpaired"
                  ? gt("请先在「菜单 → 设置 → 设备与连接」扫码或输入配对密钥连接桌面端主主机。")
                  : hostConnectionState === "connecting"
                    ? gt("正在建立与主主机的加密连接，连接完成后将自动同步助手与消息。")
                    : gt("桌面端主主机当前不可达，恢复在线后将自动重连并同步对话。")
                : !activeConversation && !activeBot
                  ? gt("请从 Bot 名录选择一位助手，或点击顶部灵动岛切换对话。")
                  : isRoom
                    ? gt("发送消息或使用 @ 点名房间成员，各成员的传递与回复将在此呈现。")
                    : gt("输入指令即可开始协作，文件变更与审批请求将在此时间线中呈现。")}
            </div>
          </div>
        ) : (
          <MobileTimeline
            key={controls?.scope ?? activeConversation?.conversationId ?? targetTitle}
            items={data.timelineItems}
            environmentId={data.environmentId ?? null}
            renderRoomContent={data.renderRoomContent}
            roomMessages={data.roomMessages}
            onApproveDecision={onApproveDecision}
          />
        )}
      </main>

      <MobilePureTextResourceBar
        text={resourceSummary}
        expanded={overlay === "artifact-sheet"}
        onClick={() =>
          overlay === "artifact-sheet" ? onCloseOverlay() : onOpenOverlay("artifact-sheet")
        }
      />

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
            selectedArtifactIndex={selectedArtifactIndex}
            activeArtifact={activeArtifact}
            composerDraft={composerDraft}
            sendPhase={sendPhase}
            sendErrorReason={sendErrorReason}
            canSend={canSend}
            canRetryUnknown={canRetryUnknown}
            onSelectArtifact={onSelectArtifact}
            onOpenOverlay={onOpenOverlay}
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
          aria-label={gt("自动化授权")}
          value={selectedId}
          data-mobile-part="grant-select"
          onChange={(event) => setSelectedId(event.currentTarget.value)}
        >
          <option value="">{gt("选择自动化授权")}</option>
          {grants.map((candidate) => (
            <option key={candidate.grantId} value={candidate.grantId}>
              {candidate.grantId}
            </option>
          ))}
        </select>
      ) : null}
      {grants.length === 0 ? (
        <div data-mobile-part="grant-empty">{gt("需要自动化授权才能批准此提议")}</div>
      ) : null}
      <div data-mobile-part="approval-btn-row">
        {canDeny ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => onDecision(requestId, "decline")}
          >
            {gt("拒绝")}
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
          {gt("允许并继续")}
        </button>
      </div>
    </div>
  );
}

function MobileTimeline({
  items,
  environmentId,
  renderRoomContent,
  roomMessages,
  onApproveDecision,
}: {
  readonly items: MobileWorkspaceViewData["timelineItems"];
  readonly environmentId: import("@exodus/contracts/protocol/identity").EnvironmentId | null;
  readonly renderRoomContent: MobileWorkspaceViewData["renderRoomContent"];
  readonly roomMessages: MobileWorkspaceViewData["roomMessages"];
  readonly onApproveDecision: MobileChatScreenProps["onApproveDecision"];
}) {
  const gt = useGT();
  const english = useLocale().startsWith("en");
  const reduced = useExodusReducedMotion();
  const listRef = useRef<LegendListRef>(null);
  const [following, setFollowing] = useState(true);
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
          {roomMessages?.[item.id] ? renderRoomContent?.(roomMessages[item.id]!) : null}
          <MobileRoomDeliveries item={item} />
        </div>
      );
    }

    if (item.kind === "system") {
      return <p data-mobile-part="system-note">{item.text}</p>;
    }

    if (item.kind === "worklog" && item.workRows && item.workRows.length > 0) {
      return (
        <WorkLogBlock layout="standalone">
          <WorkLogList>
            {item.workRows.map((row) => (
              <WorkLogRow
                key={row.id}
                icon={
                  row.icon === "wrench" ? (
                    <Wrench size={14} weight="regular" />
                  ) : row.icon === "check" ? (
                    <CheckCircle size={14} weight="fill" data-mobile-part="accent-icon" />
                  ) : (
                    <Clock size={14} weight="regular" />
                  )
                }
                label={<span data-mobile-part="worklog-label">{row.label}</span>}
              />
            ))}
          </WorkLogList>
        </WorkLogBlock>
      );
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
            <div data-slot="timeline-runtime-request-actions">
              {req.grantKind ? (
                <div data-mobile-part="approval-btn-row">
                  <button
                    type="button"
                    disabled={!req.canApprove}
                    data-mobile-slot="text-action"
                    onClick={() => onApproveDecision(req.id, "decline")}
                  >
                    {gt("拒绝")}
                  </button>
                  {req.allowOnce && (
                    <button
                      type="button"
                      disabled={!req.canApprove}
                      data-mobile-slot="text-action"
                      onClick={() => onApproveDecision(req.id, "accept")}
                    >
                      {gt("仅允许本次")}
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
                      ? gt("允许编辑和执行命令")
                      : req.grantKind === "read"
                        ? gt("允许只读")
                        : gt("允许访问主机")}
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
                      { decision: "acceptForSession", label: gt("本次会话允许") },
                      { decision: "decline", label: gt("拒绝") },
                      { decision: "accept", label: gt("允许并继续") },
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
            {item.publicationStatus === "publishing" ? <span>· {gt("回复中…")}</span> : null}
          </div>
        ) : null}
        <MobileAssistantText item={item} />
        <TimelineMessageAttachments
          attachments={item.attachments}
          environmentId={environmentId}
          revealImages
        />
        {roomMessages?.[item.id] ? renderRoomContent?.(roomMessages[item.id]!) : null}
      </div>
    );
  };
  return (
    <>
      <LegendList
        ref={listRef}
        data-mobile-part="timeline-list"
        aria-label={gt("Conversation timeline")}
        data={items}
        estimatedItemSize={100}
        drawDistance={250}
        keyExtractor={(item) => item.id}
        recycleItems={false}
        initialScrollAtEnd
        maintainVisibleContentPosition
        maintainScrollAtEnd={following}
        maintainScrollAtEndThreshold={0}
        onScrollCapture={syncFollowing}
        renderItem={({ item }) => <div data-mobile-part="timeline-row">{renderRow(item)}</div>}
      />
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
            {english ? gt("Jump to latest") : gt("回到最新")}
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
