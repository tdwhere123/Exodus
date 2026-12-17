import { MessageActionTarget } from "../history/SelectedMessageActions";
import { MatterMessage } from "~/domains/work/matter/MatterTimeline";
import { FolderSimple } from "~/ui/icons";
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
import { Fragment, useSyncExternalStore, type ReactNode } from "react";

import {
  InlineSelectionRoot,
  messageInlineSelectionSource,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { ConnectedMessageReadAloud } from "~/domains/interaction/voice/playback/messageVoiceAction";
import { GenericResourceCard } from "~/space/GenericResourceCard";
import { useAssistantMessageText } from "~/environments/entities";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { InlineButton } from "~/ui/primitives/button";

import { TimelineHandoffDivider } from "../handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "../handoff/TurnChangeCapsule";
import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { HistoryCitationOrigin } from "../markdown/pipeline/markdownHostContext";
import { ensureDefaultTimelineL1Cards } from "../rich-content/registerTimelineL1Cards";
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
import { TurnToolTraceGroup } from "../trace/TurnToolTraceGroup";
import { TimelineMessageAttachments } from "./TimelineMessageAttachments";
import { RoomReplyAvatar } from "./live/RoomReplyAvatar";
import { useRoomReplyInk } from "./live/useStreamInk";
import { TimelineRunNotice } from "./live/TimelineRunNotice";
import { useSmoothedStreamText } from "./live/StreamTextSmoother";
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
    visible && streaming ? ref : null,
    visible && streaming ? row.turnItemId : undefined,
  );
  const rawText =
    item.type === "user_message" || item.type === "assistant_message"
      ? (liveText ?? (item.text || row.textPreview))
      : "";
  const stream = useSmoothedStreamText(rawText, streaming, visible);
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;

  const label = item.type === "user_message" ? gt("Your message") : gt("Assistant message");
  const selected =
    selectedCommittedTurn != null &&
    selectedCommittedTurn.turnItemId === row.turnItemId &&
    selectedCommittedTurn.bindingId === row.bindingId;
  return (
    <>
      <article
        data-slot="conversation-timeline-message"
        data-timeline-latest={latestKey}
        data-author={item.type === "user_message" ? "user" : "assistant"}
        data-selected={selected ? "true" : undefined}
        aria-label={label}
      >
        <TimelineMessageAttachments attachments={item.attachments} environmentId={environmentId} />
        {rawText ? (
          <MessageText
            conversationId={selectionConversationId}
            anchor={row.messageId || row.turnItemId}
            messageLocation={{ bindingId: row.bindingId, turnItemId: row.turnItemId }}
            text={rawText}
            label={label}
          >
            <ChatMarkdown
              cwd={undefined}
              threadRef={ref ?? undefined}
              environmentId={environmentId ?? undefined}
              text={stream.text}
              rootRef={stream.rootRef}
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
      {row.sourceRef && !streaming && rawText.trim() && (
        <MatterMessage
          key={row.sourceRef.sourceId + ":" + row.sourceRef.revision}
          source={row.sourceRef}
          text={rawText}
          selected={selected}
        />
      )}
      {selected && (
        <div
          data-slot="selected-message-tools"
          data-author={item.type === "user_message" ? "user" : "assistant"}
        >
          {row.runLocation && (
            <details
              key={row.turnItemId}
              onToggle={({ currentTarget }) => {
                if (currentTarget.open)
                  currentTarget
                    .closest("[data-slot=selected-message-tools]")
                    ?.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
            >
              <summary>
                <FolderSimple size={13} aria-hidden />
                {gt("Work location")}
              </summary>
              <dl data-slot="timeline-run-location">
                <dt>{gt("Accepted directory")}</dt>
                <dd>
                  <bdi>{row.runLocation.acceptedCwd ?? gt("Unknown")}</bdi>
                </dd>
                <dt>{gt("Run started in")}</dt>
                <dd>
                  {row.runLocation.started ? (
                    <bdi>
                      {row.runLocation.started.host} · {row.runLocation.started.cwd}
                    </bdi>
                  ) : (
                    gt("Unknown")
                  )}
                </dd>
              </dl>
            </details>
          )}
          <MessageActionTarget />
        </div>
      )}
    </>
  );
}

function SmoothedChatMarkdown({
  inkDuration,
  text,
  streaming,
  environmentId,
  visible,
}: {
  readonly text: string;
  readonly inkDuration?: number | undefined;
  readonly streaming: boolean | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly visible: boolean;
}) {
  const stream = useSmoothedStreamText(text, streaming === true, visible);
  useRoomReplyInk(stream.rootRef, inkDuration, text);
  return (
    <ChatMarkdown
      cwd={undefined}
      text={stream.text}
      rootRef={stream.rootRef}
      environmentId={environmentId}
      isStreaming={streaming}
    />
  );
}

function MessageText({
  conversationId,
  messageLocation,
  anchor,
  text,
  label,
  children,
}: {
  readonly conversationId: ConversationId | undefined;
  readonly anchor: string;
  readonly messageLocation?: Pick<TimelineWindowItem, "bindingId" | "turnItemId">;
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
        messageLocation,
        label,
        getText: () => text,
      })}
    >
      <HistoryCitationOrigin
        value={
          messageLocation
            ? { conversationId, ...messageLocation }
            : { conversationId, messageId: trimmed }
        }
      >
        {children}
      </HistoryCitationOrigin>
    </InlineSelectionRoot>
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
          onOpenDiff={(path) =>
            onJumpToDiff(
              path === undefined
                ? { item }
                : {
                    item: files.find((file) => file.path === path)?.source ?? item,
                    path,
                  },
            )
          }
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
              </header>
            ) : null}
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
            {renderRoomContent?.(message)}
            {message.publicationStatus === "interrupted" && (
              <span data-slot="conversation-timeline-author-status">
                <T>Interrupted</T>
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
            <TimelineRunNotice row={item} />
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
