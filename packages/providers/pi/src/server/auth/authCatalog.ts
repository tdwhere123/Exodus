import type { ProviderAuthMethod } from "@exodus/contracts/execution";
import type { ServerProviderSubProvider } from "@exodus/contracts/host";

const PI_MAX_AUTH_METHODS = 32;
const PI_CUSTOM_ENDPOINT_METHOD_ID = "custom-endpoint";
const PI_OTHER_API_KEY_METHOD_ID = "api-key:other";
const PI_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const RESERVED_PROVIDER_IDS = new Set([
  "default",
  "other",
  "__proto__",
  "constructor",
  "prototype",
  "tostring",
  "valueof",
]);

export const PI_CUSTOM_ENDPOINT_PREFIX = "custom-endpoint:";

export type PiCredentialType = "api_key" | "oauth";

export interface PiStoredCredentialMeta {
  readonly providerId: string;
  readonly type: PiCredentialType;
}

export interface PiCustomModelEntry {
  readonly id: string;
  readonly name?: string;
  readonly reasoning?: boolean;
  readonly supportsImages?: boolean;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
}

export interface PiCustomProviderEntry {
  readonly providerId: string;
  readonly name?: string;
  readonly baseUrl: string;
  readonly api: string;
  readonly hasInlineApiKey: boolean;
  readonly models: ReadonlyArray<PiCustomModelEntry>;
}

export type PiAuthMethodSpec =
  | {
      readonly kind: "oauth";
      readonly methodId: string;
      readonly providerId: string;
      readonly variant: "browser" | "copy_code" | "device_code" | "default" | "enterprise";
      readonly displayName: string;
    }
  | {
      readonly kind: "api_key";
      readonly methodId: string;
      readonly providerId: string | null;
      readonly displayName: string;
    }
  | {
      readonly kind: "custom_endpoint";
      readonly methodId: string;
      readonly providerId: string | null;
      readonly displayName: string;
    };

interface CuratedAuthEntry {
  readonly id: string;
  readonly providerId: string | null;
  readonly name: string;
  readonly type: ProviderAuthMethod["type"];
  readonly kind: "oauth" | "api_key" | "custom_endpoint";
  readonly variant?: "browser" | "copy_code" | "device_code" | "default" | "enterprise";
  readonly primaryForCredentialRemoval?: boolean;
}

function oauthEntry(
  id: string,
  providerId: string,
  name: string,
  variant: NonNullable<CuratedAuthEntry["variant"]>,
  primaryForCredentialRemoval = true,
): CuratedAuthEntry {
  return {
    id,
    providerId,
    name,
    type: "agent",
    kind: "oauth",
    variant,
    ...(primaryForCredentialRemoval ? { primaryForCredentialRemoval: true } : {}),
  };
}

function apiKeyEntry(providerId: string, name: string): CuratedAuthEntry {
  return {
    id: `api-key:${providerId}`,
    providerId,
    name,
    type: "credentials",
    kind: "api_key",
    primaryForCredentialRemoval: true,
  };
}

