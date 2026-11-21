import { parseDataSource, type DataSource } from './data-source.ts'

export type TranscriptMessage = {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly sourceKind?: string | undefined
  /** Native log identity, not an identifier embedded in Provider reply text. */
  readonly sourceRef: { readonly sessionId: string, readonly eventSeq: number, readonly messageId: string }
  readonly createdAt?: number | undefined
  readonly turn?: number | undefined
}

export type TranscriptStreamingTurn = {
  readonly turn: number
  readonly text: string
  readonly startedAt: number
}

export type TranscriptTurnProcessStepKind = 'tool' | 'thinking' | 'search' | 'file' | 'approval' | 'error'
export type TranscriptTurnProcessStepStatus = 'done' | 'running' | 'waiting' | 'failed'

export type TranscriptTurnProcessStep = {
  readonly id: string
  readonly kind: TranscriptTurnProcessStepKind
  readonly title: string
  readonly detail?: string | undefined
  readonly toolName?: string | undefined
  readonly status: TranscriptTurnProcessStepStatus
  readonly startedAt: number
  readonly finishedAt?: number | undefined
}

export type TranscriptTurnProcess = {
  readonly turn: number
  readonly messageId?: string | undefined
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly status: 'running' | 'waiting' | 'done' | 'failed'
  readonly steps: readonly TranscriptTurnProcessStep[]
}

export type TranscriptConnectorActivity = {
  readonly toolName: string
  readonly status: 'active' | 'idle' | 'error'
  readonly callCount: number
  readonly lastUsedAt: number
  readonly lastDetail?: string | undefined
}

export type SessionTranscriptView = {
  readonly dataSource: DataSource
  /** Live Client session identity, or `null` when no session exists (mock empty). */
  readonly sessionId: string | null
  readonly messages: readonly TranscriptMessage[]
  readonly streamingTurn?: TranscriptStreamingTurn | null | undefined
  readonly turnProcesses?: readonly TranscriptTurnProcess[] | undefined
  readonly connectorActivity?: readonly TranscriptConnectorActivity[] | undefined
}

export type ExodusDataPort = {
  readonly dataSource: DataSource
  getSessionTranscript(): Promise<SessionTranscriptView>
}

const STEP_KINDS: ReadonlySet<string> = new Set(['tool', 'thinking', 'search', 'file', 'approval', 'error'])
const STEP_STATUSES: ReadonlySet<string> = new Set(['done', 'running', 'waiting', 'failed'])
const PROCESS_STATUSES: ReadonlySet<string> = new Set(['running', 'waiting', 'done', 'failed'])
const CONNECTOR_STATUSES: ReadonlySet<string> = new Set(['active', 'idle', 'error'])

function parseNonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return value
}

