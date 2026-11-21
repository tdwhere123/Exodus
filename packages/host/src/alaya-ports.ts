import type {
  BotId,
  CleanupItem,
  ContextAuthorizationPort,
  ContextDeliveryEvidence,
  ContextDeliveryView,
  ConversationViewRef,
  ExternalSourceView,
  LifecycleOpKind,
  MemoryRef,
  MemoryScope,
  RoomId,
  SourceRef,
  SourceView,
} from '@exodus/protocol'

export type AlayaWorkspaceId = `exodus_bot_${string}` | `exodus_room_${string}`

export function botAlayaWorkspaceId(botId: string): AlayaWorkspaceId {
  return `exodus_bot_${botId}`
}

export function roomAlayaWorkspaceId(roomId: string): AlayaWorkspaceId {
  return `exodus_room_${roomId}`
}

export type AlayaCapturedAuthor =
  | { readonly kind: 'user' }
  | { readonly kind: 'bot', readonly botId: BotId, readonly botName?: string }
  | { readonly kind: 'worker', readonly workItemId: string, readonly publisherBotId: BotId }

export type AlayaSourceAdmissionRecord = {
  readonly sourceRef: SourceRef
  readonly sourceVersion: number
  readonly contentDigest: string
  readonly channel: 'main' | 'room' | 'fork' | 'import'
  readonly containerId: string
  readonly messageId: string
  readonly author: AlayaCapturedAuthor
  readonly audienceScope: 'agent_private' | 'room_shared' | 'user_imported'
  readonly ownerBotId: BotId | null
  readonly roomId: RoomId | null
  readonly observerBotIds: readonly BotId[]
  readonly alayaWorkspaceId: AlayaWorkspaceId
  readonly alayaSourceId: string | null
  readonly alayaRootId: string | null
  readonly occurrenceId: string
  readonly excerptText: string
}

export type AlayaRecallCandidate = {
  readonly workspaceId: AlayaWorkspaceId
  readonly memoryRef: MemoryRef
  readonly excerpt: string
  readonly body?: string
  readonly updatedAt: number | null
  readonly sourceRefs: readonly SourceRef[]
  readonly deliveryId: string | null
  readonly originGroup?: 'user_stated' | 'bot_understanding' | 'shared_knowledge'
}

export type AlayaGraphNeighborRaw = {
  readonly memoryId: string
  readonly edgeType: string
  readonly direction: 'inbound' | 'outbound'
  readonly edgeId: string
}

export interface AlayaProcessBridge {
  isEnabled(): boolean
  captureRound(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly container: { readonly scope: string, readonly id: string }
    readonly messages: readonly {
      readonly messageId: string
      readonly position: number
      readonly role: 'user' | 'assistant'
      readonly content: string
      readonly completeness: 'complete' | 'excerpt'
      readonly fidelity: 'original_bytes' | 'normalized' | 'unknown'
    }[]
    readonly closesTail?: boolean
  }): Promise<{
    readonly admittedCount: number
    readonly replayedCount: number
    readonly messageSources: readonly {
      readonly messageId: string
      readonly sourceId: string
      readonly rootId: string
      readonly contentDigest: string
      readonly occurrenceId: string
    }[]
  }>
  recall(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly query: string
    readonly maxResults?: number
    readonly continuation?: string | null
  }): Promise<{
    readonly deliveryId: string | null
    readonly items: readonly AlayaRecallCandidate[]
    readonly continuation: string | null
    readonly completeness: 'complete' | 'partial' | 'unknown'
  }>
  openPointer(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly memoryId: string
  }): Promise<{
    readonly body: string
    readonly updatedAt: number | null
    readonly evidenceRefs: readonly string[]
  } | null>
  exploreGraph(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly memoryId: string
  }): Promise<readonly AlayaGraphNeighborRaw[]>
  reportContextUsage(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly deliveryId: string
    readonly usageState: 'used' | 'skipped' | 'not_applicable'
    readonly usedObjectIds?: readonly string[]
  }): Promise<void>
  proposeAndAcceptCorrection(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly memoryId: string
    readonly correctedText: string
    readonly reason: string
  }): Promise<{ readonly accepted: boolean, readonly reason?: string }>
  proposeAndAcceptRetire(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly memoryId: string
    readonly reason: string
  }): Promise<{ readonly accepted: boolean, readonly reason?: string }>
  purgeBotPrivateWorkspace(botId: string): Promise<{ readonly purged: boolean, readonly detail: string }>
}

export interface AlayaAclKernel {
  readonly contextAuthorizationPort: ContextAuthorizationPort
  admitSource(record: AlayaSourceAdmissionRecord): { readonly grantVersion: number, readonly idempotentReplay: boolean }
  indexMemoryObject(input: {
    readonly workspaceId: AlayaWorkspaceId
    readonly memoryRef: MemoryRef
    readonly scope: Exclude<MemoryScope, { readonly kind: 'user_admin' }>
    readonly originGroup: 'user_stated' | 'bot_understanding' | 'shared_knowledge'
    readonly excerpt: string
    readonly body: string
    readonly sourceRefs: readonly SourceRef[]
    readonly updatedAt: number | null
  }): void
  canCallerReadSource(caller: { readonly kind: 'owner_admin', readonly scope: MemoryScope } | { readonly kind: 'bot_execution', readonly botId: BotId, readonly roomId: RoomId | null }, sourceRef: SourceRef): boolean
  filterAuthorizedMemories<T extends { readonly workspaceId: AlayaWorkspaceId, readonly memoryRef: MemoryRef, readonly sourceRefs: readonly SourceRef[] }>(
    caller: { readonly kind: 'owner_admin', readonly scope: MemoryScope } | { readonly kind: 'bot_execution', readonly botId: BotId, readonly roomId: RoomId | null },
    candidates: readonly T[],
  ): { readonly allowed: readonly T[], readonly grantVersion: number }
  resolveSourceViews(
    caller: { readonly kind: 'owner_admin', readonly scope: MemoryScope } | { readonly kind: 'bot_execution', readonly botId: BotId, readonly roomId: RoomId | null },
    sourceRefs: readonly SourceRef[],
  ): readonly SourceView[]
  readAuthorizedExternalSource(scope: MemoryScope, ref: SourceRef): ExternalSourceView | null
  revokeSourceGrant(input: { readonly sourceRef: SourceRef, readonly granteeKind: 'bot' | 'room', readonly granteeId: string, readonly reason: string }): number
  delegateWorkExcerpt(input: {
    readonly delegationId: string
    readonly workItemId: string
    readonly callerBotId: BotId
    readonly targetBindingId: string
    readonly sourceRef: SourceRef
    readonly excerptText: string
    readonly restrictedAudience: { readonly kind: 'bot_only', readonly botId: BotId } | { readonly kind: 'room_verified', readonly roomId: RoomId }
  }): void
  recordDeliverySnapshot(evidence: ContextDeliveryEvidence & { readonly bindingId: string, readonly dshSessionId: string, readonly entries: ContextDeliveryView extends { status: 'delivered', entries: infer E } ? E : never }): void
  readContextDelivery(view: ConversationViewRef): ContextDeliveryView
  applyLifecycle(botId: string, kind: LifecycleOpKind, purgePrivate?: (botId: string) => Promise<{ readonly purged: boolean, readonly detail: string }>): Promise<readonly CleanupItem[]>
}
