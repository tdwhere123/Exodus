import {
  BindingId,
  ConversationId,
  IsoDateTime,
  MessageId as NativeMessageId,
  PositiveInt,
  RoomId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  type ConversationKind,
  type ConversationReadAnchor,
  type ConversationReadCursorErrorReason,
  type ConversationReadState,
  type ConversationTimelineReadAnchor,
  MessageId as RoomMessageId,
} from "@exodus/contracts/conversation";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  readConversationTimelineEntriesInTx,
  type ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";
import {
  advanceRoomReadState,
  advanceTimelineReadState,
  findLatestUnreadRoomSeq,
  findLatestUnreadTimelineEntry,
  projectRoomReadState,
  projectTimelineReadState,
  type ConversationCursorMeta,
  type CursorComputationOutcome,
  type ReadAheadTimelineItem,
  type RoomMessageCursorRow,
  type StoredReadCursorRow,
} from "./readCursorProjection.ts";

export interface ReadCursorStoreFailure {
  readonly _tag: "read_cursor_error";
  readonly conversationId: ConversationId;
  readonly reason: ConversationReadCursorErrorReason;
}

const CURSOR_COLUMNS = `
  conversation_id AS conversationId,
  conversation_kind AS conversationKind,
  anchor_binding_id AS anchorBindingId,
  anchor_turn_item_id AS anchorTurnItemId,
  anchor_message_id AS anchorMessageId,
  anchor_effective_time_ms AS anchorEffectiveTimeMs,
  read_ahead_anchors_json AS readAheadAnchorsJson,
  room_id AS roomId,
  room_committed_seq AS roomCommittedSeq,
  room_message_id AS roomMessageId,
  room_read_ahead_seqs_json AS roomReadAheadSeqsJson,
  last_device_source AS lastDeviceSource,
  cursor_version AS cursorVersion,
  marked_at AS markedAt,
  updated_at AS updatedAt
`;

interface RawReadCursorRow {
  readonly conversationId: string;
  readonly conversationKind: ConversationKind;
  readonly anchorBindingId: string | null;
  readonly anchorTurnItemId: string | null;
  readonly anchorMessageId: string | null;
  readonly anchorEffectiveTimeMs: number | null;
  readonly readAheadAnchorsJson: string;
  readonly roomId: string | null;
  readonly roomCommittedSeq: number | null;
  readonly roomMessageId: string | null;
  readonly roomReadAheadSeqsJson: string;
  readonly lastDeviceSource: string | null;
  readonly cursorVersion: number;
  readonly markedAt: string;
  readonly updatedAt: string;
}

const ReadAheadTimelineJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      bindingId: BindingId,
      turnItemId: TurnItemId,
      messageId: Schema.NullOr(NativeMessageId),
    }),
  ),
);
const RoomReadAheadSeqsJson = Schema.fromJsonString(Schema.Array(PositiveInt));
const decodeReadAheadTimeline = Schema.decodeUnknownEffect(ReadAheadTimelineJson);
const encodeReadAheadTimeline = Schema.encodeEffect(ReadAheadTimelineJson);
const decodeRoomReadAheadSeqs = Schema.decodeUnknownEffect(RoomReadAheadSeqsJson);
const encodeRoomReadAheadSeqs = Schema.encodeEffect(RoomReadAheadSeqsJson);

function readCursorError(
  conversationId: ConversationId,
  reason: ConversationReadCursorErrorReason,
): ReadCursorStoreFailure {
  return { _tag: "read_cursor_error", conversationId, reason };
}

export function readStateProjectionChange(state: ConversationReadState): DomainProjectionChange {
  return {
    kind: "upsert",
    entity: { entity: "conversation_read_state", value: state },
  };
}

