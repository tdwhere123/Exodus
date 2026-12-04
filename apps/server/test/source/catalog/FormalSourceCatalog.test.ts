import { assert, it } from "@effect/vitest";
import { ProjectId, Revision, SourceId } from "@exodus/contracts/protocol/identity";
import { FormalSourceCatalogCursor, type FormalSourceCatalogScope } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as FormalSourceCatalog from "../../../src/source/catalog/FormalSourceCatalog.ts";
import {
  createFormalSource,
  reviseFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";

const scope = {
  kind: "project",
  projectId: ProjectId.make("project:capture"),
} satisfies FormalSourceCatalogScope;
const otherScope = { ...scope, projectId: ProjectId.make("project:other") };
const now = "2026-11-21T00:00:00.000Z";
const createSource = (id: string, owner = scope) =>
  createFormalSource({
    sourceId: SourceId.make(id),
    revision: Revision.make(1),
    owner,
    locator: { kind: "project_file", projectId: owner.projectId, path: `${id}.md` },
    author: { kind: "user" },
    digest: "private-digest",
    publicationStatus: "committed",
    createdAt: now,
  });

const layer = FormalSourceCatalog.layer.pipe(Layer.provideMerge(layerReaderDatabase));
const cursorJson = Schema.fromJsonString(FormalSourceCatalogCursor);
const encodeCursor = Schema.encodeEffect(cursorJson);
const decodeCursor = Schema.decodeEffect(cursorJson);

it.effect("captures current revisions and same-revision deletions behind the previous page", () =>
  Effect.gen(function* () {
    const { page } = yield* FormalSourceCatalog.FormalSourceCatalog;
    yield* createSource("a-source");
    yield* createSource("m-source");
    yield* createSource("z-source");
    yield* createSource("other-owner", otherScope);

    const first = yield* page(scope, null, 1);
    assert.isTrue(first.hasMore);
    assert.deepEqual(first.entries, [
      {
        kind: "upsert",
        sourceId: SourceId.make("a-source"),
        revision: Revision.make(1),
        nativeKind: "project_file",
        ownerKind: "project",
        ownerId: scope.projectId,
        digest: "private-digest",
        publicationStatus: "committed",
        author: { kind: "user" },
        locator: { kind: "project_file", projectId: scope.projectId, path: "a-source.md" },
        updatedAt: now,
        deletedAt: null,
        changeSeq: 1,
      },
    ]);
    const second = yield* page(scope, first.nextCursor, 2);
    assert.deepEqual(
      second.entries.map(({ sourceId }) => sourceId),
      [SourceId.make("m-source"), SourceId.make("z-source")],
    );
    assert.isFalse(second.hasMore);
    assert(second.nextCursor !== null);
    const checkpoint = yield* decodeCursor(yield* encodeCursor(second.nextCursor));

    assert.isTrue(
      yield* reviseFormalSource({
        sourceId: SourceId.make("a-source"),
        revision: Revision.make(1),
        digest: "revised-digest",
        publicationStatus: "committed",
      }),
    );
    assert.isTrue(
      yield* tombstoneFormalSource({
        sourceId: SourceId.make("m-source"),
        revision: Revision.make(1),
        deletedAt: now,
      }),
    );
    const revision = yield* page(scope, checkpoint, 1);
    assert.deepEqual(
      revision.entries.map(({ sourceId, kind, revision, updatedAt, changeSeq }) => ({
        sourceId,
        kind,
        revision,
        updatedAt,
        changeSeq,
      })),
      [
        {
          sourceId: SourceId.make("a-source"),
          kind: "upsert",
          revision: Revision.make(2),
          updatedAt: now,
          changeSeq: 5,
        },
      ],
    );
    assert.isTrue(revision.hasMore);
    const deletion = yield* page(scope, revision.nextCursor, 1);
    assert.deepEqual(
      deletion.entries.map(({ sourceId, kind, deletedAt, changeSeq }) => ({
        sourceId,
        kind,
        deletedAt,
        changeSeq,
      })),
      [
        {
          sourceId: SourceId.make("m-source"),
          kind: "tombstone",
          deletedAt: now,
          changeSeq: 6,
        },
      ],
    );
    assert.isFalse(deletion.hasMore);
    assert.deepEqual(yield* page(scope, deletion.nextCursor, 2), {
      entries: [],
      nextCursor: deletion.nextCursor,
      hasMore: false,
    });

    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_source_refs SET revision = revision + 1, deleted_at = created_at WHERE source_id = 'a-source'`;
    yield* createSource("0-late-source");
    const later = yield* page(scope, deletion.nextCursor, 2);
    assert.deepEqual(
      later.entries.map(({ sourceId, revision, kind }) => [sourceId, revision, kind]),
      [
        ["a-source", 3, "tombstone"],
        ["0-late-source", 1, "upsert"],
      ],
    );
    const plan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN
      SELECT source_id FROM exodus_source_refs
      WHERE owner_kind = 'project' AND owner_id = ${scope.projectId} AND change_seq > 0
      ORDER BY change_seq
      LIMIT 2
    `;
    const detail = plan.map((row) => row.detail).join(" ");
    assert.match(detail, /exodus_source_refs_owner_change_idx/);
    assert.equal(detail.includes("json_each"), false);
    assert.isFalse(later.hasMore);
    assert.deepEqual(yield* Effect.flip(page(otherScope, later.nextCursor, 2)), {
      _tag: "internal_fault",
    });
  }).pipe(Effect.provide(layer)),
);
