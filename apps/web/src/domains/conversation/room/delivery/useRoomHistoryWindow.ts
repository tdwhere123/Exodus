import { makeTimelineRoomHistoryRequest } from "@exodus/client-runtime/conversation/timeline";
import type {
  RecipientDelivery,
  RoomMessage,
  TimelineRoomHistoryRequest,
  TimelineRoomHistoryResponse,
} from "@exodus/contracts/conversation";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/ui/hooks/useStableCallback";

import type { TimelineQueries } from "../../timeline/timelineQueries";
import { publishRoomHistoryOverlay } from "./roomDeliveryProjection";

const ROOM_HISTORY_PAGE_SIZE = 50;
const ROOM_HISTORY_JUMP_CONTEXT = 20;

export type RoomHistoryPageAction = "latest" | "older" | "newer" | "jump";

interface RoomHistoryFailedAction {
  readonly kind: RoomHistoryPageAction;
  readonly seq?: number | undefined;
}

interface RoomHistoryState {
  readonly scopeKey: string | null;
  readonly mode: "live" | "anchored";
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly recipientDeliveries: ReadonlyArray<RecipientDelivery>;
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly oldestSeq: number | null;
  readonly newestSeq: number | null;
  readonly pending: RoomHistoryPageAction | null;
  readonly failed: RoomHistoryFailedAction | null;
  readonly settled: boolean;
}

const EMPTY_ROOM_HISTORY: RoomHistoryState = {
  scopeKey: null,
  mode: "live",
  messages: [],
  recipientDeliveries: [],
  hasOlder: false,
  hasNewer: false,
  oldestSeq: null,
  newestSeq: null,
  pending: null,
  failed: null,
  settled: false,
};

function mergeMessages(
  existing: ReadonlyArray<RoomMessage>,
  incoming: ReadonlyArray<RoomMessage>,
): ReadonlyArray<RoomMessage> {
  const byId = new Map<string, RoomMessage>();
  for (const message of existing) byId.set(message.messageId, message);
  for (const message of incoming) {
    const previous = byId.get(message.messageId);
    if (previous === undefined || message.revision >= previous.revision) {
      byId.set(message.messageId, message);
    }
  }
  return [...byId.values()].toSorted(
    (left, right) =>
      left.seq - right.seq ||
      left.createdAt.localeCompare(right.createdAt) ||
      left.messageId.localeCompare(right.messageId),
  );
}

function deliveryVersion(delivery: RecipientDelivery): number {
  return delivery.version ?? delivery.messageRevision;
}

function mergeDeliveries(
  existing: ReadonlyArray<RecipientDelivery>,
  incoming: ReadonlyArray<RecipientDelivery>,
): ReadonlyArray<RecipientDelivery> {
  const byId = new Map<string, RecipientDelivery>();
  for (const delivery of existing) byId.set(delivery.deliveryId, delivery);
  for (const delivery of incoming) {
    const previous = byId.get(delivery.deliveryId);
    if (previous === undefined || deliveryVersion(delivery) >= deliveryVersion(previous)) {
      byId.set(delivery.deliveryId, delivery);
    }
  }
  return [...byId.values()];
}

function contiguousLiveNewestSeq(
  baseSeq: number | null,
  roomId: RoomId,
  liveRoomMessages: Readonly<Record<string, RoomMessage>> | undefined,
): number {
  let cursor = baseSeq ?? 0;
  if (liveRoomMessages === undefined) return cursor;
  const seqs = new Set<number>();
  for (const message of Object.values(liveRoomMessages)) {
    if (message.roomId === roomId && message.seq > cursor) {
      seqs.add(message.seq);
    }
  }
  while (seqs.has(cursor + 1)) {
    cursor += 1;
  }
  return cursor;
}

export interface RoomHistoryWindowResult {
  readonly mode: "live" | "anchored";
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly recipientDeliveries: ReadonlyArray<RecipientDelivery>;
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly pending: RoomHistoryPageAction | null;
  readonly failed: RoomHistoryFailedAction | null;
  readonly settled: boolean;
  readonly loadOlder: () => void;
  readonly loadNewer: () => void;
  readonly jumpToSeq: (seq: number) => void;
  readonly returnToLatest: () => void;
  readonly retry: () => void;
}

