import { randomUUID } from 'node:crypto'
import {
  parseRoutineRecord,
  parseRoutineSourceKind,
  parseRoutineTriggerResult,
  type RoutineRecord,
  type RoutineSourceKind,
  type RoutineTriggerResult,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, notFound, payloadConflict, versionConflict } from './errors.ts'
import { getBot, readSettings, requireActiveBot } from './identity.ts'
import type { HostStore } from './store.ts'
import { requireActiveRoom } from './rooms.ts'

const DEFAULT_GRACE_WINDOW_MS = 300_000

export type CreateRoutineInput = {
  readonly requestId: string
  readonly ownerBotId: string
  readonly originBindingId: string
  readonly title: string
  readonly sourceKind: RoutineSourceKind
  readonly triggerSpec: Record<string, unknown>
  readonly policyScope: Record<string, unknown>
  readonly cooldownMs: number
  readonly graceWindowMs?: number
}

export type ListRoutinesFilter = {
  readonly ownerBotId?: string
}

export type EvaluateRoutineTriggerInput = {
  readonly routineId: string
  readonly dedupeKey: string
  readonly hasNewEvent: boolean
  readonly now: number
  readonly occurrenceAt?: number | null
  readonly deliveryId?: string
  readonly eventPayload?: Record<string, unknown>
}

type RoutineRow = {
  routine_id: string
  request_id: string
  payload_digest: string
  owner_bot_id: string
  origin_binding_id: string
  title: string
  source_kind: string
  trigger_spec_json: string
  policy_scope_json: string
  cooldown_ms: number
  grace_window_ms: number
  last_triggered_at: number | null
  enabled: number
  version: number
  created_at: number
  updated_at: number
}

type DispatchRow = {
  dedupe_key: string
  routine_id: string
  occurrence_at: number | null
  delivery_id: string | null
  status: string
  reason: string | null
}

export function createRoutine(store: HostStore, input: CreateRoutineInput): RoutineRecord {
  const title = input.title.trim()
  if (title.length === 0) throw invalid('routine title is required')
  if (!Number.isSafeInteger(input.cooldownMs) || input.cooldownMs < 0) {
    throw invalid('cooldownMs must be a nonnegative integer')
  }
  const graceWindowMs = input.graceWindowMs === undefined ? DEFAULT_GRACE_WINDOW_MS : input.graceWindowMs
  if (!Number.isSafeInteger(graceWindowMs) || graceWindowMs < 0) {
    throw invalid('graceWindowMs must be a nonnegative integer')
  }
  const sourceKind = parseRoutineSourceKind(input.sourceKind)
  const digest = digestStableJson({
    ownerBotId: input.ownerBotId, originBindingId: input.originBindingId, title, sourceKind,
    triggerSpec: input.triggerSpec, policyScope: input.policyScope, cooldownMs: input.cooldownMs, graceWindowMs,
  })
  return store.transact(() => {
    const existing = store.db.prepare(
      'SELECT payload_digest, routine_id FROM routines WHERE request_id = ?',
    ).get(input.requestId) as { payload_digest: string, routine_id: string } | undefined
    if (existing !== undefined) {
      if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
      return getRoutine(store, existing.routine_id)
    }
    requireActiveBot(store, input.ownerBotId)
    const origin = getBinding(store, input.originBindingId)
    if (origin.status !== 'active') throw denied('origin binding is not active')
    if (origin.roomId !== null) requireActiveRoom(store, origin.roomId)
    if (origin.botId !== input.ownerBotId) throw denied('routine origin binding must belong to ownerBotId')
    const now = Date.now()
    const routineId = randomUUID()
    store.db.prepare(`
      INSERT INTO routines (
        routine_id, request_id, payload_digest, owner_bot_id, origin_binding_id, title,
        source_kind, trigger_spec_json, policy_scope_json, cooldown_ms, grace_window_ms,
        last_triggered_at, enabled, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, ?, ?)
    `).run(
      routineId, input.requestId, digest, input.ownerBotId, input.originBindingId, title,
      sourceKind, JSON.stringify(input.triggerSpec), JSON.stringify(input.policyScope),
      input.cooldownMs, graceWindowMs, now, now,
    )
    store.appendEvent('routine/created', { routineId })
    return getRoutine(store, routineId)
  })
}

