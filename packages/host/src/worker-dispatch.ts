import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import type {
  DeliveryState,
  FrozenSendSnapshot,
  SessionBinding,
  WorkAttempt,
  WorkDispatchReceipt,
  WorkItem,
  WorkResultDeliveryMode,
} from '@exodus/protocol'
import { getBinding, insertBinding } from './bindings.ts'
import { acquireDispatchLease, dispatchableStates, HostNativeDelivery, mirrorDelivery, type DeliveryRow } from './delivery-port.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { resolveFileRefPath, resolveSendCwd } from './path.ts'
import type { HostStore } from './store.ts'
import { EXODUS_WORKER_PRESET_ID } from './worker-preset.ts'
import {
  applyAttemptOutcome, bindAttemptSession, commitAttemptOutcome, getAttempt, getWorkItem, requireDispatchableWork,
} from './work-items.ts'
import { attemptAuthority, compareAttemptAuthority, setWorkStatus, type AttemptAuthority } from './work-item-queries.ts'
import { applyWriteLease } from './workspace-write-gate.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'

export function refuseWakeParent(mode: WorkResultDeliveryMode | undefined): WorkResultDeliveryMode {
  const deliveryMode = mode ?? 'ui_only'
  if (deliveryMode === 'wake_parent') throw invalid('wake_parent delivery is not available')
  return deliveryMode
}

export type DispatchWorkerInput = {
  readonly requestId: string
  readonly workItemId: string
  readonly callerBotId: string
  readonly taskBrief: string
  readonly cwd?: string | null
  readonly fileRefs?: readonly { readonly path: string }[]
  readonly providerId?: string | null
  readonly modelId?: string | null
  readonly effort?: string | null
  readonly deliveryMode?: WorkResultDeliveryMode
  readonly leaseOwnerId?: string
}

type PlannedWorker = {
  readonly workItem: WorkItem
  readonly attempt: WorkAttempt
  readonly binding: SessionBinding
  readonly plannedSessionId: string
  readonly deliveryId: string
  readonly nativeRequestId: string
  readonly payloadDigest: string
  readonly snapshot: FrozenSendSnapshot
}

export async function dispatchWorker(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: DispatchWorkerInput,
): Promise<WorkDispatchReceipt> {
  const taskBrief = input.taskBrief.trim()
  if (taskBrief.length === 0) throw invalid('worker taskBrief is required')
  refuseWakeParent(input.deliveryMode)
  const digest = workerPayloadDigest(input, taskBrief)
  const existing = store.transact(() => findExistingWorkerReceipt(store, input.requestId, digest))
  if (existing !== undefined) return existing

  const caller = requireActiveBot(store, input.callerBotId)
  const resolved = resolveWorkerConfig(workspaceRoot, caller, input)
  const planned = store.transact(() => planWorkerTransaction(store, input, taskBrief, digest, resolved))
  if ('receipt' in planned) return planned.receipt

  let authority = attemptAuthority(planned.workItem, planned.attempt)
  try {
    const created = await native.createWorkerSession({
      sessionId: planned.plannedSessionId,
      cwd: resolved.cwd,
      presetId: EXODUS_WORKER_PRESET_ID,
      writableRoots: resolved.cwd === null ? [] : [resolved.cwd],
    })
    authority = bindAttemptSession(store, authority, {
      bindingId: planned.binding.bindingId,
      dshSessionId: created.sessionId,
      nativeRequestId: planned.nativeRequestId,
    })
    return await submitPlannedBrief(store, native, planned, authority, taskBrief, refuseWakeParent(input.deliveryMode))
  } catch (error) {
    failPlannedAttempt(store, authority, planned.binding.bindingId, planned.deliveryId, error)
    throw error
  }
}

function workerPayloadDigest(input: DispatchWorkerInput, taskBrief: string): string {
  return digestStableJson({
    kind: 'dispatchWorker',
    workItemId: input.workItemId,
    callerBotId: input.callerBotId,
    taskBrief,
    cwd: input.cwd === undefined ? null : input.cwd,
    fileRefs: (input.fileRefs ?? []).map(ref => ref.path),
    providerId: input.providerId ?? null,
    modelId: input.modelId ?? null,
    effort: input.effort ?? null,
    deliveryMode: input.deliveryMode ?? 'ui_only',
  })
}

export type PlannedDispatch = PlannedWorker

export function findExistingDispatchReceipt(store: HostStore, requestId: string, digest: string): WorkDispatchReceipt | undefined {
  return findExistingWorkerReceipt(store, requestId, digest)
}

