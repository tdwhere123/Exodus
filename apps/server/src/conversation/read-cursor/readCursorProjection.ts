import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  type ConversationKind,
  type ConversationReadAnchor,
  type ConversationReadCursorErrorReason,
  type ConversationReadState,
  MessageId as RoomMessageId,
  type ConversationRoomReadAnchor,
  type ConversationTimelineReadAnchor,
} from "@exodus/contracts/conversation";
import { type BindingId, type ConversationId, Revision, type RoomId } from "@exodus/contracts/protocol/identity";
import type { ConversationTimelineEntry } from "../chapter/chapterStore.ts";

export interface ConversationCursorMeta {
  readonly conversationId: ConversationId;
  readonly kind: ConversationKind;
  readonly roomId: RoomId | null;
  readonly updatedAt: IsoDateTime;
}

export interface ReadAheadTimelineItem {
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly messageId: NativeMessageId | null;
}

export interface StoredReadCursorRow {
  readonly conversationId: ConversationId;
  readonly conversationKind: ConversationKind;
  readonly anchorBindingId: BindingId | null;
  readonly anchorTurnItemId: TurnItemId | null;
  readonly anchorMessageId: NativeMessageId | null;
  readonly anchorEffectiveTimeMs: number | null;
  readonly readAheadAnchors: ReadonlyArray<ReadAheadTimelineItem>;
  readonly roomId: RoomId | null;
  readonly roomCommittedSeq: number | null;
  readonly roomMessageId: RoomMessageId | null;
  readonly roomReadAheadSeqs: ReadonlyArray<number>;
  readonly lastDeviceSource: typeof TrimmedNonEmptyString.Type | null;
  readonly cursorVersion: number;
  readonly markedAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}

export interface RoomMessageCursorRow {
  readonly messageId: RoomMessageId;
  readonly seq: number;
  readonly authorKind: "user" | "bot" | "system";
  readonly publicationStatus: "publishing" | "committed" | "interrupted" | "deleted";
  readonly updatedAt: IsoDateTime;
}

export type CursorComputationOutcome<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly reason: ConversationReadCursorErrorReason };

function isInFlightTimelineEntry(
  entry: Pick<ConversationTimelineEntry, "itemStatus" | "messageStreaming">,
): boolean {
  return (
    entry.messageStreaming ||
    entry.itemStatus === "pending" ||
    entry.itemStatus === "running" ||
    entry.itemStatus === "waiting"
  );
}

function isFinalizedAssistantReply(
  entry: Pick<ConversationTimelineEntry, "itemType" | "itemStatus" | "messageStreaming">,
): boolean {
  return entry.itemType === "assistant_message" && !isInFlightTimelineEntry(entry);
}

function isStreamingAssistantMessage(
  entry: Pick<ConversationTimelineEntry, "itemType" | "itemStatus" | "messageStreaming">,
): boolean {
  return entry.itemType === "assistant_message" && isInFlightTimelineEntry(entry);
}

function maxIsoTimestamp(left: IsoDateTime | null, right: IsoDateTime | null): IsoDateTime | null {
  if (left === null) return right;
  if (right === null) return left;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return leftMs >= rightMs ? left : right;
  }
  return left >= right ? left : right;
}

function latestTimestamp(
  base: IsoDateTime,
  items: ReadonlyArray<{ readonly updatedAt: string }>,
): IsoDateTime {
  let latest = base;
  for (const item of items) {
    latest = maxIsoTimestamp(latest, IsoDateTime.make(item.updatedAt)) ?? latest;
  }
  return latest;
}

function makeRoomAnchor(
  roomId: RoomId,
  seq: number,
  messageId: RoomMessageId | null,
): ConversationRoomReadAnchor {
  return {
    kind: "room_seq",
    roomId,
    seq: PositiveInt.make(seq),
    messageId,
  };
}

function makeTimelineAnchor(
  entry: Pick<ConversationTimelineEntry, "bindingId" | "turnItemId" | "messageId">,
): ConversationTimelineReadAnchor {
  return {
    kind: "timeline_item",
    bindingId: entry.bindingId,
    turnItemId: entry.turnItemId,
    messageId: entry.messageId,
  };
}

