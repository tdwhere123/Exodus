import { parseFrozenSendSnapshot, type FrozenSendSnapshot } from './snapshot.ts'

/** Initial submission plus three retries. */
export const MAX_DISPATCH_ATTEMPTS = 4

export const DELIVERY_STATES = [
  'pending_dispatch',
  'native_accepted',
  'rejected',
  'cancelled',
  'unknown_pending_reconcile',
] as const

export type DeliveryState = (typeof DELIVERY_STATES)[number]

export type NativeDeliveryResult =
  | { readonly kind: 'accepted', readonly receiptRef: string }
  | { readonly kind: 'not_accepted', readonly evidence: string }
  | { readonly kind: 'rejected', readonly reason: string }
  | { readonly kind: 'unknown' }

export type NativeDeliverySubmit = {
  readonly deliveryId: string
  readonly bindingId: string
  readonly dshSessionId: string
  readonly nativeRequestId: string
  readonly payloadDigest: string
  readonly snapshot: FrozenSendSnapshot
  readonly text: string
  readonly mode: 'queue' | 'steer'
}

export type NativeDeliveryPort = {
  submit(input: NativeDeliverySubmit): Promise<NativeDeliveryResult>
  reconcile(input: {
    readonly dshSessionId: string
    readonly nativeRequestId: string
    readonly payloadDigest: string
  }): Promise<NativeDeliveryResult>
}

const STATES = new Set<string>(DELIVERY_STATES)

export function parseDeliveryState(value: unknown): DeliveryState {
  if (typeof value !== 'string' || !STATES.has(value)) throw new Error('unknown delivery state')
  return value as DeliveryState
}

export function parseNativeDeliveryResult(value: unknown): NativeDeliveryResult {
  if (typeof value !== 'object' || value === null) throw new Error('delivery result must be an object')
  const record = value as { kind?: unknown, receiptRef?: unknown, evidence?: unknown, reason?: unknown }
  if (record.kind === 'accepted') {
    if (typeof record.receiptRef !== 'string' || record.receiptRef.length === 0) {
      throw new Error('accepted delivery requires receiptRef')
    }
    return { kind: 'accepted', receiptRef: record.receiptRef }
  }
  if (record.kind === 'not_accepted') {
    if (typeof record.evidence !== 'string' || record.evidence.length === 0) {
      throw new Error('not_accepted delivery requires evidence')
    }
    return { kind: 'not_accepted', evidence: record.evidence }
  }
  if (record.kind === 'rejected') {
    if (typeof record.reason !== 'string' || record.reason.length === 0) {
      throw new Error('rejected delivery requires reason')
    }
    return { kind: 'rejected', reason: record.reason }
  }
  if (record.kind === 'unknown') return { kind: 'unknown' }
  throw new Error('delivery result kind is invalid')
}

export function assertFrozenSnapshot(value: unknown): FrozenSendSnapshot {
  return parseFrozenSendSnapshot(value)
}
