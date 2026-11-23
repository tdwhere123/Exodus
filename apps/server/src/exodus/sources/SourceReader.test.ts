import { assert, it } from "@effect/vitest";
import { Revision, SourceId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertSource,
  layer,
  mainCaller,
  privateSourceId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  seedMainBot,
  seedRoomMember,
  sourceId,
  threadId,
} from "../authorization/Authorization.testkit.ts";
import { openSourceReader } from "./SourceReader.ts";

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
