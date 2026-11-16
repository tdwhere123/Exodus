import { randomUUID } from 'node:crypto'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { DeliveryState, FrozenSendSnapshot, NativeDeliveryPort } from '@exodus/protocol'
import { acquireDispatchLease, HostNativeDelivery, MAX_DISPATCH_ATTEMPTS } from './delivery-port.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import { bindingBySession, getBinding, mainBindingForBot } from './bindings.ts'
import { getBot, readSettings, requireActiveBot } from './identity.ts'
import { resolveFileRefPath, resolveSendCwd } from './path.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export type AcceptSendInput = {
  readonly requestId: string
  readonly botId: string
  readonly bindingId?: string
  readonly targetTurn?: number
  readonly text: string
  readonly cwd?: string | null
  readonly fileRefs?: readonly { readonly path: string }[]
  readonly mode?: 'queue' | 'steer'
}

export type AcceptedSend = {
  readonly requestId: string
  readonly bindingId: string
  readonly dshSessionId: string
  readonly nativeRequestId: string
  readonly snapshot: FrozenSendSnapshot
  readonly deliveryState: DeliveryState
  readonly receiptRef: string | null
}

type RequestRow = {
  request_id: string
  payload_digest: string
  binding_id: string
  snapshot_json: string
  text: string
  mode: string
  admission_state: string
  delivery_state: string
  native_request_id: string | null
  native_receipt_ref: string | null
  retry_count: number
  lease_version: number
}

export function getAcceptedRequest(store: HostStore, requestId: string): AcceptedSend | undefined {
  const row = store.db.prepare(
    'SELECT * FROM accepted_requests WHERE request_id = ?',
  ).get(requestId) as RequestRow | undefined
  if (row === undefined) return undefined
  return toAccepted(store, row)
}

export function callerPayloadDigest(input: AcceptSendInput): string {
  return digestStableJson({
    botId: input.botId,
    bindingId: input.bindingId ?? null,
    targetTurn: input.targetTurn ?? null,
    text: input.text.trim(),
    cwd: input.cwd === undefined ? null : input.cwd,
    fileRefs: (input.fileRefs ?? []).map(ref => ref.path),
    mode: input.mode ?? 'queue',
  })
}

const resourcePolicies = new WeakMap<HostStore, () => string | undefined>()

/** Current Host authority is separate from the immutable accepted resource identity. */
export function installResourcePolicy(store: HostStore, currentRoot: () => string | undefined): void {
  resourcePolicies.set(store, currentRoot)
}

export async function acceptSend(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: AcceptSendInput,
  port: NativeDeliveryPort = new HostNativeDelivery(store, native),
): Promise<AcceptedSend> {
  if (!resourcePolicies.has(store)) installResourcePolicy(store, () => workspaceRoot)
  const prepared = store.transact(() => prepareSend(store, native, workspaceRoot, input))
  if (prepared.kind === 'existing' && prepared.value.deliveryState === 'native_accepted') {
    return prepared.value
  }
  return dispatchOrReconcile(store, native, port, prepared.value.requestId)
}

export async function reconcileSend(
  store: HostStore,
  native: NativeRuntime,
  requestId: string,
  port: NativeDeliveryPort = new HostNativeDelivery(store, native),
): Promise<AcceptedSend> {
  const current = getAcceptedRequest(store, requestId)
  if (current === undefined) throw invalid(`request "${requestId}" is not accepted`)
  if (current.deliveryState === 'native_accepted' || current.deliveryState === 'rejected' || current.deliveryState === 'cancelled') {
    return current
  }
  return dispatchOrReconcile(store, native, port, requestId)
}

const dispatches = new WeakMap<HostStore, Map<string, Promise<AcceptedSend>>>()

export function dispatchOrReconcile(
  store: HostStore, native: NativeRuntime, port: NativeDeliveryPort, requestId: string,
): Promise<AcceptedSend> {
  let active = dispatches.get(store)
  if (active === undefined) { active = new Map(); dispatches.set(store, active) }
  const previous = active.get(requestId)
  if (previous !== undefined) return previous
  const pending = dispatchOwned(store, native, port, requestId).finally(() => active.delete(requestId))
  active.set(requestId, pending)
  return pending
}

export async function drainDispatches(store: HostStore): Promise<void> {
  await Promise.allSettled([...(dispatches.get(store)?.values() ?? [])])
}

