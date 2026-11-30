import {
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
} from "@exodus/client-runtime/conversation";
import type {
  ConversationReadAnchor,
  RoomMessage,
  TimelineAnchorL1,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { AnchorId, BindingId, TurnItemId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

import type { TimelineHandoff } from "../handoff/handoffTypes";

export type TimelineAnchorTarget =
  | { readonly anchorId: AnchorId }
  | { readonly bindingId: BindingId; readonly turnItemId: TurnItemId };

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

export function readAnchorKey(anchor: ConversationReadAnchor): string {
  return anchor.kind === "timeline_item"
    ? timelineItemKey(anchor)
    : JSON.stringify([anchor.roomId, anchor.seq]);
}

type HandoffSource = { readonly target: TimelineAnchorTarget; readonly preview: string };

export interface TimelineDiffTarget {
  readonly item: TimelineWindowItem;
  readonly path?: string;
}

interface TimelineChanges {
  readonly item: TimelineWindowItem;
  readonly fileCount: number;
  readonly additions: number;
  readonly deletions: number;
  readonly files: readonly {
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }[];
}

export type TimelineDisplayRow =
  | { readonly kind: "item"; readonly key: string; readonly item: TimelineWindowItem }
  | { readonly kind: "room"; readonly key: string; readonly message: RoomMessage }
  | {
      readonly kind: "handoff";
      readonly key: string;
      readonly handoff: TimelineHandoff;
      readonly source?: HandoffSource;
      readonly item?: TimelineWindowItem;
    }
  | { readonly kind: "changes"; readonly key: string; readonly changes: TimelineChanges };

function buildTurnChanges(rows: readonly TimelineWindowItem[]): TimelineChanges | null {
  const checkpoint = rows.findLast(
    (row) => row.item.type === "checkpoint" && row.item.status === "completed",
  );
  if (checkpoint?.item.type === "checkpoint") {
    const { files, filesTotal } = checkpoint.item;
    const fileCount = filesTotal?.count ?? files.length;
    if (fileCount === 0) return null;
    return {
      item: checkpoint,
      files,
      fileCount,
      additions: filesTotal?.additions ?? files.reduce((sum, file) => sum + file.additions, 0),
      deletions: filesTotal?.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }

  const files = new Map<string, TimelineChanges["files"][number]>();
  let source: TimelineWindowItem | undefined;
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "file_change" || item.status !== "completed") continue;
    source = row;
    const { fileName: path, additions = 0, deletions = 0 } = item;
    const previous = files.get(path);
    files.set(path, {
      path,
      additions: (previous?.additions ?? 0) + additions,
      deletions: (previous?.deletions ?? 0) + deletions,
    });
  }
  if (!source) return null;
  const values = [...files.values()];
  return {
    item: source,
    fileCount: values.length,
    files: values,
    additions: values.reduce((sum, file) => sum + file.additions, 0),
    deletions: values.reduce((sum, file) => sum + file.deletions, 0),
  };
}

function groupToMap<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const grouped = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = grouped.get(key);
    if (group) {
      group.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }
  return grouped;
}

export function buildTimelineRows(
  state: TimelineState,
  projectName: (projectId: TimelineWindowItem["projectId"]) => string | undefined,
): readonly TimelineDisplayRow[] {
  const rows: TimelineDisplayRow[] = [];
  const runItems = groupToMap(
    state.items.filter((row) => row.runId !== null),
    (row) => JSON.stringify([row.bindingId, row.runId]),
  );
  const changes = new Map<string, TimelineDisplayRow>();
  for (const [runKey, items] of runItems) {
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
  const sourceByProviderThread = new Map<string, TimelineWindowItem>();
  const seenBindings = new Set<BindingId>();
  if (state.hasOlder && state.items[0]) seenBindings.add(state.items[0].bindingId);
  for (const row of state.items) {
    const key = timelineItemKey(row);
    const item = row.item;
    const landmarks = anchors.get(row.displayOrder) ?? [];
    const segmentMarker = landmarks.some(
      (anchor) => anchor.kind === "project_switch" && anchor.bindingId === row.bindingId,
    );
    if (
      !segmentMarker &&
      row.bindingGeneration > 1 &&
      !seenBindings.has(row.bindingId) &&
      (!state.hasOlder || row.displayOrder > state.items[0]!.displayOrder)
    ) {
      const name = projectName(row.projectId);
      rows.push({
        kind: "handoff",
        key: `segment:${row.bindingId}`,
        handoff: { kind: "segment-switch", ...(name ? { projectName: name } : {}) },
      });
    }
    seenBindings.add(row.bindingId);

    for (const anchor of landmarks) {
      if (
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
            ? { kind: "compaction", ...(summary ? { summary } : {}) }
            : { kind: "chapter", title: anchor.title };
      rows.push({ kind: "handoff", key: `anchor:${anchor.anchorId}`, handoff });
    }

    if (item.type === "handoff") {
      const endpoints = resolveHandoffEndpoints(item, []);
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
          modelLabel: endpoints.to.model ?? endpoints.to.instanceId,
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
        handoff: { kind: "compaction", ...(item.summary ? { summary: item.summary } : {}) },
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
          rows.push({
            kind: "handoff",
            key: `model:${key}`,
            handoff: { kind: "model-switch", modelLabel: item.modelSwitch.to.model },
          });
        }
      }
      rows.push({ kind: "item", key, item: row });
      if (timelineReadAnchor(row) && item.providerThreadId)
        sourceByProviderThread.set(item.providerThreadId, row);
    }
    const change = changes.get(key);
    if (change) rows.push(change);
  }
  return rows;
}

export function roomTimelineRows(messages: readonly RoomMessage[]): readonly TimelineDisplayRow[] {
  return messages
    .filter((message) => message.publicationStatus !== "deleted")
    .map((message) => ({
      kind: "room",
      key: JSON.stringify([message.roomId, message.seq]),
      message,
    }));
}
