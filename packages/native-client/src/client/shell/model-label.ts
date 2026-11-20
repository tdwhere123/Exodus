import type { ModelEntry } from '@exodus/protocol'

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
