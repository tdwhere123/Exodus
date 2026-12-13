// The credential field contains a provider reference only. Session IDs and resolved values are ephemeral.
export const externalMcpDdl = [
  `CREATE TABLE exodus_external_mcp_servers (
    server_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    credential_ref_json TEXT CHECK (credential_ref_json IS NULL OR json_valid(credential_ref_json)),
    version INTEGER NOT NULL CHECK (version >= 1),
    state TEXT NOT NULL CHECK (state IN ('unchecked','available','authorization_required','unavailable','disconnected')),
    checked_at TEXT,
    valid_until TEXT,
    tools_json TEXT NOT NULL CHECK (json_valid(tools_json)),
    CHECK ((state = 'available') = (valid_until IS NOT NULL)),
    CHECK (state = 'available' OR tools_json = '[]'),
    CHECK (state <> 'disconnected' OR credential_ref_json IS NULL)
  ) STRICT`,
  `CREATE TABLE exodus_external_mcp_grants (
    server_id TEXT NOT NULL REFERENCES exodus_external_mcp_servers(server_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    signature TEXT NOT NULL,
    PRIMARY KEY (server_id, bot_id, tool_name)
  ) STRICT`,
] as const;
