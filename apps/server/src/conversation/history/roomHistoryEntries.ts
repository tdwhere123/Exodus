import {
  BotId,
  IsoDateTime,
  PositiveInt,
  Revision,
  SourceId,
  TrimmedNonEmptyString,
  type BindingId,
} from "@exodus/contracts/protocol/identity";
import type { SourceAuthor } from "@exodus/contracts/source";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { matchesIsoTimeBounds } from "../timeline/earlyHistorySearch.ts";
import type { MaterializedHistoryRecord } from "./historyEntries.ts";
import type { HistoryContextTarget } from "./historyTimelinePaging.ts";
import {
  historyRecordInaccessible,
  invalidRequest,
  type AuthorizedHistoryConversation,
} from "./historyScope.ts";

interface CommittedRoomMessageRow {
  readonly message_id: string;
  readonly seq: number;
  readonly author_kind: "user" | "bot" | "system";
  readonly author_bot_id: string | null;
  readonly body_text: string;
  readonly source_id: string;
  readonly source_revision: number;
  readonly created_at: string;
}

type RoomHistoryWindow =
  | { readonly kind: "pivot"; readonly seq?: number; readonly messageId?: string }
  | {
      readonly kind: "page";
      readonly afterSeq?: number;
      readonly direction: "older" | "newer";
      readonly limit: number;
    };

const loadRoomHistoryRecordsInTx = Effect.fn("BotHistoryEntries.loadRoom")(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  options: {
    readonly bindingId?: BindingId;
  },
  window: RoomHistoryWindow,
) {
  if (conversation.roomId === null || options.bindingId !== undefined) {
    return [] as ReadonlyArray<MaterializedHistoryRecord>;
  }
  const rows = yield* sql<CommittedRoomMessageRow>`
    SELECT
      m.message_id,
      m.seq,
      m.author_kind,
      m.author_bot_id,
      m.body_text,
      m.source_id,
      s.revision AS source_revision,
      m.created_at
    FROM exodus_room_messages AS m
    JOIN exodus_source_refs AS s
      ON s.source_id = m.source_id
     AND s.owner_kind = 'room'
     AND s.owner_id = m.room_id
     AND s.native_kind = 'room_message'
     AND s.native_scope_id = m.room_id
     AND s.native_id = m.message_id
    WHERE m.room_id = ${conversation.roomId}
      AND m.publication_status = 'committed'
      AND s.publication_status = 'committed'
      AND s.deleted_at IS NULL
      ${window.kind === "pivot" && window.seq !== undefined ? sql`AND m.seq = ${window.seq}` : sql``}
      ${window.kind === "pivot" && window.messageId !== undefined ? sql`AND m.message_id = ${window.messageId}` : sql``}
      ${
        window.kind === "page" && window.afterSeq !== undefined
          ? window.direction === "older"
            ? sql`AND m.seq < ${window.afterSeq}`
            : sql`AND m.seq > ${window.afterSeq}`
          : sql``
      }
    ${window.kind === "page" && window.direction === "older" ? sql`ORDER BY m.seq DESC` : sql`ORDER BY m.seq ASC`}
    LIMIT ${window.kind === "pivot" ? 1 : window.limit}
  `;

  const records: Array<MaterializedHistoryRecord> = [];
  for (const row of rows) {
    const roomSeq = PositiveInt.make(row.seq);
    const sourceRef = {
      sourceId: SourceId.make(row.source_id),
      revision: Revision.make(row.source_revision),
    };
    const author: SourceAuthor =
      row.author_kind === "bot" && row.author_bot_id !== null
        ? { kind: "bot", botId: BotId.make(row.author_bot_id) }
        : { kind: row.author_kind === "user" ? "user" : "system" };
    const link = TrimmedNonEmptyString.make(
      formatHistoryLinkHref({
        conversationId: conversation.conversationId,
        roomSeq,
        messageId: row.message_id,
        sourceId: sourceRef.sourceId,
        revision: sourceRef.revision,
      }),
    );
    const parsedTime = Date.parse(row.created_at);
    records.push({
      entry: {
        conversationId: conversation.conversationId,
        conversationKind: "room",
        conversationTitle: conversation.title,
        bindingId: null,
        projectId: conversation.projectId,
        turnItemId: null,
        messageId: TrimmedNonEmptyString.make(row.message_id),
        roomSeq,
        author,
        createdAt: IsoDateTime.make(row.created_at),
        text: row.body_text,
        sourceRef,
        link,
      },
      sortTimeMs: Number.isFinite(parsedTime) ? parsedTime : row.seq,
      positionKey: `room:${String(row.seq).padStart(12, "0")}:${row.message_id}`,
      searchText: row.body_text,
    });
  }
  return records;
});

