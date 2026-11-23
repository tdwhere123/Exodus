import { assert, it } from "@effect/vitest";
import { Revision, SourceId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import { openSourceReader } from "./SourceReader.ts";

const sourceId = SourceId.make("source:formal");
const time = "2026-11-20T00:00:00.000Z";

it.effect(
  "resolves formal content by source and revision with scoped pagination and live authorization",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
      CREATE TABLE formal_body (id TEXT PRIMARY KEY, revision INTEGER, digest TEXT, body TEXT) STRICT
    `;
      yield* sql`INSERT INTO formal_body VALUES ('message', 1, 'digest', 'ABCDE')`;
      yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, revision, digest, publication_status, created_at
      ) VALUES (
        ${sourceId}, 'room', 'room', 'room_message', 'room', 'message',
        'user', 1, 'digest', 'committed', ${time}
      )
    `;
      const authorized = yield* Ref.make(true);
      const reads = yield* Ref.make(0);
      const reader = yield* openSourceReader({
        authorize: (source) =>
          Ref.get(authorized).pipe(
            Effect.map(
              (allowed) =>
                allowed && source.owner.kind === "room" && source.owner.roomId === "room",
            ),
          ),
        readBodyPage: Effect.fn("FormalBodyFixture.readPage")(function* (
          source,
          { offset, limit },
        ) {
          yield* Ref.update(reads, (count) => count + 1);
          if (source.locator.kind !== "room_message") return { kind: "not_found" } as const;
          const [row] = yield* sql<{ readonly body: string }>`
          SELECT body FROM formal_body WHERE id = ${source.locator.messageId}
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
      const request = { sourceRef: sourceId, revision: Revision.make(1), cursor: null, limit: 2 };
      const first = yield* reader.read(request);
      if (first.kind !== "page") return yield* Effect.die("Expected first page");
      assert.deepEqual(first.source, { sourceId, revision: 1 });
      assert.equal(first.text, "AB");
      assert.isNotNull(first.nextCursor);
      const second = yield* reader.read({ ...request, cursor: first.nextCursor });
      if (second.kind !== "page") return yield* Effect.die("Expected second page");
      assert.equal(second.text, "CD");
      assert.deepEqual(yield* reader.read({ ...request, cursor: second.nextCursor }), {
        kind: "page",
        source: first.source,
        text: "E",
        nextCursor: null,
      });

      yield* Ref.set(authorized, false);
      assert.deepEqual(yield* reader.read({ ...request, cursor: first.nextCursor }), {
        kind: "unauthorized",
      });
      assert.equal(yield* Ref.get(reads), 3);
      yield* Ref.set(authorized, true);
      assert.deepEqual(yield* reader.read({ ...request, sourceRef: SourceId.make("missing") }), {
        kind: "not_found",
      });
      assert.deepEqual(yield* reader.read({ ...request, revision: Revision.make(2) }), {
        kind: "revision_mismatch",
      });

      yield* sql`UPDATE exodus_source_refs SET revision = 2, digest = 'new' WHERE source_id = ${sourceId}`;
      assert.deepEqual(
        yield* reader.read({ ...request, revision: Revision.make(2), cursor: first.nextCursor }),
        {
          kind: "revision_mismatch",
        },
      );
      assert.equal(yield* Ref.get(reads), 3);
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${time} WHERE source_id = ${sourceId}`;
      assert.deepEqual(yield* reader.read({ ...request, revision: Revision.make(2) }), {
        kind: "deleted",
      });
      assert.equal(yield* Ref.get(reads), 3);
    }).pipe(Effect.provide(layerReaderDatabase)),
);
