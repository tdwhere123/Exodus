import type {
  ProviderAuthInteraction,
  ProviderAuthMethod,
  ProviderAuthState,
} from "@exodus/contracts/execution";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderSubProvider,
} from "@exodus/contracts/host";

import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { type ProviderMarkId, resolveProviderMarkId } from "~/ui/brand/ProviderMark";

export type ProviderConnectionStatus = "connected" | "needs_auth" | "error" | "disconnected";

export interface ProviderModelEntry {
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: string;
  readonly effortCount?: number;
  readonly supportsFastMode?: boolean;
  readonly badge?: "new";
  readonly visible?: boolean;
  readonly favorite?: boolean;
  readonly isCustom?: boolean;
}

export type UpstreamProviderTier = "primary" | "more" | "custom";
export type ProviderAuthMethodKind =
  | "oauth-browser"
  | "oauth-device"
  | "api-key"
  | "custom-endpoint";

export interface ProviderAuthMethodOption {
  readonly kind: ProviderAuthMethodKind;
  readonly methodId: string;
  readonly label?: string | undefined;
  readonly canRemove?: boolean | undefined;
  readonly configured?: boolean | undefined;
  readonly needsProviderIdInput?: boolean | undefined;
  readonly oauthHostHint?: string | undefined;
  readonly keyPlaceholder?: string | undefined;
}

export interface CustomEndpointPreset {
  readonly id: "ollama" | "lmstudio" | "vllm" | "siliconflow" | "custom";
  readonly label: string;
  readonly markId?: ProviderMarkId | undefined;
  readonly providerId: string;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly modelName: string;
  readonly contextWindow: string;
  readonly maxTokens: string;
  readonly reasoning: boolean;
}

/* oxlint-disable exodus/no-untranslated-copy -- canonical endpoint vendor preset labels; "custom" is localized via <T> at render */
export const CUSTOM_ENDPOINT_PRESETS: ReadonlyArray<CustomEndpointPreset> = [
  {
    id: "ollama",
    label: "Ollama",
    markId: "ollama",
    providerId: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    modelId: "qwen2.5-coder:14b",
    modelName: "Qwen2.5 Coder 14B",
    contextWindow: "32768",
    maxTokens: "8192",
    reasoning: false,
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    markId: "lmstudio",
    providerId: "lm-studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    modelId: "deepseek-r1-distill-qwen-14b",
    modelName: "DeepSeek R1 Distill Qwen 14B",
    contextWindow: "32768",
    maxTokens: "8192",
    reasoning: true,
  },
  {
    id: "vllm",
    label: "vLLM",
    markId: "vllm",
    providerId: "vllm",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "Qwen/Qwen2.5-Coder-32B-Instruct",
    modelName: "Qwen2.5 Coder 32B",
    contextWindow: "65536",
    maxTokens: "8192",
    reasoning: false,
  },
  {
    id: "siliconflow",
    label: "SiliconFlow",
    markId: "siliconflow",
    providerId: "siliconflow",
    baseUrl: "https://api.siliconflow.cn/v1",
    modelId: "deepseek-ai/DeepSeek-V3",
    modelName: "DeepSeek V3",
    contextWindow: "64000",
    maxTokens: "8192",
    reasoning: false,
  },
  {
    id: "custom",
    label: "Custom",
    providerId: "",
    baseUrl: "https://api.example.com/v1",
    modelId: "",
    modelName: "",
    contextWindow: "128000",
    maxTokens: "16384",
    reasoning: false,
  },
];
/* oxlint-enable exodus/no-untranslated-copy */

export interface CustomEndpointFormDraft {
  readonly presetId: CustomEndpointPreset["id"];
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly modelName: string;
  readonly contextWindow: string;
  readonly maxTokens: string;
  readonly reasoning: boolean;
  readonly supportsImages?: boolean | undefined;
}

