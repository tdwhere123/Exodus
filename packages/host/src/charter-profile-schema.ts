export const CHARTER_PROFILE_MIGRATION_SQL = `
  ALTER TABLE bots ADD COLUMN system_prompt TEXT;
  ALTER TABLE bots ADD COLUMN default_cwd TEXT;
  ALTER TABLE workspace_settings ADD COLUMN user_display_name TEXT;
  ALTER TABLE workspace_settings ADD COLUMN user_avatar_spec_json TEXT;
  CREATE TABLE IF NOT EXISTS charter_documents (
    scope_key TEXT PRIMARY KEY,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('shared', 'bot')),
    bot_id TEXT,
    content TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER
  );
`