function timelineKey(bindingId: BindingId, turnItemId: TurnItemId): string {
  return `${bindingId}\0${turnItemId}`;
}

function resolveWatermarkIndex(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  cursorRow: StoredReadCursorRow | undefined,
): number {
  if (cursorRow === undefined || cursorRow.anchorBindingId === null || cursorRow.anchorTurnItemId === null) {
    return -1;
  }
  const exact = entries.findIndex(
    (entry) =>
      entry.bindingId === cursorRow.anchorBindingId &&
      entry.turnItemId === cursorRow.anchorTurnItemId,
  );
  if (exact >= 0) return exact;
  if (cursorRow.anchorEffectiveTimeMs === null) return -1;
  let fallback = -1;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (
      entry.effectiveTimeMs < cursorRow.anchorEffectiveTimeMs ||
      (entry.effectiveTimeMs === cursorRow.anchorEffectiveTimeMs &&
        entry.bindingId === cursorRow.anchorBindingId)
    ) {
      fallback = index;
    }
  }
  return fallback;
}

export function projectRoomReadState(input: {
  readonly conversation: ConversationCursorMeta;
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly roomId: RoomId;
  readonly rows: ReadonlyArray<RoomMessageCursorRow>;
}): ConversationReadState {
  const committedSeq = input.cursorRow?.roomCommittedSeq ?? 0;
  const readAhead = new Set(input.cursorRow?.roomReadAheadSeqs ?? []);
  const isReadSeq = (seq: number) => seq <= committedSeq || readAhead.has(seq);

  let monotonicMessageWeight = 0;
  let highestReadCommitted: RoomMessageCursorRow | undefined;
  let firstUnread: RoomMessageCursorRow | undefined;
  let unreadCount = 0;

  for (const row of input.rows) {
    if (row.authorKind !== "user") {
      if (row.publicationStatus === "committed") {
        monotonicMessageWeight += 1;
      } else if (row.publicationStatus === "deleted") {
        monotonicMessageWeight += 2;
      }
    }
    if (row.publicationStatus !== "committed") continue;
    const read = isReadSeq(row.seq);
    if (read) {
      highestReadCommitted = row;
    } else if (row.authorKind !== "user") {
      unreadCount++;
      firstUnread ??= row;
    }
  }

  let cursor: ConversationReadAnchor | null = null;
  if (input.cursorRow !== undefined) {
    if (highestReadCommitted !== undefined) {
      cursor = makeRoomAnchor(
        input.roomId,
        highestReadCommitted.seq,
        highestReadCommitted.messageId,
      );
    } else if (committedSeq > 0) {
      cursor = makeRoomAnchor(input.roomId, committedSeq, input.cursorRow.roomMessageId);
    }
  }

  const activityAt = latestTimestamp(input.conversation.updatedAt, input.rows);
  return {
    conversationId: input.conversation.conversationId,
    conversationKind: input.conversation.kind,
    cursor,
    unreadCount: NonNegativeInt.make(unreadCount),
    firstUnreadAnchor:
      firstUnread === undefined
        ? null
        : makeRoomAnchor(input.roomId, firstUnread.seq, firstUnread.messageId),
    lastDeviceSource: input.cursorRow?.lastDeviceSource ?? null,
    version: Revision.make((input.cursorRow?.cursorVersion ?? 0) + monotonicMessageWeight + 1),
    markedAt: input.cursorRow?.markedAt ?? null,
    updatedAt: maxIsoTimestamp(input.cursorRow?.updatedAt ?? null, activityAt) ?? activityAt,
  };
}