const decodeStoredCursorRow = Effect.fn("ConversationReadCursorStore.decodeCursorRow")(
  function* (row: RawReadCursorRow) {
    const readAheadAnchors = yield* decodeReadAheadTimeline(row.readAheadAnchorsJson);
    const roomReadAheadSeqs = yield* decodeRoomReadAheadSeqs(row.roomReadAheadSeqsJson);
    return {
      conversationId: ConversationId.make(row.conversationId),
      conversationKind: row.conversationKind,
      anchorBindingId: row.anchorBindingId === null ? null : BindingId.make(row.anchorBindingId),
      anchorTurnItemId:
        row.anchorTurnItemId === null ? null : TurnItemId.make(row.anchorTurnItemId),
      anchorMessageId:
        row.anchorMessageId === null ? null : NativeMessageId.make(row.anchorMessageId),
      anchorEffectiveTimeMs: row.anchorEffectiveTimeMs,
      readAheadAnchors,
      roomId: row.roomId === null ? null : RoomId.make(row.roomId),
      roomCommittedSeq: row.roomCommittedSeq,
      roomMessageId: row.roomMessageId === null ? null : RoomMessageId.make(row.roomMessageId),
      roomReadAheadSeqs,
      lastDeviceSource:
        row.lastDeviceSource === null ? null : TrimmedNonEmptyString.make(row.lastDeviceSource),
      cursorVersion: row.cursorVersion,
      markedAt: IsoDateTime.make(row.markedAt),
      updatedAt: IsoDateTime.make(row.updatedAt),
    } satisfies StoredReadCursorRow;
  },
  Effect.orDie,
);

const readConversationMetaInTx = Effect.fn(
  "ConversationReadCursorStore.readConversationMeta",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
  const [row] = yield* sql<{
    readonly conversationId: string;
    readonly kind: ConversationKind;
    readonly roomId: string | null;
    readonly updatedAt: string;
  }>`
    SELECT c.conversation_id AS conversationId, c.kind, c.room_id AS roomId, c.updated_at AS updatedAt
    FROM exodus_conversations AS c
    LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
    WHERE c.conversation_id = ${conversationId}
      AND (c.bot_id IS NULL OR b.lifecycle NOT IN ('deleting', 'deleted'))
    LIMIT 1
  `;
  if (row === undefined) return undefined;
  return {
    conversationId: ConversationId.make(row.conversationId),
    kind: row.kind,
    roomId: row.roomId === null ? null : RoomId.make(row.roomId),
    updatedAt: IsoDateTime.make(row.updatedAt),
  } satisfies ConversationCursorMeta;
});

const readTimelineDataForCursorInTx = Effect.fn(
  "ConversationReadCursorStore.readTimelineData",
)(function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
  const timeline = yield* readConversationTimelineEntriesInTx(sql, conversationId);
  const threadIds = [...new Set((timeline?.bindings ?? []).map((binding) => binding.threadId))];
  if (threadIds.length === 0) {
    return {
      entries: [] as ReadonlyArray<ConversationTimelineEntry>,
      hiddenFinalizedAssistantCount: 0,
    };
  }
  const excludedRows = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS threadId
    FROM orchestration_v2_projection_threads
    WHERE thread_id IN ${sql.in(threadIds)}
      AND (deleted_at IS NOT NULL OR archived_at IS NOT NULL)
  `;
  const excludedThreadIds = new Set(excludedRows.map((row) => row.threadId));
  const activeThreadIds = threadIds.filter((threadId) => !excludedThreadIds.has(threadId));
  if (activeThreadIds.length === 0) {
    return {
      entries: [] as ReadonlyArray<ConversationTimelineEntry>,
      hiddenFinalizedAssistantCount: 0,
    };
  }
  const entries = (timeline?.entries ?? []).filter(
    (entry) => !excludedThreadIds.has(entry.threadId),
  );
  const [hiddenRow] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count
    FROM orchestration_v2_projection_turn_items AS item
    JOIN orchestration_v2_projection_runs AS run
      ON run.run_id = item.run_id
     AND run.thread_id = item.thread_id
    LEFT JOIN orchestration_v2_projection_messages AS msg
      ON msg.message_id = json_extract(item.payload_json, '$.messageId')
    WHERE item.thread_id IN ${sql.in(activeThreadIds)}
      AND item.type = 'assistant_message'
      AND item.status NOT IN ('pending', 'running', 'waiting')
      AND COALESCE(msg.streaming, 0) = 0
      AND run.status = 'rolled_back'
  `;
  return {
    entries,
    hiddenFinalizedAssistantCount: hiddenRow?.count ?? 0,
  };
});

