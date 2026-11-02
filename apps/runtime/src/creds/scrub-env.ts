/**
 * Env keys that may carry model provider credentials.
 * Child processes must not inherit these by default.
 */
export const MODEL_CREDENTIAL_ENV_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "XAI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SESSION_TOKEN",
  "EXODUS_MODEL_API_KEY",
  "EXODUS_PROVIDER_API_KEY",
] as const;

const EXTRA_KEY_PATTERN =
  /^(?:[A-Z0-9_]+_)?(?:API[_-]?KEY|ACCESS[_-]?TOKEN|SECRET[_-]?KEY|AUTH[_-]?TOKEN)$/i;

/**
 * Return a copy of env with model-credential-related variables removed.
 * Does not mutate the input. Extra keys matching common secret patterns
 * and any explicitly listed extras are also removed.
 */
export function scrubEnvForChild(
  env: NodeJS.ProcessEnv = process.env,
  extraKeys: readonly string[] = [],
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const remove = new Set<string>([
    ...MODEL_CREDENTIAL_ENV_KEYS,
    ...extraKeys,
  ]);
  for (const key of Object.keys(out)) {
    if (remove.has(key) || EXTRA_KEY_PATTERN.test(key)) {
      delete out[key];
    }
  }
  return out;
}
