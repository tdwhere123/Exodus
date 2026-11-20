export const usageFields = {
  input: 'inputTokens', output: 'outputTokens', cacheRead: 'cacheReadTokens',
  cacheWrite: 'cacheWriteTokens', total: 'totalTokens',
} as const

export type UsageField = keyof typeof usageFields
type ReportedUsage = Partial<Record<(typeof usageFields)[UsageField], number>>

export function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizeUsage(raw: unknown): ReportedUsage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const usage: ReportedUsage = {}
  for (const field of Object.values(usageFields)) {
    const value = (raw as Record<string, unknown>)[field]
    if (isNonNegInt(value)) usage[field] = value
  }
  return Object.keys(usage).length === 0 ? undefined : usage
}

function usageFromStream(stream: unknown): ReportedUsage | undefined {
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const entry = stream[i] as { type?: unknown, chunk?: { type?: unknown, usage?: unknown } } | undefined
    if (entry?.type === 'chunk' && entry.chunk?.type === 'usage') {
      const parsed = normalizeUsage(entry.chunk.usage)
      if (parsed !== undefined) return parsed
    }
  }
  return undefined
}

export function readRequestUsage(data: Record<string, unknown>): ReportedUsage {
  // The direct usage snapshot and the embedded stream describe the same request.
  return { ...usageFromStream(data.stream), ...normalizeUsage(data.usage) }
}