export function getRoutine(store: HostStore, routineId: string): RoutineRecord {
  const row = store.db.prepare('SELECT * FROM routines WHERE routine_id = ?').get(routineId) as RoutineRow | undefined
  if (row === undefined) throw notFound('routine', routineId)
  return readRoutine(row)
}

export function listRoutines(store: HostStore, filter: ListRoutinesFilter = {}): RoutineRecord[] {
  const rows = filter.ownerBotId === undefined
    ? store.db.prepare('SELECT * FROM routines ORDER BY created_at ASC, routine_id ASC').all() as RoutineRow[]
    : store.db.prepare(
      'SELECT * FROM routines WHERE owner_bot_id = ? ORDER BY created_at ASC, routine_id ASC',
    ).all(filter.ownerBotId) as RoutineRow[]
  return rows.map(readRoutine)
}

export function updateRoutine(
  store: HostStore,
  routineId: string,
  expectedVersion: number,
  enabled: boolean,
): RoutineRecord {
  return store.transact(() => {
    const row = requireRoutineRow(store, routineId)
    if (row.version !== expectedVersion) throw versionConflict('routine', expectedVersion, row.version)
    if (enabled) {
      const origin = getBinding(store, row.origin_binding_id)
      if (origin.roomId !== null) requireActiveRoom(store, origin.roomId)
    }
    store.db.prepare(
      'UPDATE routines SET enabled = ?, version = version + 1, updated_at = ? WHERE routine_id = ?',
    ).run(enabled ? 1 : 0, Date.now(), routineId)
    store.appendEvent('routine/updated', { routineId, enabled })
    return getRoutine(store, routineId)
  })
}

export function evaluateRoutineTrigger(store: HostStore, input: EvaluateRoutineTriggerInput): RoutineTriggerResult {
  if (input.dedupeKey.trim().length === 0) throw invalid('dedupeKey is required')
  return store.transact(() => {
    const row = requireRoutineRow(store, input.routineId)
    if (!input.hasNewEvent) return triggerResult('no_event', input, null, 'no new event')
    if (row.enabled !== 1) return triggerResult('disabled', input, null, 'routine is disabled')
    try {
      requireActiveBot(store, row.owner_bot_id)
    } catch {
      return triggerResult('policy_denied', input, null, 'owner bot is not active')
    }
    if (readSettings(store).globalEmergencyStop) {
      return triggerResult('policy_denied', input, null, 'global emergency stop is active')
    }
    const origin = getBinding(store, row.origin_binding_id)
    if (origin.status !== 'active') {
      return triggerResult('policy_denied', input, null, 'origin binding is not active')
    }
    if (origin.roomId !== null && store.db.prepare("SELECT 1 FROM rooms WHERE room_id = ? AND lifecycle_state = 'active'").get(origin.roomId) === undefined) {
      return triggerResult('policy_denied', input, null, 'origin Room is not active')
    }
    const mismatch = matchStoredContract(row, input.eventPayload)
    if (mismatch !== null) return triggerResult('policy_denied', input, null, mismatch)
    const prior = store.db.prepare(
      'SELECT * FROM routine_occurrences WHERE routine_id = ? AND dedupe_key = ?',
    ).get(input.routineId, input.dedupeKey) as DispatchRow | undefined
    if (prior !== undefined) {
      return triggerResult('deduped', input, prior.delivery_id, 'dedupe key already recorded')
    }
    const occurrenceAt = input.occurrenceAt === undefined ? null : input.occurrenceAt
    if (occurrenceAt !== null) {
      if (!Number.isSafeInteger(occurrenceAt) || occurrenceAt < 0) throw invalid('occurrenceAt must be a nonnegative integer')
      if (input.now - occurrenceAt > row.grace_window_ms) {
        insertDispatch(store, input, occurrenceAt, null, 'missed', 'occurrence exceeded grace window and was marked missed')
        return triggerResult(
          'policy_denied',
          input,
          null,
          'occurrence exceeded grace window and was marked missed',
        )
      }
    }
    if (row.last_triggered_at !== null && input.now - row.last_triggered_at < row.cooldown_ms) {
      return triggerResult('cooldown', input, null, 'routine is in cooldown')
    }
    const deliveryId = persistRoutineDelivery(store, row, input)
    insertDispatch(store, input, occurrenceAt, deliveryId, 'dispatched', null)
    store.db.prepare(
      'UPDATE routines SET last_triggered_at = ?, updated_at = ? WHERE routine_id = ?',
    ).run(input.now, Date.now(), input.routineId)
    return triggerResult('dispatched', input, deliveryId, null)
  })
}