export function resolveDispatchConfig(
  workspaceRoot: string | undefined,
  bot: ReturnType<typeof requireActiveBot>,
  input: {
    readonly cwd?: string | null
    readonly fileRefs?: readonly { readonly path: string }[]
    readonly providerId?: string | null
    readonly modelId?: string | null
    readonly effort?: string | null
  },
) {
  return resolveWorkerConfig(workspaceRoot, bot, input as DispatchWorkerInput)
}

function findExistingWorkerReceipt(store: HostStore, requestId: string, digest: string): WorkDispatchReceipt | undefined {
  const req = store.db.prepare(
    'SELECT payload_digest, binding_id, delivery_state, native_receipt_ref FROM accepted_requests WHERE request_id = ?',
  ).get(requestId) as { payload_digest: string, binding_id: string, delivery_state: DeliveryState, native_receipt_ref: string | null } | undefined
  if (req === undefined) return undefined
  if (req.payload_digest !== digest) throw payloadConflict(requestId)
  const binding = getBinding(store, req.binding_id)
  const attempt = store.db.prepare(
    'SELECT attempt_id, work_item_id FROM work_attempts WHERE binding_id = ? OR planned_session_id = ? ORDER BY attempt_no DESC LIMIT 1',
  ).get(binding.bindingId, binding.dshSessionId) as { attempt_id: string, work_item_id: string } | undefined
  if (attempt === undefined) throw invalid(`accepted worker request "${requestId}" is missing its attempt`)
  return {
    workItem: getWorkItem(store, attempt.work_item_id),
    attempt: getAttempt(store, attempt.attempt_id),
    binding,
    deliveryState: req.delivery_state,
    receiptRef: req.native_receipt_ref,
  }
}

function resolveWorkerConfig(
  workspaceRoot: string | undefined,
  caller: ReturnType<typeof requireActiveBot>,
  input: DispatchWorkerInput,
) {
  const explicitProvider = emptyToNull(input.providerId)
  const explicitModel = emptyToNull(input.modelId)
  const usingDefaults = explicitProvider === null && explicitModel === null
  if (usingDefaults && (caller.readinessState !== 'ready' || caller.defaultProviderId === null || caller.defaultModelId === null)) {
    throw denied('caller bot model is unavailable')
  }
  const providerId = explicitProvider ?? caller.defaultProviderId
  const modelId = explicitModel ?? caller.defaultModelId
  if (providerId === null || modelId === null) throw denied('worker model is unavailable')
  const effort = input.effort === undefined ? caller.defaultEffort : emptyToNull(input.effort)
  const cwd = resolveSendCwd(workspaceRoot, input.cwd === undefined ? null : input.cwd)
  const fileRefs = (input.fileRefs ?? []).map((ref) => {
    const path = resolveFileRefPath(workspaceRoot, cwd, ref.path)
    return { path, version: sha256File(path) }
  })
  return { providerId, modelId, effort, cwd, fileRefs, workspaceRoot: workspaceRoot ?? null }
}

function planWorkerTransaction(
  store: HostStore,
  input: DispatchWorkerInput,
  taskBrief: string,
  digest: string,
  resolved: ReturnType<typeof resolveWorkerConfig>,
): PlannedWorker | { readonly receipt: WorkDispatchReceipt } {
  const existing = findExistingWorkerReceipt(store, input.requestId, digest)
  if (existing !== undefined) return { receipt: existing }
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  requireActiveBot(store, input.callerBotId)
  const item = getWorkItem(store, input.workItemId)
  requireDispatchableWork(item)
  requireActiveBot(store, item.ownerBotId)
  if (hasDeletedWorkAttribution(store, item.workItemId)) throw denied('work attribution has been deleted')
  getBinding(store, item.originBindingId)

  const now = Date.now()
  const plannedSessionId = randomUUID()
  const attemptNo = nextAttemptInt(store, 'attempt_no', item.workItemId)
  if (attemptNo > 1 && item.retryBudgetUsed >= item.maxRetries) throw denied('retry budget exhausted')
  const leaseEpoch = nextAttemptInt(store, 'lease_epoch', item.workItemId)
  const attemptId = randomUUID()

  if (resolved.cwd !== null) reserveAttemptWriteLease(store, resolved.cwd, attemptId, leaseEpoch)
  const binding = insertBinding(store, {
    kind: 'ephemeral_worker',
    botId: null,
    callerBotId: input.callerBotId,
    workItemId: item.workItemId,
    dshSessionId: plannedSessionId,
    cwd: resolved.cwd,
  })
  const snapshot: FrozenSendSnapshot = {
    providerId: resolved.providerId,
    modelId: resolved.modelId,
    effort: resolved.effort,
    cwd: resolved.cwd,
    fileRefs: resolved.fileRefs,
    bindingId: binding.bindingId,
    coordinatorRoleVersion: null,
    workspaceRoot: resolved.workspaceRoot,
  }
  insertPlannedAttemptRow(store, {
    attemptId,
    workItemId: item.workItemId,
    attemptNo,
    executorKind: 'ephemeral_worker',
    plannedSessionId,
    snapshot,
    leaseOwnerId: input.leaseOwnerId ?? 'exodus-host',
    leaseEpoch,
    now,
  })
  setWorkStatus(store, item, 'running', now, attemptId)

  const deliveryId = randomUUID()
  const nativeRequestId = input.requestId
  insertDeliveryIntent(store, { requestId: input.requestId, deliveryId, bindingId: binding.bindingId, dshSessionId: plannedSessionId, nativeRequestId, digest, snapshot, text: taskBrief, now })
  store.appendEvent('attempt/planned', { workItemId: item.workItemId, attemptId, attemptNo, leaseEpoch })
  store.appendEvent('send/accepted', { requestId: input.requestId, bindingId: binding.bindingId })

  return {
    workItem: getWorkItem(store, item.workItemId),
    attempt: getAttempt(store, attemptId),
    binding,
    plannedSessionId,
    deliveryId,
    nativeRequestId,
    payloadDigest: digest,
    snapshot,
  }
}

