import { selectCognitiveSeedByIndex } from "@exodus/contracts/bot";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import {
  blobRelativePath,
  personaRootFromStateDir,
  preparePersonaBody,
  sha256Hex,
  type PersonaFileContext,
} from "../../../bot/persona/storage/PersonaFiles.ts";
import { writePersonaBlob } from "../../../bot/persona/storage/PersonaBlobs.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";

const rebuildPersonaVersions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TEMP TABLE exodus_persona_versions_backup AS
    SELECT owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
           relative_path, created_at, trigger_source, source_ref, previous_revision
    FROM exodus_persona_versions
  `;

  yield* sql`DROP TABLE exodus_persona_versions`;

  yield* sql`
    CREATE TABLE exodus_persona_versions (
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('product', 'user', 'bot')),
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL CHECK (
        document_kind IN ('public_baseline', 'about_me', 'self_agreement', 'self_habits')
      ),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0 AND byte_length <= 65536),
      char_length INTEGER NOT NULL CHECK (char_length >= 0),
      relative_path TEXT NOT NULL CHECK (
        length(relative_path) > 0
        AND instr(relative_path, '..') = 0
        AND instr(relative_path, char(0)) = 0
      ),
      created_at TEXT NOT NULL,
      trigger_source TEXT NOT NULL CHECK (
        trigger_source IN (
          'seed', 'user_edit', 'bot_self_agreement', 'bot_self_habits',
          'user_revert', 'user_reset', 'product_release'
        )
      ),
      source_ref TEXT,
      previous_revision INTEGER CHECK (previous_revision IS NULL OR previous_revision >= 1),
      PRIMARY KEY (owner_kind, owner_id, document_kind, revision),
      CHECK (
        (document_kind = 'public_baseline' AND owner_kind = 'product' AND owner_id = ''
          AND trigger_source = 'product_release')
        OR (document_kind = 'about_me' AND owner_kind = 'user' AND owner_id = ''
          AND trigger_source IN ('user_edit', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_agreement' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('bot_self_agreement', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('seed', 'bot_self_habits', 'user_revert', 'user_reset'))
      ),
      CHECK (previous_revision IS NULL OR previous_revision < revision)
    ) STRICT
  `;

  // Legacy pre-020 datasets wrote initial seeds into self_agreement; reclassify those rows
  // so existing revision chains remain intact while new cognitive seeds live exclusively on self_habits.
  yield* sql`
    INSERT INTO exodus_persona_versions (
      owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
      relative_path, created_at, trigger_source, source_ref, previous_revision
    )
    SELECT owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
           relative_path, created_at,
           CASE
             WHEN document_kind = 'self_agreement' AND trigger_source = 'seed'
             THEN 'bot_self_agreement'
             ELSE trigger_source
           END,
           source_ref, previous_revision
    FROM exodus_persona_versions_backup
  `;

  yield* sql`DROP TABLE exodus_persona_versions_backup`;

  yield* sql`
    CREATE INDEX exodus_persona_versions_digest_idx
    ON exodus_persona_versions (owner_kind, owner_id, document_kind, digest)
  `;
  yield* sql`
    CREATE INDEX exodus_persona_versions_path_idx
    ON exodus_persona_versions (relative_path)
  `;
  yield* sql`
    CREATE TRIGGER exodus_persona_versions_immutable
    BEFORE UPDATE ON exodus_persona_versions
    BEGIN
      SELECT RAISE(ABORT, 'Persona versions are immutable');
    END
  `;
});

export class PersonaSeedStateDirectory extends Context.Service<
  PersonaSeedStateDirectory,
  string | undefined
>()(
  "@exodus/server/composition/startup/migrations/020_PersonaSelfHabitsSeed/PersonaSeedStateDirectory",
) {}

const personaSeedFiles = Effect.gen(function* () {
  const explicitStateDir = yield* PersonaSeedStateDirectory;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const path = yield* Effect.serviceOption(Path.Path);
  const stateDir = explicitStateDir ?? Option.getOrUndefined(config)?.stateDir;
  if (stateDir === undefined || Option.isNone(path)) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: "Persona seed migration requires a writable persona state directory.",
    });
  }
  return { path: path.value, root: personaRootFromStateDir(path.value, stateDir) };
});

const selfHabitsSeed = Effect.fn("PersonaSelfHabitsSeed.body")(function* (botId: string) {
  const owner = { kind: "bot" as const, botId: BotId.make(botId) };
  const seedIndex = Number.parseInt(sha256Hex(new TextEncoder().encode(botId)).slice(0, 8), 16);
  const body = yield* preparePersonaBody(selectCognitiveSeedByIndex(seedIndex));
  return { ...body, relativePath: blobRelativePath(owner, "self_habits", body.digest) };
});

export const backfillSelfHabitsSeeds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const bots = yield* sql<{ botId: string }>`
    SELECT b.bot_id AS botId
    FROM exodus_bots b
    WHERE b.lifecycle <> 'deleted'
      AND NOT EXISTS (
        SELECT 1 FROM exodus_persona_versions v
        WHERE v.owner_kind = 'bot'
          AND v.owner_id = b.bot_id
          AND v.document_kind = 'self_habits'
      )
  `;
  if (bots.length === 0) return;

  const files = yield* personaSeedFiles;
  const createdAt = DateTime.formatIso(yield* DateTime.now);

  for (const { botId } of bots) {
    const body = yield* selfHabitsSeed(botId);
    yield* writePersonaBlob({ ...body, files, documentKind: "self_habits" });
    yield* sql`
      INSERT INTO exodus_persona_versions (
        owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
        relative_path, created_at, trigger_source, source_ref, previous_revision
      ) VALUES (
        'bot', ${botId}, 'self_habits', 1, ${body.digest}, ${body.byteLength}, ${body.charLength},
        ${body.relativePath}, ${createdAt}, 'seed', NULL, NULL
      )
    `;
    yield* sql`
      INSERT INTO exodus_persona_pointers (
        owner_kind, owner_id, document_kind, current_revision, updated_at
      ) VALUES ('bot', ${botId}, 'self_habits', 1, ${createdAt})
      ON CONFLICT(owner_kind, owner_id, document_kind) DO UPDATE
      SET current_revision = excluded.current_revision, updated_at = excluded.updated_at
      WHERE exodus_persona_pointers.current_revision IS NULL
    `;
  }
});

export const repairSelfHabitsSeedBlobs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    botId: string;
    digest: string;
    relativePath: string;
    byteLength: number;
    charLength: number;
  }>`
    SELECT v.owner_id AS botId, v.digest, v.relative_path AS relativePath,
           v.byte_length AS byteLength, v.char_length AS charLength
    FROM exodus_persona_versions v
    JOIN exodus_bots b ON b.bot_id = v.owner_id
    WHERE v.owner_kind = 'bot' AND v.document_kind = 'self_habits'
      AND v.revision = 1 AND v.trigger_source = 'seed'
      AND v.source_ref IS NULL AND v.previous_revision IS NULL AND b.lifecycle <> 'deleted'
  `;
  let files: PersonaFileContext | undefined;
  for (const row of rows) {
    const body = yield* selfHabitsSeed(row.botId);
    // Older builds committed these deterministic seed rows even without the blob store.
    if (
      row.digest !== body.digest ||
      row.relativePath !== body.relativePath ||
      row.byteLength !== body.byteLength ||
      row.charLength !== body.charLength
    )
      continue;
    files ??= yield* personaSeedFiles;
    yield* writePersonaBlob({ ...body, files, documentKind: "self_habits" });
  }
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA defer_foreign_keys = ON`;
  yield* rebuildPersonaVersions;
  yield* backfillSelfHabitsSeeds;
});
