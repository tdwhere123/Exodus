type Brand<T, Name extends string> = T & { readonly __brand: Name }

export type BotId = Brand<string, 'BotId'>
export type RequestId = Brand<string, 'RequestId'>
export type EventCursorSeq = Brand<number, 'EventCursorSeq'>

function requireNonEmpty(value: string, label: string): string {
  if (value.length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

export function botId(value: string): BotId {
  return requireNonEmpty(value, 'botId') as BotId
}

export function requestId(value: string): RequestId {
  return requireNonEmpty(value, 'requestId') as RequestId
}

export function eventCursorSeq(value: number): EventCursorSeq {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('event cursor seq must be a non-negative integer')
  return value as EventCursorSeq
}
