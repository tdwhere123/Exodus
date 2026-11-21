import type { ImportToolKind } from '@exodus/protocol'

export type ParsedJsonlRecord = {
  readonly recognized: boolean
  readonly sessionId?: string | undefined
  readonly cwd?: string | undefined
  readonly summaryTitle?: string | undefined
  readonly timestamp?: number | undefined
  readonly message?: {
    readonly messageId: string
    readonly role: 'user' | 'assistant'
    readonly text: string
    readonly timestamp: number | null
  } | undefined
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const ms = value < 1e12 ? Math.trunc(value * 1000) : Math.trunc(value)
    return Number.isSafeInteger(ms) && ms >= 0 ? ms : null
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= 0 && Number.isSafeInteger(parsed)) return parsed
  }
  return null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function extractContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      if (block.length > 0) parts.push(block)
      continue
    }
    const obj = asRecord(block)
    if (obj === null) continue
    const blockType = typeof obj.type === 'string' ? obj.type : null
    if (blockType === null || blockType === 'text' || blockType === 'input_text' || blockType === 'output_text') {
      if (typeof obj.text === 'string' && obj.text.length > 0) parts.push(obj.text)
    }
  }
  return parts.join('\n')
}

function parseCodexLine(raw: Record<string, unknown>, lineNumber: number): ParsedJsonlRecord {
  const type = typeof raw.type === 'string' ? raw.type : null
  const topTs = parseTimestamp(raw.timestamp)
  const payload = asRecord(raw.payload)

  if (type === 'session_meta') {
    const src = payload ?? raw
    return {
      recognized: true,
      sessionId: nonEmptyText(src.id) ?? nonEmptyText(src.session_id) ?? nonEmptyText(src.sessionId),
      cwd: nonEmptyText(src.cwd),
      timestamp: parseTimestamp(src.timestamp) ?? topTs ?? undefined,
    }
  }

  if (type === 'response_item' && payload !== null) {
    const itemType = typeof payload.type === 'string' ? payload.type : null
    const role = payload.role === 'user' || payload.role === 'assistant' ? payload.role : null
    if ((itemType === 'message' || itemType === null) && role !== null) {
      const text = extractContentText(payload.content)
      if (text.trim().length > 0) {
        return {
          recognized: true,
          timestamp: topTs ?? undefined,
          message: {
            messageId: nonEmptyText(payload.id) ?? `line:${lineNumber}`,
            role,
            text,
            timestamp: topTs,
          },
        }
      }
    }
    return { recognized: true, timestamp: topTs ?? undefined }
  }

  if (type === 'event_msg' && payload !== null) {
    const eventType = typeof payload.type === 'string' ? payload.type : null
    if (eventType === 'user_message' || eventType === 'agent_message') {
      const text = typeof payload.message === 'string' ? payload.message : extractContentText(payload.content)
      if (text.trim().length > 0) {
        return {
          recognized: true,
          timestamp: topTs ?? undefined,
          message: {
            messageId: nonEmptyText(payload.id) ?? `line:${lineNumber}`,
            role: eventType === 'user_message' ? 'user' : 'assistant',
            text,
            timestamp: topTs,
          },
        }
      }
    }
    return { recognized: true, timestamp: topTs ?? undefined }
  }

  if (type === 'message' || raw.role === 'user' || raw.role === 'assistant') {
    const role = raw.role === 'user' || raw.role === 'assistant' ? raw.role : null
    if (role !== null) {
      const text = extractContentText(raw.content)
      if (text.trim().length > 0) {
        return {
          recognized: true,
          sessionId: nonEmptyText(raw.session_id) ?? nonEmptyText(raw.sessionId),
          cwd: nonEmptyText(raw.cwd),
          timestamp: topTs ?? undefined,
          message: {
            messageId: nonEmptyText(raw.id) ?? `line:${lineNumber}`,
            role,
            text,
            timestamp: topTs,
          },
        }
      }
    }
  }

  if (type === 'turn_context' || type === 'compacted') {
    return { recognized: true, cwd: nonEmptyText(payload?.cwd ?? raw.cwd), timestamp: topTs ?? undefined }
  }

  if (type === null && nonEmptyText(raw.id) !== undefined && topTs !== null) {
    return { recognized: true, sessionId: nonEmptyText(raw.id), cwd: nonEmptyText(raw.cwd), timestamp: topTs }
  }

  return { recognized: false }
}

function parseClaudeLine(raw: Record<string, unknown>, lineNumber: number): ParsedJsonlRecord {
  const type = typeof raw.type === 'string' ? raw.type : null
  const ts = parseTimestamp(raw.timestamp)
  const sessionId = nonEmptyText(raw.sessionId) ?? nonEmptyText(raw.session_id)
  const cwd = nonEmptyText(raw.cwd)

  if (type === 'user' || type === 'assistant') {
    const msgObj = asRecord(raw.message)
    const role = msgObj?.role === 'user' || msgObj?.role === 'assistant' ? msgObj.role : type
    const text = extractContentText(msgObj !== null ? msgObj.content : raw.content)
    const messageId = nonEmptyText(raw.uuid) ?? nonEmptyText(msgObj?.id) ?? `line:${lineNumber}`
    return {
      recognized: true,
      sessionId,
      cwd,
      timestamp: ts ?? undefined,
      message: text.trim().length > 0 ? { messageId, role, text, timestamp: ts } : undefined,
    }
  }

  if (type === 'summary') {
    return {
      recognized: true,
      sessionId,
      cwd,
      summaryTitle: nonEmptyText(raw.summary),
      timestamp: ts ?? undefined,
    }
  }

  if (type === 'system' || type === 'progress' || type === 'file-history-snapshot' || type === 'queue-operation') {
    return { recognized: true, sessionId, cwd, timestamp: ts ?? undefined }
  }

  return { recognized: false }
}

export function parseToolJsonlLine(tool: ImportToolKind, line: string, lineNumber: number): ParsedJsonlRecord {
  if (line.trim().length === 0) return { recognized: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { recognized: false }
  }
  const obj = asRecord(parsed)
  if (obj === null) return { recognized: false }
  return tool === 'codex_cli' ? parseCodexLine(obj, lineNumber) : parseClaudeLine(obj, lineNumber)
}
