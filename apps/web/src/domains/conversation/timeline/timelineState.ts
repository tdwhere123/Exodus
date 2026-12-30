import {
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
} from "@exodus/client-runtime/conversation";
import type {
  ChapterAnchorProjection,
  ConversationReadAnchor,
  ConversationReadState,
  RoomMessage,
  TimelineAnchorL1,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { BindingId } from "@exodus/contracts/protocol/identity";
import { isRetryableProviderFailure } from "@exodus/shared/executionThreadError";
import * as DateTime from "effect/DateTime";

import type { TimelineHandoff } from "../handoff/handoffTypes";
import { roomTimelineMessageKey } from "../history/historyNavigationSignals";
import {
  buildTurnChanges,
  groupConsecutiveToolRows,
  groupConsecutiveWorkerRows,
  groupToMap,
  pushPostTurnAnchors,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
  type TimelineFileTarget,
} from "./timelineRowGrouping";

export { roomTimelineMessageKey };
export type { TimelineAnchorTarget, TimelineDiffTarget, TimelineDisplayRow, TimelineFileTarget };

export interface TimelineState {
  readonly mode: "live" | "anchored";
  readonly items: readonly TimelineWindowItem[];
  readonly anchors: readonly TimelineAnchorL1[];
  readonly snapshotVersion: number | null;
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly olderCursor: TimelineWindowAroundResponse["olderCursor"];
  readonly newerCursor: TimelineWindowAroundResponse["newerCursor"];
  readonly anchoredTargetDisplayOrder: number | null;
  readonly isViewingHistory: boolean;
}

export const emptyTimeline: TimelineState = {
  mode: "live",
  items: [],
  anchors: [],
  snapshotVersion: null,
  hasOlder: false,
  hasNewer: false,
  olderCursor: null,
  newerCursor: null,
  anchoredTargetDisplayOrder: null,
  isViewingHistory: false,
};

export function timelineItemKey({
  bindingId,
  turnItemId,
}: Extract<TimelineAnchorTarget, { bindingId: unknown }>) {
  return JSON.stringify([bindingId, turnItemId]);
}

function compareText(left: string, right: string) {
  return left === right ? 0 : left < right ? -1 : 1;
}

export function compareTimelineItems(left: TimelineWindowItem, right: TimelineWindowItem) {
  return (
    left.displayOrder - right.displayOrder ||
    left.bindingGeneration - right.bindingGeneration ||
    compareText(left.createdAt, right.createdAt) ||
    compareText(left.turnItemId, right.turnItemId) ||
    compareText(left.bindingId, right.bindingId)
  );
}

export function mergeTimelineItems(
  existing: readonly TimelineWindowItem[],
  updates: readonly TimelineWindowItem[],
): readonly TimelineWindowItem[] {
  const byKey = new Map(existing.map((item) => [timelineItemKey(item), item]));
  for (const update of updates) {
    const key = timelineItemKey(update);
    const previous = byKey.get(key);
    if (
      !previous ||
      DateTime.toEpochMillis(previous.item.updatedAt) <=
        DateTime.toEpochMillis(update.item.updatedAt)
    ) {
      byKey.set(key, update);
    }
  }
  return [...byKey.values()].sort(compareTimelineItems);
}

export function openTimelineWindow(
  response: TimelineWindowAroundResponse,
  mode: TimelineState["mode"],
): TimelineState {
  return {
    mode,
    snapshotVersion: response.snapshotVersion,
    items: mergeTimelineItems([], response.items),
    anchors: response.anchorsInWindow,
    hasOlder: response.hasOlder,
    hasNewer: response.hasNewer,
    olderCursor: response.olderCursor,
    newerCursor: response.newerCursor,
    anchoredTargetDisplayOrder: mode === "anchored" ? response.targetDisplayOrder : null,
    isViewingHistory: mode === "anchored" || response.hasNewer,
  };
}

/** The ruler and an anchored window can outlive a mark edit. Resolve live marks
 * against the window's actual binding + item, never a cached display order. */
export function resolveWindowChapters(
  state: TimelineState,
  chapters: readonly ChapterAnchorProjection[],
): readonly TimelineAnchorL1[] {
  const marks = chapters.filter((anchor) => anchor.kind === "user_mark");
  if (!marks.length && !state.anchors.some((anchor) => anchor.kind === "user_mark"))
    return state.anchors;
  const anchors: TimelineAnchorL1[] = state.anchors.filter((anchor) => anchor.kind !== "user_mark");
  const orders = new Map(state.items.map((item) => [timelineItemKey(item), item.displayOrder]));
  for (const mark of marks) {
    if (mark.turnItemId === null) continue;
    const displayOrder = orders.get(
      timelineItemKey({ bindingId: mark.bindingId, turnItemId: mark.turnItemId }),
    );
    if (displayOrder !== undefined) anchors.push({ ...mark, displayOrder });
  }
  return anchors;
}

export function withTimelineViewport(state: TimelineState, atEnd: boolean): TimelineState {
  const isViewingHistory = state.mode === "anchored" || state.hasNewer || !atEnd;
  return state.isViewingHistory === isViewingHistory ? state : { ...state, isViewingHistory };
}

export function mergeTimelinePage(
  state: TimelineState,
  page: TimelineWindowAroundResponse,
  edge: "older" | "newer",
): TimelineState {
  const anchors = new Map(state.anchors.map((anchor) => [anchor.anchorId, anchor]));
  for (const anchor of page.anchorsInWindow) anchors.set(anchor.anchorId, anchor);
  return {
    ...state,
    items: mergeTimelineItems(state.items, page.items),
    anchors: [...anchors.values()],
    // Paged rows can span snapshots. Keep the version of the verified live edge.
    ...(edge === "older"
      ? { hasOlder: page.hasOlder, olderCursor: page.olderCursor }
      : { hasNewer: page.hasNewer, newerCursor: page.newerCursor }),
    isViewingHistory: true,
  };
}

export function refreshTimelineTail(
  state: TimelineState,
  response: TimelineWindowAroundResponse,
): TimelineState {
  const tail = openTimelineWindow(response, "live");
  if (state.mode !== "live" || (state.snapshotVersion ?? -1) > response.snapshotVersion)
    return state;
  const tailStart = tail.items[0];
  if (!tailStart) return tail;
  const tailKeys = new Set(tail.items.map(timelineItemKey));
  const firstOverlap = state.items.findIndex((item) => tailKeys.has(timelineItemKey(item)));
  if (firstOverlap <= 0) return tail;
  const prefix = state.items
    .slice(0, firstOverlap)
    .filter((item) => !tailKeys.has(timelineItemKey(item)));
  return {
    ...tail,
    items: mergeTimelineItems(
      state.items.filter((item) => tailKeys.has(timelineItemKey(item))),
      [...prefix, ...tail.items],
    ),
    anchors: [
      ...state.anchors.filter((anchor) => anchor.displayOrder < tailStart.displayOrder),
      ...tail.anchors,
    ],
    hasOlder: state.hasOlder,
    olderCursor: state.olderCursor,
    isViewingHistory: state.isViewingHistory || tail.isViewingHistory,
  };
}

export function isRetryableFailedTurnRow(row: TimelineWindowItem): boolean {
  if (row.runId === null || row.item.type !== "error") return false;
  return isRetryableProviderFailure(row.item.failure);
}

/**
 * Key of the tail error row that can still be retried in place.
 * Returns null while viewing history (`hasNewer`) or once a newer message/interrupt supersedes it.
 */
export function latestRetryableErrorKey(
  items: readonly TimelineWindowItem[],
  hasNewer: boolean,
): string | null {
  if (hasNewer || items.length === 0) return null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const row = items[i]!;
    const { type } = row.item;
    if (
      type === "user_message" ||
      type === "assistant_message" ||
      type === "run_interrupt_request" ||
      type === "run_interrupt_result"
    ) {
      return null;
    }
    if (type === "error") {
      return isRetryableFailedTurnRow(row) ? timelineItemKey(row) : null;
    }
  }
  return null;
}

