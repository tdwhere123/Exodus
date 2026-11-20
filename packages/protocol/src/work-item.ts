import { parseFrozenSendSnapshot, type FrozenSendSnapshot } from './snapshot.ts'
import { parseUsage, type Usage } from './usage.ts'
import {
  booleanCheck,
  list,
  nonEmptyString,
  nonNegInt,
  nullable,
  posInt,
  shape,
  textString,
} from './validation.ts'

export const WORK_ITEM_STATUSES = [
  'open',
  'running',
  'waiting_user',
  'completed',
  'failed',
  'cancelled',
  'unknown_pending_reconcile',
] as const

export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number]

export const WORK_ATTEMPT_STATUSES = [
  'planned',
  'running',
  'waiting_user',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'unknown_pending_reconcile',
] as const

export type WorkAttemptStatus = (typeof WORK_ATTEMPT_STATUSES)[number]

export const WORK_EXECUTOR_KINDS = ['direct_turn', 'ephemeral_worker', 'bot_fork'] as const

export type WorkExecutorKind = (typeof WORK_EXECUTOR_KINDS)[number]

export const WORK_RESULT_DELIVERY_MODES = ['ui_only', 'wake_parent'] as const

export type WorkResultDeliveryMode = (typeof WORK_RESULT_DELIVERY_MODES)[number]

export const WORK_AUDIENCE_SCOPE_KINDS = [
  'bot_private',
  'room_shared',
  'restricted_delegation',
] as const

export type WorkAudienceScope = {
  readonly kind: (typeof WORK_AUDIENCE_SCOPE_KINDS)[number]
  readonly roomId: string | null
  readonly allowedBotIds: readonly string[]
}

export const WORK_DELIVERABLE_REF_KINDS = [
  'file',
  'git_commit',
  'session_message',
  'artifact',
] as const

export type WorkDeliverableRef = {
  readonly kind: (typeof WORK_DELIVERABLE_REF_KINDS)[number]
  readonly ref: string
  readonly label: string | null
  readonly digest: string | null
}

export type WorkAttemptError = {
  readonly code: string
  readonly message: string
  readonly transient: boolean
}