export function createInitialCustomEndpointDraft(
  existingProviderId?: string | null,
): CustomEndpointFormDraft {
  const existing = existingProviderId?.trim() ?? "";
  const preset = existing
    ? (CUSTOM_ENDPOINT_PRESETS.find((item) => item.providerId === existing) ??
      CUSTOM_ENDPOINT_PRESETS[CUSTOM_ENDPOINT_PRESETS.length - 1]!)
    : CUSTOM_ENDPOINT_PRESETS[0]!;
  return {
    presetId: preset.id,
    providerId: existing || preset.providerId,
    baseUrl: preset.baseUrl,
    apiKey: "",
    modelId: preset.modelId,
    modelName: preset.modelName,
    contextWindow: preset.contextWindow,
    maxTokens: preset.maxTokens,
    reasoning: preset.reasoning,
  };
}

/** Builds the exact BE-07 `parseCustomEndpointCredentials` payload for `provider.auth.respond`. */
export function buildCustomEndpointCredentialsValues(
  draft: CustomEndpointFormDraft,
  existingProviderId?: string | null,
): Record<string, string> {
  const values: Record<string, string> = {};
  if (!(existingProviderId?.trim() ?? "")) values.providerId = draft.providerId.trim();
  values.baseUrl = draft.baseUrl.trim();
  values.modelId = draft.modelId.trim();
  const apiKey = draft.apiKey.trim();
  if (apiKey) values.apiKey = apiKey;
  const modelName = draft.modelName.trim();
  if (modelName) values.modelName = modelName;
  const contextWindow = draft.contextWindow.trim();
  if (contextWindow) values.contextWindow = contextWindow;
  const maxTokens = draft.maxTokens.trim();
  if (maxTokens) values.maxTokens = maxTokens;
  values.reasoning = draft.reasoning ? "true" : "false";
  if (draft.supportsImages !== undefined) values.supportsImages = String(draft.supportsImages);
  return values;
}

/** Builds the exact BE-07 `parseApiKeyCredentials` payload for `provider.auth.respond`. */
export function buildApiKeyCredentialsValues(
  apiKey: string,
  providerId?: string,
): Record<string, string> {
  const values: Record<string, string> = { apiKey: apiKey.trim() };
  const trimmedProviderId = providerId?.trim() ?? "";
  if (trimmedProviderId) values.providerId = trimmedProviderId;
  return values;
}

export interface UpstreamProviderAuthItem {
  readonly id: string;
  readonly name: string;
  readonly markId: ProviderMarkId;
  readonly tier: UpstreamProviderTier;
  readonly status: ProviderConnectionStatus;
  readonly connected: boolean;
  readonly modelCount: number;
  readonly models: ReadonlyArray<ProviderModelEntry>;
  readonly authKindLabel?: string | undefined;
  readonly accountLabel?: string | undefined;
  readonly unavailableReason?: string | undefined;
  readonly methods: ReadonlyArray<ProviderAuthMethodOption>;
  readonly removableMethodIds: ReadonlyArray<string>;
  readonly customProviderId?: string | undefined;
}

export interface ProviderAuthActiveFlow {
  readonly providerId: string | null;
  readonly methodId: string | null;
  readonly phase: ProviderAuthState["phase"];
  readonly flowId: string | null;
  readonly authorizationUrl: string | null;
  readonly expiresAt: string | null;
  readonly message: string | null;
  readonly interaction: ProviderAuthInteraction | null;
}

export interface ProviderAuthActionResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

export interface ProviderAuthActions {
  readonly busy?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly catalogUnavailable?: boolean | undefined;
  readonly activeFlow?: ProviderAuthActiveFlow | null | undefined;
  readonly onStartOAuth: (providerId: string, methodId: string) => void | Promise<void>;
  readonly onCompleteOAuthCallback: (
    providerId: string,
    flowId: string,
    callbackUrl: string,
  ) => void | Promise<void>;
  readonly onRespondPrompt?:
    | ((
        providerId: string,
        flowId: string,
        interactionId: string,
        value: string,
      ) => void | Promise<void>)
    | undefined;
  readonly onCancelFlow: (providerId: string, flowId: string) => void | Promise<void>;
  readonly onSaveApiKey: (
    providerId: string,
    methodId: string,
    values: Record<string, string>,
  ) => Promise<ProviderAuthActionResult> | void;
  readonly onSaveCustomEndpoint: (
    providerId: string,
    methodId: string,
    values: Record<string, string>,
  ) => Promise<ProviderAuthActionResult> | void;
  readonly onRemoveAuth: (
    providerId: string,
    methodIds: ReadonlyArray<string>,
  ) => Promise<ProviderAuthActionResult> | void;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
}

