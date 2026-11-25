/** Inherited by jobs to keep them attributed to the thread that launched them. */
export const AGENT_THREAD_ENV = "EXODUS_THREAD_ID";

const HOST_ENV_PREFIXES = [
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
const LEGACY_EXACT_KEYS = [
  ["T3", "PROJECT", "ROOT"].join("_"),
  ["T3", "SSH", "AUTH", "SECRET"].join("_"),
  ["T3", "UNINSTALL", "RUNTIME"].join("_"),
  ["T3", "SET"].join("_"),
  ["T3", "PATH"].join("_"),
];

const MODEL_ENV_KEYS = new Set([
  "OPENAI_API_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "BEDROCK_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_API_KEY",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "VERTEX_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "COHERE_API_KEY",
  "FIREWORKS_API_KEY",
  "CEREBRAS_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_ENDPOINT",
  "GITHUB_COPILOT_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "CODEX_API_KEY",
  "PI_AI_API_KEY",
  "ZAI_API_KEY",
  "MINIMAX_API_KEY",
  "MOONSHOT_API_KEY",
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
        !LEGACY_EXACT_KEYS.includes(upper) &&
        !HOST_ENV_PREFIXES.some((prefix) => upper.startsWith(`${prefix}_`))
      );
    }),
  );
}

export function scrubNonModelSubprocessEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(scrubSubprocessEnvironment(environment)).filter(
      ([key]) => !MODEL_ENV_KEYS.has(key.toUpperCase()),
    ),
  );
}
