import {
  bindingId as toBindingId,
  botId as toBotId,
  inferModelReasoningProfile,
  type BotRecord,
  type ExodusHostPort,
  type ModelEntry,
  type ModelProviderProtocol,
  type ModelRouteModelSpec,
} from '@exodus/protocol'

export type ComposerEffort = 'default' | 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const COMPOSER_EFFORT_SET: ReadonlySet<string> = new Set([
  'default', 'off', 'low', 'medium', 'high', 'xhigh', 'max',
])

type CatalogEntryWithOptionalDisplay = Pick<ModelEntry, 'providerId' | 'modelId'> & {
  readonly displayName?: string | null
}

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  gemini: 'Google',
  xai: 'xAI',
  mistral: 'Mistral',
  ollama: 'Ollama',
  openrouter: 'OpenRouter',
}

const TOKEN_DISPLAY_MAP: Record<string, string> = {
  deepseek: 'DeepSeek',
  gpt: 'GPT',
  o1: 'o1',
  o3: 'o3',
  o4: 'o4',
  claude: 'Claude',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
  gemini: 'Gemini',
  pro: 'Pro',
  flash: 'Flash',
  lite: 'Lite',
  mini: 'Mini',
  nano: 'Nano',
  chat: 'Chat',
  reasoner: 'Reasoner',
  coder: 'Coder',
  grok: 'Grok',
  mistral: 'Mistral',
  qwen: 'Qwen',
  llama: 'Llama',
  r1: 'R1',
  v3: 'V3',
  v4: 'V4',
}

const EFFORT_LABELS: Record<string, string> = {
  default: '默认',
  off: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
}

export function formatProviderDisplayName(providerId: string | null | undefined): string {
  if (!providerId) return '未指定服务商'
  const key = providerId.trim().toLowerCase()
  if (!key) return '未指定服务商'
  return PROVIDER_DISPLAY_NAMES[key] ?? providerId.charAt(0).toUpperCase() + providerId.slice(1)
}

export function formatModelDisplayName(
  modelId: string | null | undefined,
  displayName?: string | null,
): string {
  const trimmedDisplay = displayName?.trim()
  if (trimmedDisplay) return trimmedDisplay
  const raw = modelId?.trim()
  if (!raw) return '未绑定模型'

  // Strip provider prefix if passed as "provider/model"
  const tail = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
  const parts = tail.split(/[-_]+/).filter(Boolean)
  if (parts.length === 0) return raw

  const formatted: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!
    const lower = part.toLowerCase()
    const mapped = TOKEN_DISPLAY_MAP[lower]
    if (mapped) {
      formatted.push(mapped)
      continue
    }
    if (/^\d+$/.test(part) && i > 0 && /^\d+$/.test(parts[i - 1]!)) {
      const prev = formatted.pop()!
      formatted.push(`${prev}.${part}`)
      continue
    }
    if (/^\d+(\.\d+)?[a-z]?$/i.test(part)) {
      formatted.push(part)
      continue
    }
    formatted.push(part.charAt(0).toUpperCase() + part.slice(1))
  }
  return formatted.join(' ')
}

export function formatCatalogModelLabel(entry: CatalogEntryWithOptionalDisplay): string {
  return formatModelDisplayName(entry.modelId, entry.displayName)
}

export function formatEffortLabel(effort: string | null | undefined): string | null {
  if (!effort) return null
  const key = effort.trim().toLowerCase()
  if (!key) return null
  return EFFORT_LABELS[key] ?? effort
}

export function normalizeComposerEffort(effort: string | null | undefined): ComposerEffort | null {
  if (!effort) return null
  const normalized = effort.trim().toLowerCase()
  return COMPOSER_EFFORT_SET.has(normalized) ? (normalized as ComposerEffort) : null
}

export function resolveEffectiveEffortChoices(
  modelSpec: string | null | undefined,
  explicitChoices: readonly string[],
): readonly string[] {
  if (explicitChoices.length > 0) return explicitChoices
  if (!modelSpec) return []
  const modelId = modelSpec.includes('/') ? modelSpec.slice(modelSpec.indexOf('/') + 1) : modelSpec
  return inferModelReasoningProfile(modelId, null).efforts
}

export function buildInferredModelSpec(
  rawId: string,
  protocol: ModelProviderProtocol | null,
): ModelRouteModelSpec {
  const id = rawId.trim()
  const profile = inferModelReasoningProfile(id, protocol)
  return {
    id,
    name: id,
    contextWindow: null,
    efforts: [...profile.efforts],
    defaultEffort: profile.defaultEffort,
  }
}

export function formatDisplayCwd(cwd: string | null | undefined): string {
  if (!cwd) return '纯对话 · 选择项目目录'
  return cwd.replace(/^\/home\/[^/]+/, '~')
}

export async function bindCreatedBotCwd(
  hostPort: ExodusHostPort,
  bot: BotRecord,
  pickedDir: string | null,
): Promise<BotRecord> {
  if (!pickedDir) return bot
  const page = await hostPort.request('events', { cursor: { kind: 'resync' } })
  const mainBinding = page.kind === 'resync'
    ? page.snapshot.bindings.find(b => b.botId === bot.botId && b.kind === 'bot_main' && b.status === 'active')
    : undefined
  if (mainBinding) {
    await hostPort.request('setBindingCwd', { bindingId: toBindingId(mainBinding.bindingId), cwd: pickedDir })
  }
  return hostPort.request('updateBotProfile', {
    botId: toBotId(bot.botId),
    expectedVersion: bot.version,
    defaultCwd: pickedDir,
  })
}
