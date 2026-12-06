import {
  BindingId,
  ConversationId,
  MessageId,
  PositiveInt,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Call only with a live, authorized formal source from the view replay. */
export const readRichExcerptNavigation = Effect.fn("RichContent.readExcerptNavigation")(function* (
  source: SourceRef,
) {
  const sql = yield* SqlClient.SqlClient;
  const { locator } = source;
  if (locator.kind === "room_message") {
    const [match] = yield* sql<{ conversationId: string; seq: number }>`
        SELECT room.conversation_id AS conversationId, message.seq
        FROM exodus_room_messages message
        JOIN exodus_rooms room USING (room_id)
        WHERE message.room_id = ${locator.roomId} AND message.message_id = ${locator.messageId}
          AND message.source_id = ${source.sourceId} AND message.revision = ${source.revision}
          AND message.publication_status = 'committed'
      `;
    return match === undefined
      ? undefined
      : {
          conversationId: ConversationId.make(match.conversationId),
          roomSeq: PositiveInt.make(match.seq),
          messageId: locator.messageId,
        };
  }
  if (locator.kind !== "thread_message") return undefined;
  const [match] = yield* sql<{
    conversationId: string;
    bindingId: string;
    turnItemId: string;
  }>`
      SELECT binding.conversation_id AS conversationId, binding.binding_id AS bindingId,
        item.turn_item_id AS turnItemId
      FROM exodus_execution_bindings binding
      JOIN orchestration_v2_projection_turn_items item ON item.thread_id = binding.thread_id
      WHERE binding.thread_id = ${locator.threadId}
        AND binding.kind IN ('bot_main', 'bot_fork')
        AND item.type IN ('user_message', 'assistant_message')
        AND json_extract(item.payload_json, '$.messageId') = ${locator.messageId}
      ORDER BY item.ordinal DESC
      LIMIT 1
    `;
  return match === undefined
    ? undefined
    : {
        conversationId: ConversationId.make(match.conversationId),
        bindingId: BindingId.make(match.bindingId),
        turnItemId: TurnItemId.make(match.turnItemId),
        messageId: MessageId.make(locator.messageId),
      };
});
