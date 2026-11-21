import { parseDataSource, type DataSource } from './data-source.ts'
import type { RequestId } from './ids.ts'
import { list, literal, nonEmptyString, nullable, object, oneOf, shape, typedParser, variant } from './validation.ts'

export const SURFACE_UNAVAILABLE_REASONS = [
  'alaya_not_configured',
  'alaya_not_connected',
  'service_unavailable',
  'version_mismatch',
  'transport_error',
] as const
export type SurfaceUnavailableReason = (typeof SURFACE_UNAVAILABLE_REASONS)[number]
export const parseSurfaceUnavailableReason = oneOf(SURFACE_UNAVAILABLE_REASONS, 'surface unavailable reason')

export const SURFACE_COMPLETENESS = ['complete', 'partial', 'unknown'] as const
export type SurfaceCompleteness = (typeof SURFACE_COMPLETENESS)[number]
export const parseSurfaceCompleteness = oneOf(SURFACE_COMPLETENESS, 'surface completeness')

export const SURFACE_INVALIDATION_KINDS = [
  'import_scan',
  'import_batch',
  'memory_scope',
  'governance_request',
] as const
export type SurfaceInvalidationKind = (typeof SURFACE_INVALIDATION_KINDS)[number]

export type SurfaceResult<T> =
  | { readonly status: 'ok', readonly dataSource: DataSource, readonly value: T }
  | { readonly status: 'unavailable', readonly dataSource: DataSource, readonly reason: SurfaceUnavailableReason }
  | { readonly status: 'denied', readonly dataSource: DataSource, readonly reason: string }

export type SurfacePage<T> = {
  readonly items: readonly T[]
  readonly continuation: string | null
  readonly completeness: SurfaceCompleteness
}

export type SurfaceReceipt<TRef> =
  | { readonly status: 'accepted', readonly dataSource: DataSource, readonly requestId: RequestId, readonly ref: TRef }
  | { readonly status: 'rejected', readonly dataSource: DataSource, readonly requestId: RequestId, readonly reason: string }
  | { readonly status: 'unknown_pending_reconcile', readonly dataSource: DataSource, readonly requestId: RequestId }

export type SurfaceInvalidation = {
  readonly kind: SurfaceInvalidationKind
  readonly targetId: string
}

export const parseSurfaceInvalidation = typedParser<SurfaceInvalidation>(shape({
  kind: oneOf(SURFACE_INVALIDATION_KINDS, 'invalidation kind'),
  targetId: nonEmptyString,
}))

export function parseSurfaceResult<T>(parseValue: (value: unknown) => T): (value: unknown) => SurfaceResult<T> {
  return value => {
    const item = object(value)
    if (item.status === 'ok') {
      shape({ status: literal('ok'), dataSource: parseDataSource, value: v => { parseValue(v) } })(value)
    } else if (item.status === 'unavailable') {
      shape({
        status: literal('unavailable'),
        dataSource: parseDataSource,
        reason: parseSurfaceUnavailableReason,
      })(value)
    } else if (item.status === 'denied') {
      shape({ status: literal('denied'), dataSource: parseDataSource, reason: nonEmptyString })(value)
    } else {
      throw new Error('invalid surface result status')
    }
    return value as SurfaceResult<T>
  }
}

export function parseSurfacePage<T>(parseItem: (value: unknown) => T): (value: unknown) => SurfacePage<T> {
  return typedParser<SurfacePage<T>>(shape({
    items: list(v => { parseItem(v) }),
    continuation: nullable(nonEmptyString),
    completeness: parseSurfaceCompleteness,
  }))
}

export function parseSurfaceReceipt<TRef>(parseRef: (value: unknown) => TRef): (value: unknown) => SurfaceReceipt<TRef> {
  return typedParser<SurfaceReceipt<TRef>>(variant('status', {
    accepted: shape({
      status: literal('accepted'),
      dataSource: parseDataSource,
      requestId: nonEmptyString,
      ref: v => { parseRef(v) },
    }),
    rejected: shape({
      status: literal('rejected'),
      dataSource: parseDataSource,
      requestId: nonEmptyString,
      reason: nonEmptyString,
    }),
    unknown_pending_reconcile: shape({
      status: literal('unknown_pending_reconcile'),
      dataSource: parseDataSource,
      requestId: nonEmptyString,
    }),
  }, 'surface receipt status'))
}
