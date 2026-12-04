import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AutomationReportId,
  BindingId,
  BotId,
  ConversationId,
  EventId,
  MessageId,
  ObservationRuleId,
  ProjectId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import { observationPayloadDigest } from "../../../src/observation/truth/observationStore.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertBinding,
  insertConversation,
  layer,
  mainCaller,
  otherCaller,
  projectA,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import {
  createAttachmentId,
  resolveAttachmentPath,
} from "../../../src/content/attachment/attachmentStore.ts";
import { deleteRoomMessagesInTx } from "../../../src/conversation/room/crud/roomStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { recordFormalSource, retainFormalSources } from "../../../src/composition/runtime/formalSourceRetention.ts";
import { describeManagedAttachment } from "../../../src/content/attachment/attachmentSources.ts";
import {
  mainMessageDigest,
  mainMessageSourceId,
  mainReplySourceId,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import {
  createFormalSource,
  tombstoneLiveFormalSources,
} from "../../../src/source/reader/sourceStore.ts";
import {
  openAuthorizedMediaStream,
  readUnifiedBodyPage,
} from "../../../src/source/reader/UnifiedSourceReader.ts";

const now = "2026-11-21T00:00:00.000Z";
const at = DateTime.makeUnsafe(Date.UTC(2026, 10, 21));
const filesystemLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "source-change-seq-",
}).pipe(Layer.provideMerge(NodeServices.layer));
const testLayer = layer.pipe(Layer.provideMerge(filesystemLayer));

const messageEvent = (
  id: string,
  role: "user" | "assistant",
  text: string,
  options: {
    readonly streaming?: boolean;
    readonly runId?: RunId | null;
    readonly attachments?: ReadonlyArray<{
      readonly type: "file";
      readonly id: string;
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }>;
  } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`message:${id}`),
  type: "message.updated",
  threadId,
  occurredAt: at,
  payload: {
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    id: MessageId.make(id),
    threadId,
    runId: options.runId ?? null,
    nodeId: null,
    role,
    text,
    attachments: options.attachments ?? [],
    streaming: options.streaming ?? false,
    createdAt: at,
    updatedAt: at,
  },
});