function compactRoomCursor(input: {
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly rows: ReadonlyArray<RoomMessageCursorRow>;
  readonly targetSeq: number;
}): {
  readonly advanced: boolean;
  readonly committedSeq: number;
  readonly committedMessageId: RoomMessageId | null;
  readonly readAheadSeqs: ReadonlyArray<number>;
} {
  const oldCommittedSeq = input.cursorRow?.roomCommittedSeq ?? 0;
  const oldReadAhead = new Set(input.cursorRow?.roomReadAheadSeqs ?? []);
  const alreadyCovered =
    input.cursorRow !== undefined &&
    input.rows.every(
      (row) =>
        row.publicationStatus !== "committed" ||
        row.seq > input.targetSeq ||
        row.seq <= oldCommittedSeq ||
        oldReadAhead.has(row.seq),
    );
  if (alreadyCovered) {
    return {
      advanced: false,
      committedSeq: oldCommittedSeq,
      committedMessageId: input.cursorRow!.roomMessageId,
      readAheadSeqs: input.cursorRow!.roomReadAheadSeqs,
    };
  }
  const isNowRead = (row: RoomMessageCursorRow) =>
    row.publicationStatus === "committed" &&
    (row.seq <= oldCommittedSeq || oldReadAhead.has(row.seq) || row.seq <= input.targetSeq);

  let committedSeq = oldCommittedSeq;
  let committedMessageId: RoomMessageId | null = input.cursorRow?.roomMessageId ?? null;
  for (const row of input.rows) {
    if (row.seq <= oldCommittedSeq) continue;
    if (row.publicationStatus === "publishing") break;
    if (row.publicationStatus === "committed" && !isNowRead(row)) break;
    if (row.publicationStatus === "committed") {
      committedSeq = row.seq;
      committedMessageId = row.messageId;
    }
  }
  const readAheadSeqs = input.rows
    .filter((row) => row.seq > committedSeq && isNowRead(row))
    .map((row) => row.seq);
  return { advanced: true, committedSeq, committedMessageId, readAheadSeqs };
}

export function advanceRoomReadState(input: {
  readonly conversation: ConversationCursorMeta;
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly roomId: RoomId;
  readonly rows: ReadonlyArray<RoomMessageCursorRow>;
  readonly targetSeq: number;
  readonly targetMessageId?: RoomMessageId | null;
  readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
  readonly now: IsoDateTime;
}): CursorComputationOutcome<{
  readonly advanced: boolean;
  readonly committedSeq: number;
  readonly committedMessageId: RoomMessageId | null;
  readonly readAheadSeqs: ReadonlyArray<number>;
  readonly cursorVersion: number;
  readonly markedAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly state: ConversationReadState;
}> {
  const targetRow = input.rows.find((row) => row.seq === input.targetSeq);
  if (targetRow === undefined) return { kind: "error", reason: "invalid_anchor" };
  if (input.targetMessageId != null && targetRow.messageId !== input.targetMessageId) {
    return { kind: "error", reason: "invalid_anchor" };
  }
  if (targetRow.publicationStatus === "publishing") {
    return { kind: "error", reason: "anchor_not_finalized" };
  }
  if (targetRow.publicationStatus !== "committed") {
    return { kind: "error", reason: "invalid_anchor" };
  }

  const compacted = compactRoomCursor({
    cursorRow: input.cursorRow,
    rows: input.rows,
    targetSeq: input.targetSeq,
  });
  if (!compacted.advanced) {
    return {
      kind: "ok",
      value: {
        ...compacted,
        cursorVersion: input.cursorRow!.cursorVersion,
        markedAt: input.cursorRow!.markedAt,
        updatedAt: input.cursorRow!.updatedAt,
        state: projectRoomReadState(input),
      },
    };
  }

  const nextCursorVersion = (input.cursorRow?.cursorVersion ?? 0) + 1;
  const nextRow: StoredReadCursorRow = {
    conversationId: input.conversation.conversationId,
    conversationKind: "room",
    anchorBindingId: null,
    anchorTurnItemId: null,
    anchorMessageId: null,
    anchorEffectiveTimeMs: null,
    readAheadAnchors: [],
    roomId: input.roomId,
    roomCommittedSeq: compacted.committedSeq,
    roomMessageId: compacted.committedMessageId,
    roomReadAheadSeqs: compacted.readAheadSeqs,
    lastDeviceSource: input.deviceSource,
    cursorVersion: nextCursorVersion,
    markedAt: input.now,
    updatedAt: input.now,
  };
  return {
    kind: "ok",
    value: {
      ...compacted,
      cursorVersion: nextCursorVersion,
      markedAt: input.now,
      updatedAt: input.now,
      state: projectRoomReadState({
        conversation: input.conversation,
        cursorRow: nextRow,
        roomId: input.roomId,
        rows: input.rows,
      }),
    },
  };
}

