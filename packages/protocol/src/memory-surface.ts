import type { DataSource } from './data-source.ts'
import type { BotId, ContextSnapshotId, MemoryRef, RequestId, RoomId, SourceRef, WorkItemId } from './ids.ts'
import type { GovernanceAction, GovernanceCapability, GovernanceStatusView } from './memory-governance.ts'
import { parseGovernanceStatusView } from './memory-governance.ts'
import type { GraphSlice, SourceView } from './memory-graph.ts'
import { parseGraphSlice, parseSourceView } from './memory-graph.ts'
import type { SurfacePage, SurfaceReceipt, SurfaceResult } from './surface-result.ts'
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
  readonly governance: GovernanceStatusView
}

export type DeliveredMemoryEntry = {
  readonly memoryRef: MemoryRef
  readonly sourceRef: SourceRef | null
  readonly excerpt: string
}

export type ContextDeliveryView =
  | { readonly status: 'no_request_yet' }
  | {
    readonly status: 'delivered'
    readonly requestId: RequestId
    readonly snapshotId: ContextSnapshotId
    readonly entries: readonly DeliveredMemoryEntry[]
  }

export type MemorySurfacePort = {
  readonly dataSource: DataSource
  listRecent(scope: MemoryScope, limit: number): Promise<SurfaceResult<readonly MemoryItemView[]>>
  search(scope: MemoryScope, query: string, continuation: string | null): Promise<SurfaceResult<SurfacePage<MemoryItemView>>>
  getDetail(memoryRef: MemoryRef): Promise<SurfaceResult<MemoryDetailView>>
  getGraph(scope: MemoryScope, focus: MemoryRef | null): Promise<SurfaceResult<GraphSlice>>
  getContextDelivery(view: ConversationViewRef): Promise<SurfaceResult<ContextDeliveryView>>
  submitGovernance(request: {
    readonly requestId: RequestId
    readonly memoryRef: MemoryRef
    readonly action: GovernanceAction
    readonly note?: string
  }): Promise<SurfaceReceipt<MemoryRef>>
}

export function memoryScopeForView(view: ConversationViewRef): MemoryScope | null {
  if (view.kind === 'worker') return null
  if (view.kind === 'room') return { kind: 'room_shared', roomId: view.roomId }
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

export const parseDeliveredMemoryEntry = typedParser<DeliveredMemoryEntry>(shape({
  memoryRef: nonEmptyString,
  sourceRef: nullable(nonEmptyString),
  excerpt: textString,
}))

export const parseMemoryDetailView = typedParser<MemoryDetailView>(shape({
  memoryRef: nonEmptyString,
  scope: parseMemoryScope,
  body: textString,
  updatedAt: nullable(nonNegInt),
  sources: list(parseSourceView),
  graph: nullable(parseGraphSlice),
  governance: parseGovernanceStatusView,
}))

export function parseContextDeliveryView(value: unknown): ContextDeliveryView {
  const item = object(value)
  if (item.status === 'no_request_yet') {
    shape({ status: literal('no_request_yet') })(value)
    return value as ContextDeliveryView
  }
  if (item.status === 'delivered') {
    shape({
      status: literal('delivered'),
      requestId: nonEmptyString,
      snapshotId: nonEmptyString,
      entries: list(parseDeliveredMemoryEntry),
    })(value)
    return value as ContextDeliveryView
  }
  throw new Error('invalid context delivery view')
}

export type { GovernanceAction, GovernanceCapability, GovernanceStatusView, GraphSlice, SourceView }
