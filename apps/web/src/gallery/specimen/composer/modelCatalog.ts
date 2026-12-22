import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";

import type { ComposerModelSummary } from "~/domains/interaction/composer/composerTypes";
import { pick, type SpecimenLocale } from "../i18n/localizedCopy";

interface LocalizedText {
  readonly zh: string;
  readonly en: string;
}

export type SubProviderId = "anthropic" | "openai" | "google" | "custom";

export type EffortLevelId = "off" | "low" | "medium" | "high" | "max";

export type EffortDisplayMode = "label" | "dots";

export interface ModelEffortOption {
  readonly id: EffortLevelId;
  readonly name: LocalizedText;
  readonly shortName: LocalizedText;
  readonly description: LocalizedText;
  readonly isDefault?: boolean;
}

export interface SpecimenModelEntry {
  readonly slug: string;
  readonly name: string;
  readonly shortName: string;
  readonly subProvider: SubProviderId;
  readonly contextWindow: string;
  readonly effortLevels: readonly ModelEffortOption[];
  readonly supportsFastMode: boolean;
  readonly badge?: "new";
  readonly isCustom?: boolean;
}

export interface SpecimenSubProviderInfo {
  readonly id: SubProviderId;
  readonly name: string;
  readonly authKind: LocalizedText;
  readonly accountSummary: LocalizedText;
  readonly connected: boolean;
}

export interface SpecimenModelStore {
  readonly catalog: readonly SpecimenModelEntry[];
  readonly favoriteSlugs: readonly string[];
  readonly hiddenSlugs: readonly string[];
  readonly providerConnected: Readonly<Record<SubProviderId, boolean>>;
  readonly activeSlug: string;
  readonly effortId: EffortLevelId | null;
  readonly fastMode: boolean;
  readonly effortDisplay: EffortDisplayMode;
  readonly activeProjectId: string | null;
  readonly onSelectModel: (slug: string) => void;
  readonly onSelectEffort: (effortId: EffortLevelId | null) => void;
  readonly onFastModeChange: (fastMode: boolean) => void;
  readonly onToggleFavorite: (slug: string) => void;
  readonly onToggleHidden: (slug: string, visible: boolean) => void;
  readonly onAddCustomModel: (providerId: SubProviderId, slug: string) => void;
  readonly onToggleProviderConnection: (providerId: SubProviderId) => void;
  readonly onActiveProjectChange: (projectId: string | null) => void;
}

const FIVE_EFFORTS_WITH_OFF: readonly ModelEffortOption[] = [
  {
    id: "off",
    name: { zh: "关闭", en: "Off" },
    shortName: { zh: "关闭", en: "Off" },
    description: {
      zh: "跳过扩展思考，直接即时回复",
      en: "Skip extended thinking for instant replies",
    },
  },
  {
    id: "low",
    name: { zh: "低", en: "Low" },
    shortName: { zh: "低", en: "Low" },
    description: { zh: "轻快思考，适合随手问答", en: "Fast, concise reasoning" },
  },
  {
    id: "medium",
    name: { zh: "中", en: "Medium" },
    shortName: { zh: "中", en: "Med" },
    description: { zh: "日常对话与工程平衡", en: "Balanced speed and depth" },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "高", en: "High" },
    shortName: { zh: "高", en: "High" },
    description: { zh: "深入推理与多步审校", en: "Deep reasoning and multi-step review" },
  },
  {
    id: "max",
    name: { zh: "极高", en: "Max" },
    shortName: { zh: "极高", en: "Max" },
    description: { zh: "最高思考预算与长链推演", en: "Maximum thinking budget" },
  },
];

const STANDARD_FOUR_EFFORTS: readonly ModelEffortOption[] = FIVE_EFFORTS_WITH_OFF.slice(1);

const THREE_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "low",
    name: { zh: "低", en: "Low" },
    shortName: { zh: "低", en: "Low" },
    description: { zh: "轻快思考，适合随手问答", en: "Fast, concise reasoning" },
  },
  {
    id: "medium",
    name: { zh: "中", en: "Medium" },
    shortName: { zh: "中", en: "Med" },
    description: { zh: "日常对话与工程平衡", en: "Balanced speed and depth" },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "高", en: "High" },
    shortName: { zh: "高", en: "High" },
    description: { zh: "深入推理与多步审校", en: "Deep reasoning and multi-step review" },
  },
];

