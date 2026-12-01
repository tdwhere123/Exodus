import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

const timestamp = "2026-03-04T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const digest = "a".repeat(64);

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  return sql;
});

const insertVersion = (
  sql: SqlClient.SqlClient,
  input: {
    readonly ownerKind?: string;
    readonly ownerId?: string;
    readonly documentKind?: string;
    readonly revision?: number;
    readonly digest?: string;
    readonly triggerSource?: string;
    readonly previousRevision?: number | null;
    readonly relativePath?: string;
  } = {},
) => sql`
  INSERT INTO exodus_persona_versions (
    owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
    relative_path, created_at, trigger_source, previous_revision
  ) VALUES (
    ${input.ownerKind ?? "user"}, ${input.ownerId ?? ""}, ${input.documentKind ?? "about_me"},
    ${input.revision ?? 1}, ${input.digest ?? digest}, 0, 0,
    ${input.relativePath ?? "user/about_me/" + digest}, ${timestamp},
    ${input.triggerSource ?? "user_edit"}, ${input.previousRevision ?? null}
  )
`;

it.effect(
  "creates persona tables and rejects mixed owners, path escape, and version mutation",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const tables = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_schema
      WHERE type = 'table' AND name GLOB 'exodus_persona_*'
      ORDER BY name
    `;
      expect(tables.map(({ name }) => name)).toEqual([
        "exodus_persona_pointers",
        "exodus_persona_versions",
      ]);
      yield* insertVersion(sql);
      yield* Effect.flip(insertVersion(sql, { ownerKind: "bot", ownerId: "bot-1" }));
      yield* Effect.flip(insertVersion(sql, { digest: "zz" + "a".repeat(62) }));
      yield* Effect.flip(
        insertVersion(sql, { relativePath: "user/about_me/../secrets", revision: 2 }),
      );
      yield* Effect.flip(sql`UPDATE exodus_persona_versions SET byte_length = 1`);
      yield* sql`
      INSERT INTO exodus_persona_pointers (
        owner_kind, owner_id, document_kind, current_revision, updated_at
      ) VALUES ('user', '', 'about_me', 1, ${timestamp})
    `;
      yield* Effect.flip(sql`
      INSERT INTO exodus_persona_pointers (
        owner_kind, owner_id, document_kind, current_revision, updated_at
      ) VALUES ('user', '', 'about_me', 9, ${timestamp})
    `);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
    }).pipe(Effect.provide(sqlite)),
);

it.effect("accepts product baseline and bot documents with matching trigger sources", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    yield* insertVersion(sql, {
      ownerKind: "product",
      documentKind: "public_baseline",
      triggerSource: "product_release",
      relativePath: "product/public_baseline/" + digest,
    });
    yield* insertVersion(sql, {
      ownerKind: "bot",
      ownerId: "bot-1",
      documentKind: "self_agreement",
      triggerSource: "bot_self_agreement",
      relativePath: "bot/bot-1/self_agreement/" + digest,
    });
    yield* insertVersion(sql, {
      ownerKind: "bot",
      ownerId: "bot-1",
      documentKind: "self_habits",
      triggerSource: "seed",
      relativePath: "bot/bot-1/self_habits/" + digest,
    });
    yield* Effect.flip(
      insertVersion(sql, {
        ownerKind: "bot",
        ownerId: "bot-1",
        documentKind: "self_agreement",
        triggerSource: "seed",
        revision: 2,
        relativePath: "bot/bot-1/self_agreement/" + digest,
      }),
    );
    yield* Effect.flip(
      insertVersion(sql, {
        ownerKind: "product",
        documentKind: "public_baseline",
        triggerSource: "user_edit",
        revision: 2,
      }),
    );
    const rows = yield* sql<{ documentKind: string; triggerSource: string }>`
      SELECT document_kind AS documentKind, trigger_source AS triggerSource
      FROM exodus_persona_versions
      ORDER BY document_kind
    `;
    expect(rows).toEqual([
      { documentKind: "public_baseline", triggerSource: "product_release" },
      { documentKind: "self_agreement", triggerSource: "bot_self_agreement" },
      { documentKind: "self_habits", triggerSource: "seed" },
    ]);
  }).pipe(Effect.provide(sqlite)),
);
