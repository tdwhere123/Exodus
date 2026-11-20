import { literal, nonEmptyString, object, posInt, shape } from './validation.ts'

export type MemoryFormationResult =
  | { readonly kind: 'formed', readonly memoryCount: number }
  | { readonly kind: 'zero_memory_formed' }

export type MemoryProcessingState =
  | { readonly state: 'not_submitted' }
  | { readonly state: 'submitted' }
  | { readonly state: 'accepted' }
  | { readonly state: 'processing' }
  | { readonly state: 'completed', readonly formation: MemoryFormationResult }
  | { readonly state: 'failed', readonly reason: string }
  | { readonly state: 'status_unavailable' }
  | { readonly state: 'unknown_pending_reconcile' }

const STATE_ONLY = [
  'not_submitted',
  'submitted',
  'accepted',
  'processing',
  'status_unavailable',
  'unknown_pending_reconcile',
] as const

type StateOnly = (typeof STATE_ONLY)[number]

const STATE_ONLY_SET = new Set<string>(STATE_ONLY)

export function parseMemoryFormationResult(value: unknown): MemoryFormationResult {
  const item = object(value)
  if (item.kind === 'zero_memory_formed') {
    shape({ kind: literal('zero_memory_formed') })(value)
    return value as MemoryFormationResult
  }
  if (item.kind === 'formed') {
    shape({ kind: literal('formed'), memoryCount: posInt })(value)
    return value as MemoryFormationResult
  }
  throw new Error('invalid memory formation result')
}

export function parseMemoryProcessingState(value: unknown): MemoryProcessingState {
  const item = object(value)
  if (item.state === 'completed') {
    shape({ state: literal('completed'), formation: parseMemoryFormationResult })(value)
    return value as MemoryProcessingState
  }
  if (item.state === 'failed') {
    shape({ state: literal('failed'), reason: nonEmptyString })(value)
    return value as MemoryProcessingState
  }
  if (typeof item.state === 'string' && STATE_ONLY_SET.has(item.state)) {
    shape({ state: literal(item.state) })(value)
    return value as MemoryProcessingState & { readonly state: StateOnly }
  }
  throw new Error('invalid memory processing state')
}