export async function recoverPendingRequests(store: HostStore, native: NativeRuntime): Promise<void> {
  const rows = store.db.prepare("SELECT request_id FROM outbox WHERE delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile') ORDER BY created_at").all() as { request_id: string }[]
  for (const row of rows) {
    try { await reconcileSend(store, native, row.request_id) }
    catch { /* The persisted unknown/rejected state is authoritative; never reset to queued. */ }
  }
  if (readSettings(store).globalEmergencyStop) return
  const sessions = store.db.prepare(`SELECT DISTINCT b.dsh_session_id FROM session_bindings b
    JOIN bots ON bots.bot_id=b.bot_id JOIN outbox o ON o.binding_id=b.binding_id
    WHERE b.status='active' AND bots.lifecycle_state='active' AND o.delivery_state='native_accepted'`).all() as { dsh_session_id: string }[]
  for (const session of sessions) await native.resumePendingSession(session.dsh_session_id)
}

async function dispatchOwned(
  store: HostStore,
  native: NativeRuntime,
  port: NativeDeliveryPort,
  requestId: string,
): Promise<AcceptedSend> {
  const lease = store.transact(() => acquireDispatchLease(store, requestId))
  if (lease === 'done') {
    const done = getAcceptedRequest(store, requestId)
    if (done === undefined) throw invalid(`request "${requestId}" is missing`)
    return done
  }
  if (lease === 'blocked') {
    return recordOutcome(store, requestId, 'unknown_pending_reconcile')
  }
  const snapshot = JSON.parse(lease.snapshotJson) as FrozenSendSnapshot
  const binding = getBinding(store, lease.bindingId)
  const evidence = await port.reconcile({
    dshSessionId: lease.dshSessionId,
    nativeRequestId: lease.nativeRequestId,
    payloadDigest: lease.payloadDigest,
  })
  if (evidence.kind === 'accepted') {
    return store.transact(() => finishAccepted(store, requestId, evidence.receiptRef))
  }
  if (evidence.kind === 'unknown') {
    return recordOutcome(store, requestId, 'unknown_pending_reconcile')
  }
  if (evidence.kind === 'rejected') {
    return recordOutcome(store, requestId, 'rejected')
  }
  if (lease.retryCount >= MAX_DISPATCH_ATTEMPTS) return recordOutcome(store, requestId, 'rejected')
  const retry = store.db.prepare('SELECT next_attempt_at FROM outbox WHERE request_id = ?').get(requestId) as { next_attempt_at: number }
  const delay = retry.next_attempt_at - Date.now()
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
  try { recheckClaim(store, snapshot, binding.botId) }
  catch { return recordOutcome(store, requestId, 'rejected') }
  store.transact(() => {
    store.db.prepare('UPDATE outbox SET retry_count = retry_count + 1, next_attempt_at = ? WHERE request_id = ? AND lease_version = ?').run(Date.now() + 100 * (lease.retryCount + 1) ** 2, requestId, lease.leaseVersion)
    store.db.prepare('UPDATE accepted_requests SET retry_count = retry_count + 1 WHERE request_id = ? AND lease_version = ?').run(requestId, lease.leaseVersion)
  })
  const submitted = await port.submit({
    deliveryId: lease.deliveryId,
    bindingId: lease.bindingId,
    dshSessionId: lease.dshSessionId,
    nativeRequestId: lease.nativeRequestId,
    payloadDigest: lease.payloadDigest,
    snapshot,
    text: lease.text,
    mode: lease.mode,
  })
  if (submitted.kind === 'accepted') {
    return store.transact(() => finishAccepted(store, requestId, submitted.receiptRef))
  }
  return recordOutcome(store, requestId, submitted.kind === 'rejected' ? 'rejected' : 'unknown_pending_reconcile')
}

export function turnSnapshot(
  store: HostStore,
  dshSessionId: string,
  turn: number,
): FrozenSendSnapshot | undefined {
  const row = store.db.prepare(
    'SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id = ? AND turn = ?',
  ).get(dshSessionId, turn) as { snapshot_json: string } | undefined
  if (row === undefined) return undefined
  return JSON.parse(row.snapshot_json) as FrozenSendSnapshot
}

export function latestTurnSnapshot(store: HostStore, dshSessionId: string): FrozenSendSnapshot | undefined {
  const row = store.db.prepare(
    'SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id = ? ORDER BY turn DESC LIMIT 1',
  ).get(dshSessionId) as { snapshot_json: string } | undefined
  if (row === undefined) return undefined
  return JSON.parse(row.snapshot_json) as FrozenSendSnapshot
}

export function bindTurnSnapshot(
  store: HostStore,
  dshSessionId: string,
  turn: number,
  requestId: string,
  snapshot: FrozenSendSnapshot,
): FrozenSendSnapshot {
  const existing = turnSnapshot(store, dshSessionId, turn)
  if (existing !== undefined) return existing
  store.db.prepare(
    'INSERT INTO turn_bindings (dsh_session_id, turn, request_id, snapshot_json) VALUES (?, ?, ?, ?)',
  ).run(dshSessionId, turn, requestId, JSON.stringify(snapshot))
  return snapshot
}

