import {
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  posInt,
  shape,
} from './validation.ts'

export const ACTION_REQUIRED_KINDS = [
  'native_approval',
  'native_user_question',
  'permission_blocked',
  'config_blocked',
  'reconcile_required',
] as const

export type ActionRequiredKind = (typeof ACTION_REQUIRED_KINDS)[number]

export const ACTION_REQUIRED_STATUSES = [
  'pending',
  'resolved',
  'invalidated',
  'interrupted',
] as const

export type ActionRequiredStatus = (typeof ACTION_REQUIRED_STATUSES)[number]

export type ActionRequiredResolution = {
  readonly outcome: string
  readonly detail: Record<string, unknown> | null
  readonly resolvedAt: number
}

export type ActionRequiredItem = {
  readonly actionId: string
  readonly bindingId: string
  readonly dshSessionId: string | null
  readonly workItemId: string | null
  readonly attemptId: string | null
  readonly attemptEpoch: number | null
  readonly kind: ActionRequiredKind
  readonly nativeRef: string | null
  readonly status: ActionRequiredStatus
  readonly version: number
  readonly summary: string
  readonly payload: Record<string, unknown>
  readonly resolution: ActionRequiredResolution | null
  readonly createdAt: number
  readonly updatedAt: number
}

const KIND_SET = new Set<string>(ACTION_REQUIRED_KINDS)
const STATUS_SET = new Set<string>(ACTION_REQUIRED_STATUSES)

export function parseActionRequiredKind(value: unknown): ActionRequiredKind {
  if (typeof value !== 'string' || !KIND_SET.has(value)) throw new Error('unknown action required kind')
  return value as ActionRequiredKind
}

export function parseActionRequiredStatus(value: unknown): ActionRequiredStatus {
  if (typeof value !== 'string' || !STATUS_SET.has(value)) throw new Error('unknown action required status')
  return value as ActionRequiredStatus
}

const resolutionShape = shape({
  outcome: nonEmptyString,
  detail: nullable(value => { object(value) }),
  resolvedAt: nonNegInt,
})

const actionRequiredShape = shape({
  actionId: nonEmptyString,
  bindingId: nonEmptyString,
  dshSessionId: nullable(nonEmptyString),
  workItemId: nullable(nonEmptyString),
  attemptId: nullable(nonEmptyString),
  attemptEpoch: nullable(posInt),
  kind: parseActionRequiredKind,
  nativeRef: nullable(nonEmptyString),
  status: parseActionRequiredStatus,
  version: nonNegInt,
  summary: nonEmptyString,
  payload: value => { object(value) },
  resolution: nullable(resolutionShape),
  createdAt: nonNegInt,
  updatedAt: nonNegInt,
})

export function parseActionRequiredItem(value: unknown): ActionRequiredItem {
  actionRequiredShape(value)
  const item = value as ActionRequiredItem
  if (item.status === 'pending' && item.resolution !== null) {
    throw new Error('pending action cannot carry resolution')
  }
  if (item.status === 'resolved' && item.resolution === null) {
    throw new Error('resolved action requires resolution')
  }
  return item
}
