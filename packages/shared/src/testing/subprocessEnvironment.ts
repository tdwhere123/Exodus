export const foreignSubprocessEnvironment = Object.freeze({
  [["T3CODE", "DEV_AUTH_TOKEN"].join("_")]: "foreign-host-token",
  EXODUS_DEV_AUTH_TOKEN: "ambient-host-token",
  [["T3_MCP", "BEARER_TOKEN"].join("_")]: "foreign-mcp-token",
  [["T3_PI", "EXECUTION_GUARD"].join("_")]: "foreign-pi-guard",
  exodus_mcp_bearer_token: "ambient-mcp-token",
  [["T3_WORKTREE", "ROOT"].join("_")]: "/foreign-worktree",
  [["t3", "project", "root"].join("_")]: "/foreign-project",
  [["t3", "acp", "mcp", "node"].join("_")]: "/foreign-acp",
  [["T3", "SERVICE", "LAUNCHER", "CONTEXT"].join("_")]: "foreign-service-launcher",
  [["T3", "BOOT", "SERVICE", "UNIT"].join("_")]: "foreign-boot-unit",
  [["T3", "SSH", "AUTH", "SECRET"].join("_")]: "foreign-ssh-secret",
  [["T3", "UNINSTALL", "RUNTIME"].join("_")]: "foreign-uninstall-runtime",
  [["T3", "SET"].join("_")]: "foreign-set",
  [["T3", "PATH"].join("_")]: "/foreign-bin",
  [["T3", "SCENARIO", "ID"].join("_")]: "foreign-scenario",
  [["T3", "MOBILE", "TEST", "PLATFORM"].join("_")]: "ios",
  [["T3", "SHOWCASE", "CAPTURE", "BUILD"].join("_")]: "1",
  [["T3", "NATIVE", "CLIENT", "VERBOSE"].join("_")]: "1",
  [["VITE", "T3CODE", "RELAY_URL"].join("_")]: "https://foreign.example",
});

export const modelSubprocessEnvironment = Object.freeze({
  OPENAI_API_KEY: "model-openai-key",
  ANTHROPIC_AUTH_TOKEN: "model-anthropic-token",
  GEMINI_API_KEY: "model-gemini-key",
  openrouter_api_key: "model-openrouter-key",
});
