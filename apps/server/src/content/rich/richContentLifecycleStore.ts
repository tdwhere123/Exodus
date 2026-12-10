import { ExecutionCallerContext } from "@exodus/contracts/access";
import { type RichViewId } from "@exodus/contracts/content";
import {
  RoomId,
  type BindingId,
  type BotId,
  type ConversationId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  threadHtmlRenderAttachmentIds,
  toSafeThreadAttachmentSegment,
} from "../attachment/attachmentStore.ts";
import { RichContentSources } from "./richContentSources.ts";

const decodeCallerContext = Schema.decodeUnknownSync(ExecutionCallerContext);
const decodeTurnPayloadJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      toolName: Schema.optionalKey(Schema.NullOr(Schema.String)),
      output: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

export interface LiveBotState {
  readonly lifecycle: string;
  readonly deletionBarrierAt: string | null;
}

export interface LiveConversationState {
  readonly kind: string;
  readonly botId: string | null;
  readonly roomId: string | null;
}

export interface LiveBindingState {
  readonly status: string;
  readonly invalidationReason: string | null;
  readonly caller: ExecutionCallerContext;
}

export interface BotCleanupDbResult {
  readonly deletedViewCount: number;
  readonly deletedReceiptCount: number;
  readonly privateThreadIds: ReadonlyArray<ThreadId>;
}

export const readBotState = Effect.fn("RichContentStore.readBotState")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LiveBotState>`
    SELECT lifecycle, deletion_barrier_at AS deletionBarrierAt
    FROM exodus_bots
    WHERE bot_id = ${botId}
    LIMIT 1
  `;
  return row;
});

export const readConversationState = Effect.fn("RichContentStore.readConversationState")(function* (
  conversationId: ConversationId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<LiveConversationState>`
      SELECT kind, bot_id AS botId, room_id AS roomId
      FROM exodus_conversations
      WHERE conversation_id = ${conversationId}
      LIMIT 1
    `;
  return row;
});

export const readRoomExists = Effect.fn("RichContentStore.readRoomExists")(function* (
  roomId: RoomId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok FROM exodus_rooms WHERE room_id = ${roomId} LIMIT 1
  `;
  return row !== undefined;
});

export const isRoomMemberActive = Effect.fn("RichContentStore.isRoomMemberActive")(function* (
  roomId: RoomId,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly ok: number }>`
    SELECT 1 AS ok
    FROM exodus_room_members
    WHERE room_id = ${roomId} AND bot_id = ${botId} AND status = 'active'
    LIMIT 1
  `;
  return row !== undefined;
});

export const readBotViewContext = Effect.fn("RichContentStore.readBotViewContext")(function* (
  caller: ExecutionCallerContext,
) {
  const conversation = yield* readConversationState(caller.conversationId);
  if (conversation === undefined) return undefined;
  const context = {
    author: { kind: "bot", botId: caller.botId, originBindingId: caller.bindingId },
    conversationId: caller.conversationId,
    projectId: caller.projectId,
  } as const;
  if (caller.kind === "room_member") {
    if (conversation.roomId === null) return undefined;
    const roomId = RoomId.make(conversation.roomId);
    if (!(yield* isRoomMemberActive(roomId, caller.botId))) return undefined;
    return { ...context, roomId, workItemId: null };
  }
  if (caller.kind === "ephemeral_worker") {
    const attempt = yield* (yield* RichContentSources).readWorkAttemptByChildThread(
      caller.threadId,
    );
    if (attempt?.bindingId !== caller.bindingId) return undefined;
    return { ...context, roomId: null, workItemId: attempt.workItemId };
  }
  return { ...context, roomId: null, workItemId: null };
});

interface BindingRow {
  readonly bindingId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly kind: string;
  readonly generation: number;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly status: string;
  readonly invalidationReason: string | null;
}

function decodeBindingRow(row: BindingRow): LiveBindingState {
  return {
    status: row.status,
    invalidationReason: row.invalidationReason,
    caller: decodeCallerContext({
      bindingId: row.bindingId,
      conversationId: row.conversationId,
      botId: row.botId,
      kind: row.kind,
      generation: row.generation,
      projectId: row.projectId,
      threadId: row.threadId,
    }),
  };
}

export const readCallerFromBinding = Effect.fn("RichContentStore.readCallerFromBinding")(function* (
  bindingId: BindingId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BindingRow>`
      SELECT
        binding_id AS bindingId,
        conversation_id AS conversationId,
        bot_id AS botId,
        kind,
        generation,
        project_id AS projectId,
        thread_id AS threadId,
        status,
        invalidation_reason AS invalidationReason
      FROM exodus_execution_bindings
      WHERE binding_id = ${bindingId}
      LIMIT 1
    `;
  return row === undefined ? undefined : decodeBindingRow(row);
});

export const readLatestBindingForConversation = Effect.fn(
  "RichContentStore.readLatestBindingForConversation",
)(function* (conversationId: ConversationId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BindingRow>`
      SELECT
        binding_id AS bindingId,
        conversation_id AS conversationId,
        bot_id AS botId,
        kind,
        generation,
        project_id AS projectId,
        thread_id AS threadId,
        status,
        invalidation_reason AS invalidationReason
      FROM exodus_execution_bindings
      WHERE conversation_id = ${conversationId}
      ORDER BY CASE WHEN status = 'valid' THEN 0 ELSE 1 END, generation DESC, updated_at DESC
      LIMIT 1
    `;
  return row === undefined ? undefined : decodeBindingRow(row);
});

export const readProjectGrantStatus = Effect.fn("RichContentStore.readProjectGrantStatus")(
  function* (botId: BotId, projectId: ProjectId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly status: string }>`
      SELECT status
      FROM exodus_bot_project_grants
      WHERE bot_id = ${botId} AND project_id = ${projectId}
      LIMIT 1
    `;
    return row?.status;
  },
);

const deleteViewsWithReceiptsInTx = Effect.fn("RichContentStore.deleteViewsWithReceiptsInTx")(
  function* (viewIds: ReadonlyArray<RichViewId>) {
    const sql = yield* SqlClient.SqlClient;
    let deletedReceiptCount = 0;
    for (const batch of Arr.chunksOf(viewIds, 500)) {
      const receipts = yield* sql`
        DELETE FROM exodus_ui_action_receipts
        WHERE view_id IN ${sql.in(batch)}
        RETURNING action_id
      `;
      deletedReceiptCount += receipts.length;
      yield* sql`DELETE FROM exodus_ui_views WHERE view_id IN ${sql.in(batch)}`;
    }
    return deletedReceiptCount;
  },
);

export const deletePrivateViewsForBotInTx = Effect.fn(
  "RichContentStore.deletePrivateViewsForBotInTx",
)(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const threadRows = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT DISTINCT eb.thread_id AS threadId
        FROM exodus_execution_bindings eb
        JOIN exodus_conversations c ON c.conversation_id = eb.conversation_id
        WHERE eb.bot_id = ${botId}
          AND c.room_id IS NULL
          AND eb.kind <> 'room_member'
      `;

      const viewRows = yield* sql<{ readonly viewId: RichViewId }>`
        SELECT view_id AS viewId
        FROM exodus_ui_views
        WHERE room_id IS NULL
          AND (
            author_bot_id = ${botId}
            OR conversation_id IN (
              SELECT conversation_id
              FROM exodus_conversations
              WHERE bot_id = ${botId} AND room_id IS NULL
            )
            OR work_item_id IN (
              SELECT work_item_id
              FROM exodus_work_items
              WHERE responsible_bot_id = ${botId}
                AND json_extract(origin_audience_json, '$.kind') = 'bot_private'
            )
          )
      `;

      return {
        deletedViewCount: viewRows.length,
        deletedReceiptCount: yield* deleteViewsWithReceiptsInTx(viewRows.map((row) => row.viewId)),
        privateThreadIds: threadRows.map((row) => row.threadId),
      } satisfies BotCleanupDbResult;
    }),
  );
});

