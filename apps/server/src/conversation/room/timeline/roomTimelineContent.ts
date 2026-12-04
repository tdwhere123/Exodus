import { ChatAttachment } from "@exodus/contracts/content";
import type { TimelineWindowAroundRequest } from "@exodus/contracts/conversation";
import type {
  BindingId,
  CommandId,
  ConversationId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { canReadThreadAsset } from "../../../content/attachment/threadAssetAuthorization.ts";
import { readVisibleThreadTurnItemsInTx } from "../../../execution/engine/projection/timeline/timelineIndex.ts";
import {
  buildCrossBindingTimelineEntries,
  readBindingMetaInTx,
} from "../../chapter/chapterStore.ts";
import { roomNativeMessageId } from "../admission/roomAdmission.ts";

const decodeRoomDeliveryAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      inputs: Schema.optionalKey(
        Schema.Struct({ attachments: Schema.optionalKey(Schema.Array(ChatAttachment)) }),
      ),
    }),
  ),
);

export const readRoomTimelineContentInTx = Effect.fn("RoomTimeline.readContent")(function* (
  sql: SqlClient.SqlClient,
  request: Extract<TimelineWindowAroundRequest, { roomMessageId: unknown }>,
) {
  const { conversationId, roomMessageId } = request;
  const [message] = yield* sql<{
    readonly roomId: string;
    readonly authorKind: string;
    readonly nativeThreadId: ThreadId | null;
    readonly nativeRunId: RunId | null;
    readonly nativeMessageId: string | null;
  }>`
      SELECT message.room_id AS roomId, message.author_kind AS authorKind,
             message.native_thread_id AS nativeThreadId, message.native_run_id AS nativeRunId,
             message.native_message_id AS nativeMessageId
      FROM exodus_room_messages AS message
      JOIN exodus_rooms AS room ON room.room_id = message.room_id
      WHERE room.conversation_id = ${conversationId} AND message.message_id = ${roomMessageId}
        AND message.publication_status <> 'deleted'
    `;
  if (message === undefined) {
    return yield* Effect.fail({ _tag: "conversation_not_found", conversationId } as const);
  }
  const deliveries =
    message.authorKind === "user"
      ? yield* sql<{
          readonly bindingId: BindingId;
          readonly runId: RunId | null;
          readonly commandId: CommandId;
          readonly frozenInput: string;
        }>`
            SELECT binding_id AS bindingId, native_run_id AS runId, command_id AS commandId,
                   frozen_input_json AS frozenInput
            FROM exodus_recipient_deliveries
            WHERE room_id = ${message.roomId} AND message_id = ${roomMessageId}
            ORDER BY delivery_id
          `
      : [];
  const uploadedAttachments =
    deliveries[0] === undefined
      ? []
      : ((yield* decodeRoomDeliveryAttachments(deliveries[0].frozenInput)).inputs?.attachments ??
        []);
  const assistantBindings =
    message.nativeThreadId === null || message.nativeRunId === null
      ? []
      : yield* sql<{ readonly bindingId: BindingId }>`
          SELECT binding_id AS bindingId FROM exodus_execution_bindings
          WHERE thread_id = ${message.nativeThreadId} AND conversation_id = ${conversationId}
            AND kind = 'room_member'
        `;
  const targets = [
    ...deliveries.map((delivery) => ({
      ...delivery,
      userMessageId: roomNativeMessageId(delivery.commandId),
    })),
    ...assistantBindings.map(({ bindingId }) => ({
      bindingId,
      runId: message.nativeRunId,
      userMessageId: null,
    })),
  ];
  const entries = yield* Effect.forEach(targets, ({ bindingId, runId, userMessageId }) =>
    readRoomVisibleContentInTx(sql, { conversationId, bindingId, runId, message, userMessageId }),
  );
  return { entries: entries.flat(), uploadedAttachments };
});

const readRoomVisibleContentInTx = Effect.fn("RoomTimeline.readVisibleContent")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly conversationId: ConversationId;
    readonly bindingId: BindingId;
    readonly runId: RunId | null;
    readonly userMessageId: ReturnType<typeof roomNativeMessageId> | null;
    readonly message: { readonly authorKind: string; readonly nativeMessageId: string | null };
  },
) {
  const { conversationId, bindingId, runId, message, userMessageId } = input;
  if (runId === null) return [];
  const binding = yield* readBindingMetaInTx(sql, bindingId);
  if (
    binding?.kind !== "room_member" ||
    binding.conversationId !== conversationId ||
    !(yield* canReadThreadAsset({ threadId: binding.threadId }))
  )
    return [];
  const rows = yield* readVisibleThreadTurnItemsInTx(sql, [binding.threadId], [runId]);
  const contentRows = rows.filter((row) =>
    message.authorKind === "user"
      ? row.itemType === "dynamic_tool" ||
        row.itemType === "secret_request" ||
        row.itemType === "link_request" ||
        (row.itemType === "user_message" && row.messageId === userMessageId)
      : row.itemType === "assistant_message" && row.messageId === message.nativeMessageId,
  );
  return buildCrossBindingTimelineEntries(conversationId, [binding], contentRows);
});
