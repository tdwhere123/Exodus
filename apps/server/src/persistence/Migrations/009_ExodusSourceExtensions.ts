import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_source_refs_new (
      source_id TEXT PRIMARY KEY,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('bot_private', 'room', 'project', 'restricted_work', 'user_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      native_kind TEXT NOT NULL CHECK (native_kind IN ('thread_message', 'room_message', 'project_file', 'work_artifact', 'environment_event')),
      native_scope_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL,
      publication_status TEXT NOT NULL CHECK (publication_status IN ('committed', 'interrupted')),
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      metadata_json TEXT CHECK (
        metadata_json IS NULL OR CASE
          WHEN length(metadata_json) <= 4096 AND instr(metadata_json, char(0)) = 0
            AND json_valid(metadata_json)
          THEN json_type(metadata_json) = 'object'
          ELSE 0
        END
      ),
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_kind <> 'room_message' OR (owner_kind = 'room' AND owner_id = native_scope_id)),
      UNIQUE (native_kind, native_scope_id, native_id)
    ) STRICT, WITHOUT ROWID
  `;
  yield* sql`
    INSERT INTO exodus_source_refs_new (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    )
    SELECT source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
           author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    FROM exodus_source_refs
  `;
  yield* sql`DROP TABLE exodus_source_refs`;
  yield* sql`ALTER TABLE exodus_source_refs_new RENAME TO exodus_source_refs`;
  yield* sql`CREATE INDEX exodus_source_refs_owner_idx ON exodus_source_refs(owner_kind, owner_id)`;
  yield* sql`CREATE INDEX exodus_source_refs_author_idx ON exodus_source_refs(author_bot_id)`;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_identity
    BEFORE UPDATE ON exodus_source_refs
    WHEN NEW.source_id <> OLD.source_id
      OR NEW.owner_kind <> OLD.owner_kind OR NEW.owner_id <> OLD.owner_id
      OR NEW.native_kind <> OLD.native_kind OR NEW.native_scope_id <> OLD.native_scope_id
      OR NEW.native_id <> OLD.native_id OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (NEW.revision = OLD.revision AND (
        NEW.digest <> OLD.digest OR NEW.publication_status <> OLD.publication_status
        OR NEW.metadata_json IS NOT OLD.metadata_json
      ))
      OR (OLD.deleted_at IS NOT NULL AND (
        NEW.deleted_at IS NOT OLD.deleted_at OR NEW.revision <> OLD.revision
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Source identity and tombstones are immutable, and body changes require a new revision');
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_rows
    BEFORE DELETE ON exodus_source_refs
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;
  // SQLite REPLACE can skip delete triggers when recursive triggers are disabled.
  yield* sql`
    CREATE TRIGGER exodus_source_refs_disallow_replacement
    BEFORE INSERT ON exodus_source_refs
    WHEN EXISTS (SELECT 1 FROM exodus_source_refs WHERE source_id = NEW.source_id)
      OR EXISTS (
        SELECT 1 FROM exodus_source_refs
        WHERE native_kind = NEW.native_kind AND native_scope_id = NEW.native_scope_id
          AND native_id = NEW.native_id
      )
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;

  // Check before the migrator commits the replacement and its history entry.
  const violations = yield* sql`PRAGMA foreign_key_check`;
  if (violations.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `Source table rebuild detected ${violations.length} foreign key violation(s)`,
    });
  }
});