export function snapshotForNativeRequest(
  store: HostStore,
  nativeRequestId: string,
): { requestId: string, snapshot: FrozenSendSnapshot } | undefined {
  const row = store.db.prepare(
    'SELECT request_id, snapshot_json FROM accepted_requests WHERE native_request_id = ?',
  ).get(nativeRequestId) as { request_id: string, snapshot_json: string } | undefined
  if (row === undefined) return undefined
  return { requestId: row.request_id, snapshot: JSON.parse(row.snapshot_json) as FrozenSendSnapshot }
}

function prepareSend(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: AcceptSendInput,
): { kind: 'existing', value: AcceptedSend } | { kind: 'created', value: AcceptedSend } {
  const digest = callerPayloadDigest(input)
  const existing = store.db.prepare(
    'SELECT * FROM accepted_requests WHERE request_id = ?',
  ).get(input.requestId) as RequestRow | undefined
  if (existing !== undefined) {
    if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
    return { kind: 'existing', value: toAccepted(store, existing) }
  }
  const settings = readSettings(store)
  if (settings.globalEmergencyStop) throw denied('global emergency stop is active')
  const bot = requireActiveBot(store, input.botId)
  const text = input.text.trim()
  if (text.length === 0) throw invalid('send text is required')
  const binding = input.bindingId === undefined ? requireMainBinding(store, input.botId) : getBinding(store, input.bindingId)
  if (binding.botId !== input.botId || binding.status !== 'active') throw denied('binding is not active for this Bot')
  if (binding.kind !== 'bot_main' && binding.kind !== 'bot_fork') throw denied('this binding accepts work only through its causal owner')
  const mode = input.mode ?? 'queue'
  const snapshot = freezeSnapshot(store, native, workspaceRoot, input, bot, binding, mode)
  const nativeRequestId = input.requestId
  const now = Date.now()
  store.db.prepare(`
    INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'accepted', 'pending_dispatch', ?, NULL, 0, 0, ?, ?)
  `).run(
    input.requestId, digest, binding.bindingId, JSON.stringify(snapshot), text, mode,
    nativeRequestId, now, now,
  )
  store.db.prepare(`
    INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, snapshot_json, text, mode, delivery_state, receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_dispatch', NULL, 0, 0, ?, ?)
  `).run(
    randomUUID(), input.requestId, binding.bindingId, binding.dshSessionId, nativeRequestId,
    digest, JSON.stringify(snapshot), text, mode, now, now,
  )
  store.appendEvent('send/accepted', { requestId: input.requestId, bindingId: binding.bindingId })
  return {
    kind: 'created',
    value: {
      requestId: input.requestId,
      bindingId: binding.bindingId,
      dshSessionId: binding.dshSessionId,
      nativeRequestId,
      snapshot,
      deliveryState: 'pending_dispatch',
      receiptRef: null,
    },
  }
}

function freezeSnapshot(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: AcceptSendInput,
  bot: ReturnType<typeof requireActiveBot>,
  binding: ReturnType<typeof requireMainBinding>,
  mode: 'queue' | 'steer',
): FrozenSendSnapshot {
  if (mode === 'steer') {
    const turn = native.currentTurn(binding.dshSessionId)
    if (turn === null || input.targetTurn !== turn) throw denied('Steer target Turn is no longer current')
    const active = turnSnapshot(store, binding.dshSessionId, turn)
    if (active === undefined) throw denied('explicit Steer requires an active Turn freeze')
    if (input.cwd !== undefined || (input.fileRefs?.length ?? 0) > 0) throw denied('Steer cannot change execution resources')
    return {
      ...active,
      bindingId: binding.bindingId,
      steerTargetTurn: turn,
    }
  }
  if (bot.readinessState !== 'ready' || bot.defaultProviderId === null || bot.defaultModelId === null) {
    throw denied('bot model is unavailable')
  }
  const cwd = resolveSendCwd(workspaceRoot, input.cwd === undefined ? null : input.cwd)
  const fileRefs = (input.fileRefs ?? []).map(ref => {
    const path = resolveFileRefPath(workspaceRoot, cwd, ref.path)
    return { path, version: fileVersion(path) }
  })
  return {
    providerId: bot.defaultProviderId,
    modelId: bot.defaultModelId,
    effort: bot.defaultEffort,
    cwd,
    fileRefs,
    bindingId: binding.bindingId,
    coordinatorRoleVersion: null,
    workspaceRoot: workspaceRoot ?? null,
  }
}