it.effect(
  "assigns change_seq, writes Main replies for both owners, and marks an interrupted reply",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_source_refs)`;
      assert.deepEqual(
        columns.map(({ name }) => name).filter((name) => name === "change_seq" || name === "updated_at"),
        ["change_seq", "updated_at"],
      );
      const triggers = yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'trigger' AND name IN (
          'exodus_source_refs_assign_change_seq',
          'exodus_source_refs_bump_change_seq'
        )
      `;
      assert.equal(triggers.length, 2);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);

      yield* seedMainBot();
      const projectlessThread = ThreadId.make("thread:projectless");
      yield* insertConversation(
        ConversationId.make("conversation:projectless"),
        "fork",
        botId,
        null,
      );
      yield* insertBinding({
        bindingId: BindingId.make("binding:projectless"),
        conversationId: ConversationId.make("conversation:projectless"),
        botId,
        kind: "bot_fork",
        projectId: null,
        threadId: projectlessThread,
      });

      yield* publishMainUserMessage({
        botId,
        projectId: projectA,
        threadId,
        messageId: MessageId.make("msg-project-user"),
        text: "project question",
        createdAt: now,
      });
      yield* publishMainUserMessage({
        botId,
        projectId: null,
        threadId: projectlessThread,
        messageId: MessageId.make("msg-private-user"),
        text: "private question",
        createdAt: now,
      });
      const projectUser = yield* lookupFormalSource(mainMessageSourceId(MessageId.make("msg-project-user")));
      const privateUser = yield* lookupFormalSource(mainMessageSourceId(MessageId.make("msg-private-user")));
      assert.equal(projectUser?.owner.kind, "project");
      assert.equal(privateUser?.owner.kind, "bot_private");
      assert.equal(projectUser?.digest, mainMessageDigest("project question"));

      const runId = RunId.make("run-reply");
      yield* retainFormalSources(
        sql,
        messageEvent("msg-reply", "assistant", "partial", { streaming: true, runId }),
      );
      assert.equal(
        yield* lookupFormalSource(mainReplySourceId(MessageId.make("msg-reply"))),
        undefined,
      );
      yield* retainFormalSources(
        sql,
        messageEvent("msg-reply", "assistant", "final answer", { streaming: false, runId }),
      );
      const committed = yield* lookupFormalSource(mainReplySourceId(MessageId.make("msg-reply")));
      assert.equal(committed?.publicationStatus, "committed");
      assert.equal(committed?.owner.kind, "project");
      assert.equal(committed?.digest, mainMessageDigest("final answer"));
      const committedSeq = yield* sql<{ changeSeq: number }>`
        SELECT change_seq AS changeSeq FROM exodus_source_refs WHERE source_id = ${committed!.sourceId}
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          'msg-reply', ${threadId}, ${runId}, 'assistant', 0, ${now}, ${now},
          ${JSON.stringify({ text: "final answer" })}
        )
      `;
      yield* retainFormalSources(sql, {
        id: EventId.make("run:reply"),
        type: "run.updated",
        threadId,
        occurredAt: at,
        payload: { id: runId, status: "interrupted" },
      } as OrchestrationV2DomainEvent);
      const interrupted = yield* lookupFormalSource(mainReplySourceId(MessageId.make("msg-reply")));
      assert.equal(interrupted?.publicationStatus, "interrupted");
      const interruptedSeq = yield* sql<{ changeSeq: number }>`
        SELECT change_seq AS changeSeq FROM exodus_source_refs WHERE source_id = ${interrupted!.sourceId}
      `;
      assert.isAbove(interruptedSeq[0]!.changeSeq, committedSeq[0]!.changeSeq);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "registers attachment metadata, reads every locator, and tombstones deletions",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* grantProject("req-source-seq-grant");

      const attachmentId = createAttachmentId(threadId, "bin");
      assert(attachmentId !== null);
      const bytes = new TextEncoder().encode("attachment bytes");
      const attachment = {
        type: "file" as const,
        id: attachmentId,
        name: "note.bin",
        mimeType: "text/plain",
        sizeBytes: bytes.byteLength,
      };
      const relative = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment: attachment,
      });
      assert(relative !== null);
      yield* fs.writeFile(relative, bytes);
      yield* publishMainUserMessage({
        botId,
        projectId: null,
        threadId,
        messageId: MessageId.make("msg-with-file"),
        text: "see the file",
        createdAt: now,
      });
      yield* retainFormalSources(
        sql,
        messageEvent("msg-with-file", "user", "see the file", { attachments: [attachment] }),
      );
      const attachmentSource = yield* lookupFormalSource(SourceId.make(`attachment:${attachmentId}`));
      assert.equal(attachmentSource?.metadata?.filename, "note.bin");
      assert.equal(attachmentSource?.metadata?.sha256?.length, 64);
      assert.equal(
        attachmentSource?.metadata?.parentSourceId,
        mainMessageSourceId(MessageId.make("msg-with-file")),
      );
      assert.equal(attachmentSource?.metadata?.location.kind, "managed_attachment");
      const opened = yield* openAuthorizedMediaStream(
        mainCaller,
        attachmentSource!.sourceId,
        attachmentSource!.revision,
      );
      assert.equal(opened.kind, "stream");
      if (opened.kind === "stream") {
        const read = yield* opened.read(0, bytes.byteLength);
        assert.deepEqual(Array.from(read), Array.from(bytes));
      }
      assert.equal(
        (yield* openAuthorizedMediaStream(otherCaller, attachmentSource!.sourceId, attachmentSource!.revision))
          .kind,
        "unauthorized",
      );

      const workspace = yield* fs.makeTempDirectory();
      const projectText = "project file body";
      const artifactText = "artifact body";
      yield* fs.writeFileString(path.join(workspace, "notes.md"), projectText);
      yield* fs.writeFileString(path.join(workspace, "artifact.md"), artifactText);
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (${projectA}, 'Alpha', ${workspace}, '{}', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          'msg-body', ${threadId}, NULL, 'assistant', 0, ${now}, ${now},
          ${JSON.stringify({ text: "thread body" })}
        )
      `;
      yield* createFormalSource({
        sourceId: SourceId.make("source:thread-body"),
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId },
        locator: { kind: "thread_message", threadId, messageId: MessageId.make("msg-body") },
        digest: mainMessageDigest("thread body"),
        author: { kind: "bot", botId },
        publicationStatus: "committed",
        createdAt: now,
      });
      const [roomConversation] = yield* sql<{ conversationId: string }>`
        SELECT conversation_id AS conversationId FROM exodus_conversations WHERE room_id = ${roomId}
      `;
      assert(roomConversation !== undefined);
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomConversation.conversationId}, 'Room', ${botId}, NULL, 2, 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, revision, digest, publication_status, created_at
        ) VALUES (
          'source:room-body', 'room', ${roomId}, 'room_message', ${roomId}, 'room-msg',
          'user', 1, ${mainMessageDigest("room body")}, 'committed', ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, mentions_json, body_text, created_at, updated_at
        ) VALUES (
          'room-msg', ${roomId}, 1, 'user', NULL, 'source:room-body', 1,
          'committed', '[]', 'room body', ${now}, ${now}
        )
      `;
      yield* createFormalSource({
        sourceId: SourceId.make("source:project-file"),
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "notes.md" },
        digest: mainMessageDigest(projectText),
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: now,
      });
      yield* createFormalSource({
        sourceId: SourceId.make("source:artifact"),
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: {
          kind: "work_artifact",
          workItemId: WorkItemId.make("work:artifact"),
          artifactId: "artifact-1",
        },
        digest: mainMessageDigest(artifactText),
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: now,
        metadata: {
          resourceKind: "text",
          mimeType: "text/markdown",
          byteSize: new TextEncoder().encode(artifactText).byteLength,
          filename: "artifact.md",
          sha256: mainMessageDigest(artifactText),
          location: { kind: "project_relative", projectId: projectA, relativePath: "artifact.md" },
        },
      });
      const payload = JSON.stringify({ hello: "event" });
      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (
          'sub-seq', 'webhook', 'hook:seq', 'user:seq', 'all', 'bot_private', ${botId},
          'active', 1, ${now}, ${now}
        )
      `;
      yield* createFormalSource({
        sourceId: SourceId.make("source:event"),
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId },
        locator: { kind: "environment_event", subscriptionId: "sub-seq", eventId: "evt-seq" },
        digest: observationPayloadDigest(payload),
        author: { kind: "system" },
        publicationStatus: "committed",
        createdAt: now,
      });
      yield* sql`
        INSERT INTO exodus_observation_events (
          event_id, subscription_id, dedupe_key, source_id, source_revision,
          occurred_at, received_at, summary_title, payload_json, created_at
        ) VALUES (
          'evt-seq', 'sub-seq', 'dedupe-seq', 'source:event', 1,
          ${now}, ${now}, 'Sequence event', ${payload}, ${now}
        )
      `;
      const ruleId = ObservationRuleId.make("rule-seq");
      const reportId = AutomationReportId.make("report-seq");
      const reportBody = "Automation report body";
      yield* sql`
        INSERT INTO exodus_observation_rules (
          rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind, action_json,
          status, version, created_at, updated_at
        ) VALUES (
          ${ruleId}, 'sub-seq', 'bot_worker', ${botId}, 'user',
          ${JSON.stringify({
            schemaVersion: 1,
            executorKind: "bot_worker",
            subject: "Sequence report",
            params: {},
            toolIds: [],
            audience: { kind: "bot_private", botId },
          })},
          'active', 1, ${now}, ${now}
        )
      `;
      yield* sql`
        INSERT INTO exodus_observation_deliveries (
          delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
          event_ids_json, source_refs_json, status, created_at, updated_at
        ) VALUES (
          'del-seq', 'sub-seq', ${ruleId}, 1, 'worker_execution', 'del-seq',
          '[]', '[]', 'admitted', ${now}, ${now}
        )
      `;
      yield* createFormalSource({
        sourceId: SourceId.make("source:report"),
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId },
        locator: { kind: "automation_report", ruleId, reportId },
        digest: mainMessageDigest(reportBody),
        author: { kind: "system" },
        publicationStatus: "committed",
        createdAt: now,
      });
      yield* sql`
        INSERT INTO exodus_automation_reports (
          report_id, rule_id, delivery_id, target_conversation_id, responsible_bot_id,
          author_label, source_id, source_revision, delivery_status, title, summary,
          body_markdown, version, created_at, updated_at
        ) VALUES (
          ${reportId}, ${ruleId}, 'del-seq', ${mainCaller.conversationId}, ${botId},
          'Author', 'source:report', 1, 'delivered', 'Title', 'Summary', ${reportBody},
          1, ${now}, ${now}
        )
      `;

      for (const sourceId of [
        "source:thread-body",
        "source:room-body",
        "source:project-file",
        "source:artifact",
        "source:event",
        "source:report",
      ]) {
        const source = yield* lookupFormalSource(SourceId.make(sourceId));
        assert(source !== undefined);
        const page = yield* readUnifiedBodyPage(source, { offset: 0, limit: 200 });
        assert.equal(page.kind, "page", sourceId);
      }
      const mismatched = yield* lookupFormalSource(SourceId.make("source:thread-body"));
      assert(mismatched !== undefined);
      const drifted = { ...mismatched, digest: mainMessageDigest("other") };
      assert.equal((yield* readUnifiedBodyPage(drifted, { offset: 0, limit: 20 })).kind, "digest_mismatch");

      yield* tombstoneLiveFormalSources({ deletedAt: now, attachmentId });
      const tombstonedAttachment = yield* lookupFormalSource(attachmentSource!.sourceId);
      assert.equal(tombstonedAttachment?.deletedAt, now);
      if (opened.kind === "stream") {
        const denied = yield* Effect.flip(opened.read(0, 4));
        assert.equal(denied._tag, "internal_fault");
      }
      yield* retainFormalSources(sql, {
        id: EventId.make("thread:deleted"),
        type: "thread.deleted",
        threadId,
        occurredAt: at,
        payload: {},
      } as OrchestrationV2DomainEvent);
      assert.notEqual(
        (yield* lookupFormalSource(SourceId.make("source:thread-body")))?.deletedAt,
        null,
      );
      const removed = yield* deleteRoomMessagesInTx({ roomId, deletedAt: now });
      assert.equal(removed, 1);
      assert.notEqual((yield* lookupFormalSource(SourceId.make("source:room-body")))?.deletedAt, null);
      yield* tombstoneLiveFormalSources({
        deletedAt: now,
        ownerKind: "project",
        ownerId: projectA,
      });
      assert.notEqual((yield* lookupFormalSource(SourceId.make("source:project-file")))?.deletedAt, null);
      yield* tombstoneLiveFormalSources({
        deletedAt: now,
        nativeKind: "environment_event",
        nativeScopeId: "sub-seq",
      });
      assert.notEqual((yield* lookupFormalSource(SourceId.make("source:event")))?.deletedAt, null);
      const stillThere = yield* sql<{ deletedAt: string | null }>`
        SELECT deleted_at AS deletedAt FROM exodus_source_refs WHERE source_id = 'source:room-body'
      `;
      assert.notEqual(stillThere[0]?.deletedAt, null);
      const gone = yield* sql`
        DELETE FROM exodus_source_refs WHERE source_id = 'source:room-body'
      `.pipe(Effect.flip);
      assert(gone !== undefined);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("ignores only a duplicate formal source and fails the transaction on any other insert", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    const source = {
      sourceId: SourceId.make("source:unique-a"),
      revision: Revision.make(1),
      owner: { kind: "bot_private" as const, botId },
      locator: {
        kind: "thread_message" as const,
        threadId,
        messageId: MessageId.make("msg-unique"),
      },
      digest: mainMessageDigest("unique"),
      author: { kind: "bot" as const, botId },
      publicationStatus: "committed" as const,
      createdAt: now,
    };
    yield* createFormalSource(source);
    yield* recordFormalSource({ ...source, sourceId: SourceId.make("source:unique-b") });
    const kept = yield* sql<{ sourceId: string }>`
      SELECT source_id AS sourceId FROM exodus_source_refs
      WHERE native_kind = 'thread_message' AND native_id = 'msg-unique'
    `;
    assert.deepEqual(
      kept.map((row) => row.sourceId),
      ["source:unique-a"],
    );

    const failed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* recordFormalSource({
            ...source,
            sourceId: SourceId.make("source:rolled-back"),
            locator: {
              kind: "thread_message",
              threadId,
              messageId: MessageId.make("msg-rolled"),
            },
          });
          yield* recordFormalSource({
            ...source,
            sourceId: SourceId.make("source:missing-bot"),
            locator: {
              kind: "thread_message",
              threadId,
              messageId: MessageId.make("msg-missing-bot"),
            },
            author: { kind: "bot", botId: BotId.make("bot-missing") },
          });
        }),
      )
      .pipe(Effect.exit);
    assert.equal(Exit.isFailure(failed), true);
    const rolled = yield* sql<{ sourceId: string }>`
      SELECT source_id AS sourceId FROM exodus_source_refs WHERE source_id = 'source:rolled-back'
    `;
    assert.deepEqual(rolled, []);

    const described = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`ALTER TABLE exodus_source_refs RENAME TO exodus_source_refs_hidden`;
          return yield* describeManagedAttachment({
            attachment: {
              type: "file",
              id: "attachment-missing-table",
              name: "note.txt",
              mimeType: "text/plain",
              sizeBytes: 1,
            },
            threadId,
            parentSourceId: SourceId.make("source:parent"),
            owner: { kind: "bot_private", botId },
            author: { kind: "bot", botId },
            publicationStatus: "committed",
            createdAt: now,
          });
        }),
      )
      .pipe(Effect.exit);
    assert.equal(Exit.isFailure(described), true);
  }).pipe(Effect.provide(testLayer)),
);
