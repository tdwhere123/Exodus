import type { ProviderMarkId } from "./ProviderMarks";

interface LocalizedText {
  readonly zh: string;
  readonly en: string;
}

export type SubProviderId = Exclude<ProviderMarkId, "pi">;

export type EffortLevelId = "off" | "low" | "medium" | "high" | "max";

export type EffortDisplayMode = "label" | "dots";

interface ModelEffortOption {
  readonly id: EffortLevelId;
  readonly name: LocalizedText;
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
  readonly effortId: EffortLevelId;
  readonly fastMode: boolean;
  readonly effortDisplay: EffortDisplayMode;
  readonly activeProjectId: string | null;
  readonly onSelectModel: (slug: string) => void;
  readonly onSelectEffort: (effortId: EffortLevelId) => void;
  readonly onFastModeChange: (fastMode: boolean) => void;
  readonly onToggleFavorite: (slug: string) => void;
  readonly onToggleHidden: (slug: string, visible: boolean) => void;
  readonly onAddCustomModel: (providerId: SubProviderId, slug: string) => void;
  readonly onToggleProviderConnection: (providerId: SubProviderId) => void;
  readonly onActiveProjectChange: (projectId: string | null) => void;
}

const CLAUDE_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "off",
    name: { zh: "Off", en: "Off" },
    description: {
      zh: "跳过扩展思考，直接回复。",
      en: "Skip extended thinking and reply directly.",
    },
  },
  {
    id: "low",
    name: { zh: "Low", en: "Low" },
    description: { zh: "短思考，适合日常随手问答。", en: "Brief thinking for quick questions." },
  },
  {
    id: "medium",
    name: { zh: "Medium", en: "Medium" },
    description: { zh: "速度与深度平衡。", en: "Balanced speed and depth." },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "High", en: "High" },
    description: {
      zh: "复杂推理、架构设计与多步编辑。",
      en: "Complex reasoning and multi-step edits.",
    },
  },
  {
    id: "max",
    name: { zh: "Max", en: "Max" },
    description: { zh: "最高思考预算，耗时更长。", en: "Maximum thinking budget; takes longer." },
  },
];

const OPENAI_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "low",
    name: { zh: "Low", en: "Low" },
    description: { zh: "快速简洁的推理。", en: "Fast, concise reasoning." },
  },
  {
    id: "medium",
    name: { zh: "Medium", en: "Medium" },
    description: { zh: "日常工程与对话推荐。", en: "Recommended for daily coding and chat." },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "High", en: "High" },
    description: { zh: "高复杂度排查与审查。", en: "Thorough debugging and review." },
  },
  {
    id: "max",
    name: { zh: "Extra High", en: "Extra High" },
    description: { zh: "长链条推演与大范围重构。", en: "Deep planning and large refactors." },
  },
];

const GEMINI_PRO_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "low",
    name: { zh: "Low", en: "Low" },
    description: { zh: "快速摘录与长文检索。", en: "Fast summaries and long-context lookups." },
  },
  {
    id: "medium",
    name: { zh: "Medium", en: "Medium" },
    description: { zh: "长文档分析与代码阅读。", en: "Long-document analysis and code reading." },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "High", en: "High" },
    description: { zh: "跨文件综合与深度审校。", en: "Cross-file synthesis and deep critique." },
  },
];

const GEMINI_FLASH_EFFORTS: readonly ModelEffortOption[] = [
  {
    id: "low",
    name: { zh: "Low", en: "Low" },
    description: { zh: "即时轻快响应，低延迟。", en: "Fast, low-latency responses." },
    isDefault: true,
  },
  {
    id: "high",
    name: { zh: "High", en: "High" },
    description: { zh: "展开深入推理处理复杂问题。", en: "Deeper reasoning for harder questions." },
  },
];

