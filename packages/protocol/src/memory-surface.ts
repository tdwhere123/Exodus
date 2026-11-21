import type { DataSource } from './data-source.ts'
import type { BotId, ContextSnapshotId, MemoryRef, NativeRequestId, RequestId, RoomId, SourceRef, WorkItemId } from './ids.ts'
import type { MemoryEngineStatusView, SaveMemoryEngineConfigRequest } from './memory-engine.ts'
import type { GovernanceAction, GovernanceCapability, GovernanceStatusView } from './memory-governance.ts'
import { parseGovernanceStatusView } from './memory-governance.ts'
import type { ExternalSourceView, GraphSlice, SourceView } from './memory-graph.ts'
import { parseGraphSlice, parseSourceView } from './memory-graph.ts'
import type { SurfacePage, SurfaceReceipt, SurfaceResult } from './surface-result.ts'
import { parseSurfaceCompleteness } from './surface-result.ts'
import {
  list,
  literal,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  oneOf,
  shape,
  textString,
  typedParser,
  variant,
} from './validation.ts'

export type MemoryAdminLens =
  | { readonly kind: 'all' }
  | { readonly kind: 'bot', readonly botId: BotId }
  | { readonly kind: 'room_shared', readonly roomId: RoomId }

export type MemoryScope =
  | { readonly kind: 'bot', readonly botId: BotId }
  | { readonly kind: 'room_shared', readonly roomId: RoomId }
  | { readonly kind: 'user_admin', readonly lens: MemoryAdminLens }

export type ConversationViewRef =
  | { readonly kind: 'main' | 'fork', readonly botId: BotId }
  | { readonly kind: 'room', readonly roomId: RoomId }
  | { readonly kind: 'room_member', readonly roomId: RoomId, readonly botId: BotId }
  | { readonly kind: 'worker', readonly workItemId: WorkItemId }

export type MemoryItemView = {
  readonly memoryRef: MemoryRef
  readonly scope: MemoryScope
  readonly excerpt: string
  readonly updatedAt: number | null
  readonly sourceCount: number | null
}

export type MemoryDetailView = {
  readonly memoryRef: MemoryRef
  readonly scope: MemoryScope
  readonly body: string
  readonly updatedAt: number | null
  readonly sources: readonly SourceView[]
  readonly graph: GraphSlice | null
  readonly grantVersion: number | null
  readonly governance: GovernanceStatusView
}

export type MemoryPage = SurfacePage<MemoryItemView> & { readonly grantVersion: number | null }

export type DeliveredMemoryEntry = {
  readonly memoryRef: MemoryRef
  readonly sourceRef: SourceRef | null
  readonly excerpt: string
}

export type ContextDeliveryView =
  | { readonly status: 'no_request_yet' }
  | { readonly status: 'evidence_unavailable', readonly reason: 'request_not_sent' | 'snapshot_not_persisted' | 'interrupted' }
  | {
    readonly status: 'delivered'
    readonly requestId: RequestId
    readonly nativeRequestId: NativeRequestId | null
    readonly snapshotId: ContextSnapshotId
    readonly turn: number | null
    readonly entries: readonly (DeliveredMemoryEntry & {
      readonly scope: MemoryScope
      readonly deliveryRef: string | null
      readonly coverage: { readonly kind: 'full' } |
        { readonly kind: 'partial', readonly deliveredFragments: number, readonly totalFragments: number | null }
    })[]
  }

export type MemorySurfacePort = {
  readonly dataSource: DataSource
  getEngineStatus?(): Promise<SurfaceResult<MemoryEngineStatusView>>
  detectEngine?(): Promise<SurfaceResult<MemoryEngineStatusView>>
  saveEngineConfig?(request: SaveMemoryEngineConfigRequest): Promise<SurfaceResult<MemoryEngineStatusView>>
  listRecent(scope: MemoryScope, limit: number): Promise<SurfaceResult<MemoryPage>>
  search(scope: MemoryScope, query: string, continuation: string | null): Promise<SurfaceResult<MemoryPage>>
  getDetail(memoryRef: MemoryRef): Promise<SurfaceResult<MemoryDetailView>>
  getGraph(scope: MemoryScope, focus: MemoryRef | null): Promise<SurfaceResult<GraphSlice>>
  getSource(scope: MemoryScope, sourceRef: SourceRef): Promise<SurfaceResult<ExternalSourceView>>
  getContextDelivery(view: ConversationViewRef): Promise<SurfaceResult<ContextDeliveryView>>
  submitGovernance(request: {
    readonly requestId: RequestId
    readonly memoryRef: MemoryRef
    readonly action: GovernanceAction
    readonly note?: string
    readonly correction?: { readonly correctedText: string }
  }): Promise<SurfaceReceipt<MemoryRef>>
}