const readCursorRowInTx = Effect.fn("ConversationReadCursorStore.readCursorRow")(function* (
  sql: SqlClient.SqlClient,
  conversationId: ConversationId,
) {
  const [row] = yield* sql<RawReadCursorRow>`
    SELECT ${sql.unsafe(CURSOR_COLUMNS)}
    FROM exodus_conversation_read_cursors
    WHERE conversation_id = ${conversationId}
    LIMIT 1
  `;
  return row === undefined ? undefined : yield* decodeStoredCursorRow(row);
});

const readRoomMessagesForCursorInTx = Effect.fn("ConversationReadCursorStore.readRoomMessages")(
  function* (sql: SqlClient.SqlClient, roomId: RoomId) {
    const rows = yield* sql<{
      readonly messageId: string;
      readonly seq: number;
      readonly authorKind: "user" | "bot" | "system";
      readonly publicationStatus: "publishing" | "committed" | "interrupted" | "deleted";
      readonly updatedAt: string;
    }>`
      SELECT message_id AS messageId, seq, author_kind AS authorKind,
             publication_status AS publicationStatus, updated_at AS updatedAt
      FROM exodus_room_messages
      WHERE room_id = ${roomId}
      ORDER BY seq ASC
    `;
    return rows.map(
      (row): RoomMessageCursorRow => ({
        messageId: RoomMessageId.make(row.messageId),
        seq: row.seq,
        authorKind: row.authorKind,
        publicationStatus: row.publicationStatus,
        updatedAt: IsoDateTime.make(row.updatedAt),
      }),
    );
  },
);

export const readConversationReadStateFromMetaInTx = Effect.fn(
  "ConversationReadCursorStore.readStateFromMeta",
)(function* (
  sql: SqlClient.SqlClient,
  conversation: ConversationCursorMeta,
  preloadedCursorRow?: StoredReadCursorRow,
) {
  const cursorRow =
    preloadedCursorRow ?? (yield* readCursorRowInTx(sql, conversation.conversationId));
  if (conversation.kind === "room") {
    if (conversation.roomId === null) return undefined;
    const rows = yield* readRoomMessagesForCursorInTx(sql, conversation.roomId);
    return projectRoomReadState({
      conversation,
      cursorRow,
      roomId: conversation.roomId,
      rows,
    });
  }
  const { entries, hiddenFinalizedAssistantCount } = yield* readTimelineDataForCursorInTx(
    sql,
    conversation.conversationId,
  );
  return projectTimelineReadState({
    conversation,
    cursorRow,
    entries,
    hiddenFinalizedAssistantCount,
  });
});

export const readConversationReadStateInTx = Effect.fn("ConversationReadCursorStore.readState")(
  function* (sql: SqlClient.SqlClient, conversationId: ConversationId) {
    const meta = yield* readConversationMetaInTx(sql, conversationId);
    if (meta === undefined) return undefined;
    return yield* readConversationReadStateFromMetaInTx(sql, meta);
  },
);