export function projectTimelineReadState(input: {
  readonly conversation: ConversationCursorMeta;
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
  readonly hiddenFinalizedAssistantCount?: number;
}): ConversationReadState {
  const watermarkIndex = resolveWatermarkIndex(input.entries, input.cursorRow);
  const readAheadKeys = new Set(
    (input.cursorRow?.readAheadAnchors ?? []).map((item) =>
      timelineKey(item.bindingId, item.turnItemId),
    ),
  );
  const isEntryRead = (index: number, entry: ConversationTimelineEntry) =>
    (watermarkIndex >= 0 && index <= watermarkIndex) ||
    readAheadKeys.has(timelineKey(entry.bindingId, entry.turnItemId));

  let visibleFinalizedAssistantWeight = 0;
  let unreadCount = 0;
  let firstUnread: ConversationTimelineEntry | undefined;
  let highestRead: ConversationTimelineEntry | undefined;

  for (let index = 0; index < input.entries.length; index++) {
    const entry = input.entries[index]!;
    const read = isEntryRead(index, entry);
    if (read) highestRead = entry;
    if (!isFinalizedAssistantReply(entry)) continue;
    visibleFinalizedAssistantWeight++;
    if (!read) {
      unreadCount++;
      firstUnread ??= entry;
    }
  }

  let cursor: ConversationReadAnchor | null = null;
  if (input.cursorRow !== undefined) {
    if (highestRead !== undefined) {
      cursor = makeTimelineAnchor(highestRead);
    } else if (
      input.cursorRow.anchorBindingId !== null &&
      input.cursorRow.anchorTurnItemId !== null
    ) {
      cursor = {
        kind: "timeline_item",
        bindingId: input.cursorRow.anchorBindingId,
        turnItemId: input.cursorRow.anchorTurnItemId,
        messageId: input.cursorRow.anchorMessageId,
      };
    } else if (input.cursorRow.readAheadAnchors.length > 0) {
      const fallback = input.cursorRow.readAheadAnchors.at(-1)!;
      cursor = {
        kind: "timeline_item",
        bindingId: fallback.bindingId,
        turnItemId: fallback.turnItemId,
        messageId: fallback.messageId,
      };
    }
  }

  const hiddenFinalizedAssistantWeight = (input.hiddenFinalizedAssistantCount ?? 0) * 2;
  const activityAt = latestTimestamp(input.conversation.updatedAt, input.entries);
  return {
    conversationId: input.conversation.conversationId,
    conversationKind: input.conversation.kind,
    cursor,
    unreadCount: NonNegativeInt.make(unreadCount),
    firstUnreadAnchor: firstUnread === undefined ? null : makeTimelineAnchor(firstUnread),
    lastDeviceSource: input.cursorRow?.lastDeviceSource ?? null,
    version: Revision.make(
      (input.cursorRow?.cursorVersion ?? 0) +
        visibleFinalizedAssistantWeight +
        hiddenFinalizedAssistantWeight +
        1,
    ),
    markedAt: input.cursorRow?.markedAt ?? null,
    updatedAt: maxIsoTimestamp(input.cursorRow?.updatedAt ?? null, activityAt) ?? activityAt,
  };
}

