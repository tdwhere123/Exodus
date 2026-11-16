export type Usage =
  | { readonly kind: 'known', readonly inputTokens: number, readonly outputTokens: number }
  | { readonly kind: 'unknown', readonly reason: string }

function requireCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return value
}

export function parseUsage(value: unknown): Usage {
  if (typeof value !== 'object' || value === null) throw new Error('usage must be an object')
  const record = value as { kind?: unknown, inputTokens?: unknown, outputTokens?: unknown, reason?: unknown }
  if (record.kind === 'unknown') {
    if (typeof record.reason !== 'string' || record.reason.length === 0) {
      throw new Error('unknown usage requires a reason')
    }
    if (record.inputTokens !== undefined || record.outputTokens !== undefined) {
      throw new Error('unknown usage must not carry token counts')
    }
    return { kind: 'unknown', reason: record.reason }
  }
  if (record.kind === 'known') {
    return {
      kind: 'known',
      inputTokens: requireCount(record.inputTokens, 'inputTokens'),
      outputTokens: requireCount(record.outputTokens, 'outputTokens'),
    }
  }
  throw new Error('usage kind must be known or unknown')
}
