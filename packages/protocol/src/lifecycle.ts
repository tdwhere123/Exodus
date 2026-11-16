export const LIFECYCLE_OP_KINDS = ['archive', 'restore', 'permanent_delete'] as const

export type LifecycleOpKind = (typeof LIFECYCLE_OP_KINDS)[number]

export const CLEANUP_ITEM_KINDS = [
  'dispatch_barrier',
  'claim_barrier',
  'dsh_private_session',
  'dsh_private_attachment',
  'exodus_private_snapshot',
  'exodus_event_redaction',
  'alaya_grants',
  'alaya_private_memory',
  'room_coordinator',
  'room_pending_delivery',
  'room_shared_tombstone',
  'running_work',
] as const

export type CleanupItemKind = (typeof CLEANUP_ITEM_KINDS)[number]

export const CLEANUP_ITEM_STATES = [
  'pending',
  'completed',
  'failed',
  'unwired',
  'unknown_pending_reconcile',
] as const

export type CleanupItemState = (typeof CLEANUP_ITEM_STATES)[number]

export type CleanupItem = {
  readonly kind: CleanupItemKind
  readonly state: CleanupItemState
  readonly detail: string | null
}

export type LifecycleOp = {
  readonly opId: string
  readonly kind: LifecycleOpKind
  readonly botId: string
  readonly version: number
  readonly items: readonly CleanupItem[]
}

const OP_KINDS = new Set<string>(LIFECYCLE_OP_KINDS)
const ITEM_KINDS = new Set<string>(CLEANUP_ITEM_KINDS)
const ITEM_STATES = new Set<string>(CLEANUP_ITEM_STATES)

export function parseLifecycleOpKind(value: unknown): LifecycleOpKind {
  if (typeof value !== 'string' || !OP_KINDS.has(value)) throw new Error('unknown lifecycle op kind')
  return value as LifecycleOpKind
}

export function parseCleanupItemKind(value: unknown): CleanupItemKind {
  if (typeof value !== 'string' || !ITEM_KINDS.has(value)) throw new Error('unknown cleanup item kind')
  return value as CleanupItemKind
}

export function parseCleanupItemState(value: unknown): CleanupItemState {
  if (typeof value !== 'string' || !ITEM_STATES.has(value)) throw new Error('unknown cleanup item state')
  return value as CleanupItemState
}

/** Downstream owners not installed in this card. Do not treat as cleaned. */
export const UNWIRED_LIFECYCLE_CONSUMERS = [
  'alaya_grants',
  'alaya_private_memory',
  'room_coordinator',
  'room_pending_delivery',
  'room_shared_tombstone',
  'running_work',
] as const satisfies readonly CleanupItemKind[]