const TWO_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "low",
    name: { zh: "标准", en: "Standard" },
    shortName: { zh: "标准", en: "Std" },
    description: { zh: "标准思考深度，兼顾响应速度", en: "Standard thinking depth" },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "深度", en: "Deep" },
    shortName: { zh: "深度", en: "Deep" },
    description: { zh: "启用深度多步推演", en: "Extended multi-step reasoning" },
  },
];

export const INITIAL_SPECIMEN_SUB_PROVIDERS: readonly SpecimenSubProviderInfo[] = [
  {
    id: "anthropic",
    name: "Claude",
    authKind: { zh: "OAuth 登录", en: "OAuth sign-in" },
    accountSummary: { zh: "已连接 · lin@studio.dev", en: "Connected · lin@studio.dev" },
    connected: true,
  },
  {
    id: "openai",
    name: "OpenAI",
    authKind: { zh: "OAuth / API Key", en: "OAuth / API key" },
    accountSummary: {
      zh: "已连接 · ChatGPT Plus",
      en: "Connected · ChatGPT Plus",
    },
    connected: true,
  },
  {
    id: "google",
    name: "Google Gemini",
    authKind: { zh: "API Key", en: "API key" },
    accountSummary: { zh: "已连接 · GEMINI_API_KEY", en: "Connected · GEMINI_API_KEY" },
    connected: true,
  },
  {
    id: "custom",
    name: "Ollama & Compatible",
    authKind: { zh: "兼容端点", en: "Compatible endpoint" },
    accountSummary: {
      zh: "未连接",
      en: "Not connected",
    },
    connected: false,
  },
];

/**
 * Dynamic Pi model roster fixture: keeps only fields Pi runtime actually discovers
 * (`slug`, `name`, `subProvider`, `effortLevels`, `supportsFastMode`, `isCustom`) — zero invented blurbs.
 */
export const INITIAL_SPECIMEN_MODELS: readonly SpecimenModelEntry[] = [
  {
    slug: "anthropic/claude-opus-5-5",
    name: "Claude Opus 5.5",
    shortName: "Opus 5.5",
    subProvider: "anthropic",
    contextWindow: "1M",
    effortLevels: STANDARD_FOUR_EFFORTS,
    supportsFastMode: true,
  },
  {
    slug: "anthropic/claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    shortName: "Sonnet 5.5",
    subProvider: "anthropic",
    contextWindow: "1M",
    effortLevels: STANDARD_FOUR_EFFORTS,
    supportsFastMode: true,
  },
  {
    slug: "anthropic/claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    shortName: "Haiku 5.5",
    subProvider: "anthropic",
    contextWindow: "200K",
    effortLevels: [],
    supportsFastMode: false,
  },
  {
    slug: "openai/gpt-6.2-astra",
    name: "GPT-6.2 Astra",
    shortName: "GPT-6.2 Astra",
    subProvider: "openai",
    contextWindow: "400K",
    effortLevels: FIVE_EFFORTS_WITH_OFF,
    supportsFastMode: true,
  },
  {
    slug: "openai/gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    shortName: "GPT-6.2 Sol",
    subProvider: "openai",
    contextWindow: "400K",
    effortLevels: THREE_EFFORTS,
    supportsFastMode: true,
  },
  {
    slug: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    shortName: "Gemini 4 Neon",
    subProvider: "google",
    contextWindow: "2M",
    effortLevels: THREE_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "google/gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    shortName: "Gemini 4 Hydrogen",
    subProvider: "google",
    contextWindow: "1M",
    effortLevels: TWO_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    shortName: "Gemini 4 Carbon",
    subProvider: "google",
    contextWindow: "1M",
    effortLevels: TWO_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "xai/grok-4.6",
    name: "Grok 4.6",
    shortName: "Grok 4.6",
    subProvider: "custom",
    contextWindow: "256K",
    effortLevels: THREE_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "openrouter/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    shortName: "DeepSeek V4.1",
    subProvider: "custom",
    contextWindow: "256K",
    effortLevels: TWO_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "ollama/qwen3:14b",
    name: "Qwen3 14B",
    shortName: "Qwen3 14B",
    subProvider: "custom",
    contextWindow: "64K",
    effortLevels: [],
    supportsFastMode: false,
  },
];

