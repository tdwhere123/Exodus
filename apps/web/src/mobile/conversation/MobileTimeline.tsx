import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { ConversationId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { useEnvironmentScope } from "~/environments/access";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import {
  displayRowContainsItem,
  timelineItemKey,
  type TimelineAnchorTarget,
  TimelineRow,
  TimelineMessageAttachments,
  useTimelineRuntimeRequestResponder,
  useTimelineRequestArrival,
  useSmoothedStreamText,
  TimelineAcceptedSend,
  acceptedSendRows,
  useViewportReadCursor,
  isViewportReadTargetVisible,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { environmentThreadDetails } from "~/environments/threads";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { ApprovalChoices } from "~/domains/interaction/approval/ApprovalPrompt";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { useLegendListRef } from "~/ui/hooks/useLegendListRef";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import type { MobileAutomationGrantOption, MobileWorkspaceViewData } from "../mobileState";
import * as Cause from "effect/Cause";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";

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

export function MobileTimeline({
  conversationId,
  readContext,
  thinking = false,
  visible,
  items,
  canonicalRows,
  missingHandoffs,
  isMainConversation,
  resolveRoomBotName,
  renderRichContentSlot,
  onOpenTimelineAnchor,
  requestArrival,
  runtimeRequestStatusById,
  environmentId,
  renderRoomContent,
  onApproveDecision,
}: {
  readonly conversationId: ConversationId;
  readonly readContext: MobileWorkspaceViewData["readContext"];
  readonly thinking?: boolean;
  readonly visible: boolean;
  readonly items: MobileWorkspaceViewData["timelineItems"];
  readonly canonicalRows: MobileWorkspaceViewData["timelineRows"];
  readonly missingHandoffs: NonNullable<MobileWorkspaceViewData["acceptedHandoffs"]>["missing"];
  readonly isMainConversation: boolean;
  readonly resolveRoomBotName: MobileWorkspaceViewData["resolveRoomBotName"];
  readonly renderRichContentSlot: MobileWorkspaceViewData["renderRichContentSlot"];
  readonly onOpenTimelineAnchor: MobileWorkspaceViewData["onOpenTimelineAnchor"];
  readonly requestArrival?: MobileWorkspaceViewData["requestArrival"];
  readonly runtimeRequestStatusById: MobileWorkspaceViewData["runtimeRequestStatusById"];
  readonly environmentId: EnvironmentId | null;
  readonly renderRoomContent: MobileWorkspaceViewData["renderRoomContent"];
  readonly onApproveDecision: MobileWorkspaceActions["approveThreadDecision"];
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const responder = useTimelineRuntimeRequestResponder(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const listRef = useRef<LegendListRef>(null);
  const dispatchRead = useExodusDispatchCommand({ reportFailure: false });
  const currentRead =
    readContext &&
    readContext.environmentId === environmentId &&
    readContext.conversationId === conversationId
      ? readContext
      : undefined;
  const latestKey = currentRead?.target.latestKey ?? null;
  const readCursor = useViewportReadCursor(conversationId, {
    visible: visible && canOperate && currentRead !== undefined,
    isViewingHistory: currentRead?.isViewingHistory ?? true,
    latest: currentRead?.target.latest ?? null,
    committed: currentRead?.target.committed ?? null,
    canAdvanceCommitted: currentRead?.target.canAdvanceCommitted ?? false,
    isLatestInViewport: () =>
      Boolean(
        currentRead &&
        !currentRead.isReadBlocked() &&
        isViewportReadTargetVisible(listRef.current?.getScrollableNode(), currentRead.target),
      ),
    dispatch: async (envelope) => {
      if (!currentRead || !canOperate) throw new Error("No readable conversation");
      const result = await dispatchRead(currentRead.environmentId, envelope);
      if (result._tag === "Failure") throw Cause.squash(result.cause);
      return result.value;
    },
    requestId: newExodusRequestId,
  });
  const [following, setFollowing] = useState(true);
  useTimelineRequestArrival({
    snapshot: requestArrival,
    enabled:
      visible &&
      canOperate &&
      currentRead !== undefined &&
      !currentRead.isViewingHistory &&
      following &&
      !reduced,
    viewport: () => listRef.current?.getScrollableNode(),
  });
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
    if (viewport && viewport.clientHeight > 0)
      setFollowing(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 24);
    readCursor.refresh();
  };
  const attachViewportList = useLegendListRef(listRef, readCursor.refresh);
  const attachList = useStableCallback(attachViewportList);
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
  const acceptedRows = acceptedSendRows(missingHandoffs);
  return (
    <>
      <LegendList<
        | import("~/domains/conversation/timeline/ConversationTimelineView").TimelineDisplayRow
        | MobileWorkspaceViewData["timelineItems"][number]
        | (typeof acceptedRows)[number]
      >
        ref={attachList}
        data-mobile-part="timeline-list"
        aria-label={gt("Conversation timeline")}
        data={
          acceptedRows.length > 0
            ? [...(canonicalRows ?? items), ...acceptedRows]
            : (canonicalRows ?? items)
        }
        // A live receipt can change without changing the persisted timeline row.
        extraData={JSON.stringify(Array.from(runtimeRequestStatusById ?? []))}
        estimatedItemSize={100}
        drawDistance={250}
        keyExtractor={(item) => ("key" in item ? item.key : item.id)}
        recycleItems={false}
        initialScrollAtEnd
        maintainVisibleContentPosition
        maintainScrollAtEnd={following && !currentRead?.isViewingHistory}
        maintainScrollAtEndThreshold={0}
        onScrollCapture={syncFollowing}
        ListFooterComponent={
          visible && thinking && !currentRead?.isViewingHistory ? (
            <div data-mobile-part="timeline-row">
              <ComposerSurface.Activity surface="timeline" />
            </div>
          ) : undefined
        }
        renderItem={({ item }) => (
          <div
            data-mobile-part="timeline-row"
            data-timeline-row-key={
              "key" in item && item.kind !== "accepted-send" ? item.key : undefined
            }
          >
            {"kind" in item && item.kind === "accepted-send" ? (
              <TimelineAcceptedSend handoff={item.handoff} />
            ) : "key" in item ? (
              <TimelineRow
                row={item}
                latestKey={item.key === latestKey ? latestKey : undefined}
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
        {!following || currentRead?.isViewingHistory ? (
          <motion.button
            key="jump-latest"
            type="button"
            data-mobile-part="jump-latest"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
            transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            onClick={() => {
              setPendingAnchor(null);
              if (currentRead?.isViewingHistory) currentRead.returnToLatest();
              else listRef.current?.scrollToEnd({ animated: false });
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