export async function submitPlannedBrief(
  store: HostStore,
  native: NativeRuntime,
  planned: PlannedWorker,
  authority: AttemptAuthority,
  taskBrief: string,
  deliveryMode: WorkResultDeliveryMode,
): Promise<WorkDispatchReceipt> {
  const port = new HostNativeDelivery(store, native)
  const { delivery, leased } = store.transact(() => {
    if (!compareAttemptAuthority(store, authority)) throw denied('stale attempt authority')
    return acquireDispatchLease(store, planned.deliveryId)
  })
  if (!leased) {
    return currentWorkerReceipt(store, planned, delivery)
  }
  const result = await port.submit({
    deliveryId: planned.deliveryId,
    bindingId: planned.binding.bindingId,
    dshSessionId: planned.plannedSessionId,
    nativeRequestId: planned.nativeRequestId,
    payloadDigest: planned.payloadDigest,
    snapshot: planned.snapshot,
    text: taskBrief,
    mode: 'queue',
  })
  const updated = store.transact(() => recordWorkerDelivery(store, delivery, result))
  if (result.kind === 'rejected') {
    commitAttemptOutcome(store, {
      authority,
      status: 'failed',
      usage: { kind: 'unknown', reason: 'worker brief delivery rejected' },
      deliverableRefs: [],
      resultSummary: null,
      error: { code: 'WORKER_DISPATCH_REJECTED', message: result.reason, transient: false },
      deliveryMode,
    })
  } else if (result.kind === 'unknown') {
    commitAttemptOutcome(store, {
      authority,
      status: 'unknown_pending_reconcile',
      usage: { kind: 'unknown', reason: 'worker brief delivery outcome unknown' },
      deliverableRefs: [],
      resultSummary: null,
      error: { code: 'WORKER_DISPATCH_UNKNOWN', message: 'native delivery outcome is unknown', transient: true },
      deliveryMode,
    })
  }
  return currentWorkerReceipt(store, planned, updated)
}

export function failPlannedAttempt(store: HostStore, authority: AttemptAuthority, bindingId: string, deliveryId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  store.transact(() => {
    const result = applyAttemptOutcome(store, {
      authority, status: 'failed', usage: { kind: 'unknown', reason: 'native creation failed' },
      deliverableRefs: [], resultSummary: null,
      error: { code: 'NATIVE_CREATION_FAILED', message, transient: false },
    })
    if (!result.applied) return
    store.db.prepare("UPDATE session_bindings SET status = 'closed', version = version + 1 WHERE binding_id = ? AND status = 'active'")
      .run(bindingId)
    store.db.prepare('DELETE FROM turn_bindings WHERE dsh_session_id = (SELECT dsh_session_id FROM session_bindings WHERE binding_id = ?)').run(bindingId)
    const row = store.db.prepare(`UPDATE outbox SET delivery_state = 'rejected', text = '', updated_at = ?
      WHERE delivery_id = ? AND delivery_state IN ${dispatchableStates} RETURNING lease_version`)
      .get(Date.now(), deliveryId) as { lease_version: number } | undefined
    if (row !== undefined) mirrorDelivery(store, deliveryId, row.lease_version)
  })
}