export const deleteViewsForConversationInTx = Effect.fn(
  "RichContentStore.deleteViewsForConversationInTx",
)(function* (conversationId: ConversationId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const threadRows = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT DISTINCT thread_id AS threadId
        FROM exodus_execution_bindings
        WHERE conversation_id = ${conversationId}
      `;

      const viewRows = yield* sql<{ readonly viewId: RichViewId }>`
        SELECT view_id AS viewId
        FROM exodus_ui_views
        WHERE conversation_id = ${conversationId}
      `;

      return {
        deletedViewCount: viewRows.length,
        deletedReceiptCount: yield* deleteViewsWithReceiptsInTx(viewRows.map((row) => row.viewId)),
        privateThreadIds: threadRows.map((row) => row.threadId),
      } satisfies BotCleanupDbResult;
    }),
  );
});

export const findHtmlRenderAttachmentIdsForThreads = Effect.fn(
  "RichContentStore.findHtmlRenderAttachmentIdsForThreads",
)(function* (threadIds: ReadonlyArray<ThreadId>) {
  const sql = yield* SqlClient.SqlClient;
  const byThread = new Map<ThreadId, ReadonlyArray<string>>();

  for (const threadId of threadIds) {
    const rows = yield* sql<{ readonly payloadJson: string }>`
      SELECT payload_json AS payloadJson
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND json_valid(payload_json)
    `;
    const items: Array<{
      readonly toolName: string | null | undefined;
      readonly output?: unknown;
    }> = [];
    for (const row of rows) {
      const parsed = decodeTurnPayloadJsonOption(row.payloadJson);
      if (Option.isSome(parsed) && typeof parsed.value.toolName === "string") {
        items.push({ toolName: parsed.value.toolName, output: parsed.value.output });
      }
    }
    const attachmentIds = threadHtmlRenderAttachmentIds(threadId, items);
    if (attachmentIds.length > 0) {
      byThread.set(threadId, attachmentIds);
    }
  }
  return byThread;
});

export const findProtectedAttachmentIdsForThreadSegments = Effect.fn(
  "RichContentStore.findProtectedAttachmentIdsForThreadSegments",
)(function* (targetThreadIds: ReadonlyArray<ThreadId>) {
  if (targetThreadIds.length === 0) return new Set<string>();
  const targetSet = new Set<string>(targetThreadIds);
  const targetSegments = new Set<string>();
  for (const threadId of targetThreadIds) {
    const segment = toSafeThreadAttachmentSegment(threadId);
    if (segment !== null) targetSegments.add(segment);
  }
  if (targetSegments.size === 0) return new Set<string>();

  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: ThreadId }>`
    SELECT DISTINCT thread_id AS threadId
    FROM exodus_execution_bindings
  `;
  const collidingThreads = rows
    .map((row) => row.threadId)
    .filter((threadId) => {
      if (targetSet.has(threadId)) return false;
      const segment = toSafeThreadAttachmentSegment(threadId);
      return segment !== null && targetSegments.has(segment);
    });
  if (collidingThreads.length === 0) return new Set<string>();

  const collidingIdsByThread = yield* findHtmlRenderAttachmentIdsForThreads(collidingThreads);
  const protectedIds = new Set<string>();
  for (const ids of collidingIdsByThread.values()) {
    for (const id of ids) protectedIds.add(id);
  }
  return protectedIds;
});
