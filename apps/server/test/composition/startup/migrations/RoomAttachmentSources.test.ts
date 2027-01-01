import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BindingId, ThreadId } from "@exodus/contracts/protocol/identity";
import { MessageId } from "@exodus/contracts/conversation";
import { MessageId as NativeMessageId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import {
  createAttachmentId,
  createPendingAttachmentId,
} from "../../../../src/content/attachment/attachmentStore.ts";
import { deleteRoomMessagesInTx } from "../../../../src/conversation/room/crud/roomStore.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as Catalog from "../../../../src/source/catalog/FormalSourceCatalog.ts";
import { openAuthorizedMediaStream } from "../../../../src/source/reader/UnifiedSourceReader.ts";
import {
  botId,
  insertBot,
  insertBinding,
  insertConversation,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
  otherBotId,
  roomCaller,
  roomId,
} from "../../../access/session/Authorization.testkit.ts";

const first = "2026-12-01T00:00:00.000Z";
const second = "2026-12-02T00:00:00.000Z";
const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return Layer.merge(
      Catalog.layer,
      layerSourceAuthorizationWithFolders(layerNoScratchProjects),
    ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: config.dbPath })));
  }),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "room-upgrade-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect.each(["member", "pending", "missing"] as const)(
  "upgrades Room deliveries once with %s attachment storage",
  (origin) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const { page } = yield* Catalog.FormalSourceCatalog;
      const caller = { ...roomCaller, projectId: null };
      const scope = { kind: "room", roomId } as const;
      yield* runMigrations({ toMigrationInclusive: 7 });
      yield* insertBot(botId);
      yield* insertBot(otherBotId);
      yield* insertConversation(caller.conversationId, "room", null, roomId);
      yield* sql`INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, next_seq, revision, created_at, updated_at)
      VALUES (${roomId}, ${caller.conversationId}, 'Upgrade', ${otherBotId}, 2, 1, ${first}, ${first})`;
      yield* sql`INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
      revision, digest, publication_status, created_at
    ) VALUES ('parent', 'room', ${roomId}, 'room_message', ${roomId}, 'msg', 'user', 2, 'old', 'committed', ${first})`;
      yield* sql`INSERT INTO exodus_room_messages (
      room_id, message_id, seq, author_kind, source_id, revision, publication_status, body_text, created_at, updated_at
    ) VALUES (${roomId}, 'msg', 1, 'user', 'parent', 2, 'committed', 'old', ${first}, ${second})`;
      const upload = {
        type: "file",
        id: createPendingAttachmentId("txt"),
        name: "a.txt",
        sizeBytes: 4,
        mimeType: "text/plain",
      };
      const claimPaths: string[] = [];
      if (origin === "pending") {
        const pendingPath = `${config.attachmentsDir}/${upload.id}.txt`;
        yield* fs.writeFileString(pendingPath, "data");
        claimPaths.push(pendingPath);
      }
      if (origin === "missing")
        yield* fs.remove(config.attachmentsDir, { recursive: true, force: true });
      for (const id of [botId, otherBotId]) {
        const binding =
          id === botId
            ? caller
            : {
                ...caller,
                botId: id,
                threadId: ThreadId.make("other"),
                bindingId: BindingId.make("other"),
              };
        yield* insertBinding(binding);
        yield* sql`INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
        VALUES (${roomId}, ${id}, 'active', 1, ${first}, ${first})`;
        const claimed = { ...upload, id: createAttachmentId(binding.threadId, "txt")! };
        if (origin === "member") {
          claimPaths.push(`${config.attachmentsDir}/${claimed.id}.txt`);
          yield* fs.writeFileString(`${config.attachmentsDir}/${claimed.id}.txt`, "data");
        }
        yield* sql`INSERT INTO exodus_messages (thread_id, message_id, role, streaming, payload_json, created_at, updated_at)
        VALUES (${binding.threadId}, ${id}, 'user', 0, ${JSON.stringify({ attachments: [claimed] })}, ${first}, ${first})`;
        yield* sql`INSERT INTO exodus_recipient_deliveries (
        delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id, binding_generation,
        command_id, status, frozen_input_json, native_thread_id, version, created_at, updated_at
      ) VALUES (${id}, ${roomId}, 'msg', 2, ${id}, ${binding.bindingId}, 1, ${id}, 'native_accepted',
        ${JSON.stringify({ inputs: { attachments: [upload] } })}, ${binding.threadId}, 1, ${first}, ${first})`;
      }
      const before = yield* page(scope, null, 10);
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 8 }), [
        [8, "RoomAttachmentSources"],
      ]);
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 8 }), []);
      const after = yield* page(scope, before.nextCursor, 10);
      if (origin === "missing") {
        assert.deepEqual(
          after.entries.map((entry) => entry.sourceId),
          ["parent"],
        );
        assert.equal(after.entries[0]?.updatedAt, second);
        assert.lengthOf(
          yield* sql`SELECT name FROM sqlite_schema WHERE name = 'exodus_room_attachment_parent_idx'`,
          1,
        );
        assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 9 }), [
          [9, "RoomInvitations"],
        ]);
        assert.isEmpty(yield* sql`PRAGMA foreign_key_check`);
        return;
      }
      assert.lengthOf(after.entries, 2);
      const [parent, file] = after.entries;
      assert.equal(parent?.updatedAt, second);
      assert(file);
      assert.equal(file.metadata?.parentSourceId, "parent");
      assert.deepEqual(file.locator, {
        kind: "room_message",
        roomId,
        messageId: MessageId.make("msg"),
        attachmentId: upload.id,
      });
      yield* runMigrations();
      assert.deepEqual(
        yield* sql`SELECT retained_text FROM exodus_source_refs WHERE source_id = ${file.sourceId}`,
        [{ retained_text: null }],
      );
      for (const filePath of claimPaths) yield* fs.remove(filePath);
      const opened = yield* openAuthorizedMediaStream(caller, file.sourceId, file.revision);
      assert(opened.kind === "stream");
      assert.equal(new TextDecoder().decode(yield* opened.read(0, 2)), "da");
      yield* sql`UPDATE exodus_room_members SET status = 'removed', removed_at = ${second}, revision = 2
      WHERE room_id = ${roomId} AND bot_id = ${botId}`;
      assert.deepEqual(yield* Effect.flip(opened.read(2, 2)), { _tag: "internal_fault" });
      assert.equal(
        (yield* openAuthorizedMediaStream(caller, file.sourceId, file.revision)).kind,
        "unauthorized",
      );
      yield* sql.withTransaction(
        deleteRoomMessagesInTx({
          roomId,
          messageId: NativeMessageId.make("msg"),
          deletedAt: second,
        }),
      );
      const deleted = yield* page(scope, after.nextCursor, 10);
      assert.lengthOf(deleted.entries, 2);
      assert.isTrue(deleted.entries.every((entry) => entry.kind === "tombstone"));
      assert.isEmpty(yield* sql`PRAGMA foreign_key_check`);
    }).pipe(Effect.provide(layer)),
);