function compactTimelineCursor(input: {
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
  readonly targetIndex: number;
  readonly targetEntry: ConversationTimelineEntry;
}): {
  readonly advanced: boolean;
  readonly watermarkEntry: ConversationTimelineEntry | null;
  readonly readAheadAnchors: ReadonlyArray<ReadAheadTimelineItem>;
} {
  const oldWatermarkIndex = resolveWatermarkIndex(input.entries, input.cursorRow);
  const oldReadAheadKeys = new Set(
    (input.cursorRow?.readAheadAnchors ?? []).map((item) =>
      timelineKey(item.bindingId, item.turnItemId),
    ),
  );
  const wasAlreadyRead = (index: number, entry: ConversationTimelineEntry) =>
    (oldWatermarkIndex >= 0 && index <= oldWatermarkIndex) ||
    oldReadAheadKeys.has(timelineKey(entry.bindingId, entry.turnItemId));

  let highestAlreadyReadIndex = oldWatermarkIndex;
  for (let index = 0; index < input.entries.length; index++) {
    const entry = input.entries[index]!;
    if (oldReadAheadKeys.has(timelineKey(entry.bindingId, entry.turnItemId))) {
      highestAlreadyReadIndex = Math.max(highestAlreadyReadIndex, index);
    }
  }

  const targetCovered =
    wasAlreadyRead(input.targetIndex, input.targetEntry) ||
    (!isFinalizedAssistantReply(input.targetEntry) &&
      input.targetIndex <= highestAlreadyReadIndex);

  const alreadyCovered =
    input.cursorRow !== undefined &&
    targetCovered &&
    input.entries.every(
      (entry, index) =>
        index > input.targetIndex || !isFinalizedAssistantReply(entry) || wasAlreadyRead(index, entry),
    );
  if (alreadyCovered) {
    return {
      advanced: false,
      watermarkEntry: oldWatermarkIndex >= 0 ? input.entries[oldWatermarkIndex]! : null,
      readAheadAnchors: input.cursorRow!.readAheadAnchors,
    };
  }

  const isNowRead = (index: number, entry: ConversationTimelineEntry) =>
    wasAlreadyRead(index, entry) ||
    (index <= input.targetIndex && (isFinalizedAssistantReply(entry) || index === input.targetIndex));

  let newWatermarkIndex = oldWatermarkIndex;
  for (let index = oldWatermarkIndex + 1; index < input.entries.length; index++) {
    const entry = input.entries[index]!;
    if (isStreamingAssistantMessage(entry)) break;
    if (isFinalizedAssistantReply(entry) && !isNowRead(index, entry)) break;
    if (isNowRead(index, entry)) {
      newWatermarkIndex = index;
    }
  }

  const watermarkEntry = newWatermarkIndex >= 0 ? input.entries[newWatermarkIndex]! : null;
  let highestNonAssistantReadAheadIndex = -1;
  for (let index = newWatermarkIndex + 1; index < input.entries.length; index++) {
    const entry = input.entries[index]!;
    if (isFinalizedAssistantReply(entry)) continue;
    const isPreservedAnchor = oldReadAheadKeys.has(timelineKey(entry.bindingId, entry.turnItemId));
    const isNewNonAssistantAnchor =
      index === input.targetIndex && input.targetIndex > highestAlreadyReadIndex;
    if (isPreservedAnchor || isNewNonAssistantAnchor) {
      highestNonAssistantReadAheadIndex = index;
    }
  }

  const readAheadAnchors: Array<ReadAheadTimelineItem> = [];
  for (let index = newWatermarkIndex + 1; index < input.entries.length; index++) {
    const entry = input.entries[index]!;
    if (
      (isNowRead(index, entry) && isFinalizedAssistantReply(entry)) ||
      index === highestNonAssistantReadAheadIndex
    ) {
      readAheadAnchors.push({
        bindingId: entry.bindingId,
        turnItemId: entry.turnItemId,
        messageId: entry.messageId,
      });
    }
  }
  return { advanced: true, watermarkEntry, readAheadAnchors };
}

