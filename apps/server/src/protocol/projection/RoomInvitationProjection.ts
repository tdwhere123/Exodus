import type { RoomInvitationGrant, RoomInvitationSuggestion } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

// Only the public question and the user's controls belong in a Room projection.
// The issuing Run and the frozen authority stay in SQLite.
export const projectRoomInvitations = Effect.fn("RoomProjection.invitations")(function* <
  Row extends { readonly roomId: string },
>(sql: SqlClient.SqlClient, rows: ReadonlyArray<Row>) {
  if (!rows.length) return [];
  const ids = rows.map((room) => room.roomId);
  const grants = yield* sql<RoomInvitationGrant & { roomId: string }>`
    SELECT room_id AS roomId, bot_id AS botId, remaining FROM exodus_room_invitation_grants
    WHERE room_id IN ${sql.in(ids)} ORDER BY room_id, bot_id
  `;
  const pending = yield* sql<
    Omit<RoomInvitationSuggestion, "allowReply"> & {
      roomId: string;
      allowReply: number | null;
    }
  >`
    SELECT proposal.room_id AS roomId, proposal.message_id AS messageId, recipient_bot_id AS recipientBotId, question,
           json_extract(witness_json, '$.origin.allowReply') AS allowReply
    FROM exodus_room_invitations AS proposal
    JOIN exodus_room_messages AS human ON human.message_id = proposal.message_id
    JOIN exodus_source_refs AS source ON source.source_id = human.source_id
    WHERE proposal.room_id IN ${sql.in(ids)} AND proposal.decision_json IS NULL
      AND human.publication_status = 'committed' AND human.revision = json_extract(witness_json, '$.origin.humanRevision')
      AND source.publication_status = 'committed' AND source.deleted_at IS NULL AND source.revision = human.revision
    ORDER BY proposal.room_id, human.seq
  `;
  const grantsByRoom = Map.groupBy(grants, (row) => row.roomId);
  const pendingByRoom = Map.groupBy(pending, (row) => row.roomId);
  return rows.map((room) => {
    const invitationGrants = grantsByRoom
      .get(room.roomId)
      ?.map(({ botId, remaining }) => ({ botId, remaining }));
    const invitationSuggestions = pendingByRoom
      .get(room.roomId)
      ?.map(({ messageId, recipientBotId, question, allowReply }) => ({
        messageId,
        recipientBotId,
        question,
        allowReply: allowReply === 1,
      }));
    return {
      ...room,
      ...(invitationGrants && { invitationGrants }),
      ...(invitationSuggestions && { invitationSuggestions }),
    };
  });
});
