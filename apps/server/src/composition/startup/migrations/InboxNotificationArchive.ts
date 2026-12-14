import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Existing bearer sessions cannot be retrospectively proven to come from a
  // desktop bootstrap. Only new successful desktop bootstrap exchanges set this.
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN desktop_bootstrap_attested INTEGER NOT NULL DEFAULT 0
    CHECK (
      desktop_bootstrap_attested IN (0, 1)
      AND (
        desktop_bootstrap_attested = 0
        OR (subject = 'desktop-bootstrap' AND method = 'bearer-access-token' AND proof_key_thumbprint IS NULL)
      )
    )`;
  yield* sql`CREATE TABLE exodus_inbox_notification_archive (
    owner_scope TEXT NOT NULL CHECK (owner_scope = 'local-desktop-owner'),
    delivery_id TEXT NOT NULL REFERENCES exodus_observation_deliveries(delivery_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES exodus_observation_events(event_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id) ON DELETE CASCADE,
    source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
    collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    archived_at TEXT,
    PRIMARY KEY (owner_scope, delivery_id)
  ) STRICT`;
  yield* sql`CREATE INDEX idx_exodus_inbox_notification_archived
    ON exodus_inbox_notification_archive (owner_scope, archived_at DESC, delivery_id DESC)
    WHERE archived_at IS NOT NULL`;
});
