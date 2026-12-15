import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep the revision after uninstall. An old control request cannot target a new installation.
  yield* sql`CREATE TABLE exodus_document_extensions (
    extension_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    installed_digest TEXT,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    CHECK (enabled = 0 OR installed_digest IS NOT NULL),
    FOREIGN KEY (extension_id, installed_digest)
      REFERENCES exodus_document_packages(extension_id, digest)
  ) STRICT`;
  yield* sql`CREATE TABLE exodus_document_packages (
    digest TEXT PRIMARY KEY CHECK (length(digest) = 64),
    extension_id TEXT NOT NULL REFERENCES exodus_document_extensions(extension_id),
    version TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('local', 'personal')),
    document TEXT NOT NULL CHECK (length(CAST(document AS BLOB)) BETWEEN 1 AND 65536),
    withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
    UNIQUE (extension_id, version),
    UNIQUE (extension_id, digest)
  ) STRICT`;
  yield* sql`CREATE TABLE exodus_document_grants (
    extension_id TEXT NOT NULL REFERENCES exodus_document_extensions(extension_id),
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    PRIMARY KEY (extension_id, bot_id)
  ) STRICT`;
});
