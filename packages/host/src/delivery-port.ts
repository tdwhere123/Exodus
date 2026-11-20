import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { DeliveryState, NativeDeliveryPort, NativeDeliveryResult, NativeDeliverySubmit } from '@exodus/protocol'
import { digestStableJson } from './digest.ts'
import { denied, HostError } from './errors.ts'
import { runTrustedNative, type NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export const dispatchableStates = "('pending_dispatch', 'unknown_pending_reconcile')"
export const sendDeliveryMatch = 'r.request_id = o.request_id AND r.binding_id = o.binding_id AND r.native_request_id = o.native_request_id'

export class HostNativeDelivery implements NativeDeliveryPort {
  constructor(
    private readonly store: HostStore,
    private readonly native: NativeRuntime,
  ) {}

  async submit(input: NativeDeliverySubmit): Promise<NativeDeliveryResult> {
    try {
      const intent = this.store.db.prepare(`SELECT * FROM outbox WHERE delivery_id = ? AND room_cancel_requested = 0 AND delivery_state IN ${dispatchableStates}`)
        .get(input.deliveryId) as DeliveryRow | undefined
      if (intent === undefined || intent.binding_id !== input.bindingId || intent.dsh_session_id !== input.dshSessionId
        || intent.native_request_id !== input.nativeRequestId || intent.payload_digest !== input.payloadDigest
        || intent.text !== input.text || intent.mode !== input.mode
        || digestStableJson(JSON.parse(intent.snapshot_json)) !== digestStableJson(input.snapshot)) {
        return { kind: 'rejected', reason: 'dispatch does not match the durable Host intent' }
      }
      const receipt = await runTrustedNative(input.nativeRequestId, () => this.native.prompt({
        sessionId: input.dshSessionId,
        requestId: input.nativeRequestId,
        text: input.text,
        mode: input.mode,
      }))
      return { kind: 'accepted', receiptRef: receipt.receiptRef }
    } catch (error) {
      const found = await this.native.lookupRequest(input.dshSessionId, input.nativeRequestId)
      if (found.kind === 'accepted') return { kind: 'accepted', receiptRef: found.receiptRef }
      if (found.kind === 'absent' && (error instanceof HostError || remoteErrorOf(error)?.code === 'session/steer-unavailable')) {
        return { kind: 'rejected', reason: error instanceof Error ? error.message : 'Steer target is unavailable' }
      }
      return { kind: 'unknown' }
    }
  }

  async reconcile(input: {
    readonly dshSessionId: string
    readonly nativeRequestId: string
    readonly payloadDigest: string
  }): Promise<NativeDeliveryResult> {
    const intent = this.store.db.prepare('SELECT 1 FROM outbox WHERE dsh_session_id = ? AND native_request_id = ? AND payload_digest = ?')
      .get(input.dshSessionId, input.nativeRequestId, input.payloadDigest)
    if (intent === undefined) return { kind: 'rejected', reason: 'reconcile target does not match the durable Host intent' }
    const found = await this.native.lookupRequest(input.dshSessionId, input.nativeRequestId)
    if (found.kind === 'accepted') return { kind: 'accepted', receiptRef: found.receiptRef }
    if (found.kind === 'absent') return { kind: 'not_accepted', evidence: found.evidence }
    return { kind: 'unknown' }
  }
}

export type DeliveryRow = {
  delivery_id: string
  request_id: string
  binding_id: string
  dsh_session_id: string
  native_request_id: string
  payload_digest: string
  snapshot_json: string
  text: string
  mode: 'queue' | 'steer'
  retry_count: number
  lease_version: number
  next_attempt_at: number
  delivery_state: DeliveryState
  receipt_ref: string | null
  room_cancel_requested: number
}

export function readDelivery(store: HostStore, deliveryId: string): DeliveryRow | undefined {
  return store.db.prepare('SELECT * FROM outbox WHERE delivery_id = ?').get(deliveryId) as DeliveryRow | undefined
}

export function acquireDispatchLease(store: HostStore, deliveryId: string): { delivery: DeliveryRow, leased: boolean } {
  const current = readDelivery(store, deliveryId)
  if (current === undefined) throw denied(`outbox "${deliveryId}" is missing`)
  const delivery = store.db.prepare(`
    UPDATE outbox SET lease_version = lease_version + 1, updated_at = ?
    WHERE delivery_id = ? AND lease_version = ? AND room_cancel_requested = 0 AND delivery_state IN ${dispatchableStates} RETURNING *
  `).get(Date.now(), deliveryId, current.lease_version) as DeliveryRow | undefined
  if (delivery === undefined) return { delivery: current, leased: false }
  mirrorDelivery(store, deliveryId, delivery.lease_version, current.lease_version)
  return { delivery, leased: true }
}

export function beginSubmit(store: HostStore, delivery: DeliveryRow): boolean {
  return store.transact(() => {
    const now = Date.now()
    const updated = store.db.prepare(`
      UPDATE outbox SET retry_count = retry_count + 1, next_attempt_at = ?, updated_at = ?
      WHERE delivery_id = ? AND lease_version = ? AND room_cancel_requested = 0 AND delivery_state IN ${dispatchableStates}
    `).run(now + 100 * (delivery.retry_count + 1) ** 2, now, delivery.delivery_id, delivery.lease_version)
    if (updated.changes === 0) return false
    mirrorDelivery(store, delivery.delivery_id, delivery.lease_version)
    return true
  })
}

/** A direct send mirrors its own outbox row; sibling deliveries have independent leases. */
export function mirrorDelivery(store: HostStore, deliveryId: string, leaseVersion: number, previousVersion = leaseVersion): void {
  store.db.prepare(`
    UPDATE accepted_requests AS r
    SET delivery_state = o.delivery_state, native_receipt_ref = o.receipt_ref, text = o.text,
        retry_count = o.retry_count, lease_version = o.lease_version, updated_at = o.updated_at
    FROM outbox AS o WHERE o.delivery_id = ? AND o.lease_version = ? AND ${sendDeliveryMatch}
      AND r.lease_version = ?
      AND (r.delivery_state IN ${dispatchableStates} OR r.delivery_state = o.delivery_state OR o.room_cancel_requested = 1)
  `).run(deliveryId, leaseVersion, previousVersion)
  const outbox = store.db.prepare(
    'SELECT delivery_state, receipt_ref, retry_count, lease_version, updated_at, room_cancel_requested FROM outbox WHERE delivery_id = ? AND lease_version = ?',
  ).get(deliveryId, leaseVersion) as {
    delivery_state: DeliveryState, receipt_ref: string | null, retry_count: number, lease_version: number, updated_at: number, room_cancel_requested: number
  } | undefined
  if (outbox === undefined) return
  const room = store.db.prepare(`
    UPDATE room_deliveries
    SET delivery_state = ?, receipt_ref = ?, retry_count = ?, lease_version = ?, updated_at = ?
    WHERE delivery_id = ? AND lease_version = ?
      AND (delivery_state IN ${dispatchableStates} OR delivery_state = ? OR ? = 1)
    RETURNING room_id, room_message_id, delivery_id, recipient_bot_id, delivery_state, receipt_ref
  `).get(
    outbox.delivery_state, outbox.receipt_ref, outbox.retry_count, outbox.lease_version, outbox.updated_at,
    deliveryId, previousVersion, outbox.delivery_state, outbox.room_cancel_requested,
  ) as {
    room_id: string, room_message_id: string, delivery_id: string, recipient_bot_id: string
    delivery_state: DeliveryState, receipt_ref: string | null
  } | undefined
  if (room === undefined) return
  store.appendEvent('room/delivery_updated', {
    roomId: room.room_id, roomMessageId: room.room_message_id, deliveryId: room.delivery_id,
    recipientBotId: room.recipient_bot_id, deliveryState: room.delivery_state, receiptRef: room.receipt_ref,
  })
}

export function requestRoomDeliveryCancellation(store: HostStore, id: string): void {
  const row = store.db.prepare(`UPDATE outbox SET room_cancel_requested = 1,
    delivery_state = CASE WHEN delivery_state = 'pending_dispatch' AND retry_count = 0
      THEN 'cancelled' ELSE 'unknown_pending_reconcile' END, text = '', lease_version = lease_version + 1, updated_at = ?
    WHERE delivery_id = ? AND room_cancel_requested = 0
      AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')
      AND NOT (delivery_state = 'native_accepted' AND EXISTS (
        SELECT 1 FROM turn_bindings t WHERE t.dsh_session_id = outbox.dsh_session_id AND t.request_id = outbox.request_id))
    RETURNING lease_version`).get(Date.now(), id) as { lease_version: number } | undefined
  if (row !== undefined) mirrorDelivery(store, id, row.lease_version, row.lease_version - 1)
}

/** Called only after any local submission for this delivery has settled. */
export async function settleRoomDeliveryCancellation(store: HostStore, native: NativeRuntime, id: string): Promise<void> {
  const row = readDelivery(store, id)
  if (row?.room_cancel_requested !== 1 || row.delivery_state !== 'unknown_pending_reconcile') return
  const { dsh_session_id: sessionId, native_request_id: requestId } = row
  let evidence = await native.lookupInboxRequest(sessionId, requestId)
  for (let attempt = 0; attempt < 2 && evidence.kind === 'queued'; attempt += 1) {
    const { itemId, version, receiptRef } = evidence
    try {
      await runTrustedNative(requestId, () => native.removeQueueItem(sessionId, itemId, version))
      evidence = { kind: 'removed', receiptRef }
    } catch {
      evidence = await native.lookupInboxRequest(sessionId, requestId)
      if (evidence.kind === 'queued' && evidence.itemId === itemId && evidence.version === version) break
    }
  }
  if (evidence.kind === 'queued' || evidence.kind === 'unknown' || (evidence.kind === 'absent' && row.receipt_ref !== null)) return
  const state = evidence.kind === 'claimed' ? 'native_accepted' : 'cancelled'
  const receipt = 'receiptRef' in evidence ? evidence.receiptRef : null
  store.transact(() => {
    const change = store.db.prepare(`UPDATE outbox SET delivery_state = ?, receipt_ref = ?, updated_at = ?
      WHERE delivery_id = ? AND lease_version = ? AND delivery_state = 'unknown_pending_reconcile'`)
      .run(state, receipt, Date.now(), id, row.lease_version)
    if (change.changes !== 0) mirrorDelivery(store, id, row.lease_version)
  })
}
