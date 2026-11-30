import { useAtomValue } from "@effect/atom-react";
import {
  selectConversationReadCursor,
  selectConversationReadState,
  selectRoomTimelineMessages,
  selectSegmentBindingsForConversation,
} from "@exodus/client-runtime/conversation";
import { threadKey, parseThreadKey } from "@exodus/client-runtime/protocol/identity";
import type {
  ConversationReadState,
  RoomMessage,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  type ConversationId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { useLegendListRef } from "~/hooks/useLegendListRef";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useProjects } from "~/state/entities";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import { environmentThreadDetails } from "~/state/threads";
import { ArrowDown, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { InlineButton } from "~/ui/primitives/button";

import { TimelineRow, TimelineUnreadDivider } from "./TimelineRow";
import { useViewportReadCursor } from "./readCursorController";
import { type TimelineQueries, useTimelineQueries } from "./timelineQueries";
import {
  buildTimelineRows,
  compareTimelineItems,
  readAnchorKey,
  roomReadAnchor,
  roomTimelineRows,
  timelineItemKey,
  timelineReadAnchor,
  withTimelineViewport,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
} from "./timelineState";
import { useTimelineWindow, type TimelineLiveItems } from "./useTimelineWindow";
import "./timeline.css";

type TimelineSource =
  | { readonly kind: "loading" | "error" }
  | { readonly kind: "room"; readonly messages: readonly RoomMessage[] }
  | {
      readonly kind: "native";
      readonly queries: TimelineQueries;
      readonly liveItems?: TimelineLiveItems;
      readonly projectName?: (projectId: TimelineWindowItem["projectId"]) => string | undefined;
    };

interface ConversationTimelineContentProps {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  readonly source: TimelineSource;
  readonly readState: ConversationReadState | null;
  readonly dispatch: (envelope: CommandEnvelope) => Promise<CommandReceipt>;
  readonly requestId: () => string;
  readonly headerSlot?: ReactNode;
  readonly composerSlot?:
    | ReactNode
    | ((controls: { readonly notifyUserSent: () => void }) => ReactNode);
  readonly branchRailSlot?:
    | ReactNode
    | ((controls: {
        readonly openAnchor: (target: TimelineAnchorTarget) => void;
        readonly isViewingHistory: boolean;
      }) => ReactNode);
  readonly renderRichContentSlot?: (item: TimelineWindowItem) => ReactNode;
  readonly onJumpToDiff?: (target: TimelineDiffTarget) => void;
  readonly onOpenAnchor?: (target: TimelineAnchorTarget) => void;
}

type FeedRow = TimelineDisplayRow | { readonly kind: "unread"; readonly key: "unread" };
const noProjectName = () => undefined;
const viewabilityConfig = { itemVisiblePercentThreshold: 0 };
const feedRowKey = (row: FeedRow) => row.key;

function viewportAtEnd(viewport: HTMLElement) {
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
}

function rowIsOnScreen(node: HTMLElement, viewport: HTMLElement) {
  const row = node.getBoundingClientRect();
  const clip = viewport.getBoundingClientRect();
  return (
    node.checkVisibility?.() !== false &&
    Math.min(row.bottom, clip.bottom, window.innerHeight) > Math.max(row.top, clip.top, 0) &&
    Math.min(row.right, clip.right, window.innerWidth) > Math.max(row.left, clip.left, 0)
  );
}

export function ConversationTimelineContent(props: ConversationTimelineContentProps) {
  return (
    <MountedTimeline {...props} key={JSON.stringify([props.environmentId, props.conversationId])} />
  );
}

function MountedTimeline({
  conversationId,
  environmentId,
  visible,
  source,
  readState,
  dispatch,
  requestId,
  headerSlot,
  composerSlot,
  branchRailSlot,
  renderRichContentSlot,
  onJumpToDiff,
  onOpenAnchor,
}: ConversationTimelineContentProps) {
  const gt = useGT();
  const committed = readState?.cursor ?? null;
  const history = useTimelineWindow({
    conversationId,
    enabled: source.kind === "native",
    visible,
    queries: source.kind === "native" ? source.queries : undefined,
    liveItems: source.kind === "native" ? source.liveItems : undefined,
    committed,
  });
  const [roomScrollVersion, setRoomScrollVersion] = useState(0);
  const scrollVersion = source.kind === "room" ? roomScrollVersion : history.scrollVersion;
  const [position, setPosition] = useState({ version: 0, atEnd: true });
  const atEnd = position.version === scrollVersion ? position.atEnd : true;
  const baseWindow = history.window;
  const liveItems = source.kind === "native" ? source.liveItems : undefined;
  const items = liveItems
    ? baseWindow.items.map((row) => {
        const live = liveItems.get(timelineItemKey(row));
        return live &&
          DateTime.toEpochMillis(live.updatedAt) > DateTime.toEpochMillis(row.item.updatedAt)
          ? { ...row, item: live }
          : row;
      })
    : baseWindow.items;
  const timeline = withTimelineViewport({ ...baseWindow, items }, atEnd);

  const roomMessages = source.kind === "room" ? source.messages : [];
  const latestRoom = roomMessages.findLast((message) => roomReadAnchor(message) !== null);
  const latestItem = items.findLast((item) => timelineReadAnchor(item) !== null);
  const latest =
    source.kind === "room"
      ? latestRoom
        ? roomReadAnchor(latestRoom)
        : null
      : source.kind === "native" && latestItem
        ? timelineReadAnchor(latestItem)
        : null;
  const latestKey = latest ? readAnchorKey(latest) : null;
  const committedItem =
    committed?.kind === "timeline_item"
      ? (items.find((item) => timelineItemKey(item) === readAnchorKey(committed)) ??
        history.cursorItem)
      : null;
  const isNewerThanCommitted =
    latest?.kind === "room_seq" && committed?.kind === "room_seq"
      ? latest.roomId === committed.roomId && latest.seq > committed.seq
      : Boolean(latestItem && committedItem && compareTimelineItems(latestItem, committedItem) > 0);

  const listRef = useRef<LegendListRef | null>(null);
  const readCursor = useViewportReadCursor(conversationId, {
    visible,
    isViewingHistory: timeline.isViewingHistory,
    latest,
    committed,
    isNewerThanCommitted,
    isLatestInViewport: () => {
      if (source.kind === "native" && history.isReadBlocked()) return false;
      const viewport = listRef.current?.getScrollableNode();
      const row = viewport?.querySelector<HTMLElement>("[data-timeline-latest]");
      return Boolean(
        viewport &&
        row &&
        row.dataset.timelineLatest === latestKey &&
        viewportAtEnd(viewport) &&
        rowIsOnScreen(row, viewport),
      );
    },
    dispatch,
    requestId,
  });

  function measureViewport() {
    const viewport = listRef.current?.getScrollableNode();
    if (!viewport || viewport.clientHeight === 0) return;
    const atEndNow = viewportAtEnd(viewport);
    setPosition((previous) =>
      previous.version === scrollVersion && previous.atEnd === atEndNow
        ? previous
        : { version: scrollVersion, atEnd: atEndNow },
    );
    readCursor.refresh();
  }
  const attachList = useLegendListRef(listRef, measureViewport);

  const [markingAll, setMarkingAll] = useState(false);
  const [markAllFailed, setMarkAllFailed] = useState(false);
  async function markAllRead() {
    setMarkingAll(true);
    const result = await readCursor.markAllRead();
    setMarkingAll(false);
    setMarkAllFailed(result === false);
  }

  function openAnchor(target: TimelineAnchorTarget) {
    if (!visible || source.kind !== "native") return;
    void history.run({ kind: "jump", target });
    readCursor.refresh();
    onOpenAnchor?.(target);
  }

  function returnToLatest() {
    if (source.kind === "room") setRoomScrollVersion((version) => version + 1);
    else void history.run({ kind: "latest" });
  }

  const displayRows =
    source.kind === "room"
      ? roomTimelineRows(roomMessages)
      : source.kind === "native"
        ? buildTimelineRows(timeline, source.projectName ?? noProjectName)
        : [];
  const unreadKey = readState?.firstUnreadAnchor
    ? readAnchorKey(readState.firstUnreadAnchor)
    : null;
  const showUnread = (readState?.unreadCount ?? 0) > 0;
  const unreadInWindow = showUnread && displayRows.some((row) => row.key === unreadKey);
  const rows: FeedRow[] = displayRows.flatMap((row): FeedRow[] =>
    unreadInWindow && row.key === unreadKey ? [{ kind: "unread", key: "unread" }, row] : [row],
  );
  const anchoredItem =
    timeline.anchoredTargetDisplayOrder === null
      ? undefined
      : items.find((item) => item.displayOrder === timeline.anchoredTargetDisplayOrder);
  const anchorIndex = anchoredItem
    ? rows.findIndex((row) => row.key === timelineItemKey(anchoredItem))
    : -1;
  const hasError = source.kind === "error" || history.failed !== null;
  const loading =
    source.kind === "loading" || (source.kind === "native" && !history.ready && !hasError);
  const state = hasError
    ? "error"
    : loading
      ? "loading"
      : timeline.mode === "anchored"
        ? "history-anchored"
        : rows.length === 0
          ? "empty"
          : "normal";

  return (
    <div data-slot="conversation-timeline" data-timeline-state={state}>
      {headerSlot}
      {hasError && (
        <div
          data-slot={rows.length ? "conversation-timeline-page" : "conversation-timeline-state"}
          role="alert"
        >
          <WarningCircle size={16} aria-hidden="true" />
          <span>
            <T>Could not load the conversation.</T>
          </span>
          {history.failed && (
            <InlineButton
              onClick={() => {
                if (history.failed) void history.run(history.failed);
              }}
            >
              <T>Retry</T>
            </InlineButton>
          )}
        </div>
      )}
      {showUnread && !unreadInWindow && (
        <TimelineUnreadDivider
          markAllRead={() => void markAllRead()}
          disabled={markingAll || !visible}
        />
      )}
      {markAllFailed && (
        <p data-slot="conversation-timeline-page" role="alert">
          <T>Could not mark messages as read.</T>
        </p>
      )}
      <div data-slot="conversation-timeline-body">
        {rows.length === 0 ? (
          loading ? (
            <div data-slot="conversation-timeline-state">
              <Spinner size="sm" aria-hidden="true" />
              <span role="status">
                <T>Loading conversation…</T>
              </span>
            </div>
          ) : (
            !hasError && (
              <p data-slot="conversation-timeline-state">
                <T>No messages yet.</T>
              </p>
            )
          )
        ) : (
          <LegendList<FeedRow>
            key={scrollVersion}
            ref={attachList}
            data-slot="conversation-timeline-list"
            aria-label={gt("Conversation timeline")}
            tabIndex={0}
            data={rows}
            estimatedItemSize={80}
            keyExtractor={feedRowKey}
            initialScrollAtEnd={anchorIndex < 0 && timeline.mode === "live"}
            {...(anchorIndex >= 0
              ? { initialScrollIndex: { index: anchorIndex, viewPosition: 0.25 } }
              : {})}
            maintainScrollAtEnd={timeline.mode === "live"}
            maintainScrollAtEndThreshold={0}
            maintainVisibleContentPosition
            viewabilityConfig={viewabilityConfig}
            onViewableItemsChanged={measureViewport}
            onScroll={measureViewport}
            ListHeaderComponent={
              timeline.hasOlder ? (
                <div data-slot="conversation-timeline-page">
                  <InlineButton
                    tone="muted"
                    disabled={history.pending !== null || !visible}
                    onClick={() => void history.run({ kind: "older" })}
                  >
                    {history.pending === "older" ? (
                      <T>Loading earlier messages…</T>
                    ) : (
                      <T>Load earlier messages</T>
                    )}
                  </InlineButton>
                </div>
              ) : undefined
            }
            ListFooterComponent={
              timeline.hasNewer ? (
                <div data-slot="conversation-timeline-page">
                  <InlineButton
                    tone="muted"
                    disabled={history.pending !== null || !visible}
                    onClick={() => void history.run({ kind: "newer" })}
                  >
                    {history.pending === "newer" ? (
                      <T>Loading later messages…</T>
                    ) : (
                      <T>Load later messages</T>
                    )}
                  </InlineButton>
                </div>
              ) : undefined
            }
            renderItem={({ item }) => (
              <div data-slot="conversation-timeline-row">
                {item.kind === "unread" ? (
                  <TimelineUnreadDivider
                    markAllRead={() => void markAllRead()}
                    disabled={markingAll || !visible}
                  />
                ) : (
                  <TimelineRow
                    row={item}
                    latestKey={item.key === latestKey ? latestKey : undefined}
                    environmentId={environmentId}
                    onOpenAnchor={openAnchor}
                    onJumpToDiff={onJumpToDiff}
                    renderRichContentSlot={renderRichContentSlot}
                  />
                )}
              </div>
            )}
          />
        )}
        {typeof branchRailSlot === "function"
          ? branchRailSlot({ openAnchor, isViewingHistory: timeline.isViewingHistory })
          : branchRailSlot}
        {timeline.isViewingHistory && (
          <button
            data-slot="conversation-timeline-return"
            type="button"
            disabled={history.pending === "latest" || !visible}
            onClick={returnToLatest}
          >
            <ArrowDown size={15} aria-hidden="true" />
            <T>Return to latest</T>
          </button>
        )}
      </div>
      {typeof composerSlot === "function"
        ? composerSlot({ notifyUserSent: readCursor.notifyUserSent })
        : composerSlot}
    </div>
  );
}

const liveItemsAtom = Atom.family((bindingsKey: string) => {
  const bindings = (JSON.parse(bindingsKey) as readonly [string, string][]).map(
    ([bindingId, key]) => ({
      bindingId: BindingId.make(bindingId),
      atom: environmentThreadDetails.timelineVisibleTurnItemsAtom(parseThreadKey(key)),
    }),
  );
  return Atom.make((get): TimelineLiveItems => {
    const items = new Map<string, TimelineWindowItem["item"]>();
    for (const { bindingId, atom } of bindings) {
      for (const { item } of get(atom)) {
        items.set(timelineItemKey({ bindingId, turnItemId: item.id }), item);
      }
    }
    return items;
  });
});

function ConnectedConversationTimeline({
  resource,
  visible,
  environmentId,
}: ViewProps<"conversation"> & { readonly environmentId: EnvironmentId }) {
  const { conversationId } = resource;
  const projection = useExodusDomainProjection(environmentId);
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const queries = useTimelineQueries(environmentId, conversationId);
  const projects = useProjects();
  const bindings = selectSegmentBindingsForConversation(projection.state, conversationId);
  const liveItems = useAtomValue(
    liveItemsAtom(
      JSON.stringify(
        bindings.map(({ bindingId, threadId }) => [
          bindingId,
          threadKey({ environmentId, threadId }),
        ]),
      ),
    ),
  );
  const conversation = projection.state.conversations[conversationId];
  const readState = selectConversationReadState(projection.state, conversationId);
  const cursor = selectConversationReadCursor(projection.state, conversationId);
  const ready = projection.status === "ready";
  const source: TimelineSource =
    projection.status === "error" || (ready && !conversation)
      ? { kind: "error" }
      : !ready
        ? { kind: "loading" }
        : conversation?.kind === "room"
          ? {
              kind: "room",
              messages: selectRoomTimelineMessages(projection.state, conversation.roomId),
            }
          : {
              kind: "native",
              queries,
              liveItems,
              projectName: (id) =>
                projects.find(
                  (project) => project.environmentId === environmentId && project.id === id,
                )?.title,
            };

  return (
    <ConversationTimelineContent
      conversationId={conversationId}
      environmentId={environmentId}
      visible={visible}
      source={source}
      readState={readState ? { ...readState, cursor } : null}
      dispatch={async (envelope) => {
        const result = await dispatch(environmentId, envelope);
        if (result._tag === "Failure") throw Cause.squash(result.cause);
        return result.value;
      }}
      requestId={newExodusRequestId}
    />
  );
}

export default function ConversationTimelineView(props: ViewProps<"conversation">) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) {
    return (
      <p data-slot="conversation-timeline-state" role="status">
        <T>Waiting for the environment…</T>
      </p>
    );
  }
  return (
    <ConnectedConversationTimeline
      {...props}
      environmentId={environmentId}
      key={JSON.stringify([environmentId, props.resource.conversationId])}
    />
  );
}