function parseTimestamp(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite timestamp`)
  }
  return value
}

function parseStreamingTurn(value: unknown): TranscriptStreamingTurn | null {
  if (value === null) return null
  if (typeof value !== 'object') throw new Error('streamingTurn must be an object or null')
  const item = value as { turn?: unknown, text?: unknown, startedAt?: unknown }
  if (typeof item.text !== 'string') throw new Error('streamingTurn.text must be a string')
  return {
    turn: parseNonNegInt(item.turn, 'streamingTurn.turn'),
    text: item.text,
    startedAt: parseTimestamp(item.startedAt, 'streamingTurn.startedAt'),
  }
}

function parseTurnProcessStep(value: unknown): TranscriptTurnProcessStep {
  if (typeof value !== 'object' || value === null) throw new Error('turn process step must be an object')
  const item = value as {
    id?: unknown, kind?: unknown, title?: unknown, detail?: unknown,
    toolName?: unknown, status?: unknown, startedAt?: unknown, finishedAt?: unknown,
  }
  if (typeof item.id !== 'string' || !item.id) throw new Error('step.id must be a non-empty string')
  if (typeof item.kind !== 'string' || !STEP_KINDS.has(item.kind)) throw new Error('step.kind is invalid')
  if (typeof item.title !== 'string' || !item.title) throw new Error('step.title must be a non-empty string')
  if (item.detail !== undefined && typeof item.detail !== 'string') throw new Error('step.detail must be a string')
  if (item.toolName !== undefined && typeof item.toolName !== 'string') throw new Error('step.toolName must be a string')
  if (typeof item.status !== 'string' || !STEP_STATUSES.has(item.status)) throw new Error('step.status is invalid')
  const startedAt = parseTimestamp(item.startedAt, 'step.startedAt')
  const finishedAt = item.finishedAt === undefined ? undefined : parseTimestamp(item.finishedAt, 'step.finishedAt')
  return {
    id: item.id,
    kind: item.kind as TranscriptTurnProcessStepKind,
    title: item.title,
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    ...(item.toolName !== undefined ? { toolName: item.toolName } : {}),
    status: item.status as TranscriptTurnProcessStepStatus,
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
  }
}

function parseTurnProcess(value: unknown): TranscriptTurnProcess {
  if (typeof value !== 'object' || value === null) throw new Error('turnProcess must be an object')
  const item = value as {
    turn?: unknown, messageId?: unknown, startedAt?: unknown,
    finishedAt?: unknown, status?: unknown, steps?: unknown,
  }
  if (item.messageId !== undefined && (typeof item.messageId !== 'string' || !item.messageId)) {
    throw new Error('turnProcess.messageId must be a non-empty string')
  }
  if (typeof item.status !== 'string' || !PROCESS_STATUSES.has(item.status)) {
    throw new Error('turnProcess.status is invalid')
  }
  if (!Array.isArray(item.steps)) throw new Error('turnProcess.steps must be an array')
  const startedAt = parseTimestamp(item.startedAt, 'turnProcess.startedAt')
  const finishedAt = item.finishedAt === undefined ? undefined : parseTimestamp(item.finishedAt, 'turnProcess.finishedAt')
  return {
    turn: parseNonNegInt(item.turn, 'turnProcess.turn'),
    ...(item.messageId !== undefined ? { messageId: item.messageId } : {}),
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    status: item.status as TranscriptTurnProcess['status'],
    steps: item.steps.map(parseTurnProcessStep),
  }
}

function parseConnectorActivity(value: unknown): TranscriptConnectorActivity {
  if (typeof value !== 'object' || value === null) throw new Error('connectorActivity entry must be an object')
  const item = value as {
    toolName?: unknown, status?: unknown, callCount?: unknown, lastUsedAt?: unknown, lastDetail?: unknown,
  }
  if (typeof item.toolName !== 'string' || !item.toolName) throw new Error('connectorActivity.toolName must be a non-empty string')
  if (typeof item.status !== 'string' || !CONNECTOR_STATUSES.has(item.status)) {
    throw new Error('connectorActivity.status is invalid')
  }
  if (item.lastDetail !== undefined && typeof item.lastDetail !== 'string') {
    throw new Error('connectorActivity.lastDetail must be a string')
  }
  return {
    toolName: item.toolName,
    status: item.status as TranscriptConnectorActivity['status'],
    callCount: parseNonNegInt(item.callCount, 'connectorActivity.callCount'),
    lastUsedAt: parseTimestamp(item.lastUsedAt, 'connectorActivity.lastUsedAt'),
    ...(item.lastDetail !== undefined ? { lastDetail: item.lastDetail } : {}),
  }
}

export function parseSessionTranscriptView(value: unknown): SessionTranscriptView {
  if (typeof value !== 'object' || value === null) throw new Error('session transcript must be an object')
  const record = value as {
    dataSource?: unknown
    sessionId?: unknown
    messages?: unknown
    streamingTurn?: unknown
    turnProcesses?: unknown
    connectorActivity?: unknown
  }
  if (record.sessionId !== null && typeof record.sessionId !== 'string') {
    throw new Error('sessionId must be a string or null')
  }
  if (!Array.isArray(record.messages)) throw new Error('messages must be an array')
  if (record.turnProcesses !== undefined && !Array.isArray(record.turnProcesses)) {
    throw new Error('turnProcesses must be an array when present')
  }
  if (record.connectorActivity !== undefined && !Array.isArray(record.connectorActivity)) {
    throw new Error('connectorActivity must be an array when present')
  }
  const messages = record.messages.map((message): TranscriptMessage => {
    if (typeof message !== 'object' || message === null) throw new Error('message must be an object')
    const item = message as {
      role?: unknown, text?: unknown, sourceKind?: unknown, sourceRef?: unknown,
      createdAt?: unknown, turn?: unknown,
    }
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
    const createdAt = item.createdAt === undefined ? undefined : parseTimestamp(item.createdAt, 'message.createdAt')
    const turn = item.turn === undefined ? undefined : parseNonNegInt(item.turn, 'message.turn')
    return {
      sourceRef: { sessionId: ref.sessionId, eventSeq: ref.eventSeq, messageId: ref.messageId },
      role: item.role,
      text: item.text,
      sourceKind: typeof item.sourceKind === 'string' ? item.sourceKind : undefined,
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(turn !== undefined ? { turn } : {}),
    }
  })
  return {
    dataSource: parseDataSource(record.dataSource),
    sessionId: record.sessionId,
    messages,
    ...(record.streamingTurn !== undefined ? { streamingTurn: parseStreamingTurn(record.streamingTurn) } : {}),
    ...(record.turnProcesses !== undefined ? { turnProcesses: record.turnProcesses.map(parseTurnProcess) } : {}),
    ...(record.connectorActivity !== undefined ? { connectorActivity: record.connectorActivity.map(parseConnectorActivity) } : {}),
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
