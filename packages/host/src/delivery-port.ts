import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { NativeDeliveryPort, NativeDeliveryResult, NativeDeliverySubmit } from '@exodus/protocol'
import { digestStableJson } from './digest.ts'
import { denied, HostError } from './errors.ts'
import { runTrustedNative, type NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

/** Initial attempt plus at most three persisted retries. */
export const MAX_DISPATCH_ATTEMPTS = 4

export class HostNativeDelivery implements NativeDeliveryPort {
  constructor(
    private readonly store: HostStore,
    private readonly native: NativeRuntime,
  ) {}

  async submit(input: NativeDeliverySubmit): Promise<NativeDeliveryResult> {
    try {
      const intent = this.intent(input.dshSessionId, input.nativeRequestId, input.payloadDigest)
      if (intent === undefined || intent.delivery_id !== input.deliveryId || intent.binding_id !== input.bindingId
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
    if (this.intent(input.dshSessionId, input.nativeRequestId, input.payloadDigest) === undefined) return { kind: 'rejected', reason: 'reconcile target does not match the durable Host intent' }
    const found = await this.native.lookupRequest(input.dshSessionId, input.nativeRequestId)
    if (found.kind === 'accepted') return { kind: 'accepted', receiptRef: found.receiptRef }
    if (found.kind === 'absent') return { kind: 'not_accepted', evidence: found.evidence }
    return { kind: 'unknown' }
  }

  private intent(sessionId: string, requestId: string, digest: string) {
    return this.store.db.prepare('SELECT delivery_id,binding_id,text,mode,snapshot_json FROM outbox WHERE dsh_session_id=? AND native_request_id=? AND payload_digest=?')
      .get(sessionId, requestId, digest) as { delivery_id: string, binding_id: string, text: string, mode: string, snapshot_json: string } | undefined
  }
}

export function acquireDispatchLease(store: HostStore, requestId: string): {
  readonly deliveryId: string
  readonly retryCount: number
  readonly leaseVersion: number
  readonly text: string
  readonly nativeRequestId: string
  readonly dshSessionId: string
  readonly bindingId: string
  readonly mode: 'queue' | 'steer'
  readonly snapshotJson: string
  readonly payloadDigest: string
} | 'done' | 'blocked' {
  const row = store.db.prepare(
    `SELECT o.delivery_id, o.retry_count, o.lease_version, o.text, o.native_request_id, o.dsh_session_id,
            o.binding_id, o.mode, o.snapshot_json, o.payload_digest, o.delivery_state
     FROM outbox o WHERE o.request_id = ?`,
  ).get(requestId) as {
    delivery_id: string
    retry_count: number
    lease_version: number
    text: string
    native_request_id: string
    dsh_session_id: string
    binding_id: string
    mode: string
    snapshot_json: string
    payload_digest: string
    delivery_state: string
  } | undefined
  if (row === undefined) throw denied(`outbox "${requestId}" is missing`)
  if (row.delivery_state === 'native_accepted' || row.delivery_state === 'rejected' || row.delivery_state === 'cancelled') {
    return 'done'
  }
  if (row.text.length === 0) return 'blocked'
  const leaseVersion = row.lease_version + 1
  store.db.prepare(
    'UPDATE outbox SET lease_version = ?, updated_at = ? WHERE request_id = ?',
  ).run(leaseVersion, Date.now(), requestId)
  store.db.prepare(
    'UPDATE accepted_requests SET lease_version = ?, updated_at = ? WHERE request_id = ?',
  ).run(leaseVersion, Date.now(), requestId)
  return {
    deliveryId: row.delivery_id,
    retryCount: row.retry_count,
    leaseVersion,
    text: row.text,
    nativeRequestId: row.native_request_id,
    dshSessionId: row.dsh_session_id,
    bindingId: row.binding_id,
    mode: row.mode === 'steer' ? 'steer' : 'queue',
    snapshotJson: row.snapshot_json,
    payloadDigest: row.payload_digest,
  }
}
