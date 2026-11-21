import { createHash, randomUUID } from 'node:crypto'
import { accessSync, closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import type { DeliveryState, FrozenSendSnapshot, NativeDeliveryPort, NativeDeliveryResult, QuoteRef, SendCommand } from '@exodus/protocol'
import { MAX_DISPATCH_ATTEMPTS } from '@exodus/protocol'
import {
  acquireDispatchLease, beginSubmit, dispatchableStates, HostNativeDelivery,
  mirrorDelivery, readDelivery, sendDeliveryMatch, settleRoomDeliveryCancellation, type DeliveryRow,
} from './delivery-port.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import { bindingBySession, getBinding, mainBindingForBot, managedBindingBySession } from './bindings.ts'
import { assertForkAudience, forkExecutionConfig, parseForkCutPoint, validateForkExecutionOverride } from './fork-session.ts'
import { getBot, readSettings, requireActiveBot } from './identity.ts'
import { resolveFileRefPath, resolveSendCwd } from './path.ts'
import { assertQuoteAudience, verifyQuoteMessageRefs } from './rich-ui-views.ts'
import { requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import {
  assertWorkDeliveryAuthority, recheckInheritedEventPaths, responsibleDeliveryBotId, settleRejectedWorkDelivery,
} from './send-authority.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'
import { turnSnapshot } from './turn-bindings.ts'
import { getWorkItem } from './work-items.ts'
import { listAuthorizedWorkspaceRoots } from './workspace-roots-schema.ts'

export type AcceptSendInput = {
  readonly requestId: string
  readonly botId: string
  readonly bindingId?: string
  readonly targetTurn?: number
  readonly text: string
  readonly cwd?: string | null
  readonly fileRefs?: readonly { readonly path: string }[]
  readonly mode?: 'queue' | 'steer'
  readonly executionOverride?: SendCommand['executionOverride']
  readonly quoteRefs?: readonly QuoteRef[]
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
  const override = input.executionOverride
  return digestStableJson({
    botId: input.botId,
    bindingId: input.bindingId ?? null,
    targetTurn: input.targetTurn ?? null,
    text: input.text.trim(),
    cwd: input.cwd === undefined ? '__inherit__' : input.cwd,
    fileRefs: (input.fileRefs ?? []).map(ref => ref.path),
    mode: input.mode ?? 'queue',
    ...(override === undefined ? {} : { executionOverride: {
      providerId: override.providerId, modelId: override.modelId, effort: override.effort ?? null,
    } }),
    ...(input.quoteRefs?.length ? { quoteRefs: input.quoteRefs } : {}),
  })
}

function authorizedRoots(store: HostStore, baseRoot: string | undefined): string[] {
  const extra = listAuthorizedWorkspaceRoots(store)
  return baseRoot === undefined ? extra : [baseRoot, ...extra]
}

function readBotDefaultCwd(store: HostStore, botId: string): string | null {
  const cols = store.db.prepare('PRAGMA table_info(bots)').all() as { name: string }[]
  if (!cols.some(col => col.name === 'default_cwd')) return null
  const row = store.db.prepare('SELECT default_cwd FROM bots WHERE bot_id = ?').get(botId) as { default_cwd: string | null } | undefined
  return row?.default_cwd ?? null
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
  if (input.executionOverride !== undefined && getAcceptedRequest(store, input.requestId) === undefined) {
    requireSendBinding(store, input)
    await validateForkExecutionOverride(native, input.executionOverride)
  }
  const verifiedQuotes = input.quoteRefs?.length && getAcceptedRequest(store, input.requestId) === undefined ? await verifyQuoteMessageRefs(store, native, input.quoteRefs) : undefined
  const accepted = store.transact(() => prepareSend(store, native, workspaceRoot, input, verifiedQuotes))
  return reconcileAccepted(store, port, accepted)
}

export async function reconcileSend(
  store: HostStore,
  native: NativeRuntime,
  requestId: string,
  port: NativeDeliveryPort = new HostNativeDelivery(store, native),
): Promise<AcceptedSend> {
  const current = getAcceptedRequest(store, requestId)
  if (current === undefined) throw invalid(`request "${requestId}" is not accepted`)
  return reconcileAccepted(store, port, current)
}

function reconcileAccepted(store: HostStore, port: NativeDeliveryPort, current: AcceptedSend): Promise<AcceptedSend> {
  if (current.deliveryState !== 'pending_dispatch' && current.deliveryState !== 'unknown_pending_reconcile') return Promise.resolve(current)
  const row = store.db.prepare(`
    SELECT o.delivery_id FROM accepted_requests r JOIN outbox o ON ${sendDeliveryMatch} WHERE r.request_id = ?
  `).get(current.requestId) as { delivery_id: string } | undefined
  if (row === undefined) throw invalid('accepted request has no delivery')
  return dispatchOrReconcile(store, port, row.delivery_id)
}

const dispatches = new WeakMap<HostStore, Map<string, Promise<AcceptedSend>>>()

export function dispatchOrReconcile(
  store: HostStore, port: NativeDeliveryPort, deliveryId: string,
): Promise<AcceptedSend> {
  let active = dispatches.get(store)
  if (active === undefined) { active = new Map(); dispatches.set(store, active) }
  const previous = active.get(deliveryId)
  if (previous !== undefined) return previous
  const pending = dispatchOwned(store, port, deliveryId).finally(() => active.delete(deliveryId))
  active.set(deliveryId, pending)
  return pending
}

export async function drainDispatches(store: HostStore, ids?: readonly string[]): Promise<void> {
  const active = dispatches.get(store)
  if (active === undefined) return
  await Promise.allSettled(ids === undefined ? [...active.values()] : ids.map(id => active.get(id)))
}

export async function recoverPendingRequests(store: HostStore, native: NativeRuntime): Promise<void> {
  const port = new HostNativeDelivery(store, native)
  const rows = store.db.prepare(`SELECT delivery_id, room_cancel_requested FROM outbox WHERE delivery_state IN ${dispatchableStates}
    ORDER BY created_at`).all() as { delivery_id: string, room_cancel_requested: number }[]
  for (const row of rows) {
    if (row.room_cancel_requested === 1) {
      await settleRoomDeliveryCancellation(store, native, row.delivery_id)
      continue
    }
    if (workBlocksDispatch(store, row.delivery_id)) continue
    try { await dispatchOrReconcile(store, port, row.delivery_id) }
    catch { /* The persisted unknown/rejected state is authoritative; never reset to queued. */ }
  }
  if (readSettings(store).globalEmergencyStop) return
  const sessions = store.db.prepare(`
    SELECT DISTINCT b.dsh_session_id FROM session_bindings b
    LEFT JOIN bots ON bots.bot_id = COALESCE(b.bot_id, b.caller_bot_id)
    LEFT JOIN work_items w ON w.work_item_id = b.work_item_id
    JOIN outbox o ON o.binding_id = b.binding_id
    WHERE b.status = 'active' AND bots.lifecycle_state = 'active' AND o.delivery_state = 'native_accepted'
      AND (b.room_id IS NULL OR (EXISTS (SELECT 1 FROM rooms r WHERE r.room_id = b.room_id AND r.lifecycle_state = 'active')
        AND EXISTS (SELECT 1 FROM room_members rm WHERE rm.room_id = b.room_id AND rm.bot_id = b.bot_id AND rm.status = 'active')))
      AND (b.work_item_id IS NULL OR (w.cancel_requested = 0 AND w.status IN ('running', 'waiting_user')
        AND EXISTS (SELECT 1 FROM work_attempts a WHERE a.attempt_id = w.active_attempt_id
          AND a.dsh_session_id = b.dsh_session_id)))
  `).all() as { dsh_session_id: string }[]
  for (const session of sessions) await native.resumePendingSession(session.dsh_session_id)
}

function workBlocksDispatch(store: HostStore, deliveryId: string): boolean {
  const row = store.db.prepare(`
    SELECT w.cancel_requested AS cancel_requested, w.status AS status
    FROM outbox o JOIN session_bindings b ON b.binding_id = o.binding_id
    LEFT JOIN work_items w ON w.work_item_id = b.work_item_id WHERE o.delivery_id = ?
  `).get(deliveryId) as { cancel_requested: number | null, status: string | null } | undefined
  if (row?.status === null || row?.status === undefined) return false
  return row.cancel_requested === 1 || row.status === 'cancelled' || row.status === 'unknown_pending_reconcile'
}

async function dispatchOwned(
  store: HostStore,
  port: NativeDeliveryPort,
  deliveryId: string,
): Promise<AcceptedSend> {
  const { delivery, leased } = store.transact(() => acquireDispatchLease(store, deliveryId))
  if (!leased) return deliveryView(delivery)
  const evidence = await port.reconcile({
    dshSessionId: delivery.dsh_session_id,
    nativeRequestId: delivery.native_request_id,
    payloadDigest: delivery.payload_digest,
  })
  if (evidence.kind !== 'not_accepted') return recordOutcome(store, delivery, evidence)
  if (delivery.text.length === 0) return recordOutcome(store, delivery, { kind: 'unknown' })
  if (delivery.retry_count >= MAX_DISPATCH_ATTEMPTS) {
    return recordOutcome(store, delivery, { kind: 'rejected', reason: 'dispatch attempts exhausted' })
  }
  const delay = delivery.next_attempt_at - Date.now()
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
  const snapshot = JSON.parse(delivery.snapshot_json) as FrozenSendSnapshot
  try {
    const binding = getBinding(store, delivery.binding_id)
    if (binding.roomId !== null) {
      requireActiveRoom(store, binding.roomId)
      requireActiveRoomMember(store, binding.roomId, binding.botId!)
      if (binding.status !== 'active') throw denied('Room binding is closed')
    }
    assertWorkDeliveryAuthority(store, binding, delivery.dsh_session_id)
    recheckClaim(store, snapshot, responsibleDeliveryBotId(store, binding))
  } catch (error) {
    settleRejectedWorkDelivery(store, delivery, error)
    return recordOutcome(store, delivery, { kind: 'rejected', reason: String(error) })
  }
  if (!beginSubmit(store, delivery)) return currentDeliveryView(store, delivery)
  const submitted = await port.submit({
    deliveryId,
    bindingId: delivery.binding_id,
    dshSessionId: delivery.dsh_session_id,
    nativeRequestId: delivery.native_request_id,
    payloadDigest: delivery.payload_digest,
    snapshot,
    text: delivery.text,
    mode: delivery.mode,
  })
  return recordOutcome(store, delivery, submitted)
}

export function snapshotForNativeRequest(
  store: HostStore,
  sessionId: string,
  nativeRequestId: string,
): { requestId: string, snapshot: FrozenSendSnapshot } | undefined {
  const row = store.db.prepare(
    `SELECT request_id, snapshot_json FROM outbox WHERE dsh_session_id = ? AND native_request_id = ?
      AND room_cancel_requested = 0 AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')`,
  ).get(sessionId, nativeRequestId) as { request_id: string, snapshot_json: string } | undefined
  if (row === undefined) return undefined
  return { requestId: row.request_id, snapshot: JSON.parse(row.snapshot_json) as FrozenSendSnapshot }
}

function prepareSend(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: AcceptSendInput,
  verifiedQuotes?: ReadonlySet<string>,
): AcceptedSend {
  const digest = callerPayloadDigest(input)
  const existing = store.db.prepare(
    'SELECT * FROM accepted_requests WHERE request_id = ?',
  ).get(input.requestId) as RequestRow | undefined
  if (existing !== undefined) {
    if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
    return toAccepted(store, existing)
  }
  const settings = readSettings(store)
  if (settings.globalEmergencyStop) throw denied('global emergency stop is active')
  const bot = requireActiveBot(store, input.botId)
  assertQuoteAudience(store, input.quoteRefs, [bot.botId], undefined, verifiedQuotes)
  const text = input.text.trim()
  if (text.length === 0) throw invalid('send text is required')
  const binding = requireSendBinding(store, input)
  const mode = input.mode ?? 'queue'
  const snapshot = freezeSnapshot(store, native, workspaceRoot, input, bot, binding, mode)
  const nativeRequestId = input.requestId
  const now = Date.now()
  store.db.prepare(`
    INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at, execution_overridden
    ) VALUES (?, ?, ?, ?, ?, ?, 'accepted', 'pending_dispatch', ?, NULL, 0, 0, ?, ?, ?)
  `).run(
    input.requestId, digest, binding.bindingId, JSON.stringify(snapshot), text, mode,
    nativeRequestId, now, now, Number(mode === 'queue' && input.executionOverride !== undefined),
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
    requestId: input.requestId, bindingId: binding.bindingId, dshSessionId: binding.dshSessionId,
    nativeRequestId, snapshot, deliveryState: 'pending_dispatch', receiptRef: null,
  }
}

function freezeSnapshot(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: AcceptSendInput,
  bot: ReturnType<typeof requireActiveBot>,
  binding: ReturnType<typeof requireSendBinding>,
  mode: 'queue' | 'steer',
): FrozenSendSnapshot {
  const override = input.executionOverride
  if (mode === 'steer') {
    const turn = native.currentTurn(binding.dshSessionId)
    if (turn === null || input.targetTurn !== turn) throw denied('Steer target Turn is no longer current')
    const active = turnSnapshot(store, binding.dshSessionId, turn)
    if (active === undefined) throw denied('explicit Steer requires an active Turn freeze')
    if (input.cwd !== undefined || (input.fileRefs?.length ?? 0) > 0) throw denied('Steer cannot change execution resources')
    if (override !== undefined && (override.providerId !== active.providerId || override.modelId !== active.modelId
      || (override.effort ?? null) !== active.effort)) throw denied('Steer cannot change the active Turn execution config')
    return {
      ...active,
      bindingId: binding.bindingId,
      steerTargetTurn: turn,
    }
  }
  const execution = override
    ?? (binding.kind === 'bot_fork' ? forkExecutionConfig(store, binding) : undefined)
    ?? botExecutionConfig(bot)
  const roots = authorizedRoots(store, workspaceRoot)
  const rawCwd = input.cwd === undefined ? (binding.cwd ?? readBotDefaultCwd(store, bot.botId)) : input.cwd
  const cwd = resolveSendCwd(roots, rawCwd)
  const fileRefs = (input.fileRefs ?? []).map(ref => {
    const path = resolveFileRefPath(roots, cwd, ref.path)
    return { path, version: fileDigest(readResource(path)) }
  })
  return {
    providerId: execution.providerId,
    modelId: execution.modelId,
    effort: execution.effort ?? null,
    cwd,
    fileRefs,
    bindingId: binding.bindingId,
    coordinatorRoleVersion: null,
    workspaceRoot: workspaceRoot ?? null,
  }
}

function botExecutionConfig(bot: ReturnType<typeof requireActiveBot>) {
  const { readinessState, defaultProviderId: providerId, defaultModelId: modelId, defaultEffort: effort } = bot
  if (readinessState !== 'ready' || providerId === null || modelId === null) throw denied('bot model is unavailable')
  return { providerId, modelId, effort }
}

/** Old native context remains replayable only while its resource paths stay authorized. */
export function recheckHistoryAccess(
  store: HostStore, sessionId: string, events: readonly { type: string, seq?: number, data?: unknown }[] = [],
): void {
  recheckTurnBindings(store, sessionId)
  const binding = managedBindingBySession(store, sessionId)
  if (binding?.kind !== 'bot_fork' || binding.parentBindingId === null || binding.workItemId === null) return
  const parent = getBinding(store, binding.parentBindingId)
  assertForkAudience(store, parent, getWorkItem(store, binding.workItemId))
  const cut = parseForkCutPoint(binding.cutPointRef)
  recheckTurnBindings(store, parent.dshSessionId, cut?.cutTurn ?? null)
  recheckInheritedEventPaths(events, cut?.cutSeq ?? -1, resourcePolicies.get(store)?.())
}

function recheckTurnBindings(store: HostStore, sessionId: string, maxTurn: number | null = null): void {
  const rows = maxTurn === null
    ? store.db.prepare('SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id=?').all(sessionId) as { snapshot_json: string }[]
    : store.db.prepare('SELECT snapshot_json FROM turn_bindings WHERE dsh_session_id=? AND turn<=?').all(sessionId, maxTurn) as { snapshot_json: string }[]
  for (const row of rows) {
    const snapshot = JSON.parse(row.snapshot_json) as FrozenSendSnapshot
    const roots = authorizedRoots(store, resourcePolicies.get(store)?.())
    if (snapshot.cwd !== null) resolveSendCwd(roots, snapshot.cwd)
    for (const ref of snapshot.fileRefs) {
      const path = resolveFileRefPath(roots, snapshot.cwd, ref.path)
      if (path !== ref.path) throw denied('historical resource path is no longer authorized')
      try { accessSync(path, constants.R_OK) } catch { throw denied('historical resource access cannot be verified; native replay blocked') }
    }
  }
}

export function recheckClaim(
  store: HostStore,
  snapshot: FrozenSendSnapshot,
  botId: string | null,
) {
  const settings = readSettings(store)
  if (settings.globalEmergencyStop) throw denied('global emergency stop is active')
  if (botId === null) throw denied('managed binding is missing botId')
  const bot = getBot(store, botId)
  if (bot.lifecycleState !== 'active') throw denied(`bot "${botId}" is not active`)
  const roots = authorizedRoots(store, resourcePolicies.get(store)?.())
  if (snapshot.cwd !== null) resolveSendCwd(roots, snapshot.cwd)
  return snapshot.fileRefs.map(ref => {
    const resolved = resolveFileRefPath(roots, snapshot.cwd, ref.path)
    if (resolved !== ref.path) throw denied('frozen resource path changed')
    const bytes = readResource(resolved)
    if (fileDigest(bytes) !== ref.version) throw denied('frozen file reference version no longer matches')
    return { ...ref, bytes }
  })
}

function requireSendBinding(store: HostStore, input: AcceptSendInput) {
  const binding = input.bindingId === undefined ? requireMainBinding(store, input.botId) : getBinding(store, input.bindingId)
  if (input.executionOverride !== undefined && binding.kind !== 'bot_fork') throw denied('executionOverride is only permitted on bot_fork bindings')
  if (binding.botId !== input.botId || binding.status !== 'active') throw denied('binding is not active for this Bot')
  if (binding.kind !== 'bot_main' && binding.kind !== 'bot_fork') throw denied('this binding accepts work only through its causal owner')
  return binding
}

function requireMainBinding(store: HostStore, botId: string) {
  const binding = mainBindingForBot(store, botId)
  if (binding === undefined) throw denied(`bot "${botId}" has no Main session binding`)
  if (binding.status !== 'active') throw denied(`binding "${binding.bindingId}" is not active`)
  return binding
}

function recordOutcome(store: HostStore, delivery: DeliveryRow, result: NativeDeliveryResult): AcceptedSend {
  const state = result.kind === 'accepted' ? 'native_accepted'
    : result.kind === 'rejected' ? 'rejected' : 'unknown_pending_reconcile'
  const receiptRef = result.kind === 'accepted' ? result.receiptRef : null
  const { delivery_id: deliveryId, request_id: requestId, lease_version: version } = delivery
  return store.transact(() => {
    const updated = store.db.prepare(`
      UPDATE outbox SET delivery_state = ?, receipt_ref = ?, text = CASE WHEN ? THEN '' ELSE text END, updated_at = ?
      WHERE delivery_id = ? AND lease_version = ? AND delivery_state IN ${dispatchableStates} RETURNING *
    `).get(state, receiptRef, state === 'unknown_pending_reconcile' ? 0 : 1, Date.now(), deliveryId, version) as DeliveryRow | undefined
    if (updated !== undefined) {
      mirrorDelivery(store, deliveryId, version)
      if (receiptRef === null) store.appendEvent('send/delivery-state', { requestId, deliveryId, deliveryState: state })
      else store.appendEvent('send/native-accepted', { requestId, deliveryId, receiptRef })
      return deliveryView(updated)
    }
    if (receiptRef !== null) {
      const retained = store.db.prepare(`
        UPDATE outbox SET receipt_ref = ?, updated_at = ?
        WHERE delivery_id = ? AND lease_version = ? AND receipt_ref IS NULL
          AND (delivery_state = 'cancelled' OR room_cancel_requested = 1)
      `).run(receiptRef, Date.now(), deliveryId, version + 1)
      if (retained.changes !== 0) mirrorDelivery(store, deliveryId, version + 1)
      // The event retains receipt evidence even when permanent deletion has purged the private rows.
      store.appendEvent('send/late-native-receipt', { requestId, deliveryId, receiptRef })
    }
    return currentDeliveryView(store, delivery, receiptRef)
  })
}

function currentDeliveryView(store: HostStore, delivery: DeliveryRow, receiptRef: string | null = null): AcceptedSend {
  // Permanent deletion removes the row after retiring its lease.
  return deliveryView(readDelivery(store, delivery.delivery_id)
    ?? { ...delivery, delivery_state: 'cancelled', receipt_ref: receiptRef })
}

function deliveryView(row: DeliveryRow): AcceptedSend {
  return {
    requestId: row.request_id, bindingId: row.binding_id, dshSessionId: row.dsh_session_id,
    nativeRequestId: row.native_request_id, snapshot: JSON.parse(row.snapshot_json) as FrozenSendSnapshot,
    deliveryState: row.delivery_state, receiptRef: row.receipt_ref,
  }
}

export function readResource(path: string): Buffer {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw invalid('file reference is not a regular file')
      return readFileSync(fd)
    } finally { closeSync(fd) }
  } catch {
    throw invalid(`file reference "${path}" is not readable`)
  }
}

function fileDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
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
