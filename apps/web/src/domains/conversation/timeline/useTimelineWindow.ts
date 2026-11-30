import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  ConversationReadAnchor,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { TimelineQueries } from "./timelineQueries";
import {
  emptyTimeline,
  mergeTimelinePage,
  openTimelineWindow,
  readAnchorKey,
  refreshTimelineTail,
  timelineItemKey,
  type TimelineAnchorTarget,
} from "./timelineState";

type Operation =
  | { readonly kind: "latest" | "refresh" }
  | { readonly kind: "jump"; readonly target: TimelineAnchorTarget }
  | { readonly kind: "older" | "newer" };

export type TimelineLiveItems = ReadonlyMap<string, TimelineWindowItem["item"]>;

interface WindowView {
  readonly window: typeof emptyTimeline;
  readonly ready: boolean;
  readonly scrollVersion: number;
  readonly syncedItems: TimelineLiveItems | undefined;
}

export function useTimelineWindow({
  conversationId,
  enabled,
  visible,
  queries,
  liveItems,
  committed,
}: {
  readonly conversationId: ConversationId;
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly queries: TimelineQueries | undefined;
  readonly liveItems: TimelineLiveItems | undefined;
  readonly committed: ConversationReadAnchor | null;
}) {
  const [view, setView] = useState<WindowView>({
    window: emptyTimeline,
    ready: false,
    scrollVersion: 0,
    syncedItems: undefined,
  });
  const [pending, setPending] = useState<Operation["kind"] | null>(null);
  const [failed, setFailed] = useState<Operation | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const hasQueries = queries !== undefined;
  const needsRefresh = !view.ready || view.syncedItems !== liveItems || view.window.hasNewer;

  async function run(operation: Operation) {
    if (!enabled || !queries) return;
    const { kind } = operation;
    const page = kind === "older" || kind === "newer";
    const cursor = kind === "older" ? view.window.olderCursor : view.window.newerCursor;
    if (page && (!cursor || activeRequest.current)) return;

    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    setPending(kind);
    setFailed(null);
    try {
      let response: TimelineWindowAroundResponse | null;
      if (operation.kind === "jump") {
        const { target } = operation;
        response = await queries.windowAround(
          "anchorId" in target
            ? makeTimelineWindowAroundAnchorRequest({ conversationId, ...target })
            : makeTimelineWindowAroundTurnItemRequest({ conversationId, ...target }),
          request.signal,
        );
      } else if (page && cursor) {
        response = await queries.windowAround(
          makeTimelineWindowPageRequest({ conversationId, cursor, direction: kind }),
          request.signal,
        );
      } else {
        response = await queries.latest(request.signal);
      }
      if (request.signal.aborted) return;
      if (response && response.conversationId !== conversationId) {
        throw new Error("Timeline response belongs to another conversation");
      }
      setView((previous) => {
        if (response && page) {
          return { ...previous, window: mergeTimelinePage(previous.window, response, kind) };
        }
        if (response && kind === "jump") {
          return {
            ...previous,
            window: openTimelineWindow(response, "anchored"),
            ready: true,
            scrollVersion: previous.scrollVersion + 1,
          };
        }
        const window = response
          ? kind === "refresh"
            ? refreshTimelineTail(previous.window, response)
            : openTimelineWindow(response, "live")
          : emptyTimeline;
        return {
          window,
          ready: true,
          syncedItems: liveItems,
          scrollVersion: previous.scrollVersion + (kind === "latest" ? 1 : 0),
        };
      });
    } catch {
      if (!request.signal.aborted) setFailed(operation);
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setPending(null);
      }
    }
  }

  const refresh = useEffectEvent(() => void run({ kind: view.ready ? "refresh" : "latest" }));
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Coalesce thread projection updates before refreshing the server-owned timeline window.
  useEffect(() => {
    if (
      !enabled ||
      !hasQueries ||
      !visible ||
      !needsRefresh ||
      pending ||
      failed ||
      view.window.mode === "anchored"
    )
      return;
    const timer = setTimeout(refresh, view.ready ? 150 : 0);
    return () => clearTimeout(timer);
  }, [enabled, hasQueries, visible, needsRefresh, pending, failed, view.window.mode, view.ready]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Abort the window RPC when its view is unmounted.
  useLayoutEffect(
    () => () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    },
    [],
  );

  const [cursorPosition, setCursorPosition] = useState<{
    key: string;
    version: number;
    item: TimelineWindowItem;
  } | null>(null);
  const cursorKey = committed?.kind === "timeline_item" ? readAnchorKey(committed) : null;
  const lookupCursor =
    view.window.mode === "live" &&
    view.ready &&
    cursorKey !== null &&
    !view.window.items.some((item) => timelineItemKey(item) === cursorKey);

  const loadCursorPosition = useEffectEvent(
    async (key: string, version: number, signal: AbortSignal) => {
      if (!queries || committed?.kind !== "timeline_item") return;
      try {
        const response = await queries.windowAround(
          makeTimelineWindowAroundTurnItemRequest({
            conversationId,
            bindingId: committed.bindingId,
            turnItemId: committed.turnItemId,
            beforeCount: 0,
            afterCount: 0,
          }),
          signal,
        );
        const item = response.items[0];
        if (
          !signal.aborted &&
          item &&
          timelineItemKey(item) === key &&
          response.snapshotVersion === version &&
          response.conversationId === conversationId
        ) {
          setCursorPosition({ key, version: response.snapshotVersion, item });
        }
      } catch {
        // The bounded live window provides no ordering proof for an unresolved cursor.
      }
    },
  );
  const snapshotVersion = view.window.snapshotVersion;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Resolve the native committed anchor against the active timeline snapshot.
  useEffect(() => {
    if (!enabled || !visible || !lookupCursor || cursorKey === null || snapshotVersion === null)
      return;
    const request = new AbortController();
    const timer = setTimeout(
      () => void loadCursorPosition(cursorKey, snapshotVersion, request.signal),
      0,
    );
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [enabled, visible, lookupCursor, cursorKey, snapshotVersion]);

  return {
    ...view,
    pending,
    failed,
    cursorItem:
      cursorPosition?.key === cursorKey && cursorPosition.version === view.window.snapshotVersion
        ? cursorPosition.item
        : null,
    isReadBlocked: () => needsRefresh || failed !== null || activeRequest.current !== null,
    run,
  };
}