export interface BuildUpstreamProviderAuthItemsInput {
  readonly serverProvider?:
    | Pick<ServerProvider, "instanceId" | "models" | "subProviders" | "status" | "auth">
    | null
    | undefined;
  readonly authState?:
    | Pick<ProviderAuthState, "methods" | "phase" | "catalogStatus">
    | null
    | undefined;
  readonly hiddenModelSlugs?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  readonly favoriteModelSlugs?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  readonly customModelsByProvider?:
    | Readonly<Record<string, ReadonlyArray<ProviderModelEntry>>>
    | undefined;
  readonly translate?: MessageResolver | undefined;
}

interface CuratedProviderSpec {
  readonly id: string;
  readonly name: string;
  readonly markId: ProviderMarkId;
  readonly tier: "primary" | "more";
  readonly aliases: ReadonlyArray<string>;
  readonly methods: ReadonlyArray<ProviderAuthMethodOption>;
}

const CUSTOM_ENDPOINT_METHOD_ID = "custom-endpoint";
const CUSTOM_ENDPOINT_PREFIX = "custom-endpoint:";
const OTHER_API_KEY_METHOD_ID = "api-key:other";
const GENERIC_AUTH_DESCRIPTIONS = new Set([
  "signed in (oauth)",
  "configured (api key)",
  "add or update an openai-compatible endpoint in models.json",
]);

function apiKeySpec(
  id: string,
  name: string,
  tier: "primary" | "more",
  keyPlaceholder: string,
  markId: ProviderMarkId = "custom",
  aliases: ReadonlyArray<string> = [id],
): CuratedProviderSpec {
  return {
    id,
    name,
    markId,
    tier,
    aliases,
    methods: [{ kind: "api-key", methodId: `api-key:${id}`, keyPlaceholder }],
  };
}

