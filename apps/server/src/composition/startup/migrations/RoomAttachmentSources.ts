import * as NodeServices from "@effect/platform-node/NodeServices";
import type { RoomMessage } from "@exodus/contracts/conversation";
import type { BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import {
  decodeRoomAttachments,
  registerRoomAttachments,
  copyRoomUpload,
  type RoomAttachment,
} from "../../../conversation/room/timeline/roomAttachmentSources.ts";
import { roomAttachmentKey } from "../../../source/reader/sourceStore.ts";

type HistoricalMessage = Pick<RoomMessage, "roomId" | "messageId" | "sourceId" | "createdAt"> & {
  authorBotId: BotId | null;
  threadId: string | null;
  uploads: string | null;
  claimed: string | null;
};

const restoreAttachments = Effect.fn("RoomSources.restoreAttachments")(function* (
  attachmentsDir: string,
  row: HistoricalMessage,
  restored: Set<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const uploads = row.uploads ? yield* decodeRoomAttachments(row.uploads) : [];
  const claimed = row.claimed ? yield* decodeRoomAttachments(row.claimed) : [];
  const files: RoomAttachment[] = [];
  for (const [index, attachment] of (row.authorBotId === null ? uploads : claimed).entries()) {
    const key = roomAttachmentKey(row.messageId, attachment.id);
    if (restored.has(key)) continue;
    if ((yield* sql`SELECT 1 FROM exodus_source_refs WHERE source_id = ${key}`).length) {
      restored.add(key);
      continue;
    }
    // A pending id may already have expired. Match the claim in the same
    // delivery by ordinal and descriptor, never by filename across recipients.
    const candidate = claimed[index];
    let file: RoomAttachment | undefined;
    if (
      row.threadId &&
      candidate &&
      candidate.name === attachment.name &&
      candidate.type === attachment.type &&
      candidate.sizeBytes === attachment.sizeBytes &&
      candidate.mimeType.toLowerCase() === attachment.mimeType.toLowerCase()
    ) {
      file = yield* copyRoomUpload(attachmentsDir, row, attachment, candidate, row.threadId);
    }
    if (!file && row.authorBotId === null) {
      file = yield* copyRoomUpload(attachmentsDir, row, attachment, attachment, null);
    }
    if (!file) continue;
    files.push(file);
    restored.add(key);
  }
  if (files.length) {
    yield* registerRoomAttachments(
      {
        ...row,
        author:
          row.authorBotId === null ? { kind: "user" } : { kind: "bot", botId: row.authorBotId },
      },
      files,
    );
  }
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_source_refs AS source SET updated_at = message.updated_at
    FROM exodus_room_messages AS message
    WHERE source.source_id = message.source_id AND source.deleted_at IS NULL
      AND source.revision = message.revision AND source.updated_at <> message.updated_at
  `;
  yield* sql`
    CREATE INDEX exodus_room_attachment_parent_idx ON exodus_source_refs (
      owner_id, json_extract(metadata_json, '$.parentSourceId')
    ) WHERE owner_kind = 'room' AND json_extract(metadata_json, '$.location.kind') = 'managed_attachment'
  `;
  yield* sql`
    CREATE INDEX exodus_room_attachment_file_idx ON exodus_source_refs (
      json_extract(metadata_json, '$.location.attachmentId')
    ) WHERE owner_kind = 'room' AND json_extract(metadata_json, '$.location.kind') = 'managed_attachment'
  `;
  yield* sql`
    CREATE TRIGGER exodus_room_attachment_tombstones
    AFTER UPDATE OF deleted_at ON exodus_source_refs
    WHEN NEW.native_kind = 'room_message' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
    BEGIN
      UPDATE exodus_source_refs SET deleted_at = NEW.deleted_at, updated_at = NEW.deleted_at
      WHERE owner_kind = 'room' AND owner_id = NEW.owner_id AND deleted_at IS NULL
        AND json_extract(metadata_json, '$.location.kind') = 'managed_attachment'
        AND json_extract(metadata_json, '$.parentSourceId') = NEW.source_id;
    END
  `;
  // Use the profile being migrated, including detached upgrade/restore runs.
  const [db] = yield* sql<{
    file: string;
  }>`SELECT file FROM pragma_database_list WHERE name = 'main'`;
  if (!db?.file) return;
  const path = yield* Path.Path;
  const attachmentsDir = path.join(path.dirname(db.file), "attachments");
  const rows = yield* sql<HistoricalMessage>`
    SELECT m.room_id AS roomId, m.message_id AS messageId, m.source_id AS sourceId,
           m.author_bot_id AS authorBotId, m.created_at AS createdAt,
           native.thread_id AS threadId, json_extract(native.payload_json, '$.attachments') AS claimed,
           json_extract(d.frozen_input_json, '$.inputs.attachments') AS uploads
    FROM exodus_room_messages m
    JOIN exodus_source_refs parent ON parent.source_id = m.source_id AND parent.deleted_at IS NULL
    LEFT JOIN exodus_recipient_deliveries d ON m.author_kind = 'user'
      AND d.message_id = m.message_id AND d.room_id = m.room_id
    LEFT JOIN exodus_messages native ON native.message_id = COALESCE(d.command_id, m.native_message_id)
      AND native.thread_id = COALESCE(d.native_thread_id, m.native_thread_id)
      AND native.role = CASE WHEN m.author_kind = 'user' THEN 'user' ELSE 'assistant' END
    WHERE m.publication_status = 'committed' AND (
      json_array_length(d.frozen_input_json, '$.inputs.attachments') > 0 OR
      json_array_length(native.payload_json, '$.attachments') > 0
    )
    ORDER BY m.message_id, d.delivery_id
  `;
  let lastMessage: string | undefined;
  const restored = new Set<string>();
  for (const row of rows) {
    if (lastMessage !== row.messageId) restored.clear();
    lastMessage = row.messageId;
    yield* restoreAttachments(attachmentsDir, row, restored).pipe(
      Effect.mapError(
        (cause) =>
          new Migrator.MigrationError({
            kind: "BadState",
            message: "Room attachment source upgrade failed",
            cause,
          }),
      ),
    );
  }
}).pipe(Effect.provide(NodeServices.layer));