/** Room sequences are unique within the already authorized Room. No whole-room materialization. */
export const readRoomHistoryPageInTx = Effect.fn("BotHistoryEntries.readRoomPage")(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  input: {
    readonly bindingId?: BindingId;
    readonly from?: IsoDateTime;
    readonly to?: IsoDateTime;
    readonly positionKey: string | null;
    readonly direction: "older" | "newer";
    readonly limit: number;
  },
) {
  let afterSeq: number | undefined;
  if (input.positionKey !== null) {
    const match = /^room:(\d+):(.+)$/s.exec(input.positionKey);
    const seq = match === null ? NaN : Number(match[1]);
    if (match === null || !Number.isSafeInteger(seq) || seq < 1) {
      return yield* Effect.fail(invalidRequest("History read cursor is no longer accessible."));
    }
    const [pivot] = yield* loadRoomHistoryRecordsInTx(sql, conversation, input, {
      kind: "pivot",
      seq,
      messageId: match[2]!,
    });
    if (
      pivot?.positionKey !== input.positionKey ||
      !matchesIsoTimeBounds(pivot.entry.createdAt, input.from, input.to)
    ) {
      return yield* Effect.fail(invalidRequest("History read cursor is no longer accessible."));
    }
    afterSeq = seq;
  }
  // Bound every query by sequence, then enforce the existing JS timestamp semantics.
  // A sparse range can need several batches, but an unusual stored timestamp cannot
  // turn a nonempty range into a false end-of-history result.
  const rows: Array<MaterializedHistoryRecord> = [];
  let pageAfter = afterSeq;
  const batchSize = input.limit + 1;
  while (rows.length < batchSize) {
    const batch = yield* loadRoomHistoryRecordsInTx(sql, conversation, input, {
      kind: "page",
      ...(pageAfter === undefined ? {} : { afterSeq: pageAfter }),
      direction: input.direction,
      limit: batchSize,
    });
    rows.push(
      ...batch.filter((record) =>
        matchesIsoTimeBounds(record.entry.createdAt, input.from, input.to),
      ),
    );
    if (batch.length < batchSize) break;
    pageAfter = batch.at(-1)!.entry.roomSeq!;
  }
  const hasMore = rows.length > input.limit;
  const records = rows.slice(0, input.limit);
  return {
    records: input.direction === "older" ? records.reverse() : records,
    hasOlder: input.direction === "older" ? hasMore : afterSeq !== undefined,
    hasNewer: input.direction === "newer" ? hasMore : afterSeq !== undefined,
  };
});

/** Exact Room search can walk bounded committed batches; time matching is applied by
 * the caller after each page so an unusual stored timestamp cannot truncate the scan. */
const readRoomHistoryBatchInTx = (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  input: { readonly bindingId?: BindingId; readonly afterSeq?: number; readonly limit: number },
) =>
  loadRoomHistoryRecordsInTx(sql, conversation, input, {
    kind: "page",
    direction: "newer",
    ...(input.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
    limit: input.limit,
  });

export const forEachRoomHistoryBatchInTx = Effect.fn("BotHistoryEntries.scanRoomBatches")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    input: {
      readonly bindingId?: BindingId;
      readonly from?: IsoDateTime;
      readonly to?: IsoDateTime;
      readonly limit: number;
    },
    consume: (records: ReadonlyArray<MaterializedHistoryRecord>) => void,
  ) {
    let afterSeq: number | undefined;
    for (;;) {
      const batch = yield* readRoomHistoryBatchInTx(sql, conversation, {
        ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
        ...(afterSeq === undefined ? {} : { afterSeq }),
        limit: input.limit,
      });
      consume(
        batch.filter((record) =>
          matchesIsoTimeBounds(record.entry.createdAt, input.from, input.to),
        ),
      );
      if (batch.length < input.limit) return;
      afterSeq = batch.at(-1)!.entry.roomSeq!;
    }
  },
);

export const readRoomHistoryContextInTx = Effect.fn("BotHistoryEntries.readRoomContext")(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  input: {
    readonly target: HistoryContextTarget;
    readonly beforeCount: number;
    readonly afterCount: number;
  },
) {
  const target = input.target;
  if (
    (target.bindingId !== undefined && target.turnItemId !== undefined) ||
    (target.roomSeq === undefined &&
      (target.messageId === undefined || target.bindingId !== undefined))
  )
    return yield* Effect.fail(historyRecordInaccessible());
  const [pivot] = yield* loadRoomHistoryRecordsInTx(
    sql,
    conversation,
    {},
    {
      kind: "pivot",
      ...(target.roomSeq === undefined
        ? { messageId: target.messageId! }
        : { seq: target.roomSeq }),
    },
  );
  if (pivot?.entry.roomSeq == null) return yield* Effect.fail(historyRecordInaccessible());
  const [before, after] = yield* Effect.all([
    loadRoomHistoryRecordsInTx(
      sql,
      conversation,
      {},
      {
        kind: "page",
        direction: "older",
        afterSeq: pivot.entry.roomSeq,
        limit: input.beforeCount + 1,
      },
    ),
    loadRoomHistoryRecordsInTx(
      sql,
      conversation,
      {},
      {
        kind: "page",
        direction: "newer",
        afterSeq: pivot.entry.roomSeq,
        limit: input.afterCount + 1,
      },
    ),
  ]);
  const selectedBefore = before.slice(0, input.beforeCount).reverse();
  const selectedAfter = after.slice(0, input.afterCount);
  return {
    targetIndex: selectedBefore.length,
    hasOlder: before.length > input.beforeCount,
    hasNewer: after.length > input.afterCount,
    read: () => Effect.succeed([...selectedBefore, pivot, ...selectedAfter]),
  };
});
