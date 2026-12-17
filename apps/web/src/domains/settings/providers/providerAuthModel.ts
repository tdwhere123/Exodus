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
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { modelThinkingChoices } from "@exodus/shared/model";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { type ProviderMarkId, resolveProviderMarkId } from "~/ui/brand/ProviderMark";

export type ProviderConnectionStatus =
  | "connected"
  | "needs_auth"
  | "no_models"
  | "error"
  | "disconnected";
export type ProviderAuthMethodKind =
  | "oauth-browser"
  | "oauth-device"
  | "api-key"
  | "custom-endpoint";

export interface ProviderModelTarget {
  readonly id: string;
  /** Upstream directory names are not the owning runtime instance. */
  readonly instanceId?: ProviderInstanceId | undefined;
}

export function providerSearch(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/u);
  return (...fields: (string | null | undefined)[]) => {
    if (!terms[0]) return true;
    const text = fields.join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  };
}

export const providerModelKey = ({ id, instanceId }: ProviderModelTarget) =>
  instanceId ? JSON.stringify([instanceId, id]) : id;

export interface ProviderModelEntry extends ProviderModelTarget {
  readonly name: string;
  readonly contextWindow?: string;
  readonly effortCount?: number;
  readonly supportsFastMode?: boolean;
  readonly badge?: "new";
  readonly visible?: boolean;
  readonly favorite?: boolean;
  readonly isCustom?: boolean;
}

interface ProviderAuthMethodOption {
  readonly kind: ProviderAuthMethodKind;
  readonly methodId: string;
  readonly label?: string | undefined;
  readonly canRemove?: boolean | undefined;
  readonly configured?: boolean | undefined;
  readonly needsProviderIdInput?: boolean | undefined;
  readonly oauthHostHint?: string | undefined;
  readonly keyPlaceholder?: string | undefined;
}

/* oxlint-disable exodus/no-untranslated-copy -- canonical endpoint vendor preset labels; "custom" is localized via <T> at render */
export const CUSTOM_ENDPOINT_PRESETS = [
  {
    id: "ollama",
    label: "Ollama",
    markId: "ollama" as ProviderMarkId | undefined,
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
    markId: undefined,
    providerId: "",
    baseUrl: "https://api.example.com/v1",
    modelId: "",
    modelName: "",
    contextWindow: "128000",
    maxTokens: "16384",
    reasoning: false,
  },
] as const;
/* oxlint-enable exodus/no-untranslated-copy */