const CURATED_PROVIDERS: ReadonlyArray<CuratedProviderSpec> = [
  {
    id: "anthropic",
    name: "Anthropic",
    markId: "anthropic",
    tier: "primary",
    aliases: ["anthropic"],
    methods: [
      { kind: "oauth-browser", methodId: "oauth:anthropic", oauthHostHint: "claude.ai" },
      { kind: "api-key", methodId: "api-key:anthropic", keyPlaceholder: "sk-ant-api03-..." },
    ],
  },
  {
    id: "openai",
    name: "OpenAI / Codex",
    markId: "openai",
    tier: "primary",
    aliases: ["openai", "openai-codex"],
    methods: [
      { kind: "oauth-browser", methodId: "oauth:openai-codex", oauthHostHint: "chatgpt.com" },
      {
        kind: "oauth-device",
        methodId: "oauth:openai-codex:device",
        oauthHostHint: "auth.openai.com/codex/device",
      },
      { kind: "api-key", methodId: "api-key:openai", keyPlaceholder: "sk-proj-..." },
    ],
  },
  apiKeySpec("google", "Google Gemini", "primary", "AIzaSy...", "google", [
    "google",
    "google-gemini-cli",
  ]),
  apiKeySpec("deepseek", "DeepSeek", "primary", "sk-...", "deepseek"),
  {
    id: "xai",
    name: "xAI",
    markId: "xai",
    tier: "primary",
    aliases: ["xai"],
    methods: [
      { kind: "api-key", methodId: "api-key:xai", keyPlaceholder: "xai-..." },
      { kind: "oauth-device", methodId: "oauth:xai", oauthHostHint: "accounts.x.ai" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    markId: "openrouter",
    tier: "primary",
    aliases: ["openrouter"],
    methods: [
      { kind: "oauth-browser", methodId: "oauth:openrouter", oauthHostHint: "openrouter.ai" },
      { kind: "api-key", methodId: "api-key:openrouter", keyPlaceholder: "sk-or-v1-..." },
    ],
  },
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    markId: "github",
    tier: "primary",
    aliases: ["github-copilot"],
    methods: [
      { kind: "oauth-browser", methodId: "oauth:github-copilot", oauthHostHint: "github.com" },
    ],
  },
  {
    id: "custom-endpoint",
    name: "Custom OpenAI-compatible endpoint",
    markId: "custom",
    tier: "primary",
    aliases: [],
    methods: [
      {
        kind: "custom-endpoint",
        methodId: CUSTOM_ENDPOINT_METHOD_ID,
        needsProviderIdInput: true,
        keyPlaceholder: "sk-...",
      },
    ],
  },
  apiKeySpec("groq", "Groq", "more", "gsk_...", "groq"),
  apiKeySpec("mistral", "Mistral", "more", "sk-...", "mistral"),
  apiKeySpec("cerebras", "Cerebras", "more", "csk-...", "cerebras"),
  apiKeySpec("kimi-coding", "Kimi For Coding", "more", "sk-...", "kimi"),
  apiKeySpec("zai", "Z.AI", "more", "sk-...", "zai"),
  apiKeySpec("together", "Together", "more", "sk-...", "together"),
  apiKeySpec("fireworks", "Fireworks", "more", "fw_...", "fireworks"),
  apiKeySpec("minimax", "MiniMax", "more", "sk-...", "minimax"),
  {
    id: "other",
    name: "Other Pi provider",
    markId: "pi",
    tier: "more",
    aliases: [],
    methods: [
      {
        kind: "api-key",
        methodId: OTHER_API_KEY_METHOD_ID,
        needsProviderIdInput: true,
        keyPlaceholder: "sk-...",
      },
    ],
  },
];

const ALIAS_TO_CANONICAL_ID = new Map<string, string>();
for (const spec of CURATED_PROVIDERS) {
  for (const alias of spec.aliases) ALIAS_TO_CANONICAL_ID.set(alias.toLowerCase(), spec.id);
}

function resolveMarkForCustomProvider(providerId: string): ProviderMarkId {
  return resolveProviderMarkId(providerId, "custom");
}

function toStringSet(
  input: ReadonlySet<string> | ReadonlyArray<string> | undefined,
): ReadonlySet<string> {
  return !input ? new Set() : input instanceof Set ? input : new Set(input);
}

export function formatContextWindowLabel(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return trimmed;
    return formatContextWindowLabel(numeric);
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : Number(millions.toFixed(1))}M`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)}K`;
  }
  return String(Math.round(value));
}

export function extractModelContextWindow(model: ServerProviderModel): string | undefined {
  const modelRecord = model as unknown as Record<string, unknown>;
  const capRecord =
    model.capabilities && typeof model.capabilities === "object"
      ? (model.capabilities as unknown as Record<string, unknown>)
      : null;
  const raw =
    modelRecord.contextWindow ??
    modelRecord.maxContextTokens ??
    capRecord?.contextWindow ??
    capRecord?.maxContextTokens;
  return formatContextWindowLabel(raw);
}

function mapServerModelToEntry(
  model: ServerProviderModel,
  hiddenSet: ReadonlySet<string>,
  favoriteSet: ReadonlySet<string>,
  instanceId?: string,
): ProviderModelEntry {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const reasoning = descriptors.find(
    (d) =>
      d.type === "select" &&
      (d.role === "reasoning" || d.id === "reasoningEffort" || d.id === "thinkingLevel"),
  );
  const effortCount = reasoning?.type === "select" ? reasoning.options.length : 0;
  const supportsFastMode = descriptors.some(
    (d) =>
      d.id === "fastMode" ||
      (d.id === "serviceTier" &&
        d.type === "select" &&
        d.options.some((o) => o.id === "fast" || o.label === "Fast")),
  );
  const favorite =
    favoriteSet.has(model.slug) ||
    (instanceId !== undefined && favoriteSet.has(`${instanceId}:${model.slug}`));
  const contextWindow = extractModelContextWindow(model);

  return {
    id: model.slug,
    name: model.name,
    visible: !hiddenSet.has(model.slug),
    favorite,
    isCustom: model.isCustom === true,
    ...(contextWindow ? { contextWindow } : {}),
    ...(model.badge ? { badge: model.badge } : {}),
    ...(effortCount > 0 ? { effortCount } : {}),
    ...(supportsFastMode ? { supportsFastMode: true } : {}),
  };
}