const CURATED_AUTH_ENTRIES: ReadonlyArray<CuratedAuthEntry> = [
  oauthEntry("oauth:anthropic", "anthropic", "Anthropic (Claude Pro/Max)", "browser"),
  oauthEntry("oauth:openai", "openai", "OpenAI (OAuth)", "browser"),
  oauthEntry("oauth:openai-codex", "openai-codex", "OpenAI Codex (ChatGPT)", "browser"),
  oauthEntry(
    "oauth:openai-codex:device",
    "openai-codex",
    "OpenAI Codex (Device code)",
    "device_code",
    false,
  ),
  oauthEntry("oauth:github-copilot", "github-copilot", "GitHub Copilot", "default"),
  oauthEntry("oauth:openrouter", "openrouter", "OpenRouter (OAuth)", "browser"),
  oauthEntry("oauth:xai", "xai", "xAI (OAuth)", "device_code"),
  apiKeyEntry("anthropic", "Anthropic API key"),
  apiKeyEntry("openai", "OpenAI API key"),
  apiKeyEntry("google", "Google Gemini API key"),
  apiKeyEntry("xai", "xAI API key"),
  apiKeyEntry("deepseek", "DeepSeek API key"),
  apiKeyEntry("openrouter", "OpenRouter API key"),
  apiKeyEntry("groq", "Groq API key"),
  apiKeyEntry("mistral", "Mistral API key"),
  apiKeyEntry("cerebras", "Cerebras API key"),
  apiKeyEntry("kimi-coding", "Kimi For Coding API key"),
  apiKeyEntry("moonshotai", "Moonshot AI (Kimi Global) API key"),
  apiKeyEntry("moonshotai-cn", "Moonshot AI (Kimi CN) API key"),
  apiKeyEntry("zai", "Z.AI GLM Coding (Global) API key"),
  apiKeyEntry("zai-coding-cn", "Zhipu GLM Coding (CN) API key"),
  apiKeyEntry("opencode", "OpenCode Zen API key"),
  apiKeyEntry("opencode-go", "OpenCode Go API key"),
  apiKeyEntry("together", "Together API key"),
  apiKeyEntry("fireworks", "Fireworks API key"),
  apiKeyEntry("minimax", "MiniMax (Global) API key"),
  apiKeyEntry("minimax-cn", "MiniMax (CN) API key"),
  apiKeyEntry("nvidia", "NVIDIA API key"),
  apiKeyEntry("huggingface", "Hugging Face token"),
  {
    id: PI_OTHER_API_KEY_METHOD_ID,
    providerId: null,
    name: "Other Pi provider API key",
    type: "credentials",
    kind: "api_key",
  },
  {
    id: PI_CUSTOM_ENDPOINT_METHOD_ID,
    providerId: null,
    name: "Custom OpenAI-compatible endpoint",
    type: "credentials",
    kind: "custom_endpoint",
  },
];

const CURATED_BY_ID = new Map(CURATED_AUTH_ENTRIES.map((entry) => [entry.id, entry] as const));

export function isValidPiProviderId(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 64 &&
    !RESERVED_PROVIDER_IDS.has(trimmed.toLowerCase()) &&
    PI_PROVIDER_ID_PATTERN.test(trimmed)
  );
}