export const readRoomReadStateChangeInTx = Effect.fn(
  "ConversationReadCursorStore.readRoomReadStateChange",
)(function* (sql: SqlClient.SqlClient, roomId: RoomId) {
  const [room] = yield* sql<{
    readonly conversationId: string;
    readonly updatedAt: string;
  }>`
    SELECT conversation_id AS conversationId, updated_at AS updatedAt
    FROM exodus_rooms
    WHERE room_id = ${roomId}
    LIMIT 1
  `;
  if (room === undefined) return undefined;
  const state = yield* readConversationReadStateFromMetaInTx(sql, {
    conversationId: ConversationId.make(room.conversationId),
    kind: "room",
    roomId,
    updatedAt: IsoDateTime.make(room.updatedAt),
  });
  return state === undefined ? undefined : readStateProjectionChange(state);
});

const upsertRoomCursorInTx = Effect.fn("ConversationReadCursorStore.upsertRoomCursor")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly roomId: RoomId;
    readonly committedSeq: number;
    readonly committedMessageId: RoomMessageId | null;
    readonly readAheadSeqs: ReadonlyArray<number>;
    readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
    readonly cursorVersion: number;
    readonly markedAt: IsoDateTime;
    readonly updatedAt: IsoDateTime;
  },
) {
  const readAheadJson = yield* encodeRoomReadAheadSeqs(
    input.readAheadSeqs.map((seq) => PositiveInt.make(seq)),
  ).pipe(Effect.orDie);
  yield* sql`
    INSERT INTO exodus_conversation_read_cursors (
      conversation_id, conversation_kind,
      anchor_binding_id, anchor_turn_item_id, anchor_message_id, anchor_effective_time_ms,
      read_ahead_anchors_json,
      room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
      last_device_source, cursor_version, marked_at, updated_at
    ) VALUES (
      ${input.conversationId}, 'room',
      NULL, NULL, NULL, NULL,
      '[]',
      ${input.roomId}, ${input.committedSeq}, ${input.committedMessageId}, ${readAheadJson},
      ${input.deviceSource}, ${input.cursorVersion}, ${input.markedAt}, ${input.updatedAt}
    )
    ON CONFLICT (conversation_id) DO UPDATE SET
      room_committed_seq = excluded.room_committed_seq,
      room_message_id = excluded.room_message_id,
      room_read_ahead_seqs_json = excluded.room_read_ahead_seqs_json,
      last_device_source = excluded.last_device_source,
      cursor_version = excluded.cursor_version,
      marked_at = excluded.marked_at,
      updated_at = excluded.updated_at
  `;
});

const upsertTimelineCursorInTx = Effect.fn("ConversationReadCursorStore.upsertTimelineCursor")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly conversationKind: "main" | "fork";
      readonly anchorBindingId: BindingId | null;
      readonly anchorTurnItemId: TurnItemId | null;
      readonly anchorMessageId: NativeMessageId | null;
      readonly anchorEffectiveTimeMs: number | null;
      readonly readAheadAnchors: ReadonlyArray<ReadAheadTimelineItem>;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly cursorVersion: number;
      readonly markedAt: IsoDateTime;
      readonly updatedAt: IsoDateTime;
    },
  ) {
    const readAheadJson = yield* encodeReadAheadTimeline(input.readAheadAnchors).pipe(Effect.orDie);
    yield* sql`
      INSERT INTO exodus_conversation_read_cursors (
        conversation_id, conversation_kind,
        anchor_binding_id, anchor_turn_item_id, anchor_message_id, anchor_effective_time_ms,
        read_ahead_anchors_json,
        room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
        last_device_source, cursor_version, marked_at, updated_at
      ) VALUES (
        ${input.conversationId}, ${input.conversationKind},
        ${input.anchorBindingId}, ${input.anchorTurnItemId}, ${input.anchorMessageId},
        ${input.anchorEffectiveTimeMs}, ${readAheadJson},
        NULL, NULL, NULL, '[]',
        ${input.deviceSource}, ${input.cursorVersion}, ${input.markedAt}, ${input.updatedAt}
      )
      ON CONFLICT (conversation_id) DO UPDATE SET
        anchor_binding_id = excluded.anchor_binding_id,
        anchor_turn_item_id = excluded.anchor_turn_item_id,
        anchor_message_id = excluded.anchor_message_id,
        anchor_effective_time_ms = excluded.anchor_effective_time_ms,
        read_ahead_anchors_json = excluded.read_ahead_anchors_json,
        last_device_source = excluded.last_device_source,
        cursor_version = excluded.cursor_version,
        marked_at = excluded.marked_at,
        updated_at = excluded.updated_at
    `;
  },
);

