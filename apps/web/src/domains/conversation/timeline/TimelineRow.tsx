import type {
  ForkAnchorL1,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import type {
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { T, useGT } from "gt-react";
import { Fragment, type ReactNode } from "react";

import { useAssistantMessageText } from "~/state/entities";
import { GitFork, Tag } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

import { ConnectedForkAnchorCard } from "../fork/connected/ConnectedForkAnchorCard";
import { TimelineHandoffDivider } from "../handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "../handoff/TurnChangeCapsule";
import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { ConnectedRoomDeliveryStrip } from "../room/delivery/ConnectedRoomDeliveryStrip";
import { TurnToolTraceGroup } from "../trace/TurnToolTraceGroup";
import { ConnectedTimelineLinkRequestCard } from "./requests/ConnectedTimelineLinkRequestCard";
import { TimelineLinkRequestCard } from "./requests/TimelineLinkRequestCard";
import {
  ConnectedTimelineSecretRequestCard,
  TimelineSecretRequestCard,
} from "./requests/TimelineSecretRequestCard";
import {
  mergeRuntimeRequestStatus,
  TimelineRuntimeRequestCard,
  type TimelineApprovalResponseInput,
  type TimelineRuntimeRequestRespondHandler,
  type TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import {
  timelineItemKey,
  timelineReadAnchor,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
  type TimelineFileTarget,
} from "./timelineState";

export interface TimelineWorkerDelegationGroup {
  readonly bindingId: BindingId;
  readonly anchors: readonly WorkerDispatchAnchorL1[];
}

interface TimelineRowProps {
  readonly row: TimelineDisplayRow;
  readonly latestKey?: string | undefined;
  readonly highlighted?: boolean | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly runtimeRequestStatusById?:
    | ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest["status"]>
    | undefined;
  readonly onOpenAnchor: (target: TimelineAnchorTarget) => void;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
  readonly onJumpToDiff?: ((target: TimelineDiffTarget) => void) | undefined;
  readonly onOpenFile?: ((target: TimelineFileTarget) => void) | undefined;
  readonly renderRichContentSlot?: ((item: TimelineWindowItem) => ReactNode) | undefined;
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
  onMarkChapterHere,
  onForkFromHere,
}: {
  readonly row: TimelineWindowItem;
  readonly latestKey: string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onMarkChapterHere: TimelineRowProps["onMarkChapterHere"];
  readonly onForkFromHere: TimelineRowProps["onForkFromHere"];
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

  const isCommitted = timelineReadAnchor(row) !== null;
  const canMarkChapter = isCommitted && onMarkChapterHere !== undefined;
  const canForkHere = isCommitted && onForkFromHere !== undefined && row.runId !== null;

  return (
    <article
      data-slot="conversation-timeline-message"
      data-timeline-latest={latestKey}
      data-author={item.type === "user_message" ? "user" : "assistant"}
      aria-label={item.type === "user_message" ? gt("Your message") : gt("Assistant message")}
    >
      <ChatMarkdown
        cwd={undefined}
        threadRef={ref ?? undefined}
        environmentId={environmentId ?? undefined}
        text={liveText ?? (item.text || row.textPreview)}
        isStreaming={streaming}
      />
      {canMarkChapter || canForkHere ? (
        <div data-slot="conversation-timeline-message-actions">
          {canMarkChapter ? (
            <button
              type="button"
              data-slot="timeline-message-action"
              data-action="mark-chapter"
              onClick={() => onMarkChapterHere(row)}
            >
              <Tag size={12} aria-hidden="true" />
              <span>
                <T>Mark chapter here</T>
              </span>
            </button>
          ) : null}
          {canForkHere ? (
            <button
              type="button"
              data-slot="timeline-message-action"
              data-action="fork-here"
              onClick={() => onForkFromHere(row)}
            >
              <GitFork size={12} aria-hidden="true" />
              <span>
                <T>Fork from here</T>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function TimelineRow({
  row,
  latestKey,
  highlighted,
  environmentId,
  resolveRoomBotName,
  runtimeRequestStatusById,
  onOpenAnchor,
  onOpenHistoryLink,
  onJumpToDiff,
  onOpenFile,
  renderRichContentSlot,
  renderWorkerDelegationSlot,
  onOpenForkLayer,
  onRespondRuntimeRequest,
  onRespondApproval,
  onRespondUserInput,
  onMarkChapterHere,
  onForkFromHere,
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
            <TimelineHandoffDivider {...handoff} />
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
      return (
        <>
          <article
            data-slot="conversation-timeline-message"
            data-author={message.author.kind}
            data-author-id={message.author.kind === "bot" ? message.author.botId : undefined}
            data-room-row-key={row.key}
            data-search-highlighted={highlighted ? "true" : undefined}
            data-timeline-latest={latestKey}
            aria-label={
              message.author.kind === "user"
                ? gt("Your message")
                : gt("Message from {author}", { author: authorLabel })
            }
          >
            {message.author.kind !== "user" ? (
              <header data-slot="conversation-timeline-author">
                <span data-slot="conversation-timeline-author-name">{authorLabel}</span>
                {message.publicationStatus === "interrupted" ? (
                  <span data-slot="conversation-timeline-author-status">
                    <T>Interrupted</T>
                  </span>
                ) : null}
              </header>
            ) : null}
            <ChatMarkdown
              cwd={undefined}
              text={message.bodyText}
              environmentId={environmentId ?? undefined}
              isStreaming={message.publicationStatus === "publishing"}
            />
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
      const requestVisibility = turn.threadId === item.threadId ? "local" : "inherited";
      return (
        <>
          {turn.type === "user_message" || turn.type === "assistant_message" ? (
            <Message
              row={item}
              latestKey={latestKey}
              environmentId={environmentId}
              onMarkChapterHere={onMarkChapterHere}
              onForkFromHere={onForkFromHere}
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
          ) : turn.type === "secret_request" ? (
            environmentId === null ? (
              <TimelineSecretRequestCard item={turn} visibility={requestVisibility} />
            ) : (
              <ConnectedTimelineSecretRequestCard
                item={turn}
                environmentId={environmentId}
                visibility={requestVisibility}
              />
            )
          ) : turn.type === "link_request" ? (
            environmentId === null ? (
              <TimelineLinkRequestCard
                item={turn}
                visibility={requestVisibility}
                linkedEnvironmentsOffered={false}
              />
            ) : (
              <ConnectedTimelineLinkRequestCard
                item={turn}
                environmentId={environmentId}
                visibility={requestVisibility}
              />
            )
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

export function TimelinePageButton({
  edge,
  pending,
  disabled,
  onLoad,
}: {
  readonly edge: "older" | "newer";
  readonly pending: string | null;
  readonly disabled: boolean;
  readonly onLoad: () => void;
}) {
  const loading = pending === edge;
  return (
    <div data-slot="conversation-timeline-page">
      <InlineButton tone="muted" disabled={disabled} onClick={onLoad}>
        {edge === "older" ? (
          loading ? (
            <T>Loading earlier messages…</T>
          ) : (
            <T>Load earlier messages</T>
          )
        ) : loading ? (
          <T>Loading later messages…</T>
        ) : (
          <T>Load later messages</T>
        )}
      </InlineButton>
    </div>
  );
}
