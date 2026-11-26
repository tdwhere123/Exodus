/** Inherited by jobs to keep them attributed to the thread that launched them. */
export const AGENT_THREAD_ENV = "EXODUS_THREAD_ID";

export const SUBPROCESS_HOST_ENV_PREFIXES: ReadonlyArray<string> = [
  "EXODUS",
  ["T3CODE"].join(""),
  ["T3", "MCP"].join("_"),
  ["T3", "PI"].join("_"),
  ["T3", "ACP"].join("_"),
  ["T3", "WORKTREE"].join("_"),
  ["T3", "SCENARIO"].join("_"),
  ["T3", "SERVICE", "LAUNCHER"].join("_"),
  ["T3", "BOOT", "SERVICE"].join("_"),
  ["T3", "MOBILE", "TEST"].join("_"),
  ["T3", "SHOWCASE", "CAPTURE"].join("_"),
  ["T3", "NATIVE", "CLIENT"].join("_"),
  ["VITE", "T3CODE"].join("_"),
];
export const SUBPROCESS_LEGACY_EXACT_KEYS: ReadonlyArray<string> = [
  ["T3", "PROJECT", "ROOT"].join("_"),
  ["T3", "SSH", "AUTH", "SECRET"].join("_"),
  ["T3", "UNINSTALL", "RUNTIME"].join("_"),
  ["T3", "SET"].join("_"),
  ["T3", "PATH"].join("_"),
];

// Include credentials recognized by the pinned Pi provider catalog, including SDK auth fallbacks.
export const SUBPROCESS_MODEL_ENV_KEYS: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT",
  "OPENAI_BASE_URL",
  "OPENAI_CUSTOM_HEADERS",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANT_LING_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_PROFILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CONFIG_FILE",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_ROLE_ARN",
  "BEDROCK_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_API_KEY",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GENAI_API_KEY",
  "GOOGLE_GENAI_ACCESS_TOKEN",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "VERTEX_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "NVIDIA_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "COHERE_API_KEY",
  "FIREWORKS_API_KEY",
  "BASETEN_API_KEY",
  "CEREBRAS_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_ENDPOINT",
  "GITHUB_COPILOT_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENCODE_API_KEY",
  "CODEX_API_KEY",
  "PI_AI_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
  "MINIMAX_API_KEY",
  "MINIMAX_CN_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_API_KEY",
  "META_API_KEY",
  "LLAMA_API_KEY",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_GATEWAY_ID",
  "RADIUS_API_KEY",
  "TYPESAFE_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "DASHSCOPE_API_KEY",
  "VOLCENGINE_API_KEY",
  "REPLICATE_API_TOKEN",
  "VOYAGE_API_KEY",
  "HUGGINGFACE_API_KEY",
  "HF_TOKEN",
]);

export function scrubSubprocessEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => {
      const upper = key.toUpperCase();
      return (
        !SUBPROCESS_LEGACY_EXACT_KEYS.includes(upper) &&
        !SUBPROCESS_HOST_ENV_PREFIXES.some((prefix) => upper.startsWith(`${prefix}_`))
      );
    }),
  );
}

export function scrubNonModelSubprocessEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(scrubSubprocessEnvironment(environment)).filter(
      ([key]) => !SUBPROCESS_MODEL_ENV_KEYS.has(key.toUpperCase()),
    ),
  );
}