const commitRoomReadTargetInTx = Effect.fn("ConversationReadCursorStore.commitRoomTarget")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversation: ConversationCursorMeta;
      readonly cursorRow: StoredReadCursorRow | undefined;
      readonly roomId: RoomId;
      readonly rows: ReadonlyArray<RoomMessageCursorRow>;
      readonly targetSeq: number;
      readonly targetMessageId: RoomMessageId | null;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly now: IsoDateTime;
    },
  ): Effect.fn.Return<
    CursorComputationOutcome<{
      readonly readState: ConversationReadState;
      readonly advanced: boolean;
    }>,
    SqlError
  > {
    const outcome = advanceRoomReadState(input);
    if (outcome.kind === "error") return outcome;
    if (outcome.value.advanced) {
      yield* upsertRoomCursorInTx(sql, {
        conversationId: input.conversation.conversationId,
        roomId: input.roomId,
        committedSeq: outcome.value.committedSeq,
        committedMessageId: outcome.value.committedMessageId,
        readAheadSeqs: outcome.value.readAheadSeqs,
        deviceSource: input.deviceSource,
        cursorVersion: outcome.value.cursorVersion,
        markedAt: outcome.value.markedAt,
        updatedAt: outcome.value.updatedAt,
      });
    }
    return {
      kind: "ok",
      value: { readState: outcome.value.state, advanced: outcome.value.advanced },
    };
  },
);

const commitTimelineReadTargetInTx = Effect.fn("ConversationReadCursorStore.commitTimelineTarget")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversation: ConversationCursorMeta;
      readonly cursorRow: StoredReadCursorRow | undefined;
      readonly entries: ReadonlyArray<ConversationTimelineEntry>;
      readonly hiddenFinalizedAssistantCount: number;
      readonly anchor: ConversationTimelineReadAnchor;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly now: IsoDateTime;
    },
  ): Effect.fn.Return<
    CursorComputationOutcome<{
      readonly readState: ConversationReadState;
      readonly advanced: boolean;
    }>,
    SqlError
  > {
    const outcome = advanceTimelineReadState(input);
    if (outcome.kind === "error") return outcome;
    if (outcome.value.advanced) {
      yield* upsertTimelineCursorInTx(sql, {
        conversationId: input.conversation.conversationId,
        conversationKind: input.conversation.kind as "main" | "fork",
        anchorBindingId: outcome.value.watermarkEntry?.bindingId ?? null,
        anchorTurnItemId: outcome.value.watermarkEntry?.turnItemId ?? null,
        anchorMessageId: outcome.value.watermarkEntry?.messageId ?? null,
        anchorEffectiveTimeMs: outcome.value.watermarkEntry?.effectiveTimeMs ?? null,
        readAheadAnchors: outcome.value.readAheadAnchors,
        deviceSource: input.deviceSource,
        cursorVersion: outcome.value.cursorVersion,
        markedAt: outcome.value.markedAt,
        updatedAt: outcome.value.updatedAt,
      });
    }
    return {
      kind: "ok",
      value: { readState: outcome.value.state, advanced: outcome.value.advanced },
    };
  },
);

