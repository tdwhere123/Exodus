import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { T, useGT } from "gt-react";
import { memo, type ComponentProps, type ReactNode, type Ref } from "react";

import { Spinner } from "~/ui/layout/spinner";
import { MatterTimeline } from "~/domains/work/matter/MatterTimeline";

import { TimelinePageButton } from "../pagination/TimelinePageButton";
import { TimelineRow, TimelineUnreadDivider } from "../TimelineRow";
import { displayRowContainsItem } from "../timelineState";
import {
  timelineRowType,
  visibleTimelineRows,
  type DisplayOrderRange,
  type FeedRow,
} from "./visibleTimelineRows";

export type TimelineSourceStatus = "unbound" | "loading" | "error" | "valid-empty" | "ready";

const viewabilityConfig = { itemVisiblePercentThreshold: 0 };
const feedRowKey = (row: FeedRow) => row.key;

type TimelineRowContext = Omit<
  ComponentProps<typeof TimelineRow>,
  "row" | "visible" | "latestKey" | "canRetryError" | "highlighted"
>;

interface TimelineViewportProps {
  readonly rows: readonly FeedRow[];
  readonly enableMatters?: boolean | undefined;
  readonly sourceStatus: TimelineSourceStatus;
  readonly emptyState: ReactNode;
  readonly tailContent?: ReactNode;
  readonly visible: boolean;
  readonly awaitingViewportMount: boolean;
  readonly onAnchorRowMount?: Ref<HTMLDivElement>;
  readonly hasComposer: boolean;
  readonly isLive: boolean;
  readonly glide: boolean;
  readonly anchorIndex: number;
  readonly anchoredKey: string | null;
  readonly latestKey: string | null;
  readonly retryableErrorKey?: string | null | undefined;
  readonly highlightedRoomKey: string | null;
  readonly listRef: Ref<LegendListRef>;
  readonly onLayout: () => void;
  readonly onUserScroll: () => void;
  readonly measureViewport: () => boolean;
  readonly onVisibleRangeChange: (next: DisplayOrderRange | null) => void;
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly prefetchCursor: string | null;
  readonly pendingPage: string | null;
  readonly loadPage: (kind: "older" | "newer") => void;
  readonly markAllRead: () => void;
  readonly markAllDisabled: boolean;
  readonly rowProps: TimelineRowContext;
}

function EmptyTimelinePlaceholder({
  sourceStatus,
  emptyState,
}: {
  readonly sourceStatus: TimelineSourceStatus;
  readonly emptyState: ReactNode;
}) {
  if (sourceStatus === "unbound") {
    return (
      emptyState ?? (
        <p data-slot="conversation-timeline-state" role="status">
          <T>This conversation does not have an active session yet.</T>
        </p>
      )
    );
  }
  if (sourceStatus === "valid-empty") {
    return (
      emptyState ?? (
        <p data-slot="conversation-timeline-state">
          <T>No messages yet.</T>
        </p>
      )
    );
  }
  return (
    <div data-slot="conversation-timeline-state">
      <Spinner size="sm" aria-hidden="true" />
      <span role="status">
        <T>Loading conversation…</T>
      </span>
    </div>
  );
}