function parseRawProviderFromMethodId(methodId: string): {
  readonly kind: ProviderAuthMethodKind;
  readonly rawProviderId: string | null;
} | null {
  const trimmed = methodId.trim();
  if (trimmed === CUSTOM_ENDPOINT_METHOD_ID)
    return { kind: "custom-endpoint", rawProviderId: null };
  if (trimmed.startsWith(CUSTOM_ENDPOINT_PREFIX)) {
    const raw = trimmed.slice(CUSTOM_ENDPOINT_PREFIX.length).trim();
    return raw ? { kind: "custom-endpoint", rawProviderId: raw } : null;
  }
  if (trimmed === OTHER_API_KEY_METHOD_ID) return { kind: "api-key", rawProviderId: null };
  if (trimmed.startsWith("api-key:")) {
    const raw = trimmed.slice("api-key:".length).trim();
    return raw ? { kind: "api-key", rawProviderId: raw } : null;
  }
  if (trimmed.startsWith("oauth:")) {
    const [raw = "", rawVariant = ""] = trimmed.slice("oauth:".length).split(":");
    const rawProviderId = raw.trim();
    const variant = rawVariant.trim().toLowerCase();
    if (!rawProviderId) return null;
    return {
      kind: variant === "device" || variant === "device_code" ? "oauth-device" : "oauth-browser",
      rawProviderId,
    };
  }
  return null;
}

/** Resolves the canonical `UpstreamProviderAuthItem.id` owning a BE-07 `methodId`. */
export function resolveProviderIdForMethod(methodId: string): string | null {
  const parsed = parseRawProviderFromMethodId(methodId);
  if (!parsed) return null;
  if (parsed.kind === "custom-endpoint") {
    return parsed.rawProviderId ? `custom:${parsed.rawProviderId}` : CUSTOM_ENDPOINT_METHOD_ID;
  }
  if (parsed.rawProviderId === null) return "other";
  return ALIAS_TO_CANONICAL_ID.get(parsed.rawProviderId.toLowerCase()) ?? parsed.rawProviderId;
}

function extractAccountLabel(methods: ReadonlyArray<ProviderAuthMethod>): string | undefined {
  for (const method of methods) {
    if (method.accountEmail?.trim()) return method.accountEmail.trim();
  }
  for (const method of methods) {
    const desc = method.description?.trim() ?? "";
    if (desc && !GENERIC_AUTH_DESCRIPTIONS.has(desc.toLowerCase())) return desc;
  }
  return undefined;
}

function extractCustomEndpointHostLabel(description: string | null): string | undefined {
  const trimmed = description?.trim() ?? "";
  if (!trimmed) return undefined;
  const parenIndex = trimmed.indexOf(" (");
  return parenIndex > 0 ? trimmed.slice(0, parenIndex).trim() : trimmed;
}

function resolveAuthKindLabel(
  methods: ReadonlyArray<ProviderAuthMethod>,
  translate: MessageResolver,
): string | undefined {
  if (methods.some((item) => item.id.startsWith(CUSTOM_ENDPOINT_PREFIX))) {
    return translate(msg("Custom"));
  }
  if (methods.some((item) => item.id.startsWith("oauth:"))) return "OAuth";
  if (methods.some((item) => item.id.startsWith("api-key:"))) return translate(msg("API Key"));
  return undefined;
}

