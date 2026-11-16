export const TURN_STATES = [
  'sending',
  'queued',
  'running',
  'waiting_user',
  'stopped',
  'completed',
  'failed',
] as const

export type TurnState = (typeof TURN_STATES)[number]

const FORBIDDEN = new Set(['model_unavailable', 'zero_memory_formed', 'mock_unwired'])

export function parseTurnState(value: unknown): TurnState {
  if (typeof value !== 'string') throw new Error('turn state must be a string')
  if (FORBIDDEN.has(value)) {
    throw new Error(`${value} is not a TurnState`)
  }
  if ((TURN_STATES as readonly string[]).includes(value)) return value as TurnState
  throw new Error(`unknown turn state: ${value}`)
}
