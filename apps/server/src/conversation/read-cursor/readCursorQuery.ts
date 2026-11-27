import { ConversationId, IsoDateTime, RoomId } from "@exodus/contracts/protocol/identity";
import type { ConversationKind, ConversationReadState } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { readConversationReadStateFromMetaInTx } from "./readCursorStore.ts";

export const readConversationReadStatesPageInTx = Effect.fn(
  "ConversationReadCursorQuery.readStatesPageInTx",
)(function* (
  sql: SqlClient.SqlClient,
  afterConversationId: string | undefined,
  pageSize: number,
) {
  const rows = yield* sql<{
    readonly conversationId: string;
    readonly kind: ConversationKind;
    readonly roomId: string | null;
    readonly updatedAt: string;
  }>`
    SELECT c.conversation_id AS conversationId, c.kind, c.room_id AS roomId, c.updated_at AS updatedAt
    FROM exodus_conversations AS c
    LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
    WHERE (c.bot_id IS NULL OR b.lifecycle NOT IN ('deleting', 'deleted'))
      ${afterConversationId === undefined ? sql`` : sql`AND c.conversation_id > ${afterConversationId}`}
    ORDER BY c.conversation_id ASC
    LIMIT ${pageSize}
  `;
  const states: Array<ConversationReadState> = [];
  for (const row of rows) {
    const state = yield* readConversationReadStateFromMetaInTx(sql, {
      conversationId: ConversationId.make(row.conversationId),
      kind: row.kind,
      roomId: row.roomId === null ? null : RoomId.make(row.roomId),
      updatedAt: IsoDateTime.make(row.updatedAt),
    });
    if (state !== undefined) states.push(state);
  }
  return states as ReadonlyArray<ConversationReadState>;
});