function dedupeModels(
  entries: ReadonlyArray<ProviderModelEntry>,
): ReadonlyArray<ProviderModelEntry> {
  const seen = new Set<string>();
  const out: Array<ProviderModelEntry> = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

export function buildUpstreamProviderAuthItems(
  input: BuildUpstreamProviderAuthItemsInput = {},
): ReadonlyArray<UpstreamProviderAuthItem> {
  const translate = input.translate ?? m;
  const serverModels = input.serverProvider?.models ?? [];
  const serverSubProviders = input.serverProvider?.subProviders ?? [];
  const catalogUnavailable = input.authState?.catalogStatus === "unavailable";
  const serverMethods = catalogUnavailable ? [] : (input.authState?.methods ?? []);
  const instanceId = input.serverProvider?.instanceId;
  const hiddenSet = toStringSet(input.hiddenModelSlugs);
  const favoriteSet = toStringSet(input.favoriteModelSlugs);

  const methodById = new Map(serverMethods.map((m) => [m.id, m] as const));
  const modelsBySubProvider = new Map<string, Array<ProviderModelEntry>>();
  for (const model of serverModels) {
    const sub = model.subProvider?.trim().toLowerCase();
    if (!sub) continue;
    const entry = mapServerModelToEntry(model, hiddenSet, favoriteSet, instanceId);
    const bucket = modelsBySubProvider.get(sub);
    if (bucket) bucket.push(entry);
    else modelsBySubProvider.set(sub, [entry]);
  }
  const subProviderByName = new Map<string, ServerProviderSubProvider>(
    serverSubProviders.map((sp) => [sp.name.trim().toLowerCase(), sp] as const),
  );

  const customEndpointMethods = serverMethods.filter((m) =>
    m.id.startsWith(CUSTOM_ENDPOINT_PREFIX),
  );
  const customProviderIdSet = new Set<string>();
  const customItems: Array<UpstreamProviderAuthItem> = [];
  for (const method of customEndpointMethods) {
    const customProviderId = method.id.slice(CUSTOM_ENDPOINT_PREFIX.length).trim();
    if (!customProviderId) continue;
    const lowerId = customProviderId.toLowerCase();
    customProviderIdSet.add(lowerId);
    const models = dedupeModels([
      ...(modelsBySubProvider.get(lowerId) ?? []),
      ...(input.customModelsByProvider?.[`custom:${customProviderId}`] ?? []),
    ]);
    const subProvider = subProviderByName.get(lowerId);
    const missingKey =
      (method.description?.toLowerCase().includes("missing key") ?? false) ||
      (subProvider?.unavailableReason?.toLowerCase().includes("missing") ?? false);
    const connected = models.length > 0 || !missingKey;
    const name = method.name.startsWith("Custom: ")
      ? method.name.slice("Custom: ".length).trim() || customProviderId
      : method.name;
    customItems.push({
      id: `custom:${customProviderId}`,
      name,
      markId: resolveMarkForCustomProvider(customProviderId),
      tier: "custom",
      status: connected ? "connected" : "needs_auth",
      connected,
      modelCount: models.length,
      models,
      authKindLabel: translate(msg("Custom")),
      accountLabel: extractCustomEndpointHostLabel(method.description),
      unavailableReason: models.length === 0 ? subProvider?.unavailableReason : undefined,
      methods: [
        {
          kind: "custom-endpoint",
          methodId: method.id,
          canRemove: method.canRemove ?? true,
          configured: true,
          needsProviderIdInput: false,
          keyPlaceholder: "sk-...",
        },
      ],
      removableMethodIds: method.canRemove === false ? [] : [method.id],
      customProviderId,
    });
  }

  const methodsByCanonicalId = new Map<string, Array<ProviderAuthMethod>>();
  const coveredMethodIds = new Set(customEndpointMethods.map((m) => m.id));
  for (const method of serverMethods) {
    if (coveredMethodIds.has(method.id)) continue;
    const canonicalId = resolveProviderIdForMethod(method.id);
    if (!canonicalId) continue;
    const bucket = methodsByCanonicalId.get(canonicalId);
    if (bucket) bucket.push(method);
    else methodsByCanonicalId.set(canonicalId, [method]);
  }

  const primaryItems: Array<UpstreamProviderAuthItem> = [];
  const moreItems: Array<UpstreamProviderAuthItem> = [];
  const curatedIdSet = new Set(CURATED_PROVIDERS.map((s) => s.id));

  for (const spec of CURATED_PROVIDERS) {
    const matched = methodsByCanonicalId.get(spec.id) ?? [];
    for (const m of matched) coveredMethodIds.add(m.id);
    const configured = matched.filter((m) => m.canRemove === true);
    const removableMethodIds = configured.map((m) => m.id);
    const models = dedupeModels([
      ...spec.aliases.flatMap((alias) => {
        const lower = alias.toLowerCase();
        return customProviderIdSet.has(lower) ? [] : (modelsBySubProvider.get(lower) ?? []);
      }),
      ...(input.customModelsByProvider?.[spec.id] ?? []),
    ]);
    const unavailableReason =
      models.length === 0
        ? spec.aliases
            .map((a) => subProviderByName.get(a.toLowerCase())?.unavailableReason)
            .find(Boolean)
        : undefined;
    const connected = !catalogUnavailable && (removableMethodIds.length > 0 || models.length > 0);
    const authKindLabel = resolveAuthKindLabel(configured, translate);
    const accountLabel = extractAccountLabel(configured);
    const item: UpstreamProviderAuthItem = {
      id: spec.id,
      name: spec.name,
      markId: spec.markId,
      tier: spec.tier,
      status: catalogUnavailable
        ? "error"
        : connected
          ? "connected"
          : unavailableReason
            ? "needs_auth"
            : "disconnected",
      connected,
      modelCount: models.length,
      models,
      ...(authKindLabel ? { authKindLabel } : {}),
      ...(accountLabel ? { accountLabel } : {}),
      ...(!catalogUnavailable && unavailableReason ? { unavailableReason } : {}),
      methods: spec.methods.map((option) => {
        const serverMethod = methodById.get(option.methodId);
        return serverMethod
          ? {
              ...option,
              canRemove: serverMethod.canRemove,
              configured: serverMethod.canRemove === true,
            }
          : option;
      }),
      removableMethodIds,
    };
    if (spec.tier === "primary") primaryItems.push(item);
    else moreItems.push(item);
  }

  const dynamicGroups = new Map<string, Array<ProviderAuthMethod>>();
  for (const method of serverMethods) {
    if (coveredMethodIds.has(method.id) || method.canRemove !== true) continue;
    const parsed = parseRawProviderFromMethodId(method.id);
    if (!parsed?.rawProviderId) continue;
    const canonicalId = resolveProviderIdForMethod(method.id) ?? parsed.rawProviderId;
    if (curatedIdSet.has(canonicalId) || customProviderIdSet.has(canonicalId.toLowerCase()))
      continue;
    const bucket = dynamicGroups.get(canonicalId);
    if (bucket) bucket.push(method);
    else dynamicGroups.set(canonicalId, [method]);
  }
  for (const [providerId, methods] of dynamicGroups) {
    const models = modelsBySubProvider.get(providerId.toLowerCase()) ?? [];
    const subProvider = subProviderByName.get(providerId.toLowerCase());
    const authKindLabel = resolveAuthKindLabel(methods, translate);
    const accountLabel = extractAccountLabel(methods);
    moreItems.unshift({
      id: providerId,
      name: providerId,
      markId: resolveMarkForCustomProvider(providerId),
      tier: "more",
      status: "connected",
      connected: true,
      modelCount: models.length,
      models,
      ...(authKindLabel ? { authKindLabel } : {}),
      ...(accountLabel ? { accountLabel } : {}),
      ...(models.length === 0 && subProvider?.unavailableReason
        ? { unavailableReason: subProvider.unavailableReason }
        : {}),
      methods: methods.map((m) => ({
        kind: m.id.startsWith("oauth:") ? "oauth-browser" : "api-key",
        methodId: m.id,
        canRemove: true,
        configured: true,
        keyPlaceholder: "sk-...",
      })),
      removableMethodIds: methods.map((m) => m.id),
    });
  }

  const customAddIndex = primaryItems.findIndex((item) => item.id === CUSTOM_ENDPOINT_METHOD_ID);
  if (customAddIndex >= 0 && customItems.length > 0)
    primaryItems.splice(customAddIndex, 0, ...customItems);
  else primaryItems.push(...customItems);
  return [...primaryItems, ...moreItems];
}
