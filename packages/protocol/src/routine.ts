import {
  booleanCheck,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  shape,
} from './validation.ts'

export const ROUTINE_SOURCE_KINDS = ['schedule', 'event'] as const

export type RoutineSourceKind = (typeof ROUTINE_SOURCE_KINDS)[number]

export const ROUTINE_TRIGGER_STATUSES = [
  'dispatched',
  'deduped',
  'cooldown',
  'disabled',
  'policy_denied',
  'no_event',
] as const

export type RoutineTriggerStatus = (typeof ROUTINE_TRIGGER_STATUSES)[number]

export type RoutineRecord = {
  readonly routineId: string
  readonly ownerBotId: string
  readonly originBindingId: string
  readonly title: string
  readonly sourceKind: RoutineSourceKind
  readonly triggerSpec: Record<string, unknown>
  readonly policyScope: Record<string, unknown>
  readonly cooldownMs: number
  readonly lastTriggeredAt: number | null
  readonly enabled: boolean
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type RoutineTriggerResult = {
  readonly status: RoutineTriggerStatus
  readonly routineId: string
  readonly dedupeKey: string
  readonly deliveryId: string | null
  readonly reason: string | null
}

const SOURCE_KIND_SET = new Set<string>(ROUTINE_SOURCE_KINDS)
const TRIGGER_STATUS_SET = new Set<string>(ROUTINE_TRIGGER_STATUSES)

export function parseRoutineSourceKind(value: unknown): RoutineSourceKind {
  if (typeof value !== 'string' || !SOURCE_KIND_SET.has(value)) throw new Error('unknown routine source kind')
  return value as RoutineSourceKind
}

export function parseRoutineTriggerStatus(value: unknown): RoutineTriggerStatus {
  if (typeof value !== 'string' || !TRIGGER_STATUS_SET.has(value)) throw new Error('unknown routine trigger status')
  return value as RoutineTriggerStatus
}

const routineRecordShape = shape({
  routineId: nonEmptyString,
  ownerBotId: nonEmptyString,
  originBindingId: nonEmptyString,
  title: nonEmptyString,
  sourceKind: parseRoutineSourceKind,
  triggerSpec: value => { object(value) },
  policyScope: value => { object(value) },
  cooldownMs: nonNegInt,
  lastTriggeredAt: nullable(nonNegInt),
  enabled: booleanCheck,
  version: nonNegInt,
  createdAt: nonNegInt,
  updatedAt: nonNegInt,
})

export function parseRoutineRecord(value: unknown): RoutineRecord {
  routineRecordShape(value)
  return value as RoutineRecord
}

const routineTriggerResultShape = shape({
  status: parseRoutineTriggerStatus,
  routineId: nonEmptyString,
  dedupeKey: nonEmptyString,
  deliveryId: nullable(nonEmptyString),
  reason: nullable(nonEmptyString),
})

export function parseRoutineTriggerResult(value: unknown): RoutineTriggerResult {
  routineTriggerResultShape(value)
  const result = value as RoutineTriggerResult
  if (result.status === 'dispatched' && result.deliveryId === null) {
    throw new Error('dispatched routine trigger requires deliveryId')
  }
  if (result.status !== 'dispatched' && result.status !== 'deduped' && result.deliveryId !== null) {
    throw new Error('non-dispatched routine trigger cannot carry deliveryId')
  }
  return result
}
