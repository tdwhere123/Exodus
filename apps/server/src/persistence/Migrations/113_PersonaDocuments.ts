import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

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
          AND trigger_source IN ('seed', 'bot_self_agreement', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('bot_self_habits', 'user_revert', 'user_reset'))
      ),
      CHECK (previous_revision IS NULL OR previous_revision < revision)
    ) STRICT
  `;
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

  yield* sql`
    CREATE TABLE exodus_persona_pointers (
      owner_kind TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL,
      current_revision INTEGER CHECK (current_revision IS NULL OR current_revision >= 1),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_kind, owner_id, document_kind),
      FOREIGN KEY (owner_kind, owner_id, document_kind, current_revision)
        REFERENCES exodus_persona_versions (owner_kind, owner_id, document_kind, revision)
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE exodus_context_evidence (
      run_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      assembly_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'rejected', 'submitted', 'unknown')),
      rejection TEXT,
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
      PRIMARY KEY (run_id, snapshot_id, assembly_id)
    ) STRICT
  `;
});
