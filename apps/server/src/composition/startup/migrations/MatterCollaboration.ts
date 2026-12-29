import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_matter_collaborations (
    collaboration_id TEXT NOT NULL UNIQUE,
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    read_fields_json TEXT NOT NULL CHECK (json_valid(read_fields_json)),
    append_progress INTEGER NOT NULL CHECK (append_progress IN (0,1)),
    replace_next INTEGER NOT NULL CHECK (replace_next IN (0,1)),
    PRIMARY KEY(matter_id,bot_id)
  ) STRICT, WITHOUT ROWID`;
  yield* sql`CREATE TABLE exodus_matter_collaboration_changes (
    change_id TEXT PRIMARY KEY,
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    collaboration_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    based_on_version INTEGER NOT NULL CHECK (based_on_version > 0),
    version INTEGER NOT NULL CHECK (version = based_on_version + 1),
    progress TEXT,
    next TEXT,
    before_progress TEXT NOT NULL,
    before_next TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    UNIQUE(collaboration_id,based_on_version)
  ) STRICT, WITHOUT ROWID`;
  yield* sql`CREATE INDEX exodus_matter_collaboration_history
    ON exodus_matter_collaboration_changes(matter_id,version DESC)`;
  // Suspension and deletion barriers terminate the grant, including its retry key.
  // Returning to active state cannot recreate an authorization issued in the past.
  yield* sql`CREATE TRIGGER suspend_matter_collaborations AFTER UPDATE OF status ON exodus_matters
    WHEN NEW.status IN ('paused','completed') BEGIN
      DELETE FROM exodus_matter_collaborations WHERE matter_id=NEW.matter_id;
    END`;
  yield* sql`CREATE TRIGGER terminate_bot_matter_collaborations AFTER UPDATE OF lifecycle,deletion_barrier_at ON exodus_bots
    WHEN NEW.lifecycle<>'active' OR NEW.deletion_barrier_at IS NOT NULL BEGIN
      DELETE FROM exodus_matter_collaborations WHERE bot_id=NEW.bot_id;
    END`;
});