/** Old native context remains replayable only while its resource paths stay authorized. */
export function recheckHistoryAccess(store: HostStore, sessionId: string): void {
  const rows = store.db.prepare('SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id=?').all(sessionId) as { snapshot_json: string }[]
  for (const row of rows) {
    const snapshot = JSON.parse(row.snapshot_json) as FrozenSendSnapshot
    const currentRoot = resourcePolicies.get(store)?.()
    if (snapshot.cwd !== null) resolveSendCwd(currentRoot, snapshot.cwd)
    for (const ref of snapshot.fileRefs) {
      const path = resolveFileRefPath(currentRoot, snapshot.cwd, ref.path)
      if (path !== ref.path) throw denied('historical resource path is no longer authorized')
      try { accessSync(path, constants.R_OK) } catch { throw denied('historical resource access cannot be verified; native replay blocked') }
    }
  }
}

export function recheckClaim(
  store: HostStore,
  snapshot: FrozenSendSnapshot,
  botId: string | null,
): void {
  const settings = readSettings(store)
  if (settings.globalEmergencyStop) throw denied('global emergency stop is active')
  if (botId === null) throw denied('managed binding is missing botId')
  const bot = getBot(store, botId)
  if (bot.lifecycleState !== 'active') throw denied(`bot "${botId}" is not active`)
  const currentRoot = resourcePolicies.get(store)?.()
  if (snapshot.cwd !== null) resolveSendCwd(currentRoot, snapshot.cwd)
  for (const ref of snapshot.fileRefs) {
    const resolved = resolveFileRefPath(currentRoot, snapshot.cwd, ref.path)
    if (resolved !== ref.path) throw denied('frozen resource path changed')
    const version = fileVersion(ref.path)
    if (version !== ref.version) throw denied('frozen file reference version no longer matches')
  }
}

function requireMainBinding(store: HostStore, botId: string) {
  const binding = mainBindingForBot(store, botId)
  if (binding === undefined) throw denied(`bot "${botId}" has no Main session binding`)
  if (binding.status !== 'active') throw denied(`binding "${binding.bindingId}" is not active`)
  return binding
}

function recordOutcome(store: HostStore, requestId: string, state: 'rejected' | 'unknown_pending_reconcile'): AcceptedSend {
  return store.transact(() => {
    markDelivery(store, requestId, state, null, state === 'rejected')
    store.appendEvent('send/delivery-state', { requestId, deliveryState: state })
    const value = getAcceptedRequest(store, requestId)
    if (value === undefined) throw invalid('accepted request is missing')
    return value
  })
}

function finishAccepted(store: HostStore, requestId: string, receiptRef: string): AcceptedSend {
  markDelivery(store, requestId, 'native_accepted', receiptRef, true)
  store.appendEvent('send/native-accepted', { requestId, receiptRef })
  const accepted = getAcceptedRequest(store, requestId)
  if (accepted === undefined) throw invalid(`request "${requestId}" missing after dispatch`)
  return accepted
}

function markDelivery(
  store: HostStore,
  requestId: string,
  state: DeliveryState,
  receiptRef: string | null,
  clearBody: boolean,
): void {
  store.db.prepare(`
    UPDATE accepted_requests
    SET delivery_state = ?, native_receipt_ref = ?, text = CASE WHEN ? THEN '' ELSE text END, updated_at = ?
    WHERE request_id = ?
  `).run(state, receiptRef, clearBody ? 1 : 0, Date.now(), requestId)
  store.db.prepare(`
    UPDATE outbox
    SET delivery_state = ?, receipt_ref = ?, text = CASE WHEN ? THEN '' ELSE text END, updated_at = ?
    WHERE request_id = ?
  `).run(state, receiptRef, clearBody ? 1 : 0, Date.now(), requestId)
}

function fileVersion(path: string): string {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) throw invalid('file reference is not a regular file')
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch {
    throw invalid(`file reference "${path}" is not readable`)
  }
}

function toAccepted(store: HostStore, row: RequestRow): AcceptedSend {
  const binding = getBinding(store, row.binding_id)
  return {
    requestId: row.request_id,
    bindingId: row.binding_id,
    dshSessionId: binding.dshSessionId,
    nativeRequestId: row.native_request_id ?? row.request_id,
    snapshot: JSON.parse(row.snapshot_json) as FrozenSendSnapshot,
    deliveryState: row.delivery_state as DeliveryState,
    receiptRef: row.native_receipt_ref,
  }
}

export { bindingBySession }
