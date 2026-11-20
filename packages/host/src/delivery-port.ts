import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { DeliveryState, NativeDeliveryPort, NativeDeliveryResult, NativeDeliverySubmit } from '@exodus/protocol'
import { digestStableJson } from './digest.ts'
import { denied, HostError } from './errors.ts'
import { runTrustedNative, type NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

/** Initial attempt plus at most three persisted retries. */
export const MAX_DISPATCH_ATTEMPTS = 4
export const dispatchableStates = "('pending_dispatch', 'unknown_pending_reconcile')"
export const sendDeliveryMatch = 'r.request_id = o.request_id AND r.binding_id = o.binding_id AND r.native_request_id = o.native_request_id'

export class HostNativeDelivery implements NativeDeliveryPort {
  constructor(
    private readonly store: HostStore,
    private readonly native: NativeRuntime,
  ) {}

  async submit(input: NativeDeliverySubmit): Promise<NativeDeliveryResult> {
    try {
      const intent = this.store.db.prepare(`SELECT * FROM outbox WHERE delivery_id = ? AND delivery_state IN ${dispatchableStates}`)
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
}

export function readDelivery(store: HostStore, deliveryId: string): DeliveryRow | undefined {
  return store.db.prepare('SELECT * FROM outbox WHERE delivery_id = ?').get(deliveryId) as DeliveryRow | undefined
}

export function acquireDispatchLease(store: HostStore, deliveryId: string): { delivery: DeliveryRow, leased: boolean } {
  const current = readDelivery(store, deliveryId)
  if (current === undefined) throw denied(`outbox "${deliveryId}" is missing`)
  const delivery = store.db.prepare(`
    UPDATE outbox SET lease_version = lease_version + 1, updated_at = ?
    WHERE delivery_id = ? AND lease_version = ? AND delivery_state IN ${dispatchableStates} RETURNING *
  `).get(Date.now(), deliveryId, current.lease_version) as DeliveryRow | undefined
  if (delivery === undefined) return { delivery: current, leased: false }
  mirrorDelivery(store, deliveryId, delivery.lease_version, current.lease_version)
  return { delivery, leased: true }
}

/** A direct send mirrors its own outbox row; sibling deliveries have independent leases. */
export function mirrorDelivery(store: HostStore, deliveryId: string, leaseVersion: number, previousVersion = leaseVersion): void {
  store.db.prepare(`
    UPDATE accepted_requests AS r
    SET delivery_state = o.delivery_state, native_receipt_ref = o.receipt_ref, text = o.text,
        retry_count = o.retry_count, lease_version = o.lease_version, updated_at = o.updated_at
    FROM outbox AS o WHERE o.delivery_id = ? AND o.lease_version = ? AND ${sendDeliveryMatch}
      AND r.lease_version = ?
      AND (r.delivery_state IN ${dispatchableStates} OR (r.delivery_state = 'cancelled' AND o.delivery_state = 'cancelled'))
  `).run(deliveryId, leaseVersion, previousVersion)
}