const markRoomConversationReadInTx = Effect.fn("ConversationReadCursorStore.markRoomRead")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversation: ConversationCursorMeta;
      readonly cursorRow: StoredReadCursorRow | undefined;
      readonly anchor: ConversationReadAnchor;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly now: IsoDateTime;
    },
  ): Effect.fn.Return<
    { readonly readState: ConversationReadState; readonly advanced: boolean },
    ReadCursorStoreFailure | SqlError
  > {
    if (input.anchor.kind !== "room_seq") {
      return yield* Effect.fail(
        readCursorError(input.conversation.conversationId, "anchor_kind_mismatch"),
      );
    }
    if (input.conversation.roomId === null || input.anchor.roomId !== input.conversation.roomId) {
      return yield* Effect.fail(readCursorError(input.conversation.conversationId, "invalid_anchor"));
    }
    const rows = yield* readRoomMessagesForCursorInTx(sql, input.conversation.roomId);
    const outcome = yield* commitRoomReadTargetInTx(sql, {
      conversation: input.conversation,
      cursorRow: input.cursorRow,
      roomId: input.conversation.roomId,
      rows,
      targetSeq: input.anchor.seq,
      targetMessageId: input.anchor.messageId ?? null,
      deviceSource: input.deviceSource,
      now: input.now,
    });
    if (outcome.kind === "error") {
      return yield* Effect.fail(readCursorError(input.conversation.conversationId, outcome.reason));
    }
    return outcome.value;
  },
);

const markTimelineConversationReadInTx = Effect.fn(
  "ConversationReadCursorStore.markTimelineRead",
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversation: ConversationCursorMeta;
    readonly cursorRow: StoredReadCursorRow | undefined;
    readonly anchor: ConversationReadAnchor;
    readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
    readonly now: IsoDateTime;
  },
): Effect.fn.Return<
  { readonly readState: ConversationReadState; readonly advanced: boolean },
  ReadCursorStoreFailure | SqlError
> {
  if (input.anchor.kind !== "timeline_item") {
    return yield* Effect.fail(
      readCursorError(input.conversation.conversationId, "anchor_kind_mismatch"),
    );
  }
  const { entries, hiddenFinalizedAssistantCount } = yield* readTimelineDataForCursorInTx(
    sql,
    input.conversation.conversationId,
  );
  const outcome = yield* commitTimelineReadTargetInTx(sql, {
    conversation: input.conversation,
    cursorRow: input.cursorRow,
    entries,
    hiddenFinalizedAssistantCount,
    anchor: input.anchor,
    deviceSource: input.deviceSource,
    now: input.now,
  });
  if (outcome.kind === "error") {
    return yield* Effect.fail(readCursorError(input.conversation.conversationId, outcome.reason));
  }
  return outcome.value;
});

export const markConversationReadInTx = Effect.fn("ConversationReadCursorStore.markRead")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly anchor: ConversationReadAnchor;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly now?: IsoDateTime;
    },
  ): Effect.fn.Return<
    { readonly readState: ConversationReadState; readonly advanced: boolean },
    ReadCursorStoreFailure | SqlError
  > {
    const conversation = yield* readConversationMetaInTx(sql, input.conversationId);
    if (conversation === undefined) {
      return yield* Effect.fail(readCursorError(input.conversationId, "conversation_not_found"));
    }
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const cursorRow = yield* readCursorRowInTx(sql, input.conversationId);
    return conversation.kind === "room"
      ? yield* markRoomConversationReadInTx(sql, {
          conversation,
          cursorRow,
          anchor: input.anchor,
          deviceSource: input.deviceSource,
          now,
        })
      : yield* markTimelineConversationReadInTx(sql, {
          conversation,
          cursorRow,
          anchor: input.anchor,
          deviceSource: input.deviceSource,
          now,
        });
  },
);

