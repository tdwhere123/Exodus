import { assert, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { SourceResourceMetadata } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertSource,
  layer,
  mainCaller,
  otherBotId,
  otherCaller,
  privateSourceId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  sourceId,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import {
  lookupFormalSource,
  openHistorySourceReader,
  openSourceReader,
} from "../../../src/source/reader/SourceReader.ts";
import {
  createFormalSource,
  reviseFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";

const time = "2026-11-20T00:00:00.000Z";

const openFormalReader = Effect.fn("SourceReaderTest.openFormalReader")(function* (
  caller: typeof mainCaller,
) {
  const sql = yield* SqlClient.SqlClient;
  const reads = yield* Ref.make(0);
  const reader = yield* openSourceReader({
    caller,
    readBodyPage: Effect.fn("FormalBodyFixture.readPage")(function* (source, { offset, limit }) {
      yield* Ref.update(reads, (count) => count + 1);
      if (source.locator.kind !== "project_file") return { kind: "not_found" } as const;
      const [row] = yield* sql<{ readonly body: string }>`
        SELECT body FROM formal_body WHERE id = ${source.locator.path}
          AND revision = ${source.revision} AND digest = ${source.digest}
      `.pipe(Effect.orDie);
      return row === undefined
        ? ({ kind: "revision_mismatch" } as const)
        : ({
            kind: "page",
            text: row.body.slice(offset, offset + limit),
            hasMore: offset + limit < row.body.length,
          } as const);
    }),
  });
  return { reader, reads };
});

it.effect("pages a granted source across projects and refuses the next page after revocation", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* grantProject("request:grant");
    yield* grantProject("request:grant-source-project", { projectId: projectB });
    yield* sql`
        CREATE TABLE formal_body (id TEXT PRIMARY KEY, revision INTEGER, digest TEXT, body TEXT) STRICT
      `;
    yield* sql`INSERT INTO formal_body VALUES ('notes.md', 1, 'digest', 'ABCDE')`;
    yield* insertSource({
      sourceId,
      ownerKind: "project",
      ownerId: projectB,
      nativeKind: "project_file",
      scopeId: projectB,
      nativeId: "notes.md",
    });
    const { reader, reads } = yield* openFormalReader(mainCaller);
    const request = { sourceRef: sourceId, revision: Revision.make(1), cursor: null, limit: 2 };
    const first = yield* reader.read(request);
    if (first.kind !== "page") return yield* Effect.die("Expected first page");
    assert.deepEqual(first.source, { sourceId, revision: 1 });
    assert.equal(first.text, "AB");
    const second = yield* reader.read({ ...request, cursor: first.nextCursor });
    if (second.kind !== "page") return yield* Effect.die("Expected second page");
    assert.equal(second.text, "CD");
    assert.deepEqual(yield* reader.read({ ...request, sourceRef: SourceId.make("missing") }), {
      kind: "not_found",
    });
    assert.deepEqual(yield* reader.read({ ...request, revision: Revision.make(2) }), {
      kind: "revision_mismatch",
    });
    yield* sql`UPDATE exodus_source_refs SET revision = 2, digest = 'new' WHERE source_id = ${sourceId}`;
    assert.deepEqual(
      yield* reader.read({ ...request, revision: Revision.make(2), cursor: first.nextCursor }),
      { kind: "revision_mismatch" },
    );
    yield* sql`UPDATE exodus_source_refs SET deleted_at = ${time} WHERE source_id = ${sourceId}`;
    assert.deepEqual(yield* reader.read({ ...request, revision: Revision.make(2) }), {
      kind: "deleted",
    });

    yield* revokeProject("request:revoke", { projectId: projectB });
    assert.deepEqual(yield* reader.read({ ...request, cursor: first.nextCursor }), {
      kind: "unauthorized",
    });
    assert.equal(yield* Ref.get(reads), 2);
    assert.deepEqual(
      yield* sql`SELECT project_id, status, invalidation_reason FROM exodus_execution_bindings WHERE thread_id = ${threadId}`,
      [{ project_id: projectA, status: "invalidated", invalidation_reason: "grant_revoked" }],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a restricted work artifact before reading its formal body", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const workItemId = "work-item-artifact";
    yield* insertSource({
      sourceId,
      ownerKind: "restricted_work",
      ownerId: workItemId,
      nativeKind: "work_artifact",
      scopeId: workItemId,
      nativeId: "artifact",
    });
    const reader = yield* openSourceReader({
      caller: mainCaller,
      readBodyPage: () => Effect.die("Restricted work cannot disclose its formal body"),
    });
    assert.deepEqual(
      yield* reader.read({
        sourceRef: sourceId,
        revision: Revision.make(1),
        cursor: null,
        limit: 16,
      }),
      { kind: "unauthorized" },
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "returns resource metadata at the authorized revision and keeps tombstones immutable",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* grantProject("grant-media-project");
      const metadata = {
        resourceKind: "image",
        mimeType: "image/png",
        byteSize: 1024,
        location: { kind: "managed_attachment", attachmentId: "attachment:diagram" },
      } satisfies SourceResourceMetadata;
      const source = {
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "diagram.png" },
        digest: "image-digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: time,
        metadata,
      } as const;
      yield* sql`
        CREATE TABLE formal_body (id TEXT PRIMARY KEY, revision INTEGER, digest TEXT, body TEXT) STRICT
      `;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* createFormalSource(source);
          yield* sql`INSERT INTO formal_body VALUES ('diagram.png', 1, 'image-digest', 'Original caption')`;
        }),
      );
      assert.deepEqual(yield* lookupFormalSource(sourceId), { ...source, deletedAt: null });
      const { reader } = yield* openFormalReader(mainCaller);
      const request = { sourceRef: sourceId, revision: source.revision, cursor: null, limit: 32 };
      assert.deepEqual(yield* reader.read(request), {
        kind: "page",
        source: { sourceId, revision: source.revision },
        text: "Original caption",
        nextCursor: null,
        metadata,
      });

      const updatedMetadata = { ...metadata, byteSize: 2048 };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          assert.isTrue(
            yield* reviseFormalSource({
              ...source,
              digest: "next-digest",
              metadata: updatedMetadata,
            }),
          );
          yield* sql`
          UPDATE formal_body SET revision = 2, digest = 'next-digest', body = 'Updated caption'
          WHERE id = 'diagram.png'
        `;
        }),
      );
      assert.isFalse(yield* reviseFormalSource(source));
      assert.deepEqual(yield* reader.read(request), { kind: "revision_mismatch" });
      const revision = Revision.make(2);
      assert.deepEqual(yield* reader.read({ ...request, revision }), {
        kind: "page",
        source: { sourceId, revision },
        text: "Updated caption",
        nextCursor: null,
        metadata: updatedMetadata,
      });

      assert.isFalse(
        yield* tombstoneFormalSource({ sourceId, revision: source.revision, deletedAt: time }),
      );
      assert.isTrue(yield* tombstoneFormalSource({ sourceId, revision, deletedAt: time }));
      assert.isFalse(yield* reviseFormalSource({ ...source, revision }));
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET deleted_at = NULL WHERE source_id = ${sourceId}`,
      );
      assert.deepEqual(yield* reader.read({ ...request, revision }), { kind: "deleted" });
    }).pipe(Effect.provide(layer)),
);

it.effect("refuses a Room binding that asks for a bot-private source", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* sql`
      CREATE TABLE formal_body (id TEXT PRIMARY KEY, revision INTEGER, digest TEXT, body TEXT) STRICT
    `;
    yield* sql`INSERT INTO formal_body VALUES ('private', 1, 'digest', 'SECRET')`;
    yield* insertSource({
      sourceId: privateSourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "message:private",
    });
    const reader = yield* openSourceReader({
      caller: roomCaller,
      readBodyPage: () => Effect.succeed({ kind: "page", text: "SECRET", hasMore: false }),
    });
    assert.deepEqual(
      yield* reader.read({
        sourceRef: privateSourceId,
        revision: Revision.make(1),
        cursor: null,
        limit: 16,
      }),
      { kind: "unauthorized" },
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "allows verified human principal and explicitly disclosed Bot to page user_private sources",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedOtherBot();
      yield* seedRoomMember();
      const userPrivateId = SourceId.make("src:user-private:paged");
      const subscriptionId = "sub:priv-paged";
      yield* createFormalSource({
        sourceId: userPrivateId,
        revision: Revision.make(1),
        owner: { kind: "user_private" },
        locator: {
          kind: "environment_event",
          subscriptionId,
          eventId: "evt:priv-paged",
        },
        digest: "priv-digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: time,
      });

      const principal = verifyHumanReadPrincipal({
        sessionId: "sess-human-1",
        subject: "host-user",
        scopes: [AuthOrchestrationReadScope],
      });
      expect(principal).toBeDefined();
      const humanReader = yield* openSourceReader({
        principal: principal!,
        readBodyPage: () => Effect.succeed({ kind: "page", text: "HUMAN_SECRET", hasMore: false }),
      });
      const req = {
        sourceRef: userPrivateId,
        revision: Revision.make(1),
        cursor: null,
        limit: 32,
      };
      expect(yield* humanReader.read(req)).toEqual({
        kind: "page",
        source: { sourceId: userPrivateId, revision: Revision.make(1) },
        text: "HUMAN_SECRET",
        nextCursor: null,
      });

      // Unverified forged human principal object is rejected.
      const forgedReader = yield* openSourceReader({
        caller: {
          kind: "verified_human",
          sessionId: "forged",
          subject: "spoof",
          scopes: [AuthOrchestrationReadScope],
        } as never,
        readBodyPage: () => Effect.die("Forged human principal must never read user_private"),
      });
      expect(yield* forgedReader.read(req)).toEqual({ kind: "unauthorized" });

      // Bot cannot read user_private until granted disclosure, and loses access on revocation.
      const botBodyReads = yield* Ref.make(0);
      const botReader = yield* openSourceReader({
        caller: mainCaller,
        readBodyPage: () =>
          Ref.update(botBodyReads, (count) => count + 1).pipe(
            Effect.as({ kind: "page" as const, text: "HUMAN_SECRET", hasMore: false }),
          ),
      });
      const roomReader = yield* openSourceReader({
        caller: roomCaller,
        readBodyPage: () => Effect.die("Room member must never read user_private"),
      });
      expect(yield* botReader.read(req)).toEqual({ kind: "unauthorized" });
      expect(yield* roomReader.read(req)).toEqual({ kind: "unauthorized" });

      const grantReq = RequestId.make("req-reader-grant");
      const revokeReq = RequestId.make("req-reader-revoke");
      const disclosureId = SourceDisclosureId.make("disc-reader-1");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
          INSERT INTO exodus_command_receipts (
            request_id, receipt_id, command, request_digest, payload_hash,
            outcome_json, attempt_id, native_commands_json, created_at
          ) VALUES (
            ${grantReq}, 'rec-reader-grant', 'disclosure.grant', 'd1', 'h1',
            '{"kind":"success","value":{}}', NULL, '[]', ${time}
          )
        `;
          yield* createSourceDisclosureInTx({
            disclosureId,
            targetBotId: botId,
            sourceId: userPrivateId,
            sourceRevision: Revision.make(1),
            commandRequestId: grantReq,
            now: time,
          });
        }),
      );

      // An exact-source grant does not authorize resolving an unavailable observation source.
      expect(yield* botReader.read(req)).toEqual({ kind: "unauthorized" });
      expect(yield* Ref.get(botBodyReads)).toBe(0);

      yield* sql`
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) VALUES (
          ${subscriptionId}, 'webhook', 'fixture:priv-paged', 'fixture', 'all',
          'user_private', 'user', 'active', 1, ${time}, ${time}
        )
      `;
      expect(yield* botReader.read(req)).toEqual({
        kind: "page",
        source: { sourceId: userPrivateId, revision: Revision.make(1) },
        text: "HUMAN_SECRET",
        nextCursor: null,
      });
      expect(yield* roomReader.read(req)).toEqual({ kind: "unauthorized" });

      expect(yield* Ref.get(botBodyReads)).toBe(1);

      // Other bot (non-recipient) remains unauthorized.
      const otherReader = yield* openSourceReader({
        caller: otherCaller,
        readBodyPage: () => Effect.die("Other bot must never read user_private"),
      });
      expect(yield* otherReader.read(req)).toEqual({ kind: "unauthorized" });
      void otherBotId;

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
          INSERT INTO exodus_command_receipts (
            request_id, receipt_id, command, request_digest, payload_hash,
            outcome_json, attempt_id, native_commands_json, created_at
          ) VALUES (
            ${revokeReq}, 'rec-reader-revoke', 'disclosure.revoke', 'd2', 'h2',
            '{"kind":"success","value":{}}', NULL, '[]', ${time}
          )
        `;
          yield* revokeSourceDisclosureInTx({
            disclosureId,
            commandRequestId: revokeReq,
            now: time,
          });
        }),
      );
      expect(yield* botReader.read(req)).toEqual({ kind: "unauthorized" });
      expect(yield* humanReader.read(req)).toMatchObject({ kind: "page", text: "HUMAN_SECRET" });
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "openHistorySourceReader reads project thread_message and active Room room_message strictly read-only with zero dependency writes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedRoomMember();
      yield* grantProject("req-hist-reader-grant");
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomCaller.conversationId}, 'Reader Room', ${botId}, NULL, 2, 1, ${time}, ${time}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES (${roomId}, ${botId}, 'active', 1, ${time}, NULL, ${time})
      `;

      const projMsgSourceId = SourceId.make("source:hist-proj-thread-msg");
      const roomMsgSourceId = SourceId.make("source:hist-room-msg");
      const projFileSourceId = SourceId.make("source:hist-proj-file");
      yield* insertSource({
        sourceId: projMsgSourceId,
        ownerKind: "project",
        ownerId: projectA,
        nativeKind: "thread_message",
        scopeId: threadId,
        nativeId: "msg:hist-proj-1",
        authorKind: "bot",
        authorBotId: botId,
      });
      yield* insertSource({
        sourceId: roomMsgSourceId,
        ownerKind: "room",
        ownerId: roomId,
        nativeKind: "room_message",
        scopeId: roomId,
        nativeId: "rmsg:hist-1",
      });
      yield* insertSource({
        sourceId: projFileSourceId,
        ownerKind: "project",
        ownerId: projectA,
        nativeKind: "project_file",
        scopeId: projectA,
        nativeId: "README.md",
      });

      const reader = yield* openHistorySourceReader({
        caller: mainCaller,
        readBodyPage: (source) =>
          Effect.succeed({ kind: "page", text: `BODY:${source.sourceId}`, hasMore: false }),
      });

      const { queries, trace } = traceSqlRouting();
      expect(
        yield* reader
          .read({ sourceRef: projMsgSourceId, revision: Revision.make(1), cursor: null, limit: 64 })
          .pipe(trace),
      ).toMatchObject({ kind: "page", text: `BODY:${projMsgSourceId}` });
      expect(
        yield* reader
          .read({ sourceRef: roomMsgSourceId, revision: Revision.make(1), cursor: null, limit: 64 })
          .pipe(trace),
      ).toMatchObject({ kind: "page", text: `BODY:${roomMsgSourceId}` });
      expect(
        yield* reader
          .read({
            sourceRef: projFileSourceId,
            revision: Revision.make(1),
            cursor: null,
            limit: 64,
          })
          .pipe(trace),
      ).toEqual({ kind: "unauthorized" });

      expect(queries.length).toBeGreaterThan(0);
      for (const q of queries) {
        expect(/\b(INSERT|UPDATE|DELETE)\b/i.test(q.query)).toBe(false);
        if (q.query.trim().toUpperCase().startsWith("SELECT")) {
          expect(q.connection).toBe("reader");
        }
      }
      expect(
        yield* sql`SELECT binding_id, project_id FROM exodus_binding_source_dependencies`,
      ).toEqual([]);
    }).pipe(Effect.provide(layer)),
);