export function useRoomHistoryWindow(input: {
  readonly environmentId: EnvironmentId;
  readonly roomId: RoomId | null;
  readonly roomNextSeq: number | null;
  readonly liveRoomMessages?: Readonly<Record<string, RoomMessage>> | undefined;
  readonly streamId: string | null;
  readonly retentionKey: string | null;
  readonly visible: boolean;
  readonly readRoomHistory: TimelineQueries["roomHistory"];
}): RoomHistoryWindowResult {
  const {
    environmentId,
    roomId,
    roomNextSeq,
    liveRoomMessages,
    streamId,
    retentionKey,
    visible,
    readRoomHistory,
  } = input;
  const scopeKey =
    roomId !== null && retentionKey !== null
      ? JSON.stringify([roomId, retentionKey, streamId ?? ""])
      : null;

  const [rawState, setRawState] = useState<RoomHistoryState>(EMPTY_ROOM_HISTORY);
  const state = rawState.scopeKey === scopeKey ? rawState : { ...EMPTY_ROOM_HISTORY, scopeKey };

  const activeRequest = useRef<{
    readonly controller: AbortController;
    readonly token: number;
  } | null>(null);
  const tokenCounter = useRef(0);
  const lastSyncedNextSeqRef = useRef<number | null>(null);
  const cancelInFlight = useStableCallback(() => {
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
  });

  const execute = useStableCallback(
    async (
      action: RoomHistoryFailedAction,
      request: TimelineRoomHistoryRequest,
      apply: (
        previous: RoomHistoryState,
        response: TimelineRoomHistoryResponse,
      ) => RoomHistoryState,
      syncedNextSeq: number | null = null,
    ) => {
      if (scopeKey === null || !readRoomHistory) return;
      cancelInFlight();
      const controller = new AbortController();
      const token = ++tokenCounter.current;
      activeRequest.current = { controller, token };
      setRawState((previous) => {
        const base =
          previous.scopeKey === scopeKey ? previous : { ...EMPTY_ROOM_HISTORY, scopeKey };
        return { ...base, pending: action.kind, failed: null };
      });
      try {
        const response = await readRoomHistory(request, controller.signal);
        if (controller.signal.aborted || activeRequest.current?.token !== token) return;
        activeRequest.current = null;
        if (syncedNextSeq !== null) {
          lastSyncedNextSeqRef.current = Math.max(lastSyncedNextSeqRef.current ?? 0, syncedNextSeq);
        }
        setRawState((previous) => {
          const base =
            previous.scopeKey === scopeKey ? previous : { ...EMPTY_ROOM_HISTORY, scopeKey };
          return apply(base, response);
        });
      } catch {
        if (controller.signal.aborted || activeRequest.current?.token !== token) return;
        activeRequest.current = null;
        setRawState((previous) => {
          const base =
            previous.scopeKey === scopeKey ? previous : { ...EMPTY_ROOM_HISTORY, scopeKey };
          return { ...base, pending: null, failed: action, settled: true };
        });
      }
    },
  );

  const loadLatest = useStableCallback(() => {
    if (roomId === null) return;
    const targetNextSeq = roomNextSeq;
    void execute(
      { kind: "latest" },
      makeTimelineRoomHistoryRequest({ roomId, limit: ROOM_HISTORY_PAGE_SIZE }),
      (previous, response) => ({
        ...previous,
        mode: "live",
        messages: response.messages,
        recipientDeliveries: response.recipientDeliveries,
        hasOlder: response.hasOlder,
        hasNewer: response.hasNewer,
        oldestSeq: response.oldestSeq,
        newestSeq: response.newestSeq,
        pending: null,
        failed: null,
        settled: true,
      }),
      targetNextSeq,
    );
  });

  const loadOlder = useStableCallback(() => {
    const current = state;
    if (
      roomId === null ||
      current.pending !== null ||
      !current.hasOlder ||
      current.oldestSeq === null
    )
      return;
    void execute(
      { kind: "older" },
      makeTimelineRoomHistoryRequest({
        roomId,
        beforeSeq: current.oldestSeq,
        limit: ROOM_HISTORY_PAGE_SIZE,
      }),
      (previous, response) => {
        const messages = mergeMessages(response.messages, previous.messages);
        return {
          ...previous,
          messages,
          recipientDeliveries: mergeDeliveries(
            response.recipientDeliveries,
            previous.recipientDeliveries,
          ),
          hasOlder: response.hasOlder,
          oldestSeq: messages[0]?.seq ?? previous.oldestSeq,
          newestSeq: messages.at(-1)?.seq ?? previous.newestSeq,
          pending: null,
          failed: null,
          settled: true,
        };
      },
    );
  });

  const syncTailAfter = useStableCallback((afterSeq: number, targetNextSeq: number | null) => {
    if (roomId === null) return;
    void execute(
      { kind: "newer" },
      makeTimelineRoomHistoryRequest({
        roomId,
        afterSeq,
        limit: ROOM_HISTORY_PAGE_SIZE,
      }),
      (previous, response) => {
        const messages = mergeMessages(previous.messages, response.messages);
        return {
          ...previous,
          mode: response.hasNewer ? "anchored" : "live",
          messages,
          recipientDeliveries: mergeDeliveries(
            previous.recipientDeliveries,
            response.recipientDeliveries,
          ),
          hasNewer: response.hasNewer,
          oldestSeq: messages[0]?.seq ?? previous.oldestSeq,
          newestSeq: messages.at(-1)?.seq ?? previous.newestSeq,
          pending: null,
          failed: null,
          settled: true,
        };
      },
      targetNextSeq,
    );
  });

  const loadNewer = useStableCallback(() => {
    const current = state;
    if (
      roomId === null ||
      current.pending !== null ||
      !current.hasNewer ||
      current.newestSeq === null
    )
      return;
    syncTailAfter(current.newestSeq, roomNextSeq);
  });

  const jumpToSeq = useStableCallback((seq: number) => {
    if (roomId === null) return;
    const targetNextSeq = roomNextSeq;
    void execute(
      { kind: "jump", seq },
      makeTimelineRoomHistoryRequest({
        roomId,
        aroundSeq: seq,
        beforeCount: ROOM_HISTORY_JUMP_CONTEXT,
        afterCount: ROOM_HISTORY_JUMP_CONTEXT,
      }),
      (previous, response) => ({
        ...previous,
        mode: response.hasNewer ? "anchored" : "live",
        messages: response.messages,
        recipientDeliveries: response.recipientDeliveries,
        hasOlder: response.hasOlder,
        hasNewer: response.hasNewer,
        oldestSeq: response.oldestSeq,
        newestSeq: response.newestSeq,
        pending: null,
        failed: null,
        settled: true,
      }),
      targetNextSeq,
    );
  });

  const returnToLatest = useStableCallback(() => {
    const current = state;
    if (current.mode === "anchored" || current.hasNewer) {
      loadLatest();
    }
  });

  const retry = useStableCallback(() => {
    const failed = state.failed;
    if (!failed) return;
    switch (failed.kind) {
      case "latest":
        loadLatest();
        break;
      case "older":
        loadOlder();
        break;
      case "newer":
        if (state.newestSeq === null) loadLatest();
        else syncTailAfter(state.newestSeq, roomNextSeq);
        break;
      case "jump":
        if (failed.seq !== undefined) jumpToSeq(failed.seq);
        else loadLatest();
        break;
    }
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads the Room history RPC window for the mounted Room and connection scope
  useEffect(() => {
    lastSyncedNextSeqRef.current = null;
    if (!visible || scopeKey === null || !readRoomHistory) return;
    loadLatest();
    return cancelInFlight;
  }, [visible, scopeKey, readRoomHistory, loadLatest, cancelInFlight]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- publishes the settled Room history window into the shared roomDeliveryProjection atom overlay
  useEffect(() => {
    if (roomId === null) return;
    if (
      !visible ||
      scopeKey === null ||
      !state.settled ||
      (state.failed !== null && state.messages.length === 0)
    ) {
      publishRoomHistoryOverlay(environmentId, roomId, null);
      return;
    }
    publishRoomHistoryOverlay(environmentId, roomId, {
      messages: state.messages,
      recipientDeliveries: state.recipientDeliveries,
      mode: state.mode,
    });
  }, [
    environmentId,
    roomId,
    visible,
    scopeKey,
    state.settled,
    state.failed,
    state.messages,
    state.recipientDeliveries,
    state.mode,
  ]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- clears the shared Room history overlay on unmount or when switching environment/room
  useEffect(() => {
    if (roomId === null) return;
    return () => {
      publishRoomHistoryOverlay(environmentId, roomId, null);
    };
  }, [environmentId, roomId]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refreshes the live Room history tail over RPC after a snapshot resync advances nextSeq
  useEffect(() => {
    if (
      !visible ||
      scopeKey === null ||
      roomId === null ||
      !readRoomHistory ||
      !state.settled ||
      state.pending !== null ||
      state.failed !== null ||
      state.mode !== "live" ||
      roomNextSeq === null
    ) {
      return;
    }
    if (lastSyncedNextSeqRef.current !== null && roomNextSeq <= lastSyncedNextSeqRef.current) {
      return;
    }
    const coveredSeq = contiguousLiveNewestSeq(state.newestSeq, roomId, liveRoomMessages);
    if (roomNextSeq <= coveredSeq + 1) {
      lastSyncedNextSeqRef.current = roomNextSeq;
      return;
    }
    lastSyncedNextSeqRef.current = roomNextSeq;
    if (state.newestSeq === null) {
      loadLatest();
      return;
    }
    syncTailAfter(state.newestSeq, roomNextSeq);
  }, [
    visible,
    scopeKey,
    roomId,
    readRoomHistory,
    state.settled,
    state.pending,
    state.failed,
    state.mode,
    state.newestSeq,
    roomNextSeq,
    liveRoomMessages,
    loadLatest,
    syncTailAfter,
  ]);

  return {
    mode: state.mode,
    messages: state.messages,
    recipientDeliveries: state.recipientDeliveries,
    hasOlder: state.hasOlder,
    hasNewer: state.hasNewer,
    pending: state.pending,
    failed: state.failed,
    settled: state.settled,
    loadOlder,
    loadNewer,
    jumpToSeq,
    returnToLatest,
    retry,
  };
}
