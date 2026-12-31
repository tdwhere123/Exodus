import { ensureDefaultTimelineL1Cards } from "../rich-content/registerTimelineL1Cards";
import { MatterMessage } from "~/domains/work/matter/MatterTimeline";
import type {
  ForkAnchorL1,
  RoomMessage,
  TimelineHandoffDetails,
  TimelineWindowItem,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import { FileResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import type { ExecutionRuntimeRequest } from "@exodus/contracts/execution";
import type {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { T, useGT, useLocale } from "gt-react";
import { beginRoomReply } from "~/domains/interaction/composer/composerSendState";
import { Fragment, memo, useSyncExternalStore, type ReactNode } from "react";
import { GenericResourceCard } from "~/space/GenericResourceCard";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { InlineButton } from "~/ui/primitives/button";
import { TimelineHandoffDivider } from "../handoff/TimelineHandoffDivider";
import { FetchedRecordedEditDetail } from "../trace/TraceStepDetail";
import { TurnChangeCapsule } from "../handoff/TurnChangeCapsule";
import {
  RichComponentBoundary,
  RichComponentFallbackCard,
} from "../rich-content/registry/RichComponentBoundary";
import {
  defaultRichContentRegistry,
  type L1RichCardPayloadMap,
  type RichL1CardContext,
} from "../rich-content/registry/richContentRegistry";
import { mayHaveRoomDeliveries } from "../room/delivery/roomDeliverySource";
import { RoomDeliveryHistory } from "../room/delivery/ConnectedRoomDeliveryStrip";
import { ConnectedRoomInvitation } from "../room/connected/ConnectedRoomInvitation";
import { TurnToolTraceGroup } from "../trace/TurnToolTraceGroup";
import { RoomReplyAvatar } from "./live/RoomReplyAvatar";
import { RoomParentMessage } from "./message/RoomParentMessage";
import { TimelineRunNotice } from "./live/TimelineRunNotice";
import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondHandler,
  TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import {
  timelineItemKey,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
  type TimelineFileTarget,
} from "./timelineState";
import { TimelineMessage, MessageText, SmoothedChatMarkdown } from "./message/TimelineMessage";
export interface TimelineWorkerDelegationGroup {
  readonly bindingId: BindingId;
  readonly anchors: readonly WorkerDispatchAnchorL1[];
}

interface TimelineRowProps {
  readonly roomInk?:
    | { readonly messageId: RoomMessage["messageId"]; readonly duration: number }
    | undefined;
  readonly row: TimelineDisplayRow;
  readonly visible?: boolean | undefined;
  readonly latestKey?: string | undefined;
  readonly canRetryError?: boolean | undefined;
  readonly highlighted?: boolean | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly writableBindingId?: BindingId | undefined;
  readonly isMainConversation?: boolean;
  readonly onRestoreSegment?: (current: BindingId, destination: BindingId) => void;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly runtimeRequestStatusById?:
    | ReadonlyMap<RuntimeRequestId, ExecutionRuntimeRequest["status"]>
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
  readonly onRetryRun?:
    | ((item: TimelineWindowItem) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly selectedCommittedTurn?: TimelineWindowItem | null;
  readonly selectionConversationId?: ConversationId | undefined;
}

const isTimelineFileRef = Schema.is(FileResourceRef);

/** One layout boundary for Bot-produced artifacts attached to a timeline row.
 * The originating row remains authoritative; products never become fake messages. */
function TimelineProductFlow({ children }: { readonly children: ReactNode }) {
  return children == null || children === false ? null : (
    <div data-slot="timeline-product-flow">{children}</div>
  );
}

const TimelineProducts = memo(
  function TimelineProducts({
    items,
    render,
  }: {
    readonly items: readonly TimelineWindowItem[];
    readonly render: TimelineRowProps["renderRichContentSlot"];
  }) {
    if (!render) return null;
    const contents = items.flatMap((item) => {
      const child = render(item);
      return child == null || child === false
        ? []
        : [<Fragment key={timelineItemKey(item)}>{child}</Fragment>];
    });
    return contents.length ? <TimelineProductFlow>{contents}</TimelineProductFlow> : null;
  },
  (before, after) =>
    before.render === after.render &&
    before.items.length === after.items.length &&
    before.items.every((item, index) => item === after.items[index]),
);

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
  const visibility = useClientSettings((settings) => settings.toolCallVisibility);
  const sourceOf = (turnItemId: string) =>
    items.find((row) => row.item.id === turnItemId) ?? items[0]!;
  return (
    <>
      <TurnToolTraceGroup
        visibility={visibility}
        items={items.map((row) => row.item)}
        environmentId={environmentId}
        separator
        onOpenFile={onOpenFile && ((path) => onOpenFile({ item: items[0]!, path }))}
        onOpenHistoryLink={onOpenHistoryLink}
        onOpenDiff={
          onJumpToDiff && items.every((row) => row.projectId !== null && row.runId !== null)
            ? (target) =>
                onJumpToDiff({
                  item: sourceOf(target.item.id),
                  ...(target.path === undefined ? {} : { path: target.path }),
                })
            : undefined
        }
      />
      <TimelineProducts items={items} render={renderRichContentSlot} />
    </>
  );
}

ensureDefaultTimelineL1Cards(defaultRichContentRegistry);

const subscribeRichRegistry =
  typeof defaultRichContentRegistry.subscribe === "function"
    ? defaultRichContentRegistry.subscribe
    : () => () => {};

const getRichRegistryVersion =
  typeof defaultRichContentRegistry.getVersion === "function"
    ? defaultRichContentRegistry.getVersion
    : () => 0;

function buildForkAnchorActionHandler(
  onOpenForkLayer: ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void) | undefined,
): RichL1CardContext["onAction"] {
  if (!onOpenForkLayer) return undefined;
  return (action) => {
    if (
      typeof action === "object" &&
      action !== null &&
      "type" in action &&
      action.type === "open_fork_layer" &&
      "forkConversationId" in action &&
      "anchor" in action
    ) {
      onOpenForkLayer(action.forkConversationId as ConversationId, action.anchor as ForkAnchorL1);
    }
  };
}

function RegistryL1Card<Kind extends keyof L1RichCardPayloadMap & string>({
  componentId,
  card,
  context,
  resetValue,
}: {
  readonly componentId: string;
  readonly card: L1RichCardPayloadMap[Kind];
  readonly context: RichL1CardContext;
  readonly resetValue: unknown;
}) {
  useSyncExternalStore(subscribeRichRegistry, getRichRegistryVersion, getRichRegistryVersion);
  const resolution = defaultRichContentRegistry.resolveL1Card(card);

  let content: ReactNode;
  if (resolution.status === "ready") {
    const RenderL1 = resolution.render;
    content = <RenderL1 card={card} context={context} />;
  } else if (resolution.status === "resource_fallback") {
    content = (
      <GenericResourceCard
        resource={resolution.resource}
        manifest={resolution.manifest}
        reason={resolution.reason}
        onEnable={resolution.onEnable}
      />
    );
  } else {
    content = (
      <RichComponentFallbackCard
        componentId={componentId}
        originalKind={resolution.originalKind}
        reason={resolution.reason}
      />
    );
  }

  return (
    <RichComponentBoundary
      componentId={componentId}
      kind={card.kind}
      resetKeys={[componentId, card.kind, resetValue]}
    >
      {content}
    </RichComponentBoundary>
  );
}

export function TimelineRow({
  roomInk,
  row,
  visible = true,
  latestKey,
  canRetryError,
  highlighted,
  environmentId,
  resolveRoomBotName,
  runtimeRequestStatusById,
  onOpenAnchor,
  loadProjectHandoff,
  writableBindingId,
  isMainConversation,
  onRestoreSegment,
  onOpenHistoryLink,
  onJumpToDiff,
  onOpenFile,
  renderRichContentSlot,
  renderRoomContent,
  renderWorkerDelegationSlot,
  onOpenForkLayer,
  onRespondRuntimeRequest,
  onRetryRun,
  onRespondApproval,
  onRespondUserInput,
  selectedCommittedTurn,
  selectionConversationId,
}: TimelineRowProps) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  function restoreAction(current: BindingId, destination: BindingId | undefined) {
    return current === writableBindingId && destination !== undefined && onRestoreSegment
      ? () => onRestoreSegment(current, destination)
      : undefined;
  }
  switch (row.kind) {
    case "fork-anchor":
      return (
        <RegistryL1Card
          componentId={row.key}
          card={row.anchor}
          context={{
            environmentId,
            onAction: buildForkAnchorActionHandler(onOpenForkLayer),
          }}
          resetValue={row.anchor}
        />
      );
    case "worker-group":
      return (
        <RegistryL1Card
          componentId={row.key}
          card={{
            kind: "worker_group",
            bindingId: row.bindingId,
            anchors: row.anchors,
          }}
          context={{
            environmentId,
            renderWorkerDelegationSlot,
          }}
          resetValue={row.anchors}
        />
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
              onSwitchBack={
                handoff.kind === "matter-resume" && item
                  ? restoreAction(item.bindingId, item.contextTransferFrom)
                  : undefined
              }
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
          {item && item.item.type === "handoff" && (
            <TimelineProducts items={[item]} render={renderRichContentSlot} />
          )}
        </>
      );
    }
    case "changes": {
      const { item, fileCount, additions, deletions, files, recordedEdits } = row.changes;
      if (!onJumpToDiff && recordedEdits.length === 0) {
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
          recordedEdits={recordedEdits}
          renderRecordedEdit={
            environmentId
              ? (edit) => <FetchedRecordedEditDetail item={edit} environmentId={environmentId} />
              : undefined
          }
          canOpenFileDiff={(path) =>
            item.projectId !== null &&
            isTimelineFileRef({ kind: "file", projectId: item.projectId, path })
          }
          onOpenDiff={
            onJumpToDiff &&
            item.projectId !== null &&
            item.runId !== null &&
            item.item.status === "completed" &&
            item.item.threadId === item.threadId &&
            item.item.runId === item.runId
              ? (path) =>
                  onJumpToDiff(
                    path === undefined
                      ? { item }
                      : {
                          item: files.find((file) => file.path === path)?.source ?? item,
                          path,
                        },
                  )
              : undefined
          }
        />
      );
    }
    case "room": {
      const { message } = row;
      const authorLabel =
        message.author.kind === "bot"
          ? (resolveRoomBotName?.(message.author.botId) ?? gt("Unavailable member"))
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
            data-room-ink={roomInk?.messageId === message.messageId || undefined}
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
                {message.author.kind === "bot" &&
                  selectionConversationId &&
                  environmentId &&
                  (message.publicationStatus === "committed" ||
                    message.publicationStatus === "interrupted") && (
                    <InlineButton
                      tone="muted"
                      aria-label={
                        zh
                          ? gt("回复 {name}", { name: authorLabel })
                          : gt("Reply to {name}", { name: authorLabel })
                      }
                      onClick={() => {
                        if (visible)
                          beginRoomReply(environmentId, selectionConversationId, message);
                      }}
                    >
                      {zh ? gt("回复") : gt("Reply")}
                    </InlineButton>
                  )}
              </header>
            ) : null}
            {message.replyToMessageId !== null && (
              <RoomParentMessage
                key={JSON.stringify([environmentId, message.roomId, message.replyToMessageId])}
                environmentId={environmentId}
                roomId={message.roomId}
                messageId={message.replyToMessageId}
                visible={visible}
                onOpenAnchor={onOpenAnchor}
              />
            )}
            {message.bodyText ? (
              <MessageText
                conversationId={selectionConversationId}
                anchor={message.messageId}
                text={message.bodyText}
                label={messageLabel}
              >
                <SmoothedChatMarkdown
                  inkDuration={
                    roomInk?.messageId === message.messageId ? roomInk.duration : undefined
                  }
                  text={message.bodyText}
                  visible={visible}
                  environmentId={environmentId ?? undefined}
                  streaming={
                    message.author.kind === "user"
                      ? undefined
                      : message.publicationStatus === "publishing"
                  }
                />
              </MessageText>
            ) : null}
            <TimelineProductFlow>{renderRoomContent?.(message)}</TimelineProductFlow>
            {message.author.kind === "user" &&
              message.publicationStatus === "committed" &&
              environmentId !== null && (
                <ConnectedRoomInvitation environmentId={environmentId} message={message} />
              )}
            {message.publicationStatus === "interrupted" && (
              <span data-slot="conversation-timeline-author-status">
                <T>Interrupted</T>
              </span>
            )}
            {message.recordOnly && (
              <span data-slot="conversation-timeline-author-status">
                {zh ? gt("仅记录") : gt("Record only")}
              </span>
            )}
            {mayHaveRoomDeliveries(message) && environmentId !== null && (
              <RoomDeliveryHistory
                environmentId={environmentId}
                roomId={message.roomId}
                messageId={message.messageId}
              />
            )}
          </article>
          {message.publicationStatus === "committed" && message.bodyText?.trim() && (
            <MatterMessage
              key={message.sourceId + ":" + message.revision}
              source={{ sourceId: message.sourceId, revision: message.revision }}
              text={message.bodyText}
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
      const stoppedTo =
        isMainConversation && turn.type === "user_message"
          ? turn.contextTransferStoppedTo
          : undefined;
      const switchToTarget = restoreAction(item.bindingId, stoppedTo);
      return (
        <>
          {turn.type === "user_message" || turn.type === "assistant_message" ? (
            <TimelineMessage
              row={item}
              latestKey={latestKey}
              environmentId={environmentId}
              selectedCommittedTurn={selectedCommittedTurn}
              selectionConversationId={selectionConversationId}
              visible={visible}
            />
          ) : turn.type === "approval_request" || turn.type === "user_input_request" ? (
            <RegistryL1Card
              componentId={row.key}
              card={{
                kind: turn.type,
                row: item,
              }}
              context={{
                environmentId,
                runtimeRequestStatus: runtimeRequestStatusById?.get(turn.requestId),
                onRespondRuntimeRequest,
                onRespondApproval,
                onRespondUserInput,
              }}
              resetValue={item}
            />
          ) : turn.type === "secret_request" || turn.type === "link_request" ? (
            <RegistryL1Card
              componentId={row.key}
              card={{
                kind: turn.type,
                row: item,
              }}
              context={{ environmentId }}
              resetValue={item}
            />
          ) : (
            <TimelineRunNotice
              environmentId={environmentId}
              row={item}
              onRetryRun={onRetryRun}
              canRetry={canRetryError === true}
            />
          )}
          {stoppedTo !== undefined && (
            <div data-slot="conversation-timeline-notice" role="status">
              <span>
                {zh
                  ? gt("这条消息未自动接续到目标段。切换执行段不会重发消息。")
                  : gt("No automatic handoff. Switching segments won’t resend this message.")}
              </span>{" "}
              {switchToTarget && (
                <InlineButton onClick={switchToTarget}>
                  {zh ? gt("切到目标段") : gt("Switch to target segment")}
                </InlineButton>
              )}
            </div>
          )}
          <TimelineProducts items={[item]} render={renderRichContentSlot} />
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