const markSingleConversationAllReadInTx = Effect.fn(
  "ConversationReadCursorStore.markSingleAllRead",
)(function* (
  sql: SqlClient.SqlClient,
  conversation: ConversationCursorMeta,
  deviceSource: typeof TrimmedNonEmptyString.Type | null,
  now: IsoDateTime,
) {
  const cursorRow = yield* readCursorRowInTx(sql, conversation.conversationId);
  if (conversation.kind === "room") {
    if (conversation.roomId === null) return undefined;
    const rows = yield* readRoomMessagesForCursorInTx(sql, conversation.roomId);
    const latestUnread = findLatestUnreadRoomSeq(rows, cursorRow);
    if (latestUnread === undefined) return undefined;
    const outcome = yield* commitRoomReadTargetInTx(sql, {
      conversation,
      cursorRow,
      roomId: conversation.roomId,
      rows,
      targetSeq: latestUnread.seq,
      targetMessageId: latestUnread.messageId,
      deviceSource,
      now,
    });
    return outcome.kind === "ok" && outcome.value.advanced ? outcome.value.readState : undefined;
  }

  const { entries, hiddenFinalizedAssistantCount } = yield* readTimelineDataForCursorInTx(
    sql,
    conversation.conversationId,
  );
  const latestUnread = findLatestUnreadTimelineEntry(entries, cursorRow);
  if (latestUnread === undefined) return undefined;
  const outcome = yield* commitTimelineReadTargetInTx(sql, {
    conversation,
    cursorRow,
    entries,
    hiddenFinalizedAssistantCount,
    anchor: {
      kind: "timeline_item",
      bindingId: latestUnread.bindingId,
      turnItemId: latestUnread.turnItemId,
      messageId: latestUnread.messageId,
    },
    deviceSource,
    now,
  });
  return outcome.kind === "ok" && outcome.value.advanced ? outcome.value.readState : undefined;
});

export const markConversationAllReadInTx = Effect.fn("ConversationReadCursorStore.markAllRead")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId?: ConversationId | null;
      readonly deviceSource: typeof TrimmedNonEmptyString.Type | null;
      readonly now?: IsoDateTime;
    },
  ): Effect.fn.Return<
    { readonly updatedStates: ReadonlyArray<ConversationReadState>; readonly advancedCount: number },
    ReadCursorStoreFailure | SqlError
  > {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    if (input.conversationId != null) {
      const conversation = yield* readConversationMetaInTx(sql, input.conversationId);
      if (conversation === undefined) {
        return yield* Effect.fail(readCursorError(input.conversationId, "conversation_not_found"));
      }
      const updated = yield* markSingleConversationAllReadInTx(
        sql,
        conversation,
        input.deviceSource,
        now,
      );
      return updated === undefined
        ? { updatedStates: [], advancedCount: 0 }
        : { updatedStates: [updated], advancedCount: 1 };
    }

    const activeRows = yield* sql<{
      readonly conversationId: string;
      readonly kind: ConversationKind;
      readonly roomId: string | null;
      readonly updatedAt: string;
    }>`
      SELECT c.conversation_id AS conversationId, c.kind, c.room_id AS roomId, c.updated_at AS updatedAt
      FROM exodus_conversations AS c
      LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
      LEFT JOIN exodus_forks AS f ON f.fork_conversation_id = c.conversation_id
      LEFT JOIN exodus_rooms AS r ON r.conversation_id = c.conversation_id
      WHERE (c.kind = 'main' AND b.lifecycle = 'active')
         OR (c.kind = 'fork' AND b.lifecycle = 'active' AND (f.status IS NULL OR f.status = 'active'))
         OR (c.kind = 'room' AND r.room_id IS NOT NULL)
      ORDER BY c.conversation_id ASC
    `;
    const updatedStates: Array<ConversationReadState> = [];
    for (const row of activeRows) {
      const updated = yield* markSingleConversationAllReadInTx(
        sql,
        {
          conversationId: ConversationId.make(row.conversationId),
          kind: row.kind,
          roomId: row.roomId === null ? null : RoomId.make(row.roomId),
          updatedAt: IsoDateTime.make(row.updatedAt),
        },
        input.deviceSource,
        now,
      );
      if (updated !== undefined) updatedStates.push(updated);
    }
    return { updatedStates, advancedCount: updatedStates.length };
  },
);
