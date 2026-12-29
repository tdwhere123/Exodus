import { makeTimelineSearchRequest } from "@exodus/client-runtime/conversation/timeline";
import type {
  RoomMessage,
  TimelineSearchResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { BotId, ConversationId, RoomId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import { useEffect, useEffectEvent, useState } from "react";
import type { TimelineQueries, TimelineSearchTransport } from "../timeline/timelineQueries";
import {
  type ConversationSearchOrder,
  type conversationSearchTimeBounds,
  filterConversationSearchHits,
  mergeConversationSearchHits,
  readMatterHitWindow,
  resolveConversationSearchStatus,
  searchLoadedRoomMessages,
  searchLoadedTimelineItems,
} from "./conversationSearchLogic";

export interface ConversationSearchInput {
  readonly matter?:
    | {
        readonly id: string;
        readonly readWindow: TimelineQueries["windowAround"];
        readonly openOriginal: ((source: SourceRevisionRef) => void) | null;
      }
    | undefined;
  readonly conversationId: ConversationId;
  readonly roomId?: RoomId | undefined;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly roomMessages?: readonly RoomMessage[] | undefined;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly searchTransport?: TimelineSearchTransport | null;
  readonly order?: ConversationSearchOrder;
  readonly remoteLimit?: number;
}

export function useConversationSearchResults(
  {
    conversationId,
    roomId,
    loadedItems,
    roomMessages,
    resolveRoomBotName,
    searchTransport = null,
    order = "chronological",
    remoteLimit = 50,
  }: ConversationSearchInput,
  query: string,
  isOpen: boolean,
  { from, to }: ReturnType<typeof conversationSearchTimeBounds>,
  matter: ConversationSearchInput["matter"],
) {
  const matterId = matter?.id;
  const [retryToken, setRetryToken] = useState(0);
  const [remoteState, setRemoteState] = useState<{
    readonly queryKey: string;
    readonly error: boolean;
    readonly response: TimelineSearchResponse | null;
  }>({ queryKey: "", error: false, response: null });
  const invalidRange = from !== undefined && to !== undefined && Date.parse(from) > Date.parse(to);
  const queryKey = JSON.stringify([
    conversationId,
    matterId,
    isOpen,
    searchTransport !== null,
    order,
    query,
    from,
    to,
    remoteLimit,
    retryToken,
  ]);
  const enabled = isOpen && !invalidRange && query.length > 0;
  const [previousPage, setPreviousPage] = useState<TimelineSearchResponse | null>(null);
  const [pageKey, setPageKey] = useState(queryKey);
  if (pageKey !== queryKey) {
    setPageKey(queryKey);
    setPreviousPage(null);
    setRemoteState({ queryKey: "", error: false, response: null });
  }
  const readCursor = useEffectEvent(async (page: TimelineSearchResponse, signal: AbortSignal) => {
    const last = page.hits.at(-1);
    if (!matter || !last) return null;
    const window = await readMatterHitWindow(last, matter.id, matter.readWindow, signal);
    return order === "chronological" ? window?.newerCursor : window?.olderCursor;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Execute the timeline query and cancel it when the filter or conversation changes.
  useEffect(() => {
    if (!enabled || !searchTransport) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function search(transport: TimelineSearchTransport) {
      const cursor = previousPage && (await readCursor(previousPage, signal));
      if (previousPage && !cursor) throw new Error("Search cursor unavailable");
      signal.throwIfAborted();
      const request = makeTimelineSearchRequest({
        conversationId,
        query,
        limit: remoteLimit,
        order,
        ...(matterId === undefined ? {} : { matterId }),
        ...(cursor ? { cursor } : {}),
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to }),
      });
      const page = await Effect.runPromise(transport.search(request), { signal });
      if (matterId === undefined) return page;
      if (
        page.conversationId !== conversationId ||
        page.query !== query ||
        page.hits.some((hit) => hit.conversationId !== conversationId || !hit.sourceRef) ||
        (previousPage && previousPage.snapshotVersion !== page.snapshotVersion)
      ) {
        throw new Error("Matter search result changed");
      }
      return previousPage ? { ...page, hits: [...previousPage.hits, ...page.hits] } : page;
    }
    void search(searchTransport).then(
      (response) => {
        if (!controller.signal.aborted) setRemoteState({ queryKey, error: false, response });
      },
      () => {
        if (!controller.signal.aborted) setRemoteState({ queryKey, error: true, response: null });
      },
    );
    return () => controller.abort();
  }, [
    conversationId,
    enabled,
    from,
    matterId,
    order,
    previousPage,
    query,
    queryKey,
    remoteLimit,
    searchTransport,
    to,
  ]);

  const localHits =
    !enabled || matter
      ? []
      : roomMessages === undefined
        ? searchLoadedTimelineItems(loadedItems, query, order)
        : searchLoadedRoomMessages({
            conversationId,
            messages: roomMessages,
            query,
            order,
            resolveBotName: resolveRoomBotName,
          });
  const remoteUnavailable = searchTransport === null;
  const remoteSettled = remoteState.queryKey === queryKey;
  const remoteLoading = enabled && searchTransport !== null && !remoteSettled;
  const remoteError = enabled && searchTransport !== null && remoteSettled && remoteState.error;
  const response = enabled && !remoteUnavailable && remoteSettled ? remoteState.response : null;
  const mergedHits = mergeConversationSearchHits(
    filterConversationSearchHits(localHits, { from, to }),
    remoteLoading ? previousPage : response,
    order,
    roomId,
  );
  const status = resolveConversationSearchStatus({
    query,
    remoteLoading,
    remoteError,
    remoteUnavailable,
    hitCount: mergedHits.length,
  });
  return {
    queryKey,
    loadMore:
      matter && response?.hasMore
        ? () => {
            setPreviousPage(response);
            setRemoteState({ queryKey: "", error: false, response: null });
          }
        : null,
    mergedHits,
    status,
    invalidRange,
    remoteError,
    remoteLoading,
    remoteUnavailable,
    retry: () => setRetryToken((current) => current + 1),
  };
}
