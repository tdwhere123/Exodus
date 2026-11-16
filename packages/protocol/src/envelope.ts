import { eventCursorSeq, requestId, type EventCursorSeq, type RequestId } from './ids.ts'

export type CommandEnvelope<T> = {
  readonly requestId: RequestId
  /** Optimistic concurrency token, or `null` when the caller is not checking a version. */
  readonly expectedVersion: number | null
  readonly body: T
}

export type EventCursor =
  | { readonly kind: 'seq', readonly seq: EventCursorSeq }
  | { readonly kind: 'resync' }

function requireVersion(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('expectedVersion must be a non-negative integer or null')
  }
  return value
}

export function parseCommandEnvelope<T>(value: unknown, parseBody: (body: unknown) => T): CommandEnvelope<T> {
  if (typeof value !== 'object' || value === null) throw new Error('command envelope must be an object')
  const record = value as { requestId?: unknown, expectedVersion?: unknown, body?: unknown }
  if (typeof record.requestId !== 'string') throw new Error('requestId is required')
  return {
    requestId: requestId(record.requestId),
    expectedVersion: requireVersion(record.expectedVersion),
    body: parseBody(record.body),
  }
}

export function parseEventCursor(value: unknown): EventCursor {
  if (typeof value !== 'object' || value === null) throw new Error('event cursor must be an object')
  const record = value as { kind?: unknown, seq?: unknown }
  if (record.kind === 'resync') return { kind: 'resync' }
  if (record.kind === 'seq') {
    if (typeof record.seq !== 'number') throw new Error('seq cursor requires seq')
    return { kind: 'seq', seq: eventCursorSeq(record.seq) }
  }
  throw new Error('event cursor kind must be seq or resync')
}
