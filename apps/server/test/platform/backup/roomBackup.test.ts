// @effect-diagnostics nodeBuiltinImport:off -- migrate, snapshot and reopen isolated real homes.
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceId, Revision } from "@exodus/contracts/protocol/identity";
import {
  runMigrations,
  BUILD_MIGRATION_HEAD,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  createAttachmentId,
  createPendingAttachmentId,
} from "../../../src/content/attachment/attachmentStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { RELEASE_APPLICATION_ID } from "../../../src/platform/sqlite/releaseDatabaseFormat.ts";
import {
  createBackup,
  verifyBackup,
  restoreBackup,
} from "../../../src/platform/sqlite/backup/BackupRestore.ts";
import { layerDatabaseOwnershipLock } from "../../../src/host/connection/service/serverOwnership.ts";
import { openAuthorizedMediaStream } from "../../../src/source/reader/UnifiedSourceReader.ts";
import {
  botId,
  otherBotId,
  roomId,
  roomCaller,
  insertBot,
  insertBinding,
  insertConversation,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
} from "../../access/session/Authorization.testkit.ts";

it.effect(
  "backs up migrated Room claims after upload expiry and rejects missing or changed independent files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "room-backup-" });
      const base = NodePath.join(root, "source");
      const restored = NodePath.join(root, "restored");
      const archivePath = NodePath.join(root, "room.tar.gz");
      const at = "2026-12-01T00:00:00.000Z";
      const caller = { ...roomCaller, projectId: null };
      yield* fs.makeDirectory(NodePath.join(base, "userdata", "attachments"), { recursive: true });
      const sourceId = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql.unsafe(`PRAGMA application_id = ${RELEASE_APPLICATION_ID}`);
        yield* runMigrations({ toMigrationInclusive: 7 });
        yield* insertBot(botId);
        yield* insertBot(otherBotId);
        yield* insertConversation(caller.conversationId, "room", null, roomId);
        yield* insertBinding(caller);
        yield* sql`INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, next_seq, revision, created_at, updated_at)
        VALUES (${roomId}, ${caller.conversationId}, 'Backup', ${otherBotId}, 2, 1, ${at}, ${at})`;
        yield* sql`INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
        VALUES (${roomId}, ${botId}, 'active', 1, ${at}, ${at})`;
        yield* sql`INSERT INTO exodus_source_refs (source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind, revision, digest, publication_status, created_at)
        VALUES ('parent', 'room', ${roomId}, 'room_message', ${roomId}, 'msg', 'user', 1, 'old', 'committed', ${at})`;
        yield* sql`INSERT INTO exodus_room_messages (room_id, message_id, seq, author_kind, source_id, revision, publication_status, body_text, created_at, updated_at)
        VALUES (${roomId}, 'msg', 1, 'user', 'parent', 1, 'committed', 'old', ${at}, ${at})`;
        const upload = {
          type: "file",
          id: createPendingAttachmentId("txt"),
          name: "a.txt",
          sizeBytes: 4,
          mimeType: "text/plain",
        };
        const claim = { ...upload, id: createAttachmentId(caller.threadId, "txt")! };
        yield* fs.writeFileString(
          NodePath.join(base, "userdata", "attachments", claim.id + ".txt"),
          "data",
        );
        yield* sql`INSERT INTO exodus_messages (thread_id, message_id, role, streaming, payload_json, created_at, updated_at)
        VALUES (${caller.threadId}, 'cmd', 'user', 0, ${JSON.stringify({ attachments: [claim] })}, ${at}, ${at})`;
        yield* sql`INSERT INTO exodus_recipient_deliveries (delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id, binding_generation, command_id, status, frozen_input_json, native_thread_id, version, created_at, updated_at)
        VALUES ('delivery', ${roomId}, 'msg', 1, ${botId}, ${caller.bindingId}, 1, 'cmd', 'native_accepted', ${JSON.stringify({ inputs: { attachments: [upload] } })}, ${caller.threadId}, 1, ${at}, ${at})`;
        yield* runMigrations({ toMigrationInclusive: 8 });
        const [source] = yield* sql<{
          id: string;
        }>`SELECT source_id AS id FROM exodus_source_refs WHERE source_id LIKE 'room-attachment:%'`;
        assert(source);
        return source.id;
      }).pipe(
        Effect.provide(
          NodeSqliteClient.layer({
            filename: NodePath.join(base, "userdata", "statev2.sqlite"),
          }).pipe(
            Layer.provide(ServerConfig.layerTest(process.cwd(), base)),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
      const options = { homeDir: root, buildMigrationHead: BUILD_MIGRATION_HEAD };
      yield* createBackup({ ...options, baseDir: base, outputPath: archivePath });
      yield* verifyBackup({ ...options, archivePath });
      yield* restoreBackup({ ...options, baseDir: restored, archivePath }).pipe(
        Effect.provide(layerDatabaseOwnershipLock),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [source] = yield* sql<{
          id: string;
          file: string;
        }>`SELECT source_id AS id, json_extract(metadata_json, '$.location.attachmentId') AS file FROM exodus_source_refs WHERE source_id = ${sourceId}`;
        assert(source);
        const opened = yield* openAuthorizedMediaStream(
          caller,
          SourceId.make(source.id),
          Revision.make(1),
        );
        assert(opened.kind === "stream");
        assert.equal(new TextDecoder().decode(yield* opened.read(0, 4)), "data");
        const file = NodePath.join(restored, "userdata", "attachments", source.file + ".txt");
        yield* fs.writeFileString(file, "oops");
        assert.equal(
          (yield* createBackup({
            ...options,
            baseDir: restored,
            outputPath: NodePath.join(root, "changed.tar.gz"),
          }).pipe(Effect.flip)).code,
          "CHECKSUM_MISMATCH",
        );
        yield* fs.remove(file);
        assert.equal(
          (yield* createBackup({
            ...options,
            baseDir: restored,
            outputPath: NodePath.join(root, "missing.tar.gz"),
          }).pipe(Effect.flip)).code,
          "ARCHIVE_INVALID",
        );
      }).pipe(
        Effect.provide(
          layerSourceAuthorizationWithFolders(layerNoScratchProjects).pipe(
            Layer.provideMerge(
              NodeSqliteClient.layer({
                filename: NodePath.join(restored, "userdata", "statev2.sqlite"),
              }),
            ),
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), restored)),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
