import type {
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@exodus/contracts/execution";
import { boundedSnapshotProjection } from "@exodus/shared/orchestrationV2BoundedSnapshot";
import * as Stream from "effect/Stream";

import { applyOrchestrationV2ProjectionEvent } from "./engine/projection/orchestrationV2Projection.ts";
import {
  deferredWorkCursor,
  mergeThreadHistoryPage,
} from "./engine/projection/thread/threadHistoryMerge.ts";

/**
 * A thread built from its stream alone, for a view with no environment connection of its own to
 * the thread, such as a linked environment's thread read through the link.
 */
export interface ThreadStreamState {
  /** The thread as the owner's client holds it, built with the same reducer. */
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly sequence: number;
  /** Set while the snapshot is a window of a longer history, as the owner's client tracks it. */
  readonly partial: { readonly latestLocalTurnOrdinal: number | null } | null;
  /** Where "Load earlier turns" continues, or null once the whole thread is loaded. */
  readonly historyCursor: string | null;
}

export const initialThreadStreamState: ThreadStreamState = {
  projection: null,
  sequence: 0,
  partial: null,
  historyCursor: null,
};

/** Resume a local window or install the window from a linked thread snapshot. */
export function threadStreamWindow(
  projection: OrchestrationV2ThreadProjection | null,
  sequence: number,
  history: Pick<
    OrchestrationV2ThreadDetailSnapshot,
    "hasMoreHistory" | "historyCursor" | "latestLocalTurnOrdinal"
  >,
): ThreadStreamState {
  return {
    projection,
    sequence,
    partial:
      history.hasMoreHistory === true || (history.historyCursor ?? null) !== null
        ? { latestLocalTurnOrdinal: history.latestLocalTurnOrdinal ?? null }
        : null,
    historyCursor: history.hasMoreHistory === true ? (history.historyCursor ?? null) : null,
  };
}

/**
 * Applies the owner's thread stream the way the owner's client does (see EnvironmentThreadState):
 * a snapshot replaces the thread, and later events pass through the same projection reducer, once
 * each.
 */
export function applyThreadStreamItem(
  state: ThreadStreamState,
  item: OrchestrationV2ThreadStreamItem,
): ThreadStreamState {
  if (item.kind === "snapshot") {
    return threadStreamWindow(boundedSnapshotProjection(item), item.snapshotSequence, item);
  }
  if (item.kind === "synchronized" || item.sequence <= state.sequence) return state;
  if (item.kind === "unknown-event") return { ...state, sequence: item.sequence };
  if (item.event.type === "thread.deleted" && item.event.threadId === state.projection?.thread.id)
    return { ...initialThreadStreamState, sequence: item.sequence };
  const projection =
    applyOrchestrationV2ProjectionEvent(
      state.projection,
      item.event,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    ) ?? state.projection;
  const turnItem = item.event.type === "turn-item.updated" ? item.event.payload : null;
  const watermark = state.partial?.latestLocalTurnOrdinal ?? null;
  return {
    ...state,
    projection,
    sequence: item.sequence,
    partial:
      projection !== state.projection &&
      state.partial !== null &&
      turnItem !== null &&
      (watermark === null || turnItem.ordinal > watermark)
        ? { latestLocalTurnOrdinal: turnItem.ordinal }
        : state.partial,
  };
}

/** Cold subscriptions start with a snapshot. Cursors and sync markers alone cannot provide one. */
export function threadProjections<E, R>(
  items: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
) {
  return items.pipe(
    Stream.scan(() => initialThreadStreamState, applyThreadStreamItem),
    Stream.map((state) => state.projection),
    Stream.filter((projection) => projection !== null),
    Stream.changesWith((previous, next) => previous === next),
  );
}

/** Merges a page of older turns, fetched from `cursor`, in front, as in the owner's view. */
export function applyThreadHistoryPage(
  state: ThreadStreamState,
  cursor: string,
  page: OrchestrationV2ThreadHistoryPage,
  view?: "conversation" | { readonly anchorId: string },
): ThreadStreamState {
  // Work has a separate cursor on its anchor. Neither work nor a conversation
  // preview consumes the timeline cursor.
  if (state.projection === null) return state;
  const work = typeof view === "object" ? view : undefined;
  const currentCursor = work
    ? deferredWorkCursor(state.projection, work.anchorId)
    : state.historyCursor;
  if (currentCursor !== cursor) return state;
  if (view !== undefined) {
    return {
      ...state,
      projection: mergeThreadHistoryPage(
        state.projection,
        page,
        work && { anchorId: work.anchorId, nextCursor: page.nextCursor },
      ),
    };
  }
  return prependThreadHistory(state, page, page.hasMoreHistory ? page.nextCursor : null);
}

/** Adds older timeline rows and their subagent records, with the cursor that follows them. */
export function prependThreadHistory(
  state: ThreadStreamState,
  history: Pick<OrchestrationV2ThreadHistoryPage, "items" | "subagents">,
  nextCursor: string | null,
): ThreadStreamState {
  if (state.projection === null) return state;
  return {
    ...state,
    projection: mergeThreadHistoryPage(state.projection, history),
    historyCursor: nextCursor,
    partial: nextCursor === null ? null : state.partial,
  };
}