export function memoryScopeForView(view: ConversationViewRef): MemoryScope | null {
  if (view.kind === 'worker') return null
  if (view.kind === 'room' || view.kind === 'room_member') return { kind: 'room_shared', roomId: view.roomId }
  return { kind: 'bot', botId: view.botId }
}

function parseAdminLens(value: unknown): MemoryAdminLens {
  const item = object(value)
  if (item.kind === 'all') {
    shape({ kind: literal('all') })(value)
    return value as MemoryAdminLens
  }
  if (item.kind === 'bot') {
    shape({ kind: literal('bot'), botId: nonEmptyString })(value)
    return value as MemoryAdminLens
  }
  if (item.kind === 'room_shared') {
    shape({ kind: literal('room_shared'), roomId: nonEmptyString })(value)
    return value as MemoryAdminLens
  }
  throw new Error('invalid memory admin lens')
}

export function parseMemoryScope(value: unknown): MemoryScope {
  const item = object(value)
  if (item.kind === 'bot') {
    shape({ kind: literal('bot'), botId: nonEmptyString })(value)
    return value as MemoryScope
  }
  if (item.kind === 'room_shared') {
    shape({ kind: literal('room_shared'), roomId: nonEmptyString })(value)
    return value as MemoryScope
  }
  if (item.kind === 'user_admin') {
    shape({ kind: literal('user_admin'), lens: parseAdminLens })(value)
    return value as MemoryScope
  }
  throw new Error('invalid memory scope')
}

export function parseConversationViewRef(value: unknown): ConversationViewRef {
  const item = object(value)
  if (item.kind === 'main' || item.kind === 'fork') {
    shape({ kind: oneOf(['main', 'fork'] as const, 'conversation view'), botId: nonEmptyString })(value)
    return value as ConversationViewRef
  }
  if (item.kind === 'room') {
    shape({ kind: literal('room'), roomId: nonEmptyString })(value)
    return value as ConversationViewRef
  }
  if (item.kind === 'room_member') {
    shape({ kind: literal('room_member'), roomId: nonEmptyString, botId: nonEmptyString })(value)
    return value as ConversationViewRef
  }
  if (item.kind === 'worker') {
    shape({ kind: literal('worker'), workItemId: nonEmptyString })(value)
    return value as ConversationViewRef
  }
  throw new Error('invalid conversation view')
}

export const parseMemoryItemView = typedParser<MemoryItemView>(shape({
  memoryRef: nonEmptyString,
  scope: parseMemoryScope,
  excerpt: textString,
  updatedAt: nullable(nonNegInt),
  sourceCount: nullable(nonNegInt),
}))

export const parseMemoryPage = typedParser<MemoryPage>(shape({
  items: list(parseMemoryItemView), continuation: nullable(nonEmptyString),
  completeness: parseSurfaceCompleteness, grantVersion: nullable(nonNegInt),
}))

const deliveredMemoryEntry = {
  memoryRef: nonEmptyString,
  sourceRef: nullable(nonEmptyString),
  excerpt: textString,
}
export const parseDeliveredMemoryEntry = typedParser<DeliveredMemoryEntry>(shape(deliveredMemoryEntry))

export const parseMemoryDetailView = typedParser<MemoryDetailView>(shape({
  memoryRef: nonEmptyString,
  scope: parseMemoryScope,
  body: textString,
  updatedAt: nullable(nonNegInt),
  sources: list(parseSourceView),
  graph: nullable(parseGraphSlice),
  grantVersion: nullable(nonNegInt),
  governance: parseGovernanceStatusView,
}))

export const parseContextDeliveryView = typedParser<ContextDeliveryView>(variant('status', {
  no_request_yet: shape({ status: literal('no_request_yet') }),
  evidence_unavailable: shape({
    status: literal('evidence_unavailable'),
    reason: oneOf(['request_not_sent', 'snapshot_not_persisted', 'interrupted'], 'context evidence reason'),
  }),
  delivered: shape({
    status: literal('delivered'), requestId: nonEmptyString, nativeRequestId: nullable(nonEmptyString),
    snapshotId: nonEmptyString, turn: nullable(nonNegInt),
    entries: list(shape({
      ...deliveredMemoryEntry, scope: parseMemoryScope, deliveryRef: nullable(nonEmptyString),
      coverage: variant('kind', {
        full: shape({ kind: literal('full') }),
        partial: typedParser<{ deliveredFragments: number, totalFragments: number | null }>(
          shape({ kind: literal('partial'), deliveredFragments: nonNegInt, totalFragments: nullable(nonNegInt) }),
          value => {
            if (value.totalFragments !== null && value.deliveredFragments >= value.totalFragments) {
              throw new Error('partial coverage must be smaller than the known total')
            }
          },
        ),
      }, 'delivery coverage'),
    })),
  }),
}, 'context delivery status'))

export type { GovernanceAction, GovernanceCapability, GovernanceStatusView, GraphSlice, SourceView }
