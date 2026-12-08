import type {
  ForkAnchorL1,
  RoomMessage,
  TimelineHandoffDetails,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import type {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { T, useGT } from "gt-react";
import { Fragment, type ReactNode } from "react";

import {
  InlineSelectionRoot,
  messageInlineSelectionSource,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { ConnectedMessageReadAloud } from "~/domains/interaction/voice/playback/messageVoiceAction";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { useAssistantMessageText } from "~/state/entities";
import { useExodusDomainProjection } from "~/state/exodus";
import { InlineButton } from "~/ui/primitives/button";

import { ConnectedForkAnchorCard } from "../fork/connected/ConnectedForkAnchorCard";
import { TimelineHandoffDivider } from "../handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "../handoff/TurnChangeCapsule";
import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { ConnectedRoomDeliveryStrip } from "../room/delivery/ConnectedRoomDeliveryStrip";
import { TurnToolTraceGroup } from "../trace/TurnToolTraceGroup";
import { TimelineMessageAttachments } from "./TimelineMessageAttachments";
import { TimelinePrivateRequestCard } from "./requests/TimelinePrivateRequestCard";
import {
  mergeRuntimeRequestStatus,
  TimelineRuntimeRequestCard,
  type TimelineApprovalResponseInput,
  type TimelineRuntimeRequestRespondHandler,
  type TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import {
  timelineItemKey,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
  type TimelineFileTarget,
} from "./timelineState";

function RoomReplyAvatar({
  botId,
  environmentId,
  displayName,
}: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly displayName: string;
}) {
  const { state } = useExodusDomainProjection(environmentId);
  return <NeighborAvatar avatar={state.bots[botId]?.avatar ?? null} name={displayName} size={24} />;
}

export interface TimelineWorkerDelegationGroup {
  readonly bindingId: BindingId;
  readonly anchors: readonly WorkerDispatchAnchorL1[];
}

interface TimelineRowProps {
  readonly row: TimelineDisplayRow;
  readonly visible?: boolean | undefined;
  readonly latestKey?: string | undefined;
  readonly highlighted?: boolean | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly runtimeRequestStatusById?:
    | ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest["status"]>
    | undefined;
  readonly onOpenAnchor: (
    target: TimelineAnchorTarget,
    options?: { readonly revealLoaded?: true },
  ) => void;
  readonly loadProjectHandoff?:
    | ((anchorId: AnchorId, signal: AbortSignal) => Promise<TimelineHandoffDetails | undefined>)
    | undefined;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
  readonly onJumpToDiff?: ((target: TimelineDiffTarget) => void) | undefined;
  readonly onOpenFile?: ((target: TimelineFileTarget) => void) | undefined;
  readonly renderRichContentSlot?: ((item: TimelineWindowItem) => ReactNode) | undefined;
  readonly renderRoomContent?: ((message: RoomMessage) => ReactNode) | undefined;
  readonly renderWorkerDelegationSlot?:
    | ((group: TimelineWorkerDelegationGroup) => ReactNode)
    | undefined;
  readonly onOpenForkLayer?:
    | ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void)
    | undefined;
  readonly onRespondRuntimeRequest?: TimelineRuntimeRequestRespondHandler | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onMarkChapterHere?: ((item: TimelineWindowItem) => void) | undefined;
  readonly onForkFromHere?: ((item: TimelineWindowItem) => void) | undefined;
  readonly selectedCommittedTurn?: TimelineWindowItem | null;
  readonly selectionConversationId?: ConversationId | undefined;
}

function ToolTraceRow({
  items,
  environmentId,
  onJumpToDiff,
  onOpenFile,
  onOpenHistoryLink,
  renderRichContentSlot,
}: {
  readonly items: readonly TimelineWindowItem[];
  readonly environmentId: EnvironmentId | null;
  readonly onJumpToDiff: TimelineRowProps["onJumpToDiff"];
  readonly onOpenFile: TimelineRowProps["onOpenFile"];
  readonly onOpenHistoryLink: TimelineRowProps["onOpenHistoryLink"];
  readonly renderRichContentSlot: TimelineRowProps["renderRichContentSlot"];
}) {
  const sourceOf = (turnItemId: string) =>
    items.find((row) => row.item.id === turnItemId) ?? items[0]!;
  return (
    <>
      <TurnToolTraceGroup
        items={items.map((row) => row.item)}
        environmentId={environmentId}
        separator
        onOpenFile={onOpenFile && ((path) => onOpenFile({ item: items[0]!, path }))}
        onOpenHistoryLink={onOpenHistoryLink}
        onOpenDiff={
          onJumpToDiff &&
          ((target) =>
            onJumpToDiff({
              item: sourceOf(target.item.id),
              ...(target.path === undefined ? {} : { path: target.path }),
            }))
        }
      />
      {renderRichContentSlot &&
        items.map((row) => (
          <Fragment key={timelineItemKey(row)}>{renderRichContentSlot(row)}</Fragment>
        ))}
    </>
  );
}

function Message({
  row,
  latestKey,
  environmentId,
  selectedCommittedTurn,
  selectionConversationId,
  visible,
}: {
  readonly row: TimelineWindowItem;
  readonly visible: boolean;
  readonly latestKey: string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly selectedCommittedTurn: TimelineRowProps["selectedCommittedTurn"];
  readonly selectionConversationId: ConversationId | undefined;
}) {
  const item = row.item;
  const gt = useGT();
  const ref = environmentId === null ? null : { environmentId, threadId: row.threadId };
  const streaming = item.type === "assistant_message" && item.streaming;
  const liveText = useAssistantMessageText(
    streaming ? ref : null,
    streaming ? row.turnItemId : undefined,
  );
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;

  const label = item.type === "user_message" ? gt("Your message") : gt("Assistant message");
  const selected =
    selectedCommittedTurn != null &&
    selectedCommittedTurn.turnItemId === row.turnItemId &&
    selectedCommittedTurn.bindingId === row.bindingId;
  return (
    <article
      data-slot="conversation-timeline-message"
      data-timeline-latest={latestKey}
      data-author={item.type === "user_message" ? "user" : "assistant"}
      data-selected={selected ? "true" : undefined}
      aria-label={label}
    >
      <TimelineMessageAttachments attachments={item.attachments} environmentId={environmentId} />
      {(liveText ?? (item.text || row.textPreview)) ? (
        <MessageText
          conversationId={selectionConversationId}
          anchor={row.messageId || row.turnItemId}
          text={liveText ?? (item.text || row.textPreview)}
          label={label}
        >
          <ChatMarkdown
            cwd={undefined}
            threadRef={ref ?? undefined}
            environmentId={environmentId ?? undefined}
            text={liveText ?? (item.text || row.textPreview)}
            isStreaming={item.type === "assistant_message" ? streaming : undefined}
          />
        </MessageText>
      ) : null}
      {item.type === "assistant_message" &&
      !streaming &&
      environmentId !== null &&
      item.text.trim() ? (
        <ConnectedMessageReadAloud
          environmentId={environmentId}
          bindingId={row.bindingId}
          conversationId={row.conversationId}
          threadId={row.threadId}
          generation={row.bindingGeneration}
          runId={row.runId}
          text={item.text}
          visible={visible}
        />
      ) : null}
    </article>
  );
}

function MessageText({
  conversationId,
  anchor,
  text,
  label,
  children,
}: {
  readonly conversationId: ConversationId | undefined;
  readonly anchor: string;
  readonly text: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const trimmed = anchor.trim();
  if (!conversationId || trimmed.length === 0 || text.trim().length === 0) return children;
  return (
    <InlineSelectionRoot
      source={messageInlineSelectionSource({
        conversationId,
        anchor: trimmed,
        label,
        getText: () => text,
      })}
    >
      {children}
    </InlineSelectionRoot>
  );
}

export function TimelineRow({
  row,
  visible = true,
  latestKey,
  highlighted,
  environmentId,
  resolveRoomBotName,
  runtimeRequestStatusById,
  onOpenAnchor,
  loadProjectHandoff,
  onOpenHistoryLink,
  onJumpToDiff,
  onOpenFile,
  renderRichContentSlot,
  renderRoomContent,
  renderWorkerDelegationSlot,
  onOpenForkLayer,
  onRespondRuntimeRequest,
  onRespondApproval,
  onRespondUserInput,
  selectedCommittedTurn,
  selectionConversationId,
}: TimelineRowProps) {
  const gt = useGT();
  switch (row.kind) {
    case "fork-anchor":
      return (
        <ConnectedForkAnchorCard
          anchor={row.anchor}
          environmentId={environmentId}
          onOpenForkLayer={onOpenForkLayer}
        />
      );
    case "worker-group":
      return (
        <>
          {renderWorkerDelegationSlot?.({ bindingId: row.bindingId, anchors: row.anchors }) ?? null}
        </>
      );
    case "handoff": {
      const { handoff, source, item } = row;
      return (
        <>
          {handoff.kind !== "chapter" && source ? (
            <TimelineHandoffDivider
              {...handoff}
              handoffItems={[
                {
                  id: row.key,
                  kind: "recent",
                  label: gt("Earlier message in the previous session"),
                  preview: source.preview,
                  onJumpToSource: () => onOpenAnchor(source.target),
                },
              ]}
            />
          ) : (
            <TimelineHandoffDivider
              {...handoff}
              {...(row.projectHandoffAnchorId !== undefined && loadProjectHandoff !== undefined
                ? {
                    projectDetail: {
                      anchorId: row.projectHandoffAnchorId,
                      load: loadProjectHandoff,
                      onJump: (target) => onOpenAnchor(target, { revealLoaded: true }),
                    },
                  }
                : {})}
            />
          )}
          {item && renderRichContentSlot?.(item)}
        </>
      );
    }
    case "changes": {
      const { item, fileCount, additions, deletions, files } = row.changes;
      if (!onJumpToDiff) {
        return (
          <p data-slot="conversation-timeline-notice">
            {fileCount === 1
              ? gt("1 file changed")
              : gt("{count} files changed", { count: fileCount })}
          </p>
        );
      }
      return (
        <TurnChangeCapsule
          fileCount={fileCount}
          additions={additions}
          deletions={deletions}
          files={files}
          onOpenDiff={(path) => onJumpToDiff({ item, ...(path === undefined ? {} : { path }) })}
        />
      );
    }
    case "room": {
      const { message } = row;
      const authorLabel =
        message.author.kind === "bot"
          ? (resolveRoomBotName?.(message.author.botId) ?? message.author.botId)
          : message.author.kind === "system"
            ? gt("System")
            : gt("You");
      const messageLabel =
        message.author.kind === "user"
          ? gt("Your message")
          : gt("Message from {author}", { author: authorLabel });
      return (
        <>
          <article
            data-slot="conversation-timeline-message"
            data-author={message.author.kind}
            data-author-id={message.author.kind === "bot" ? message.author.botId : undefined}
            data-room-row-key={row.key}
            data-search-highlighted={highlighted ? "true" : undefined}
            data-timeline-latest={latestKey}
            aria-label={messageLabel}
          >
            {message.author.kind !== "user" ? (
              <header data-slot="conversation-timeline-author">
                {message.author.kind === "bot" && (
                  <RoomReplyAvatar
                    botId={message.author.botId}
                    environmentId={environmentId}
                    displayName={authorLabel}
                  />
                )}
                <span data-slot="conversation-timeline-author-name">{authorLabel}</span>
                {message.publicationStatus === "interrupted" ? (
                  <span data-slot="conversation-timeline-author-status">
                    <T>Interrupted</T>
                  </span>
                ) : null}
              </header>
            ) : null}
            {message.bodyText ? (
              <MessageText
                conversationId={selectionConversationId}
                anchor={message.messageId}
                text={message.bodyText}
                label={messageLabel}
              >
                <ChatMarkdown
                  cwd={undefined}
                  text={message.bodyText}
                  environmentId={environmentId ?? undefined}
                  isStreaming={
                    message.author.kind === "user"
                      ? undefined
                      : message.publicationStatus === "publishing"
                  }
                />
              </MessageText>
            ) : null}
            {renderRoomContent?.(message)}
          </article>
          {message.author.kind === "user" && environmentId !== null && (
            <ConnectedRoomDeliveryStrip
              environmentId={environmentId}
              roomId={message.roomId}
              messageId={message.messageId}
            />
          )}
        </>
      );
    }
    case "trace":
      return (
        <ToolTraceRow
          items={row.items}
          environmentId={environmentId}
          onJumpToDiff={onJumpToDiff}
          onOpenFile={onOpenFile}
          onOpenHistoryLink={onOpenHistoryLink}
          renderRichContentSlot={renderRichContentSlot}
        />
      );
    case "item": {
      const { item } = row;
      const turn = item.item;
      return (
        <>
          {turn.type === "user_message" || turn.type === "assistant_message" ? (
            <Message
              row={item}
              latestKey={latestKey}
              environmentId={environmentId}
              selectedCommittedTurn={selectedCommittedTurn}
              selectionConversationId={selectionConversationId}
              visible={visible}
            />
          ) : turn.type === "approval_request" || turn.type === "user_input_request" ? (
            <TimelineRuntimeRequestCard
              row={item}
              runtimeRequestStatus={mergeRuntimeRequestStatus(
                runtimeRequestStatusById?.get(turn.requestId),
                item.runtimeRequestStatus,
              )}
              onRespondRuntimeRequest={onRespondRuntimeRequest}
              onRespondApproval={onRespondApproval}
              onRespondUserInput={onRespondUserInput}
            />
          ) : turn.type === "secret_request" || turn.type === "link_request" ? (
            <TimelinePrivateRequestCard row={item} environmentId={environmentId} />
          ) : (
            item.textPreview && <p data-slot="conversation-timeline-notice">{item.textPreview}</p>
          )}
          {renderRichContentSlot?.(item)}
        </>
      );
    }
  }
}

export function TimelineUnreadDivider({
  markAllRead,
  disabled,
}: {
  readonly markAllRead: () => void;
  readonly disabled: boolean;
}) {
  return (
    <div data-slot="conversation-timeline-unread">
      <span>
        <T>Unread messages</T>
      </span>
      <InlineButton tone="muted" onClick={markAllRead} disabled={disabled}>
        <T>Mark all read</T>
      </InlineButton>
    </div>
  );
}