function requireRoutineRow(store: HostStore, routineId: string): RoutineRow {
  const row = store.db.prepare('SELECT * FROM routines WHERE routine_id = ?').get(routineId) as RoutineRow | undefined
  if (row === undefined) throw notFound('routine', routineId)
  return row
}

function matchStoredContract(row: RoutineRow, payload: Record<string, unknown> | undefined): string | null {
  const spec = JSON.parse(row.trigger_spec_json) as Record<string, unknown>
  const policy = JSON.parse(row.policy_scope_json) as Record<string, unknown>
  for (const key of ['source', 'type', 'kind', 'event', 'cron']) {
    if (Object.hasOwn(spec, key) && (typeof spec[key] !== 'string' || payload?.[key] !== spec[key])) {
      return 'event does not match trigger spec'
    }
  }
  const allowed = policy.allowedBotIds
  if (Array.isArray(allowed) && (typeof payload?.botId !== 'string' || !allowed.includes(payload.botId))) {
    return 'event is outside policy scope'
  }
  return null
}

function persistRoutineDelivery(store: HostStore, row: RoutineRow, input: EvaluateRoutineTriggerInput): string {
  if (input.deliveryId !== undefined) return input.deliveryId
  const origin = getBinding(store, row.origin_binding_id)
  const bot = getBot(store, row.owner_bot_id)
  const snapshot = JSON.stringify({
    providerId: bot.defaultProviderId ?? 'unavailable',
    modelId: bot.defaultModelId ?? 'unavailable',
    effort: bot.defaultEffort,
    cwd: origin.cwd,
    fileRefs: [],
    bindingId: origin.bindingId,
    coordinatorRoleVersion: null,
    workspaceRoot: null,
  })
  const deliveryId = randomUUID()
  const requestId = `routine:${input.routineId}:${input.dedupeKey}`
  const now = Date.now()
  const text = JSON.stringify({ routineId: input.routineId, dedupeKey: input.dedupeKey, eventPayload: input.eventPayload ?? {} })
  store.db.prepare(`INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'queue', 'accepted', 'pending_dispatch', ?, NULL, 0, 0, ?, ?)`).run(
    requestId, requestId, origin.bindingId, snapshot, text, requestId, now, now,
  )
  store.db.prepare(`INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, snapshot_json, text, mode, delivery_state, receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queue', 'pending_dispatch', NULL, 0, 0, ?, ?)`).run(
    deliveryId, requestId, origin.bindingId, origin.dshSessionId, requestId,
    requestId, snapshot, text, now, now,
  )
  return deliveryId
}

function insertDispatch(
  store: HostStore,
  input: EvaluateRoutineTriggerInput,
  occurrenceAt: number | null,
  deliveryId: string | null,
  status: string,
  reason: string | null,
): void {
  store.db.prepare(`
    INSERT INTO routine_occurrences (
      dedupe_key, routine_id, occurrence_at, delivery_id, status, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(input.dedupeKey, input.routineId, occurrenceAt, deliveryId, status, reason, Date.now())
}

function triggerResult(
  status: RoutineTriggerResult['status'],
  input: EvaluateRoutineTriggerInput,
  deliveryId: string | null,
  reason: string | null,
): RoutineTriggerResult {
  return parseRoutineTriggerResult({
    status,
    routineId: input.routineId,
    dedupeKey: input.dedupeKey,
    deliveryId,
    reason,
  })
}

function readRoutine(row: RoutineRow): RoutineRecord {
  return parseRoutineRecord({
    routineId: row.routine_id,
    ownerBotId: row.owner_bot_id,
    originBindingId: row.origin_binding_id,
    title: row.title,
    sourceKind: row.source_kind,
    triggerSpec: JSON.parse(row.trigger_spec_json),
    policyScope: JSON.parse(row.policy_scope_json),
    cooldownMs: row.cooldown_ms,
    lastTriggeredAt: row.last_triggered_at,
    enabled: row.enabled === 1,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}