export type WorkItem = {
  readonly workItemId: string
  readonly parentWorkItemId: string | null
  readonly title: string
  readonly goal: string
  readonly acceptanceCriteria: string
  readonly ownerBotId: string
  readonly originBindingId: string
  readonly originMessageId: string | null
  readonly audienceScope: WorkAudienceScope
  readonly activeAttemptId: string | null
  readonly status: WorkItemStatus
  readonly cancelRequested: boolean
  readonly workPendingReview: boolean
  readonly retryBudgetUsed: number
  readonly maxRetries: number
  readonly nextAttemptAt: number | null
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type WorkAttempt = {
  readonly attemptId: string
  readonly workItemId: string
  readonly attemptNo: number
  readonly executorKind: WorkExecutorKind
  readonly bindingId: string | null
  readonly dshSessionId: string | null
  readonly nativeRequestId: string | null
  readonly frozenConfig: FrozenSendSnapshot
  readonly leaseOwnerId: string
  readonly leaseEpoch: number
  readonly retryCount: number
  readonly usage: Usage
  readonly deliverableRefs: readonly WorkDeliverableRef[]
  readonly resultSummary: string | null
  readonly status: WorkAttemptStatus
  readonly error: WorkAttemptError | null
  readonly createdAt: number
  readonly updatedAt: number
}

export const WORK_RESULT_ANCHOR_STATUSES = [
  'completed',
  'failed',
  'cancelled',
  'unknown_pending_reconcile',
] as const

export type WorkResultAnchor = {
  readonly anchorId: string
  readonly workItemId: string
  readonly attemptId: string
  readonly originBindingId: string
  readonly originMessageId: string | null
  readonly summary: string | null
  readonly deliverableRefs: readonly WorkDeliverableRef[]
  readonly status: (typeof WORK_RESULT_ANCHOR_STATUSES)[number]
  readonly deliveryMode: WorkResultDeliveryMode
  readonly createdAt: number
}

const ITEM_STATUS_SET = new Set<string>(WORK_ITEM_STATUSES)
const ATTEMPT_STATUS_SET = new Set<string>(WORK_ATTEMPT_STATUSES)
const EXECUTOR_KIND_SET = new Set<string>(WORK_EXECUTOR_KINDS)
const DELIVERY_MODE_SET = new Set<string>(WORK_RESULT_DELIVERY_MODES)
const AUDIENCE_KIND_SET = new Set<string>(WORK_AUDIENCE_SCOPE_KINDS)
const DELIVERABLE_KIND_SET = new Set<string>(WORK_DELIVERABLE_REF_KINDS)
const ANCHOR_STATUS_SET = new Set<string>(WORK_RESULT_ANCHOR_STATUSES)

const WORK_ITEM_TRANSITIONS: Record<WorkItemStatus, ReadonlySet<WorkItemStatus>> = {
  open: new Set(['running', 'waiting_user', 'completed', 'failed', 'cancelled', 'unknown_pending_reconcile']),
  running: new Set(['open', 'waiting_user', 'completed', 'failed', 'cancelled', 'unknown_pending_reconcile']),
  waiting_user: new Set(['open', 'running', 'completed', 'failed', 'cancelled', 'unknown_pending_reconcile']),
  unknown_pending_reconcile: new Set(['open', 'running', 'waiting_user', 'completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(['running']),
  cancelled: new Set(),
}

const WORK_ATTEMPT_TRANSITIONS: Record<WorkAttemptStatus, ReadonlySet<WorkAttemptStatus>> = {
  planned: new Set(['running', 'waiting_user', 'failed', 'cancelled', 'interrupted', 'unknown_pending_reconcile']),
  running: new Set(['waiting_user', 'completed', 'failed', 'cancelled', 'interrupted', 'unknown_pending_reconcile']),
  waiting_user: new Set(['running', 'completed', 'failed', 'cancelled', 'interrupted', 'unknown_pending_reconcile']),
  unknown_pending_reconcile: new Set(['running', 'waiting_user', 'completed', 'failed', 'cancelled', 'interrupted']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
  interrupted: new Set(),
}

export function isTerminalWorkItemStatus(status: WorkItemStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export function isTerminalWorkAttemptStatus(status: WorkAttemptStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted'
}

export function canTransitionWorkItem(from: WorkItemStatus, to: WorkItemStatus): boolean {
  return WORK_ITEM_TRANSITIONS[from].has(to)
}

export function canTransitionWorkAttempt(from: WorkAttemptStatus, to: WorkAttemptStatus): boolean {
  return WORK_ATTEMPT_TRANSITIONS[from].has(to)
}

export function parseWorkItemStatus(value: unknown): WorkItemStatus {
  if (typeof value !== 'string' || !ITEM_STATUS_SET.has(value)) throw new Error('unknown work item status')
  return value as WorkItemStatus
}

export function parseWorkAttemptStatus(value: unknown): WorkAttemptStatus {
  if (typeof value !== 'string' || !ATTEMPT_STATUS_SET.has(value)) throw new Error('unknown work attempt status')
  return value as WorkAttemptStatus
}

export function parseWorkExecutorKind(value: unknown): WorkExecutorKind {
  if (typeof value !== 'string' || !EXECUTOR_KIND_SET.has(value)) throw new Error('unknown work executor kind')
  return value as WorkExecutorKind
}

export function parseWorkResultDeliveryMode(value: unknown): WorkResultDeliveryMode {
  if (typeof value !== 'string' || !DELIVERY_MODE_SET.has(value)) throw new Error('unknown work result delivery mode')
  return value as WorkResultDeliveryMode
}

const deliverableRefShape = shape({
  kind: value => {
    if (typeof value !== 'string' || !DELIVERABLE_KIND_SET.has(value)) throw new Error('unknown deliverable ref kind')
  },
  ref: nonEmptyString,
  label: nullable(nonEmptyString),
  digest: nullable(nonEmptyString),
})

export function parseWorkDeliverableRef(value: unknown): WorkDeliverableRef {
  deliverableRefShape(value)
  return value as WorkDeliverableRef
}

const audienceScopeShape = shape({
  kind: value => {
    if (typeof value !== 'string' || !AUDIENCE_KIND_SET.has(value)) throw new Error('unknown work audience scope kind')
  },
  roomId: nullable(nonEmptyString),
  allowedBotIds: list(nonEmptyString),
})

export function parseWorkAudienceScope(value: unknown): WorkAudienceScope {
  audienceScopeShape(value)
  const scope = value as WorkAudienceScope
  if (scope.kind === 'room_shared' && scope.roomId === null) {
    throw new Error('room_shared audience requires roomId')
  }
  if (scope.kind === 'bot_private' && scope.roomId !== null) {
    throw new Error('bot_private audience cannot set roomId')
  }
  return scope
}

const attemptErrorShape = shape({
  code: nonEmptyString,
  message: nonEmptyString,
  transient: booleanCheck,
})

function parseWorkAttemptError(value: unknown): WorkAttemptError {
  attemptErrorShape(value)
  return value as WorkAttemptError
}

export function parseMaxRetries(value: unknown): number {
  nonNegInt(value)
  if ((value as number) > 3) throw new Error('maxRetries cannot exceed 3')
  return value as number
}

const workItemShape = shape({
  workItemId: nonEmptyString,
  parentWorkItemId: nullable(nonEmptyString),
  title: nonEmptyString,
  goal: nonEmptyString,
  acceptanceCriteria: textString,
  ownerBotId: nonEmptyString,
  originBindingId: nonEmptyString,
  originMessageId: nullable(nonEmptyString),
  audienceScope: parseWorkAudienceScope,
  activeAttemptId: nullable(nonEmptyString),
  status: parseWorkItemStatus,
  cancelRequested: booleanCheck,
  workPendingReview: booleanCheck,
  retryBudgetUsed: nonNegInt,
  maxRetries: parseMaxRetries,
  nextAttemptAt: nullable(nonNegInt),
  version: nonNegInt,
  createdAt: nonNegInt,
  updatedAt: nonNegInt,
})

export function parseWorkItem(value: unknown): WorkItem {
  workItemShape(value)
  const item = value as WorkItem
  if (item.retryBudgetUsed > item.maxRetries) {
    throw new Error('retryBudgetUsed cannot exceed maxRetries')
  }
  if (item.parentWorkItemId === item.workItemId) {
    throw new Error('workItem cannot reference itself as parent')
  }
  return item
}

const workAttemptShape = shape({
  attemptId: nonEmptyString,
  workItemId: nonEmptyString,
  attemptNo: posInt,
  executorKind: parseWorkExecutorKind,
  bindingId: nullable(nonEmptyString),
  dshSessionId: nullable(nonEmptyString),
  nativeRequestId: nullable(nonEmptyString),
  frozenConfig: parseFrozenSendSnapshot,
  leaseOwnerId: nonEmptyString,
  leaseEpoch: posInt,
  retryCount: parseMaxRetries,
  usage: parseUsage,
  deliverableRefs: list(parseWorkDeliverableRef),
  resultSummary: nullable(textString),
  status: parseWorkAttemptStatus,
  error: nullable(parseWorkAttemptError),
  createdAt: nonNegInt,
  updatedAt: nonNegInt,
})

export function parseWorkAttempt(value: unknown): WorkAttempt {
  workAttemptShape(value)
  return value as WorkAttempt
}

const workResultAnchorShape = shape({
  anchorId: nonEmptyString,
  workItemId: nonEmptyString,
  attemptId: nonEmptyString,
  originBindingId: nonEmptyString,
  originMessageId: nullable(nonEmptyString),
  summary: nullable(textString),
  deliverableRefs: list(parseWorkDeliverableRef),
  status: value => {
    if (typeof value !== 'string' || !ANCHOR_STATUS_SET.has(value)) throw new Error('unknown work result anchor status')
  },
  deliveryMode: parseWorkResultDeliveryMode,
  createdAt: nonNegInt,
})

export function parseWorkResultAnchor(value: unknown): WorkResultAnchor {
  workResultAnchorShape(value)
  return value as WorkResultAnchor
}