export function sanitizeWebUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 16_384 || !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeEndpointBaseUrl(value: string | undefined): string | undefined {
  const valid = sanitizeWebUrl(value);
  if (!valid) return undefined;
  try {
    const parsed = new URL(valid);
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function sanitizeEndpointOrigin(value: string | undefined): string | undefined {
  const valid = sanitizeWebUrl(value);
  if (!valid) return undefined;
  try {
    return new URL(valid).origin;
  } catch {
    return undefined;
  }
}

function sanitizeDisplayEndpoint(value: string): string {
  try {
    const parsed = new URL(value);
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.origin}${pathname}`;
  } catch {
    return "custom endpoint";
  }
}

export function sanitizeAuthErrorDetail(
  error: unknown,
  extraSecrets: ReadonlyArray<string> = [],
): string {
  const raw = error instanceof Error ? error.message : String(error);
  let detail = raw.replace(/[\r\n\t]+/g, " ").trim();
  const sortedSecrets = extraSecrets
    .map((secret) => secret.trim())
    .filter((secret) => secret.length > 0)
    .toSorted((a, b) => b.length - a.length);
  for (const secret of sortedSecrets) {
    detail = detail.replaceAll(secret, "[REDACTED]");
  }
  detail = detail
    .replace(
      /("(?:access_token|refresh_token|id_token|token|api_key|apiKey|key|secret|client_secret|authorization_code|device_code|code_verifier)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"[REDACTED]"',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(
      /((?:^|[?&#\s])(?:code|access_token|refresh_token|id_token|api_key|apiKey|key|token|secret|client_secret|state)=)[^\s&#"']+/gi,
      "$1[REDACTED]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\b(?:sk-[A-Za-z0-9._-]{6,}|gh[pousr]_[A-Za-z0-9_]{6,}|AIza[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{6,}|gsk_[A-Za-z0-9_-]{6,})\b/g,
      "[REDACTED]",
    );
  if (detail.length === 0) return "Authentication failed.";
  return detail.length > 300 ? `${detail.slice(0, 297)}...` : detail;
}

function resolveOAuthVariant(
  providerId: string,
  rawVariant: string | undefined,
  callbackMode?: "server" | "client",
): Extract<PiAuthMethodSpec, { readonly kind: "oauth" }>["variant"] {
  if (rawVariant === "copy_code" || rawVariant === "device_code" || rawVariant === "enterprise") {
    return rawVariant;
  }
  if (rawVariant === "device") return "device_code";
  if (callbackMode === "client" && providerId === "anthropic") return "copy_code";
  if (callbackMode === "client" && providerId === "openai-codex") return "device_code";
  return "browser";
}

export function resolvePiAuthMethodSpec(
  methodId: string | undefined,
  callbackMode?: "server" | "client",
): PiAuthMethodSpec | null {
  const effectiveId = methodId?.trim() || PI_OTHER_API_KEY_METHOD_ID;
  const curated = CURATED_BY_ID.get(effectiveId);
  if (curated) {
    if (curated.kind === "oauth") {
      return {
        kind: "oauth",
        methodId: curated.id,
        providerId: curated.providerId!,
        variant:
          curated.variant === "default" || curated.variant === "enterprise"
            ? curated.variant
            : resolveOAuthVariant(curated.providerId!, curated.variant, callbackMode),
        displayName: curated.name,
      };
    }
    if (curated.kind === "custom_endpoint") {
      return {
        kind: "custom_endpoint",
        methodId: curated.id,
        providerId: null,
        displayName: curated.name,
      };
    }
    return {
      kind: "api_key",
      methodId: curated.id,
      providerId: curated.providerId,
      displayName: curated.name,
    };
  }
  if (effectiveId.startsWith(PI_CUSTOM_ENDPOINT_PREFIX)) {
    const providerId = effectiveId.slice(PI_CUSTOM_ENDPOINT_PREFIX.length).trim();
    if (!isValidPiProviderId(providerId)) return null;
    return {
      kind: "custom_endpoint",
      methodId: `${PI_CUSTOM_ENDPOINT_PREFIX}${providerId}`,
      providerId,
      displayName: `Custom: ${providerId}`,
    };
  }
  if (effectiveId.startsWith("api-key:")) {
    const providerId = effectiveId.slice("api-key:".length).trim();
    if (!isValidPiProviderId(providerId)) return null;
    return {
      kind: "api_key",
      methodId: `api-key:${providerId}`,
      providerId,
      displayName: `${providerId} API key`,
    };
  }
  if (effectiveId.startsWith("oauth:")) {
    const parts = effectiveId.slice("oauth:".length).split(":");
    const providerId = parts[0]?.trim() ?? "";
    const rawVariant = parts[1]?.trim();
    if (!isValidPiProviderId(providerId) || parts.length > 2) return null;
    return {
      kind: "oauth",
      methodId: effectiveId,
      providerId,
      variant: resolveOAuthVariant(providerId, rawVariant, callbackMode),
      displayName: `${providerId} (OAuth)`,
    };
  }
  return null;
}

export function buildPiAuthMethods(
  storedCredentials: ReadonlyArray<PiStoredCredentialMeta>,
  customProviders: ReadonlyArray<PiCustomProviderEntry>,
): ReadonlyArray<ProviderAuthMethod> {
  const credentialMap = new Map(
    storedCredentials.map((entry) => [entry.providerId, entry.type] as const),
  );
  const customProviderIds = new Set(customProviders.map((entry) => entry.providerId));
  const configuredMethods: Array<ProviderAuthMethod> = [];
  const otherCurated: Array<ProviderAuthMethod> = [];
  const coveredCredentials = new Set<string>();

  for (const custom of customProviders) {
    const hasAuth = custom.hasInlineApiKey || credentialMap.has(custom.providerId);
    coveredCredentials.add(custom.providerId);
    configuredMethods.push({
      id: `${PI_CUSTOM_ENDPOINT_PREFIX}${custom.providerId}`,
      name: `Custom: ${custom.name ?? custom.providerId}`,
      description: `${sanitizeDisplayEndpoint(custom.baseUrl)} (${custom.models.length} ${custom.models.length === 1 ? "model" : "models"}${hasAuth ? "" : ", missing key"})`,
      type: "credentials",
      canRemove: true,
    });
  }

  for (const entry of CURATED_AUTH_ENTRIES) {
    const credentialType = entry.providerId ? credentialMap.get(entry.providerId) : undefined;
    const matchesStored =
      entry.primaryForCredentialRemoval === true &&
      entry.providerId !== null &&
      !customProviderIds.has(entry.providerId) &&
      ((entry.kind === "oauth" && credentialType === "oauth") ||
        (entry.kind === "api_key" && credentialType === "api_key"));
    if (matchesStored && entry.providerId) {
      coveredCredentials.add(entry.providerId);
      configuredMethods.push({
        id: entry.id,
        name: entry.name,
        description: credentialType === "oauth" ? "Signed in (OAuth)" : "Configured (API key)",
        type: entry.type,
        canRemove: true,
      });
    } else {
      otherCurated.push({
        id: entry.id,
        name: entry.name,
        description:
          entry.id === PI_CUSTOM_ENDPOINT_METHOD_ID
            ? "Add or update an OpenAI-compatible endpoint in models.json"
            : null,
        type: entry.type,
      });
    }
  }

  for (const cred of storedCredentials) {
    if (coveredCredentials.has(cred.providerId) || customProviderIds.has(cred.providerId)) {
      continue;
    }
    configuredMethods.push({
      id: cred.type === "oauth" ? `oauth:${cred.providerId}` : `api-key:${cred.providerId}`,
      name: cred.type === "oauth" ? `${cred.providerId} (OAuth)` : `${cred.providerId} API key`,
      description: cred.type === "oauth" ? "Signed in (OAuth)" : "Configured (API key)",
      type: cred.type === "oauth" ? "agent" : "credentials",
      canRemove: true,
    });
  }

  const reservedTail = otherCurated.filter(
    (entry) => entry.id === PI_CUSTOM_ENDPOINT_METHOD_ID || entry.id === PI_OTHER_API_KEY_METHOD_ID,
  );
  const remainingCurated = otherCurated.filter(
    (entry) => entry.id !== PI_CUSTOM_ENDPOINT_METHOD_ID && entry.id !== PI_OTHER_API_KEY_METHOD_ID,
  );
  const totalCount = configuredMethods.length + remainingCurated.length + reservedTail.length;
  if (totalCount <= PI_MAX_AUTH_METHODS) {
    return [...configuredMethods, ...remainingCurated, ...reservedTail];
  }
  const maxConfigured = Math.max(0, PI_MAX_AUTH_METHODS - reservedTail.length);
  const keptConfigured = configuredMethods.slice(0, maxConfigured);
  const remainingSlots = Math.max(
    0,
    PI_MAX_AUTH_METHODS - keptConfigured.length - reservedTail.length,
  );
  return [...keptConfigured, ...remainingCurated.slice(0, remainingSlots), ...reservedTail];
}

export function unavailablePiSubProvider(
  name: string,
  unavailableKind: NonNullable<ServerProviderSubProvider["unavailableKind"]>,
): ServerProviderSubProvider {
  return {
    name,
    unavailableKind,
    unavailableReason:
      unavailableKind === "credentials_missing" ? "Credentials missing." : "No available models.",
  };
}

/** Keep discovery authoritative; file metadata may explain unavailable entries but must not
 * promote a configured model to an available one or infer a missing login. */
export function buildPiSubProviders(input: {
  readonly discovered: ReadonlyArray<ServerProviderSubProvider>;
  readonly storedCredentials: ReadonlyArray<PiStoredCredentialMeta>;
  readonly customProviders: ReadonlyArray<PiCustomProviderEntry>;
}): ReadonlyArray<ServerProviderSubProvider> | undefined {
  const subProviders = input.discovered.filter(
    (entry) => !entry.unavailableKind && !entry.unavailableReason,
  );
  const seen = new Set(subProviders.map((entry) => entry.name));
  const credentialSet = new Set(input.storedCredentials.map((entry) => entry.providerId));

  for (const custom of input.customProviders) {
    if (seen.has(custom.providerId)) continue;
    seen.add(custom.providerId);
    const hasAuth = custom.hasInlineApiKey || credentialSet.has(custom.providerId);
    subProviders.push(
      unavailablePiSubProvider(custom.providerId, hasAuth ? "no_models" : "credentials_missing"),
    );
  }

  for (const cred of input.storedCredentials) {
    if (seen.has(cred.providerId)) continue;
    seen.add(cred.providerId);
    subProviders.push(unavailablePiSubProvider(cred.providerId, "no_models"));
  }

  for (const entry of input.discovered) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);
    subProviders.push(entry);
  }

  return subProviders.length > 0 ? subProviders : undefined;
}
