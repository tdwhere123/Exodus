import type { BotId, RoomId, WorkItemId } from './ids.ts'
import { booleanCheck, list, nonEmptyString, nonNegInt, nullable, shape, textString, typedParser } from './validation.ts'
import { parseWorkItemStatus, type WorkItemStatus } from './work-item.ts'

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

type SuccessorCandidate = { readonly botId: BotId; readonly name: string }
type LifecycleRoom = { readonly roomId: RoomId; readonly name: string }

export type LifecycleImpact = {
  readonly version: number
  readonly isPrimary: boolean
  readonly primaryCandidates: readonly SuccessorCandidate[]
  readonly coordinatorRooms: readonly (LifecycleRoom & {
    readonly version: number
    readonly eligibleSuccessors: readonly SuccessorCandidate[]
  })[]
  readonly memberRooms: readonly LifecycleRoom[]
  readonly activeWorkItems: readonly {
    readonly workItemId: WorkItemId; readonly title: string; readonly status: WorkItemStatus
  }[]
  readonly pendingDeliveryCount: number
  readonly enabledRoutineCount: number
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

export const parseLifecycleOp = typedParser<LifecycleOp>(shape({
  opId: nonEmptyString, botId: nonEmptyString, kind: parseLifecycleOpKind, version: nonNegInt,
  items: list(shape({ kind: parseCleanupItemKind, state: parseCleanupItemState, detail: nullable(textString) })),
}))

const successorCandidates = list(shape({ botId: nonEmptyString, name: nonEmptyString }))
const lifecycleRoom = { roomId: nonEmptyString, name: nonEmptyString }

export const parseLifecycleImpact = typedParser<LifecycleImpact>(shape({
  version: nonNegInt,
  isPrimary: booleanCheck,
  primaryCandidates: successorCandidates,
  coordinatorRooms: list(shape({ ...lifecycleRoom, version: nonNegInt, eligibleSuccessors: successorCandidates })),
  memberRooms: list(shape(lifecycleRoom)),
  activeWorkItems: list(shape({ workItemId: nonEmptyString, title: nonEmptyString, status: parseWorkItemStatus })),
  pendingDeliveryCount: nonNegInt,
  enabledRoutineCount: nonNegInt,
}))

/** Downstream owners not installed in this card. Do not treat as cleaned. */
export const UNWIRED_LIFECYCLE_CONSUMERS = [
  'alaya_grants',
  'alaya_private_memory',
] as const satisfies readonly CleanupItemKind[]
