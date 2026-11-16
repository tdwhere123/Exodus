import { parseDataSource, type DataSource } from './data-source.ts'

export type TranscriptMessage = {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly sourceKind?: string | undefined
  /** Native log identity, not an identifier embedded in Provider reply text. */
  readonly sourceRef: { readonly sessionId: string, readonly eventSeq: number, readonly messageId: string }
}

export type SessionTranscriptView = {
  readonly dataSource: DataSource
  /** Live Client session identity, or `null` when no session exists (mock empty). */
  readonly sessionId: string | null
  readonly messages: readonly TranscriptMessage[]
}

export type ExodusDataPort = {
  readonly dataSource: DataSource
  getSessionTranscript(): Promise<SessionTranscriptView>
}

export function parseSessionTranscriptView(value: unknown): SessionTranscriptView {
  if (typeof value !== 'object' || value === null) throw new Error('session transcript must be an object')
  const record = value as {
    dataSource?: unknown
    sessionId?: unknown
    messages?: unknown
  }
  if (record.sessionId !== null && typeof record.sessionId !== 'string') {
    throw new Error('sessionId must be a string or null')
  }
  if (!Array.isArray(record.messages)) throw new Error('messages must be an array')
  return {
    dataSource: parseDataSource(record.dataSource),
    sessionId: record.sessionId,
    messages: record.messages.map((message) => {
      if (typeof message !== 'object' || message === null) throw new Error('message must be an object')
      const item = message as { role?: unknown, text?: unknown, sourceKind?: unknown, sourceRef?: unknown }
      if (item.role !== 'user' && item.role !== 'assistant') throw new Error('message role must be user or assistant')
      if (typeof item.text !== 'string') throw new Error('message text must be a string')
      if (item.sourceKind !== undefined && typeof item.sourceKind !== 'string') {
        throw new Error('sourceKind must be a string when present')
      }
      const ref = item.sourceRef as TranscriptMessage['sourceRef'] | undefined
      if (typeof ref !== 'object' || ref === null || typeof ref.sessionId !== 'string' || !ref.sessionId
        || ref.sessionId !== record.sessionId || typeof ref.messageId !== 'string' || !ref.messageId
        || !Number.isSafeInteger(ref.eventSeq) || ref.eventSeq < 0 || Object.is(ref.eventSeq, -0)) {
        throw new Error('message requires its native Session/message/event source reference')
      }
      return {
        sourceRef: { sessionId: ref.sessionId, eventSeq: ref.eventSeq, messageId: ref.messageId },
        role: item.role,
        text: item.text,
        sourceKind: typeof item.sourceKind === 'string' ? item.sourceKind : undefined,
      }
    }),
  }
}

export function mockUnwiredPort(): ExodusDataPort {
  return {
    dataSource: 'mock_unwired',
    async getSessionTranscript() {
      return {
        dataSource: 'mock_unwired',
        sessionId: null,
        messages: [],
      }
    },
  }
}