/** Renders the virtual window without owning navigation, reads, or server requests. */
function TimelineViewportContent({
  rows,
  sourceStatus,
  emptyState,
  tailContent,
  visible,
  awaitingViewportMount,
  onAnchorRowMount,
  hasComposer,
  isLive,
  glide,
  anchorIndex,
  anchoredKey,
  latestKey,
  retryableErrorKey,
  highlightedRoomKey,
  listRef,
  onLayout,
  onUserScroll,
  measureViewport,
  onVisibleRangeChange,
  hasOlder,
  hasNewer,
  prefetchCursor,
  pendingPage,
  loadPage,
  markAllRead,
  markAllDisabled,
  rowProps,
  enableMatters,
}: TimelineViewportProps) {
  const gt = useGT();
  const contents = (
    <>
      {awaitingViewportMount ? (
        <div
          data-slot="conversation-timeline-state"
          style={{ position: "absolute", inset: 0, zIndex: 2 }}
        >
          <Spinner size="sm" aria-hidden="true" />
          <span role="status">
            <T>Loading conversation…</T>
          </span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        tailContent ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="flex flex-1 flex-col justify-center">
              <EmptyTimelinePlaceholder sourceStatus={sourceStatus} emptyState={emptyState} />
            </div>
            <div data-slot="conversation-timeline-row">{tailContent}</div>
            {hasComposer ? (
              <div data-slot="conversation-timeline-composer-spacer" aria-hidden="true" />
            ) : null}
          </div>
        ) : (
          <EmptyTimelinePlaceholder sourceStatus={sourceStatus} emptyState={emptyState} />
        )
      ) : (
        <LegendList<FeedRow>
          ref={listRef}
          data-slot="conversation-timeline-list"
          aria-label={gt("Conversation timeline")}
          tabIndex={0}
          data={rows}
          estimatedItemSize={80}
          // Room's short rows need the larger buffer during scroll-to-top correction.
          drawDistance={rows[0]?.kind === "room" || rows[1]?.kind === "room" ? 250 : 100}
          keyExtractor={feedRowKey}
          getItemType={timelineRowType}
          initialScrollAtEnd={anchorIndex < 0 && isLive}
          {...(anchorIndex >= 0
            ? { initialScrollIndex: { index: anchorIndex, viewPosition: 0.25 } }
            : {})}
          maintainScrollAtEnd={
            visible && isLive && highlightedRoomKey === null && (glide ? { animated: true } : true)
          }
          maintainScrollAtEndThreshold={0}
          maintainVisibleContentPosition
          viewabilityConfig={viewabilityConfig}
          onViewableItemsChanged={({ viewableItems }) => {
            if (measureViewport()) onVisibleRangeChange(visibleTimelineRows(viewableItems));
          }}
          onScroll={measureViewport}
          onLayout={onLayout}
          onUserScroll={onUserScroll}
          ListHeaderComponent={
            hasOlder ? (
              <TimelinePageButton
                edge="older"
                prefetchCursor={prefetchCursor}
                pending={pendingPage}
                disabled={pendingPage !== null || !visible}
                onLoad={() => loadPage("older")}
              />
            ) : undefined
          }
          ListFooterComponent={
            hasNewer || tailContent || hasComposer ? (
              <>
                {hasNewer ? (
                  <TimelinePageButton
                    edge="newer"
                    pending={pendingPage}
                    disabled={pendingPage !== null || !visible}
                    onLoad={() => loadPage("newer")}
                  />
                ) : null}
                {tailContent ? (
                  <div data-slot="conversation-timeline-row">{tailContent}</div>
                ) : null}
                {hasComposer ? (
                  <div data-slot="conversation-timeline-composer-spacer" aria-hidden="true" />
                ) : null}
              </>
            ) : undefined
          }
          renderItem={({ item }) => {
            const anchorMatch =
              anchoredKey !== null &&
              item.kind !== "unread" &&
              displayRowContainsItem(item, anchoredKey);
            return (
              <div
                ref={anchorMatch ? onAnchorRowMount : undefined}
                data-slot="conversation-timeline-row"
                data-timeline-anchor={anchorMatch ? anchoredKey : undefined}
              >
                {item.kind === "unread" ? (
                  <TimelineUnreadDivider markAllRead={markAllRead} disabled={markAllDisabled} />
                ) : (
                  <TimelineRow
                    row={item}
                    visible={visible}
                    latestKey={item.key === latestKey ? latestKey : undefined}
                    canRetryError={retryableErrorKey != null && item.key === retryableErrorKey}
                    highlighted={item.kind === "room" && item.key === highlightedRoomKey}
                    {...rowProps}
                  />
                )}
              </div>
            );
          }}
        />
      )}
    </>
  );
  if (!rowProps.environmentId || enableMatters === undefined) return contents;
  const activeMatters = visible && enableMatters;
  const sources = activeMatters
    ? rows.flatMap((row) => {
        if (row.kind === "room" && row.message.publicationStatus === "committed")
          return [{ sourceId: row.message.sourceId, revision: row.message.revision }];
        return row.kind === "item" && row.item.sourceRef ? [row.item.sourceRef] : [];
      })
    : [];
  return (
    <MatterTimeline environmentId={rowProps.environmentId} active={activeMatters} sources={sources}>
      {contents}
    </MatterTimeline>
  );
}

// LegendList schedules synchronous container measurements on row renders. Commit both
// visibility edges, but leave an already parked list alone until its next reveal.
export const TimelineViewport = memo(
  TimelineViewportContent,
  (previous, next) => !previous.visible && !next.visible,
);
