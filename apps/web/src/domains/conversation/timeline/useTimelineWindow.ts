import { parseThreadKey } from "@exodus/client-runtime/protocol/identity";
import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  ConversationReadAnchor,
  TimelineRulerResponse,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import { BindingId, type ConversationId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { environmentThreadDetails } from "~/state/threads";

import type { TimelineQueries } from "./timelineQueries";
import {
  emptyTimeline,
  mergeTimelinePage,
  openTimelineWindow,
  readAnchorKey,
  refreshTimelineTail,
  timelineItemKey,
  type TimelineAnchorTarget,
  type TimelineState,
} from "./timelineState";

type NativeAnchorTarget = Exclude<TimelineAnchorTarget, { readonly roomMessageKey: string }>;

type Operation =
  | { readonly kind: "latest" | "refresh" }
  | { readonly kind: "jump"; readonly target: NativeAnchorTarget }
  | { readonly kind: "older" | "newer" };

export type TimelineLiveItems = ReadonlyMap<string, TimelineWindowItem["item"]>;

export const liveItemsAtom = Atom.family((bindingsKey: string) => {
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

interface WindowView {
  readonly window: typeof emptyTimeline;
  readonly ruler: TimelineRulerResponse | null;
  readonly ready: boolean;
  readonly scrollVersion: number;
  readonly syncedItems: TimelineLiveItems | undefined;
}

type OperationResult =
  | {
      readonly ok: true;
      readonly response: TimelineWindowAroundResponse | null;
      readonly ruler?: TimelineRulerResponse | null;
    }
  | { readonly ok: false };

async function fetchTimelineOperation(
  queries: TimelineQueries,
  conversationId: ConversationId,
  operation: Operation,
  cursor: TimelineState["olderCursor"] | TimelineState["newerCursor"],
  { signal }: AbortController,
): Promise<OperationResult> {
  try {
    if (operation.kind === "jump") {
      const response = await queries.windowAround(
        "anchorId" in operation.target
          ? makeTimelineWindowAroundAnchorRequest({ conversationId, ...operation.target })
          : makeTimelineWindowAroundTurnItemRequest({ conversationId, ...operation.target }),
        signal,
      );
      return response.conversationId !== conversationId ? { ok: false } : { ok: true, response };
    }
    if ((operation.kind === "older" || operation.kind === "newer") && cursor) {
      const response = await queries.windowAround(
        makeTimelineWindowPageRequest({ conversationId, cursor, direction: operation.kind }),
        signal,
      );
      return response.conversationId !== conversationId ? { ok: false } : { ok: true, response };
    }
    if (queries.latestSnapshot) {
      const snapshot = await queries.latestSnapshot(signal);
      if (
        snapshot.ruler.conversationId !== conversationId ||
        (snapshot.window && snapshot.window.conversationId !== conversationId)
      ) {
        return { ok: false };
      }
      return { ok: true, response: snapshot.window, ruler: snapshot.ruler };
    }
    const response = await queries.latest(signal);
    return response && response.conversationId !== conversationId
      ? { ok: false }
      : { ok: true, response };
  } catch {
    return { ok: false };
  }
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
    ruler: null,
    ready: false,
    scrollVersion: 0,
    syncedItems: undefined,
  });
  const [pending, setPending] = useState<Operation["kind"] | null>(null);
  const [failed, setFailed] = useState<Operation | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const hasQueries = queries !== undefined;
  const needsRefresh = !view.ready || view.syncedItems !== liveItems || view.window.hasNewer;
  const pendingRefresh = view.window.mode === "live" && needsRefresh;
  const settled = view.ready && !pendingRefresh && pending === null && failed === null;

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
    const result = await fetchTimelineOperation(
      queries,
      conversationId,
      operation,
      cursor,
      request,
    );
    if (activeRequest.current === request) {
      activeRequest.current = null;
      setPending(null);
    }
    if (request.signal.aborted) return;
    if (!result.ok) {
      setFailed(operation);
      return;
    }
    const { response, ruler } = result;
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
        ruler: ruler !== undefined ? ruler : previous.ruler,
        ready: true,
        syncedItems: liveItems,
        scrollVersion: previous.scrollVersion + (kind === "latest" ? 1 : 0),
      };
    });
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
    settled,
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