export function timelineReadAnchor(row: TimelineWindowItem): ConversationReadAnchor | null {
  const item = row.item;
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;
  if (item.status === "pending" || item.status === "running" || item.status === "waiting")
    return null;
  if (
    item.type === "assistant_message" &&
    (item.streaming || item.phase === "partial_answer" || item.phase === "commentary")
  )
    return null;
  return {
    kind: "timeline_item",
    bindingId: row.bindingId,
    turnItemId: row.turnItemId,
    messageId: row.messageId,
  };
}

export function roomReadAnchor(message: RoomMessage): ConversationReadAnchor | null {
  return message.publicationStatus === "committed"
    ? { kind: "room_seq", roomId: message.roomId, seq: message.seq, messageId: message.messageId }
    : null;
}

/** A slower Room reply can finalize behind a later message already read on another device. */
export function roomReadAheadGap(
  messages: readonly RoomMessage[],
  latest: ConversationReadAnchor | null,
  readState: ConversationReadState | null,
): ConversationReadAnchor | null {
  const committed = readState?.cursor;
  const gap = readState?.firstUnreadAnchor;
  if (
    !readState?.unreadCount ||
    latest?.kind !== "room_seq" ||
    committed?.kind !== "room_seq" ||
    gap?.kind !== "room_seq" ||
    latest.roomId !== committed.roomId ||
    gap.roomId !== committed.roomId ||
    latest.seq !== committed.seq ||
    gap.seq >= committed.seq
  )
    return null;
  const row = messages.find((message) => message.seq === gap.seq && message.roomId === gap.roomId);
  return row && (gap.messageId == null || gap.messageId === row.messageId)
    ? roomReadAnchor(row)
    : null;
}

