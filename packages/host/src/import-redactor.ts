import type { RedactedSpan, RedactedText, SensitiveCategory } from '@exodus/protocol'

export const REDACTION_RULESET_VERSION = 1

type SecretRule = {
  readonly category: SensitiveCategory
  readonly pattern: RegExp
}

type SecretMatch = {
  readonly start: number
  readonly end: number
  readonly category: SensitiveCategory
  readonly priority: number
}

const SECRET_RULES: readonly SecretRule[] = [
  {
    category: 'terminal_secret',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  {
    category: 'terminal_secret',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@'"`<>]+:[^@\s/'"`<>]+@[^\s'"`<>]+/gi,
  },
  {
    category: 'env_credential',
    pattern: /\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|GOOGLE_API_KEY|GEMINI_API_KEY|STRIPE_SECRET_KEY|SLACK_BOT_TOKEN|NPM_TOKEN|[A-Z][A-Z0-9_]{1,40}_(?:API_KEY|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|AUTH_TOKEN|TOKEN|PASSWORD|PASSWD|SECRET))\s*=\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'"`#;,}]+)/g,
  },
  {
    category: 'api_key',
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{12,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bant-[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    category: 'api_key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    category: 'token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  },
  {
    category: 'token',
    pattern: /\bBasic\s+[A-Za-z0-9+/=]{12,}/gi,
  },
  {
    category: 'token',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    category: 'password',
    pattern: /\b(?:password|passwd|passphrase)\s*[:=]\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'"`#;,}]+)/gi,
  },
  {
    category: 'password',
    pattern: /--(?:password|passwd|passphrase)(?:=|\s+)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s'"`]+)/gi,
  },
]

export type RedactionResult = {
  readonly spans: RedactedText
  readonly redactedCount: number
}

function collectMatches(input: string): readonly SecretMatch[] {
  const raw: SecretMatch[] = []
  for (let priority = 0; priority < SECRET_RULES.length; priority += 1) {
    const rule = SECRET_RULES[priority]!
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags)
    let match: RegExpExecArray | null
    while ((match = regex.exec(input)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1
        continue
      }
      raw.push({
        start: match.index,
        end: match.index + match[0].length,
        category: rule.category,
        priority,
      })
    }
  }
  if (raw.length === 0) return raw
  raw.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.priority - b.priority)
  const merged: SecretMatch[] = []
  for (const candidate of raw) {
    const prev = merged[merged.length - 1]
    if (prev === undefined || candidate.start >= prev.end) {
      merged.push(candidate)
    } else if (candidate.end > prev.end) {
      merged[merged.length - 1] = {
        ...prev,
        end: candidate.end,
      }
    }
  }
  return merged
}

/**
 * Redacts sensitive substrings into typed spans without ever stitching text
 * across a redacted secret into a continuous text span.
 */
export function redactText(input: string): RedactionResult {
  if (input.length === 0) return { spans: [], redactedCount: 0 }
  const matches = collectMatches(input)
  if (matches.length === 0) {
    return { spans: [{ kind: 'text', text: input }], redactedCount: 0 }
  }
  const spans: RedactedSpan[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) {
      spans.push({ kind: 'text', text: input.slice(cursor, match.start) })
    }
    spans.push({ kind: 'redacted', category: match.category })
    cursor = match.end
  }
  if (cursor < input.length) {
    spans.push({ kind: 'text', text: input.slice(cursor) })
  }
  return { spans, redactedCount: matches.length }
}

export function capRedactedText(
  spans: RedactedText,
  maxVisibleChars: number,
  maxSpans = 24,
): RedactedText {
  const out: RedactedSpan[] = []
  let remaining = Math.max(0, maxVisibleChars)
  let truncated = false

  for (const span of spans) {
    if (out.length >= maxSpans - 1) {
      truncated = true
      break
    }
    if (span.kind !== 'text') {
      out.push(span)
      continue
    }
    if (remaining <= 0) {
      truncated = true
      break
    }
    if (span.text.length <= remaining) {
      out.push(span)
      remaining -= span.text.length
    } else {
      const prefix = span.text.slice(0, remaining)
      if (prefix.length > 0) out.push({ kind: 'text', text: prefix })
      remaining = 0
      truncated = true
      break
    }
  }

  if (truncated) {
    const last = out[out.length - 1]
    if (last?.kind !== 'gap' || last.reason !== 'truncated') {
      out.push({ kind: 'gap', reason: 'truncated' })
    }
  }
  return out
}

export function buildPreviewFromSegments(
  segments: readonly RedactedText[],
  maxVisibleChars = 220,
  hasMoreMessages = false,
): RedactedText {
  const combined: RedactedSpan[] = []
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!
    if (segment.length === 0) continue
    if (combined.length > 0) combined.push({ kind: 'text', text: ' ' })
    for (const span of segment) combined.push(span)
  }
  const capped = capRedactedText(combined, maxVisibleChars)
  if (!hasMoreMessages) return capped
  const last = capped[capped.length - 1]
  if (last?.kind === 'gap' && last.reason === 'truncated') return capped
  return [...capped, { kind: 'gap', reason: 'truncated' }]
}

export function redactSingleLineLabel(input: string, maxChars = 96): string {
  const { spans } = redactText(input)
  const parts: string[] = []
  for (const span of spans) {
    if (span.kind === 'text') {
      parts.push(span.text.replace(/\s+/g, ' '))
    } else if (span.kind === 'redacted') {
      parts.push(`[redacted:${span.category}]`)
    } else {
      parts.push(span.reason === 'excluded' ? '[excluded]' : '[truncated]')
    }
  }
  const joined = parts.join('').trim()
  if (joined.length <= maxChars) return joined
  return `${joined.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

export function renderRedactedExcerpt(spans: RedactedText): string {
  return spans.map(span => {
    if (span.kind === 'text') return span.text
    if (span.kind === 'redacted') return `[redacted:${span.category}]`
    return span.reason === 'excluded' ? '[excluded]' : '[truncated]'
  }).join('')
}