export function advanceTimelineReadState(input: {
  readonly conversation: ConversationCursorMeta;
  readonly cursorRow: StoredReadCursorRow | undefined;
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
  readonly hiddenFinalizedAssistantCount?: number;
  readonly anchor: ConversationTimelineReadAnchor;
  readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
  readonly now: IsoDateTime;
}): CursorComputationOutcome<{
  readonly advanced: boolean;
  readonly watermarkEntry: ConversationTimelineEntry | null;
  readonly readAheadAnchors: ReadonlyArray<ReadAheadTimelineItem>;
  readonly cursorVersion: number;
  readonly markedAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly state: ConversationReadState;
}> {
  const targetIndex = input.entries.findIndex(
    (entry) =>
      entry.bindingId === input.anchor.bindingId && entry.turnItemId === input.anchor.turnItemId,
  );
  if (targetIndex < 0) return { kind: "error", reason: "invalid_anchor" };
  const targetEntry = input.entries[targetIndex]!;
  if (input.anchor.messageId != null && targetEntry.messageId !== input.anchor.messageId) {
    return { kind: "error", reason: "invalid_anchor" };
  }
  if (isInFlightTimelineEntry(targetEntry)) {
    return { kind: "error", reason: "anchor_not_finalized" };
  }

  const compacted = compactTimelineCursor({
    cursorRow: input.cursorRow,
    entries: input.entries,
    targetIndex,
    targetEntry,
  });
  if (!compacted.advanced) {
    return {
      kind: "ok",
      value: {
        ...compacted,
        cursorVersion: input.cursorRow!.cursorVersion,
        markedAt: input.cursorRow!.markedAt,
        updatedAt: input.cursorRow!.updatedAt,
        state: projectTimelineReadState(input),
      },
    };
  }

  const nextCursorVersion = (input.cursorRow?.cursorVersion ?? 0) + 1;
  const nextRow: StoredReadCursorRow = {
    conversationId: input.conversation.conversationId,
    conversationKind: input.conversation.kind,
    anchorBindingId: compacted.watermarkEntry?.bindingId ?? null,
    anchorTurnItemId: compacted.watermarkEntry?.turnItemId ?? null,
    anchorMessageId: compacted.watermarkEntry?.messageId ?? null,
    anchorEffectiveTimeMs: compacted.watermarkEntry?.effectiveTimeMs ?? null,
    readAheadAnchors: compacted.readAheadAnchors,
    roomId: null,
    roomCommittedSeq: null,
    roomMessageId: null,
    roomReadAheadSeqs: [],
    lastDeviceSource: input.deviceSource,
    cursorVersion: nextCursorVersion,
    markedAt: input.now,
    updatedAt: input.now,
  };
  return {
    kind: "ok",
    value: {
      ...compacted,
      cursorVersion: nextCursorVersion,
      markedAt: input.now,
      updatedAt: input.now,
      state: projectTimelineReadState({
        conversation: input.conversation,
        cursorRow: nextRow,
        entries: input.entries,
        ...(input.hiddenFinalizedAssistantCount === undefined
          ? {}
          : { hiddenFinalizedAssistantCount: input.hiddenFinalizedAssistantCount }),
      }),
    },
  };
}

export function findLatestUnreadRoomSeq(
  rows: ReadonlyArray<RoomMessageCursorRow>,
  cursorRow: StoredReadCursorRow | undefined,
): RoomMessageCursorRow | undefined {
  const committedSeq = cursorRow?.roomCommittedSeq ?? 0;
  const readAhead = new Set(cursorRow?.roomReadAheadSeqs ?? []);
  let latestUnread: RoomMessageCursorRow | undefined;
  for (const row of rows) {
    if (row.publicationStatus !== "committed" || row.authorKind === "user") continue;
    if (row.seq > committedSeq && !readAhead.has(row.seq)) {
      latestUnread = row;
    }
  }
  return latestUnread;
}

export function findLatestUnreadTimelineEntry(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  cursorRow: StoredReadCursorRow | undefined,
): ConversationTimelineEntry | undefined {
  const watermarkIndex = resolveWatermarkIndex(entries, cursorRow);
  const readAheadKeys = new Set(
    (cursorRow?.readAheadAnchors ?? []).map((item) =>
      timelineKey(item.bindingId, item.turnItemId),
    ),
  );
  let latestUnread: ConversationTimelineEntry | undefined;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    if (!isFinalizedAssistantReply(entry)) continue;
    const read =
      (watermarkIndex >= 0 && index <= watermarkIndex) ||
      readAheadKeys.has(timelineKey(entry.bindingId, entry.turnItemId));
    if (!read) latestUnread = entry;
  }
  return latestUnread;
}