function recordWorkerDelivery(
  store: HostStore,
  delivery: DeliveryRow,
  result: Awaited<ReturnType<HostNativeDelivery['submit']>>,
): DeliveryRow {
  const state: DeliveryState = result.kind === 'accepted' ? 'native_accepted' : result.kind === 'rejected' ? 'rejected' : 'unknown_pending_reconcile'
  const receiptRef = result.kind === 'accepted' ? result.receiptRef : null
  const updated = store.db.prepare(`
    UPDATE outbox SET delivery_state = ?, receipt_ref = ?, text = CASE WHEN ? THEN '' ELSE text END, updated_at = ?
    WHERE delivery_id = ? AND lease_version = ? AND delivery_state IN ${dispatchableStates} RETURNING *
  `).get(state, receiptRef, state === 'unknown_pending_reconcile' ? 0 : 1, Date.now(), delivery.delivery_id, delivery.lease_version) as DeliveryRow | undefined
  if (updated !== undefined) {
    mirrorDelivery(store, delivery.delivery_id, delivery.lease_version)
    if (receiptRef === null) store.appendEvent('send/delivery-state', { requestId: delivery.request_id, deliveryId: delivery.delivery_id, deliveryState: state })
    else store.appendEvent('send/native-accepted', { requestId: delivery.request_id, deliveryId: delivery.delivery_id, receiptRef })
    return updated
  }
  return delivery
}

function currentWorkerReceipt(store: HostStore, planned: PlannedWorker, delivery: DeliveryRow): WorkDispatchReceipt {
  return {
    workItem: getWorkItem(store, planned.workItem.workItemId),
    attempt: getAttempt(store, planned.attempt.attemptId),
    binding: getBinding(store, planned.binding.bindingId),
    deliveryState: delivery.delivery_state,
    receiptRef: delivery.receipt_ref,
  }
}

export function reserveAttemptWriteLease(store: HostStore, cwd: string, ownerId: string, leaseEpoch: number): void {
  const result = applyWriteLease(store, { scopePath: cwd, ownerKind: 'work_attempt', ownerId, leaseEpoch })
  if (!result.acquired) throw denied(`workspace directory "${cwd}" is locked by active writer "${result.conflictOwnerId}"`, {
    conflictOwnerId: result.conflictOwnerId, conflictScope: result.conflictScope,
  })
}

export function insertPlannedAttemptRow(
  store: HostStore,
  input: {
    attemptId: string
    workItemId: string
    attemptNo: number
    executorKind: 'ephemeral_worker' | 'bot_fork'
    plannedSessionId: string
    snapshot: FrozenSendSnapshot
    leaseOwnerId: string
    leaseEpoch: number
    now: number
  },
): void {
  const unused = JSON.stringify({ kind: 'unknown', reason: 'attempt has not reported usage' })
  store.db.prepare(`INSERT INTO work_attempts (
      attempt_id, work_item_id, attempt_no, executor_kind, binding_id, planned_session_id, dsh_session_id,
      native_request_id, frozen_config_json, lease_owner_id, lease_epoch, retry_count, usage_json,
      deliverable_refs_json, result_summary, status, error_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, 0, ?, '[]', NULL, 'planned', NULL, ?, ?)`).run(
    input.attemptId, input.workItemId, input.attemptNo, input.executorKind, input.plannedSessionId,
    JSON.stringify(input.snapshot), input.leaseOwnerId, input.leaseEpoch, unused, input.now, input.now,
  )
}

export function insertDeliveryIntent(
  store: HostStore,
  input: {
    requestId: string
    deliveryId: string
    bindingId: string
    dshSessionId: string
    nativeRequestId: string
    digest: string
    snapshot: FrozenSendSnapshot
    text: string
    now: number
  },
): void {
  const snapshotJson = JSON.stringify(input.snapshot)
  store.db.prepare(`INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'queue', 'accepted', 'pending_dispatch', ?, NULL, 0, 0, ?, ?)`).run(
    input.requestId, input.digest, input.bindingId, snapshotJson, input.text, input.nativeRequestId, input.now, input.now,
  )
  store.db.prepare(`INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, snapshot_json, text, mode, delivery_state, receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queue', 'pending_dispatch', NULL, 0, 0, ?, ?)`).run(
    input.deliveryId, input.requestId, input.bindingId, input.dshSessionId, input.nativeRequestId,
    input.digest, snapshotJson, input.text, input.now, input.now,
  )
}

export function nextAttemptInt(store: HostStore, column: 'attempt_no' | 'lease_epoch', workItemId: string): number {
  const row = store.db.prepare(`SELECT IFNULL(MAX(${column}), 0) AS n FROM work_attempts WHERE work_item_id = ?`).get(workItemId) as { n: number }
  return row.n + 1
}

function emptyToNull(value: string | null | undefined): string | null {
  return value === undefined || value === null || value.length === 0 ? null : value
}

function sha256File(path: string): string {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw invalid('file reference is not a regular file')
      return createHash('sha256').update(readFileSync(fd)).digest('hex')
    } finally { closeSync(fd) }
  } catch { throw invalid(`file reference "${path}" is not readable`) }
}