export function readAnchorKey(anchor: ConversationReadAnchor): string {
  return anchor.kind === "timeline_item"
    ? timelineItemKey(anchor)
    : roomTimelineMessageKey(anchor.roomId, anchor.seq);
}

export function buildTimelineRows(
  state: TimelineState,
  projectName: (projectId: TimelineWindowItem["projectId"]) => string | undefined,
  isMainConversation = false,
): readonly TimelineDisplayRow[] {
  const rows: TimelineDisplayRow[] = [];
  const runItems = groupToMap(
    state.items.filter((row) => row.runId !== null),
    (row) => JSON.stringify([row.bindingId, row.runId]),
  );
  const changes = new Map<string, TimelineDisplayRow>();
  const interruptRequests = new Map<TimelineWindowItem, string>();
  const pairedRequests = new Set<TimelineWindowItem>();
  for (const [runKey, items] of runItems) {
    // A stop receipt can repeat the request reason. Preserve both source
    // identities for history jumps without hiding a different outcome.
    const request = items.find((row) => row.item.type === "run_interrupt_request");
    if (request?.item.type === "run_interrupt_request") {
      const result = items.find((row) => row.item.type === "run_interrupt_result");
      if (
        result?.item.type === "run_interrupt_result" &&
        result.item.message === request.item.message
      ) {
        pairedRequests.add(request);
        interruptRequests.set(result, timelineItemKey(request));
      }
    }
    const summary = buildTurnChanges(items);
    const reply = items.findLast(
      (row) => row.item.type === "assistant_message" && timelineReadAnchor(row) !== null,
    );
    const after = reply ?? summary?.item;
    if (summary && after) {
      changes.set(timelineItemKey(after), {
        kind: "changes",
        key: `changes:${runKey}`,
        changes: summary,
      });
    }
  }

  const compactions = new Set(
    state.items.filter((row) => row.item.type === "compaction").map(timelineItemKey),
  );
  const anchors = groupToMap(state.anchors, (anchor) => anchor.displayOrder);
  const consumedOrders = new Set<number>();
  const sourceByProviderThread = new Map<string, TimelineWindowItem>();
  let previousBinding: BindingId | undefined;
  for (const row of state.items) {
    const key = timelineItemKey(row);
    const item = row.item;
    // The host's dispatch ID only changes presentation. It identifies no switch-back target.
    const resumed =
      isMainConversation &&
      item.type === "user_message" &&
      /^ctx-resume-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.messageId);
    const firstForOrder = !consumedOrders.has(row.displayOrder);
    const landmarks = firstForOrder ? (anchors.get(row.displayOrder) ?? []) : [];
    consumedOrders.add(row.displayOrder);
    const segmentMarker = landmarks.find(
      (anchor) =>
        anchor.kind === "project_switch" &&
        anchor.bindingId === row.bindingId &&
        anchor.deletedAt === null,
    );
    // Returning to a prior binding is another transition, even at the same location.
    // A late stop receipt does not move the conversation back to its source segment.
    const advancesSegment = item.type !== "run_interrupt_result" || segmentMarker !== undefined;
    if (
      advancesSegment &&
      !segmentMarker &&
      !resumed &&
      previousBinding &&
      previousBinding !== row.bindingId
    ) {
      rows.push({
        kind: "handoff",
        key: `segment:${key}`,
        handoff: { kind: "segment-switch", transition: true },
      });
    }
    if (advancesSegment) previousBinding = row.bindingId;

    for (const anchor of landmarks) {
      if (
        (resumed && anchor === segmentMarker) ||
        anchor.kind === "fork_cut_point" ||
        anchor.kind === "worker_dispatch" ||
        anchor.deletedAt !== null
      )
        continue;
      if (
        anchor.kind === "compaction_hint" &&
        (item.type === "compaction" ||
          (anchor.turnItemId !== null &&
            compactions.has(
              timelineItemKey({ bindingId: anchor.bindingId, turnItemId: anchor.turnItemId }),
            )))
      )
        continue;
      const name = projectName(anchor.projectId);
      const summary = anchor.metadata.summaryPreview;
      const handoff: TimelineHandoff =
        anchor.kind === "project_switch"
          ? {
              kind: "segment-switch",
              ...(name ? { projectName: name } : {}),
              ...(summary ? { summary } : {}),
            }
          : anchor.kind === "compaction_hint"
            ? { kind: "compaction", status: "idle", ...(summary ? { summary } : {}) }
            : { kind: "chapter", title: anchor.title };
      rows.push({
        kind: "handoff",
        key: `anchor:${anchor.anchorId}`,
        handoff,
        ...(anchor.kind === "project_switch" && anchor.metadata.handoffId
          ? { projectHandoffAnchorId: anchor.anchorId }
          : {}),
      });
    }

    if (resumed) {
      const marker = segmentMarker?.kind === "project_switch" ? segmentMarker : undefined;
      const summary = marker?.metadata.summaryPreview;
      rows.push({
        kind: "handoff",
        key,
        item: row,
        handoff: { kind: "matter-resume", ...(summary ? { summary } : {}) },
        ...(marker?.metadata.handoffId ? { projectHandoffAnchorId: marker.anchorId } : {}),
      });
    } else if (item.type === "handoff") {
      const endpoints = resolveHandoffEndpoints(item, []);
      const toLabel = endpoints.to.model ?? endpoints.to.instanceId;
      const fromModel = endpoints.from.findLast((entry) => Boolean(entry.model))?.model;
      const fromLabel = fromModel && fromModel !== toLabel ? fromModel : undefined;
      const from = item.fromProviderThreadIds
        .map((id) => sourceByProviderThread.get(id))
        .findLast(Boolean);
      const summary = item.summary ?? row.textPreview;
      rows.push({
        kind: "handoff",
        key,
        item: row,
        handoff: {
          kind: "model-switch",
          modelLabel: toLabel,
          ...(fromLabel ? { fromModelLabel: fromLabel } : {}),
          ...(summary ? { summary } : {}),
        },
        ...(from
          ? {
              source: {
                target: { bindingId: from.bindingId, turnItemId: from.turnItemId },
                preview: from.textPreview,
              },
            }
          : {}),
      });
    } else if (item.type === "compaction") {
      rows.push({
        kind: "handoff",
        key,
        handoff: {
          kind: "compaction",
          status: item.status,
          beforeTokenCount: item.beforeTokenCount,
          afterTokenCount: item.afterTokenCount,
          ...(item.summary ? { summary: item.summary } : {}),
        },
      });
    } else {
      if (
        item.type === "user_message" &&
        item.modelSwitch &&
        resolveModelSwitchChange(item.modelSwitch, [])
      ) {
        const runKey = JSON.stringify([row.bindingId, row.runId]);
        if (
          !runItems.get(runKey)?.some((entry: TimelineWindowItem) => entry.item.type === "handoff")
        ) {
          const fromModelLabel =
            item.modelSwitch.from.model && item.modelSwitch.from.model !== item.modelSwitch.to.model
              ? item.modelSwitch.from.model
              : undefined;
          rows.push({
            kind: "handoff",
            key: `model:${key}`,
            handoff: {
              kind: "model-switch",
              modelLabel: item.modelSwitch.to.model,
              ...(fromModelLabel ? { fromModelLabel } : {}),
            },
          });
        }
      }
      if (!pairedRequests.has(row)) {
        const interruptRequestKey = interruptRequests.get(row);
        rows.push({
          kind: "item",
          key,
          item: row,
          ...(interruptRequestKey && { interruptRequestKey }),
        });
      }
      if (timelineReadAnchor(row) && item.providerThreadId)
        sourceByProviderThread.set(item.providerThreadId, row);
    }
    const change = changes.get(key);
    if (change) rows.push(change);
    if (landmarks.length > 0) pushPostTurnAnchors(rows, landmarks);
  }
  for (const [displayOrder, remaining] of anchors) {
    if (!consumedOrders.has(displayOrder)) {
      pushPostTurnAnchors(rows, remaining);
    }
  }
  return groupConsecutiveToolRows(groupConsecutiveWorkerRows(rows));
}

export function displayRowContainsItem(row: TimelineDisplayRow, itemKey: string): boolean {
  return row.kind === "trace"
    ? row.items.some((item) => timelineItemKey(item) === itemKey)
    : row.key === itemKey || (row.kind === "item" && row.interruptRequestKey === itemKey);
}

export function roomTimelineRows(messages: readonly RoomMessage[]): readonly TimelineDisplayRow[] {
  return messages
    .filter((message) => message.publicationStatus !== "deleted")
    .map((message) => ({
      kind: "room",
      key: roomTimelineMessageKey(message.roomId, message.seq),
      message,
    }));
}