export interface CustomEndpointFormDraft {
  readonly presetId: (typeof CUSTOM_ENDPOINT_PRESETS)[number]["id"];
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

export function presetToEndpointDraft(
  p: (typeof CUSTOM_ENDPOINT_PRESETS)[number],
  providerId: string = p.providerId,
): CustomEndpointFormDraft {
  return {
    presetId: p.id,
    providerId,
    baseUrl: p.baseUrl,
    apiKey: "",
    modelId: p.modelId,
    modelName: p.modelName,
    contextWindow: p.contextWindow,
    maxTokens: p.maxTokens,
    reasoning: p.reasoning,
  };
}

export function createInitialCustomEndpointDraft(
  existingProviderId?: string | null,
): CustomEndpointFormDraft {
  const existing = existingProviderId?.trim() ?? "";
  const p = existing
    ? (CUSTOM_ENDPOINT_PRESETS.find((x) => x.providerId === existing) ??
      CUSTOM_ENDPOINT_PRESETS.at(-1)!)
    : CUSTOM_ENDPOINT_PRESETS[0]!;
  return presetToEndpointDraft(p, existing || p.providerId);
}

/** Builds the exact BE-07 `parseCustomEndpointCredentials` payload for `provider.auth.respond`. */
export function buildCustomEndpointCredentialsValues(
  draft: CustomEndpointFormDraft,
  existingId?: string | null,
): Record<string, string> {
  const vals: Record<string, string> = {
    baseUrl: draft.baseUrl.trim(),
    modelId: draft.modelId.trim(),
    reasoning: draft.reasoning ? "true" : "false",
  };
  if (!(existingId?.trim() ?? "")) vals.providerId = draft.providerId.trim();
  for (const k of ["apiKey", "modelName", "contextWindow", "maxTokens"] as const)
    if (draft[k].trim()) vals[k] = draft[k].trim();
  if (draft.supportsImages !== undefined) vals.supportsImages = String(draft.supportsImages);
  return vals;
}

/** Builds the exact BE-07 `parseApiKeyCredentials` payload for `provider.auth.respond`. */
export function buildApiKeyCredentialsValues(
  apiKey: string,
  providerId?: string,
): Record<string, string> {
  const pid = providerId?.trim() ?? "";
  return pid ? { apiKey: apiKey.trim(), providerId: pid } : { apiKey: apiKey.trim() };
}

export interface UpstreamProviderAuthItem {
  readonly id: string;
  readonly name: string;
  readonly markId: ProviderMarkId;
  readonly tier: "primary" | "more" | "custom";
  readonly status: ProviderConnectionStatus;
  /** A configured connection can still need a model before the user can start a turn. */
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

type SaveCredFn = (
  providerId: string,
  methodId: string,
  values: Record<string, string>,
) => Promise<ProviderAuthActionResult> | void;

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
  readonly onSaveApiKey: SaveCredFn;
  readonly onSaveCustomEndpoint: SaveCredFn;
  readonly onRemoveAuth: (
    providerId: string,
    methodIds: ReadonlyArray<string>,
  ) => Promise<ProviderAuthActionResult> | void;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
}

const CUSTOM_METHOD_ID = "custom-endpoint";
const CUSTOM_PREFIX = "custom-endpoint:";
const OTHER_KEY_ID = "api-key:other";
const GENERIC_AUTH = new Set([
  "signed in (oauth)",
  "configured (api key)",
  "add or update an openai-compatible endpoint in models.json",
]);

const authOpt = (
  kind: ProviderAuthMethodKind,
  methodId: string,
  extra?: Partial<ProviderAuthMethodOption>,
): ProviderAuthMethodOption => ({ kind, methodId, ...extra });
const oauth = (id: string, oauthHostHint: string) =>
  authOpt("oauth-browser", id, { oauthHostHint });
const device = (id: string, oauthHostHint: string) =>
  authOpt("oauth-device", id, { oauthHostHint });
const apiKey = (id: string, keyPlaceholder?: string, needsProviderIdInput?: boolean) =>
  authOpt("api-key", id, {
    keyPlaceholder,
    ...(needsProviderIdInput ? { needsProviderIdInput: true } : {}),
  });
const spec = (
  id: string,
  name: string,
  markId: ProviderMarkId,
  aliases: ReadonlyArray<string>,
  methods: ReadonlyArray<ProviderAuthMethodOption>,
  tier: "primary" | "more" = "primary",
) => ({ id, name, markId, tier, aliases, methods });

const keyProvider = (
  id: string,
  name: string,
  mark: ProviderMarkId,
  tier: "primary" | "more" = "primary",
) => spec(id, name, mark, [id], [apiKey(`api-key:${id}`)], tier);

export function quotaProviderName(providerId: string) {
  if (providerId === "openai-codex") return "Codex";
  if (providerId === "openai") return "OpenAI";
  return CURATED.find((provider) => provider.id === providerId)?.name ?? providerId;
}

const CURATED = [
  spec(
    "anthropic",
    "Anthropic",
    "anthropic",
    ["anthropic"],
    [oauth("oauth:anthropic", "claude.ai"), apiKey("api-key:anthropic", "sk-ant-api03-...")],
  ),
  spec(
    "openai",
    "OpenAI / Codex",
    "openai",
    ["openai", "openai-codex"],
    [
      oauth("oauth:openai-codex", "chatgpt.com"),
      device("oauth:openai-codex:device", "auth.openai.com/codex/device"),
      apiKey("api-key:openai", "sk-proj-..."),
    ],
  ),
  spec(
    "google",
    "Google Gemini",
    "google",
    ["google", "google-gemini-cli"],
    [apiKey("api-key:google", "AIzaSy...")],
  ),
  spec("deepseek", "DeepSeek", "deepseek", ["deepseek"], [apiKey("api-key:deepseek", "sk-...")]),
  keyProvider("kimi-coding", "Kimi For Coding", "kimi"),
  keyProvider("moonshotai", "Moonshot AI (Kimi Global)", "kimi"),
  keyProvider("moonshotai-cn", "Moonshot AI (Kimi CN)", "kimi"),
  keyProvider("zai", "Z.AI GLM Coding (Global)", "zai"),
  keyProvider("zai-coding-cn", "Zhipu GLM Coding (CN)", "zhipu"),
  keyProvider("opencode", "OpenCode Zen", "opencode"),
  keyProvider("opencode-go", "OpenCode Go", "opencode"),
  keyProvider("minimax", "MiniMax (Global)", "minimax"),
  keyProvider("minimax-cn", "MiniMax (CN)", "minimax"),
  spec(
    "xai",
    "xAI",
    "xai",
    ["xai"],
    [apiKey("api-key:xai", "xai-..."), device("oauth:xai", "accounts.x.ai")],
  ),
  spec(
    "openrouter",
    "OpenRouter",
    "openrouter",
    ["openrouter"],
    [oauth("oauth:openrouter", "openrouter.ai"), apiKey("api-key:openrouter", "sk-or-v1-...")],
  ),
  spec(
    "github-copilot",
    "GitHub Copilot",
    "github",
    ["github-copilot"],
    [oauth("oauth:github-copilot", "github.com")],
  ),
  spec(
    "custom-endpoint",
    "Custom OpenAI-compatible endpoint",
    "custom",
    [],
    [
      authOpt("custom-endpoint", CUSTOM_METHOD_ID, {
        needsProviderIdInput: true,
        keyPlaceholder: "sk-...",
      }),
    ],
  ),
  ...(
    [
      ["groq", "Groq", "gsk_..."],
      ["mistral", "Mistral", "sk-..."],
      ["cerebras", "Cerebras", "csk-..."],
      ["together", "Together", "sk-..."],
      ["fireworks", "Fireworks", "fw_..."],
    ] as const
  ).map(([id, name, ph]) => spec(id, name, id, [id], [apiKey(`api-key:${id}`, ph)], "more")),
  keyProvider("nvidia", "NVIDIA", "nvidia", "more"),
  keyProvider("huggingface", "Hugging Face", "huggingface", "more"),
  spec("other", "Other Pi provider", "pi", [], [apiKey(OTHER_KEY_ID, "sk-...", true)], "more"),
];

const ALIAS_MAP = new Map(
  CURATED.flatMap((s) => s.aliases.map((a) => [a.toLowerCase(), s.id] as const)),
);
const strSet = (v: ReadonlySet<string> | ReadonlyArray<string> | undefined): ReadonlySet<string> =>
  !v ? new Set() : v instanceof Set ? v : new Set(v);

export function formatContextWindowLabel(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    if (!t) return undefined;
    const n = Number(t);
    return !Number.isFinite(n) || n <= 0 ? t : formatContextWindowLabel(n);
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  if (value >= 1_000_000) {
    const mv = value / 1_000_000;
    return `${Number.isInteger(mv) ? mv : Number(mv.toFixed(1))}M`;
  }
  return value >= 1_000 ? `${Math.round(value / 1_000)}K` : String(Math.round(value));
}

export function mapServerModelToEntry(
  model: ServerProviderModel,
  hidden: ReadonlySet<string>,
  favs: ReadonlySet<string>,
  instanceId: ProviderInstanceId | undefined,
): ProviderModelEntry {
  const opts = model.capabilities?.optionDescriptors ?? [];
  const effortCount = modelThinkingChoices(model.capabilities).length;
  const fast = opts.some(
    (d) =>
      d.id === "fastMode" ||
      (d.id === "serviceTier" &&
        d.type === "select" &&
        d.options.some((o) => o.id === "fast" || o.label === "Fast")),
  );
  const rec = model as unknown as Record<string, unknown>;
  const cap =
    model.capabilities && typeof model.capabilities === "object"
      ? (model.capabilities as unknown as Record<string, unknown>)
      : null;
  const ctx = formatContextWindowLabel(
    rec.contextWindow ?? rec.maxContextTokens ?? cap?.contextWindow ?? cap?.maxContextTokens,
  );
  return {
    id: model.slug,
    instanceId,
    name: model.name,
    visible: model.isCustom || !hidden.has(model.slug),
    favorite: favs.has(model.slug),
    isCustom: model.isCustom === true,
    ...(ctx ? { contextWindow: ctx } : {}),
    ...(model.badge ? { badge: model.badge } : {}),
    ...(effortCount > 0 ? { effortCount } : {}),
    ...(fast ? { supportsFastMode: true } : {}),
  };
}

function parseRawProvider(
  methodId: string,
): { kind: ProviderAuthMethodKind; raw: string | null } | null {
  const t = methodId.trim();
  if (t === CUSTOM_METHOD_ID) return { kind: "custom-endpoint", raw: null };
  if (t === OTHER_KEY_ID) return { kind: "api-key", raw: null };
  if (t.startsWith(CUSTOM_PREFIX)) {
    const raw = t.slice(CUSTOM_PREFIX.length).trim();
    return raw ? { kind: "custom-endpoint", raw } : null;
  }
  if (t.startsWith("api-key:")) {
    const raw = t.slice(8).trim();
    return raw ? { kind: "api-key", raw } : null;
  }
  if (t.startsWith("oauth:")) {
    const [raw = "", variant = ""] = t.slice(6).split(":");
    const id = raw.trim();
    if (!id) return null;
    const v = variant.trim().toLowerCase();
    return {
      kind: v === "device" || v === "device_code" ? "oauth-device" : "oauth-browser",
      raw: id,
    };
  }
  return null;
}

/** Resolves the canonical `UpstreamProviderAuthItem.id` owning a BE-07 `methodId`. */
export function resolveProviderIdForMethod(methodId: string): string | null {
  const p = parseRawProvider(methodId);
  if (!p) return null;
  if (p.kind === "custom-endpoint") return p.raw ? `custom:${p.raw}` : CUSTOM_METHOD_ID;
  return p.raw === null ? "other" : (ALIAS_MAP.get(p.raw.toLowerCase()) ?? p.raw);
}

const dedupe = (entries: ReadonlyArray<ProviderModelEntry>) => {
  const seen = new Set<string>();
  return entries.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
};

function connectionStatus(
  connected: boolean,
  unavailable: ServerProviderSubProvider | undefined,
): ProviderConnectionStatus {
  if (unavailable?.unavailableKind === "credentials_missing") return "needs_auth";
  if (unavailable?.unavailableKind === "no_models") return "no_models";
  if (unavailable) return "error";
  return connected ? "connected" : "disconnected";
}

const makeItem = (
  base: Omit<
    UpstreamProviderAuthItem,
    "status" | "connected" | "modelCount" | "authKindLabel" | "accountLabel" | "unavailableReason"
  > & {
    readonly srcMethods: ReadonlyArray<ProviderAuthMethod>;
    readonly catalogDown?: boolean;
    readonly configured: boolean;
    readonly authKindLabel?: string | undefined;
    readonly accountLabel?: string | undefined;
    readonly unavailable: ServerProviderSubProvider | undefined;
    readonly translate: MessageResolver;
  },
): UpstreamProviderAuthItem => {
  const { srcMethods, unavailable, translate, catalogDown, configured, ...rest } = base;
  const kind = unavailable?.unavailableKind;
  const connected =
    !catalogDown &&
    kind !== "credentials_missing" &&
    (configured || (!unavailable && rest.models.length > 0));
  const status = catalogDown ? "error" : connectionStatus(connected, unavailable);
  const authKindLabel =
    base.authKindLabel ??
    (srcMethods.some((i) => i.id.startsWith(CUSTOM_PREFIX))
      ? translate(msg("Custom"))
      : srcMethods.some((i) => i.id.startsWith("oauth:"))
        ? "OAuth"
        : srcMethods.some((i) => i.id.startsWith("api-key:"))
          ? translate(msg("API Key"))
          : undefined);
  const accountLabel =
    base.accountLabel ??
    srcMethods.find((e) => e.accountEmail?.trim())?.accountEmail?.trim() ??
    srcMethods
      .map((e) => e.description?.trim() ?? "")
      .find((d) => d && !GENERIC_AUTH.has(d.toLowerCase()));
  return {
    ...rest,
    connected,
    status,
    modelCount: rest.models.length,
    ...(authKindLabel ? { authKindLabel } : {}),
    ...(accountLabel ? { accountLabel } : {}),
    ...(status === "error" && unavailable?.unavailableReason
      ? { unavailableReason: unavailable.unavailableReason }
      : {}),
  };
};

export function buildUpstreamProviderAuthItems(
  input: {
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
    readonly translate?: MessageResolver | undefined;
  } = {},
): ReadonlyArray<UpstreamProviderAuthItem> {
  const translate = input.translate ?? m;
  const catalogDown = input.authState?.catalogStatus === "unavailable";
  const serverMethods = catalogDown ? [] : (input.authState?.methods ?? []);
  const hidden = strSet(input.hiddenModelSlugs);
  const favs = strSet(input.favoriteModelSlugs);
  const methodMap = new Map(serverMethods.map((e) => [e.id, e] as const));

  const bySub = new Map<string, ProviderModelEntry[]>();
  for (const model of input.serverProvider?.models ?? []) {
    const sub = model.subProvider?.trim().toLowerCase();
    if (!sub) continue;
    const arr = bySub.get(sub) ?? [];
    arr.push(mapServerModelToEntry(model, hidden, favs, input.serverProvider?.instanceId));
    bySub.set(sub, arr);
  }
  const unavailable = new Map(
    (input.serverProvider?.subProviders ?? [])
      .filter((sub) => sub.unavailableKind || sub.unavailableReason)
      .map((sub) => [sub.name.trim().toLowerCase(), sub] as const),
  );

  const customIds = new Set<string>();
  const customItems: UpstreamProviderAuthItem[] = [];
  for (const method of serverMethods) {
    if (!method.id.startsWith(CUSTOM_PREFIX)) continue;
    const cpId = method.id.slice(CUSTOM_PREFIX.length).trim();
    if (!cpId) continue;
    const lower = cpId.toLowerCase();
    customIds.add(lower);
    const models = dedupe(bySub.get(lower) ?? []);
    const desc = method.description?.trim() ?? "";
    const paren = desc.indexOf(" (");
    customItems.push(
      makeItem({
        id: `custom:${cpId}`,
        name: method.name.startsWith("Custom: ")
          ? method.name.slice(8).trim() || cpId
          : method.name,
        markId: resolveProviderMarkId(cpId, "custom"),
        tier: "custom",
        configured: true,
        models,
        authKindLabel: translate(msg("Custom")),
        accountLabel: desc ? (paren > 0 ? desc.slice(0, paren).trim() : desc) : undefined,
        unavailable: unavailable.get(lower),
        srcMethods: [],
        translate,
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
        customProviderId: cpId,
      }),
    );
  }

  const covered = new Set(customItems.flatMap((i) => i.methods.map((e) => e.methodId)));
  const curatedIds = new Set(CURATED.map((s) => s.id));
  const primary: UpstreamProviderAuthItem[] = [];
  const more: UpstreamProviderAuthItem[] = [];

  for (const s of CURATED) {
    // A custom endpoint owns its provider's credential slot and removal action.
    if (s.aliases.length === 1 && customIds.has(s.id)) continue;
    const matched = s.methods
      .map((o) => methodMap.get(o.methodId))
      .filter((e): e is ProviderAuthMethod => Boolean(e));
    for (const e of matched) covered.add(e.id);
    const configured = matched.filter((e) => e.canRemove === true);
    const removableMethodIds = configured.map((e) => e.id);
    const aliases = s.aliases.map((a) => a.toLowerCase()).filter((name) => !customIds.has(name));
    const models = dedupe(aliases.flatMap((name) => bySub.get(name) ?? []));
    // A usable upstream wins over an unavailable sibling on the same directory card.
    const ready = aliases.some((name) => bySub.has(name) && !unavailable.has(name));
    const blocked =
      catalogDown || ready ? [] : aliases.flatMap((name) => unavailable.get(name) ?? []);
    (s.tier === "primary" ? primary : more).push(
      makeItem({
        id: s.id,
        name: s.name,
        markId: s.markId,
        tier: s.tier,
        catalogDown,
        configured: configured.length > 0,
        models,
        unavailable: blocked.find((sub) => sub.unavailableKind === "no_models") ?? blocked[0],
        srcMethods: configured,
        translate,
        methods: s.methods.map((o) => {
          const sm = methodMap.get(o.methodId);
          return sm ? { ...o, canRemove: sm.canRemove, configured: sm.canRemove === true } : o;
        }),
        removableMethodIds,
      }),
    );
  }

  const dynGroups = new Map<string, ProviderAuthMethod[]>();
  for (const mEntry of serverMethods) {
    if (covered.has(mEntry.id) || mEntry.canRemove !== true) continue;
    const p = parseRawProvider(mEntry.id);
    const cid = p?.raw ? (resolveProviderIdForMethod(mEntry.id) ?? p.raw) : null;
    if (!cid || curatedIds.has(cid) || customIds.has(cid.toLowerCase())) continue;
    const list = dynGroups.get(cid) ?? [];
    list.push(mEntry);
    dynGroups.set(cid, list);
  }
  for (const [pid, methods] of dynGroups) {
    more.unshift(
      makeItem({
        id: pid,
        name: pid,
        markId: resolveProviderMarkId(pid, "custom"),
        tier: "more",
        configured: true,
        models: bySub.get(pid.toLowerCase()) ?? [],
        unavailable: unavailable.get(pid.toLowerCase()),
        srcMethods: methods,
        translate,
        methods: methods.map((e) => ({
          kind: e.id.startsWith("oauth:") ? "oauth-browser" : "api-key",
          methodId: e.id,
          canRemove: true,
          configured: true,
          keyPlaceholder: "sk-...",
        })),
        removableMethodIds: methods.map((e) => e.id),
      }),
    );
  }

  const insertAt = primary.findIndex((i) => i.id === CUSTOM_METHOD_ID);
  if (insertAt >= 0 && customItems.length > 0) primary.splice(insertAt, 0, ...customItems);
  else primary.push(...customItems);
  return [...primary, ...more];
}