export const INITIAL_FAVORITE_SLUGS: readonly string[] = [
  "anthropic/claude-opus-5-5",
  "openai/gpt-6.2-astra",
  "google/gemini-4-neon",
];

export const INITIAL_HIDDEN_SLUGS: readonly string[] = [
  "anthropic/claude-haiku-5-5",
  "google/gemini-4-carbon",
  "xai/grok-4.6",
  "openrouter/deepseek-v4.1-flash",
  "ollama/qwen3:14b",
];

export const INITIAL_PROVIDER_CONNECTED: Readonly<Record<SubProviderId, boolean>> = {
  anthropic: true,
  openai: true,
  google: true,
  custom: false,
};

export function createCustomModelEntry(
  providerId: SubProviderId,
  rawSlug: string,
): SpecimenModelEntry | null {
  const slug = rawSlug.trim();
  if (!slug) return null;
  const tail = slug.split("/").at(-1) || slug;
  return {
    slug,
    name: tail,
    shortName: tail,
    subProvider: providerId,
    contextWindow: "128K",
    effortLevels: [],
    supportsFastMode: false,
    isCustom: true,
  };
}

export function resolveModelBySlug(
  catalog: readonly SpecimenModelEntry[],
  slug: string,
): SpecimenModelEntry {
  return catalog.find((entry) => entry.slug === slug) ?? catalog[0]!;
}

const EFFORT_ORDINAL_RANK: Readonly<Record<EffortLevelId, number>> = {
  off: 0,
  low: 1,
  medium: 2,
  high: 3,
  max: 4,
};

export function resolveEffectiveEffort(
  model: SpecimenModelEntry,
  requested: EffortLevelId | null,
): ModelEffortOption | null {
  if (requested === null || model.effortLevels.length === 0) return null;
  const exact = model.effortLevels.find((level) => level.id === requested);
  if (exact) return exact;

  const targetRank = EFFORT_ORDINAL_RANK[requested];
  let best: ModelEffortOption | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of model.effortLevels) {
    const distance = Math.abs(EFFORT_ORDINAL_RANK[candidate.id] - targetRank);
    if (
      distance < bestDistance ||
      (distance === bestDistance && candidate.isDefault && !best?.isDefault)
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return (
    best ?? model.effortLevels.find((level) => level.isDefault) ?? model.effortLevels[0] ?? null
  );
}

function sortCuratedModels(
  models: readonly SpecimenModelEntry[],
  favoriteSet: ReadonlySet<string>,
): readonly SpecimenModelEntry[] {
  return [
    ...models.filter((entry) => favoriteSet.has(entry.slug)),
    ...models.filter((entry) => !favoriteSet.has(entry.slug)),
  ];
}

export function buildSpecimenModelSummary(
  models: Pick<
    SpecimenModelStore,
    | "catalog"
    | "activeSlug"
    | "favoriteSlugs"
    | "hiddenSlugs"
    | "providerConnected"
    | "effortId"
    | "effortDisplay"
  >,
  locale: SpecimenLocale,
): ComposerModelSummary {
  const favoriteSet = new Set(models.favoriteSlugs);
  const hiddenSet = new Set(models.hiddenSlugs);
  const activeModel = resolveModelBySlug(models.catalog, models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, models.effortId);

  const enabledCatalog = models.catalog.filter(
    (entry) =>
      entry.slug === activeModel.slug ||
      ((entry.isCustom || !hiddenSet.has(entry.slug)) &&
        models.providerConnected[entry.subProvider]),
  );
  const orderedModels = sortCuratedModels(enabledCatalog, favoriteSet);

  const toEffortOptions = (entry: SpecimenModelEntry) =>
    entry.effortLevels.map((level) => ({
      id: level.id,
      label: pick(level.name, locale),
    }));

  return {
    selection: {
      instanceId: ProviderInstanceId.make(activeModel.subProvider),
      model: activeModel.slug,
      effort: activeEffort?.id ?? null,
    },
    modelLabel: activeModel.name,
    effortLevels: toEffortOptions(activeModel),
    effortDisplay: models.effortDisplay,
    options: orderedModels.map((entry) => ({
      instanceId: ProviderInstanceId.make(entry.subProvider),
      model: entry.slug,
      label: entry.name,
      effortLevels: toEffortOptions(entry),
    })),
  };
}