export const INITIAL_SPECIMEN_SUB_PROVIDERS: readonly SpecimenSubProviderInfo[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    authKind: { zh: "OAuth 登录", en: "OAuth sign-in" },
    accountSummary: { zh: "已登录 · td•••@exodus.local", en: "Signed in · td•••@exodus.local" },
    connected: true,
  },
  {
    id: "openai",
    name: "OpenAI",
    authKind: { zh: "API Key · 密钥引用", en: "API key · secret ref" },
    accountSummary: {
      zh: "已连接 · keychain://openai-main",
      en: "Connected · keychain://openai-main",
    },
    connected: true,
  },
  {
    id: "google",
    name: "Google",
    authKind: { zh: "环境变量", en: "Environment variable" },
    accountSummary: { zh: "已连接 · GEMINI_API_KEY", en: "Connected · GEMINI_API_KEY" },
    connected: true,
  },
  {
    id: "custom",
    name: "OpenAI-Compatible",
    authKind: { zh: "自定义端点", en: "Custom endpoint" },
    accountSummary: {
      zh: "未连接 · http://localhost:11434/v1",
      en: "Offline · http://localhost:11434/v1",
    },
    connected: false,
  },
];

/**
 * Static specimen roster mirroring current flagship models.
 * In production, Exodus discovers available models dynamically from the Pi runtime.
 */
export const INITIAL_SPECIMEN_MODELS: readonly SpecimenModelEntry[] = [
  {
    slug: "anthropic/claude-opus-5-5",
    name: "Claude Opus 5.5",
    shortName: "Opus 5.5",
    subProvider: "anthropic",
    contextWindow: "1M",
    effortLevels: CLAUDE_EFFORTS,
    supportsFastMode: true,
    badge: "new",
  },
  {
    slug: "anthropic/claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    shortName: "Sonnet 5.5",
    subProvider: "anthropic",
    contextWindow: "1M",
    effortLevels: CLAUDE_EFFORTS,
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
    effortLevels: OPENAI_EFFORTS,
    supportsFastMode: true,
    badge: "new",
  },
  {
    slug: "openai/gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    shortName: "GPT-6.2 Sol",
    subProvider: "openai",
    contextWindow: "400K",
    effortLevels: OPENAI_EFFORTS,
    supportsFastMode: true,
  },
  {
    slug: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    shortName: "Gemini 4 Neon",
    subProvider: "google",
    contextWindow: "2M",
    effortLevels: GEMINI_PRO_EFFORTS,
    supportsFastMode: false,
    badge: "new",
  },
  {
    slug: "google/gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    shortName: "Gemini 4 Hydrogen",
    subProvider: "google",
    contextWindow: "1M",
    effortLevels: GEMINI_PRO_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    shortName: "Gemini 4 Carbon",
    subProvider: "google",
    contextWindow: "1M",
    effortLevels: GEMINI_FLASH_EFFORTS,
    supportsFastMode: false,
  },
  {
    slug: "xai/grok-4.6",
    name: "Grok 4.6",
    shortName: "Grok 4.6",
    subProvider: "custom",
    contextWindow: "256K",
    effortLevels: OPENAI_EFFORTS.slice(0, 3),
    supportsFastMode: false,
  },
  {
    slug: "deepseek/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    shortName: "DeepSeek V4.1",
    subProvider: "custom",
    contextWindow: "256K",
    effortLevels: GEMINI_FLASH_EFFORTS,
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

export function resolveEffectiveEffort(
  model: SpecimenModelEntry,
  requested: EffortLevelId,
): ModelEffortOption | null {
  if (model.effortLevels.length === 0) return null;
  return (
    model.effortLevels.find((level) => level.id === requested) ??
    model.effortLevels.find((level) => level.isDefault) ??
    model.effortLevels[0] ??
    null
  );
}

/**
 * Maps any model's active effort level to an adaptive minimal dot count & filled pips.
 * When a model exposes `off` as its first level, `off` renders as 0 filled pips out of the
 * remaining active levels; higher levels fill up to `count` without ever flipping back to text.
 */
export function resolveEffortIndicator(
  model: SpecimenModelEntry,
  activeEffort: ModelEffortOption | null,
): { readonly count: number; readonly filled: number } | null {
  if (!activeEffort || model.effortLevels.length === 0) return null;
  const startsAtOff = model.effortLevels[0]?.id === "off";
  const count = startsAtOff ? model.effortLevels.length - 1 : model.effortLevels.length;
  if (count <= 0) return null;
  const idx = model.effortLevels.findIndex((level) => level.id === activeEffort.id);
  if (idx < 0) return null;
  return { count, filled: startsAtOff ? idx : idx + 1 };
}
