export const foreignSubprocessEnvironment = Object.freeze({
  [["T3CODE", "DEV_AUTH_TOKEN"].join("_")]: "foreign-host-token",
  EXODUS_DEV_AUTH_TOKEN: "ambient-host-token",
  [["T3_MCP", "BEARER_TOKEN"].join("_")]: "foreign-mcp-token",
  [["T3_PI", "EXECUTION_GUARD"].join("_")]: "foreign-pi-guard",
  exodus_mcp_bearer_token: "ambient-mcp-token",
  [["T3_WORKTREE", "ROOT"].join("_")]: "/foreign-worktree",
  [["t3", "project", "root"].join("_")]: "/foreign-project",
  [["t3", "acp", "mcp", "node"].join("_")]: "/foreign-acp",
});
