import type { ActionRequiredItem } from './action-required.ts'
import type { SessionBinding } from './binding.ts'
import type { AvatarSpec, BotProfile, BotRecord, WorkspaceSettings } from './bot.ts'
import type { CharterDocumentView } from './charter.ts'
import type { DeliveryState } from './delivery.ts'
import type { AlertCounts, EventPage, HostEventCursor, MainSearchHit, MessageReadState, RoomSearchHit } from './events.ts'
import { requestSchemas, resultParsers } from './host-command-codecs.ts'
import type { ActionId, BindingId, BotId, DeliveryId, RoomId } from './ids.ts'
import type { LifecycleImpact, LifecycleOp, LifecycleOpKind } from './lifecycle.ts'
import type { BotSkillsView, ProviderDirectoryEntry } from './provider-directory.ts'
import type {
  BindingContextUsage, QuoteRef, RichUiActionReceipt, RichUiDatasetPage, RichUiScopeRef, RichUiStateDelta, RichUiView,
} from './rich-ui.ts'
import type {
  RoomBoundedSummary,
  RoomDelivery,
  RoomMember,
  RoomMentionTarget,
  RoomMessage,
  RoomReadState,
  RoomRecipientContextUsage,
  RoomRecord,
  RoomSummaryModelContract,
  RoomTargetError,
} from './room.ts'
import type { RoutineRecord, RoutineSourceKind, RoutineTriggerResult } from './routine.ts'
import type { FrozenSendSnapshot } from './snapshot.ts'
import type { UsageLedgerQuery, UsageLedgerResult } from './usage-ledger.ts'
import type {
  WorkAttempt,
  WorkAudienceScope,
  WorkItem,
  WorkItemStatus,
  WorkResultAnchor,
  WorkResultDeliveryMode,
} from './work-item.ts'

export type BotCreation = {
  name: string
  defaultProviderId?: string | null
  defaultModelId?: string | null
  defaultEffort?: string | null
}
export type AlertsRequest =
  | { readonly bindingId: BindingId }
  | { readonly scopeKind: 'binding', readonly bindingId: BindingId }
  | { readonly scopeKind: 'room', readonly roomId: RoomId }
export type BatchBotCreation = BotCreation & { itemId: string }
export type BatchBotResult = { requestId: string, bots: readonly BotRecord[], failures: readonly { itemId: string, reason: string }[] }
export type SendCommand = {
  requestId: string
  botId: string
  bindingId?: string
  text: string
  cwd?: string | null
  fileRefs?: readonly { path: string }[]
  quoteRefs?: readonly QuoteRef[]
  mode?: 'queue' | 'steer'
  targetTurn?: number
  executionOverride?: { readonly providerId: string, readonly modelId: string, readonly effort?: string | null }
}
export type SendReceipt = { requestId: string, bindingId: string, dshSessionId: string, nativeRequestId: string, snapshot: FrozenSendSnapshot, deliveryState: DeliveryState, receiptRef: string | null }
export type QueueItemView = { itemId: string, target: 'next-turn' | 'next-step', text: string, version: number }
export type QueueSnapshot = {
  readonly sessionId: string
  readonly bindingId: string
  readonly agentStatus: 'idle' | 'running' | 'missing'
  readonly activeTurn: number | null
  readonly remaining: readonly QueueItemView[]
}
export type StopReceipt = { remaining: number, stoppedTurn: null, result: 'idle' | 'cancellation_requested' }
export type ModelEntry = { providerId: string, modelId: string, efforts: readonly string[], defaultEffort: string | null }
export type WorkDispatchReceipt = {
  readonly workItem: WorkItem
  readonly attempt: WorkAttempt
  readonly binding: SessionBinding
  readonly deliveryState: DeliveryState
  readonly receiptRef: string | null
}
export type RoomDetail = { readonly room: RoomRecord; readonly members: readonly RoomMember[] }
export type RoomMemberMutationResult = { readonly room: RoomRecord; readonly member: RoomMember }
export type SendRoomMessageResult =
  | { readonly kind: 'accepted'; readonly message: RoomMessage; readonly deliveries: readonly RoomDelivery[] }
  | { readonly kind: 'rejected_targets'; readonly error: RoomTargetError }
export type CancelRoomDeliveryResult = {
  readonly cancelledDeliveryIds: readonly DeliveryId[]
  readonly alreadyClaimedDeliveryIds: readonly DeliveryId[]
  readonly deliveries: readonly RoomDelivery[]
}
export type RoomMessagesPage = {
  readonly messages: readonly RoomMessage[]
  readonly deliveries: readonly RoomDelivery[]
  readonly readStates: readonly RoomReadState[]
  readonly hasMore: boolean
}
export type RoomContextUsageResult = { readonly roomId: RoomId; readonly recipients: readonly RoomRecipientContextUsage[] }

export type RoomCommandMethod =
  | 'createRoom'
  | 'getRoom'
  | 'listRooms'
  | 'addRoomMember'
  | 'removeRoomMember'
  | 'handoffCoordinator'
  | 'archiveRoom'
  | 'restoreRoom'
  | 'sendRoomMessage'
  | 'cancelRoomDelivery'
  | 'markRoomRead'
  | 'roomMessages'
  | 'roomContextUsage'
  | 'createRoomSummary'

export interface HostCommandRequests {
  catalog: Record<string, never>
  listBots: Record<string, never>
  settings: Record<string, never>
  usageLedger: UsageLedgerQuery
  providerDirectory: Record<string, never>
  botSkills: { botId: string }
  lifecycleImpact: { botId: string }
  lifecycleOp: { botId: string, kind: LifecycleOpKind }
  createBot: BotCreation & {
    requestId: string
    cwd?: string | null
    defaultCwd?: string | null
    systemPrompt?: string | null
    avatarSpec?: AvatarSpec
  }
  batchCreate: { requestId: string, items: readonly BatchBotCreation[], retry?: boolean }
  authorizeCreation: { requestId: string, sessionId: string, delegated: boolean, items: readonly BatchBotCreation[] }
  updateDefaults: { botId: string, expectedVersion: number, defaultProviderId?: string | null, defaultModelId?: string | null, defaultEffort?: string | null }
  updateBotProfile: {
    botId: BotId
    expectedVersion: number
    name?: string
    avatarSpec?: AvatarSpec
    skillFilterPolicy?: string | null
    cwd?: string | null
    defaultCwd?: string | null
    systemPrompt?: string | null
  }
  setBindingCwd: { readonly bindingId: BindingId, readonly cwd: string | null, readonly expectedVersion?: number }
  updateUserProfile: {
    readonly expectedVersion: number | null
    readonly userDisplayName?: string | null
    readonly userAvatarSpec?: AvatarSpec | null
  }
  readCharter: { readonly botId: BotId | null }
  saveCharter: { readonly botId: BotId | null, readonly content: string, readonly expectedVersion: number | null }
  setPrimary: { botId: string, expectedVersion: number }
  send: SendCommand
  reconcile: { requestId: string }
  queue: { bindingId: string }
  editQueued: { bindingId: string, itemId: string, expectedVersion: number, text: string }
  removeQueued: { bindingId: string, itemId: string, expectedVersion: number }
  stop: { bindingId: string, turn: number }
  emergencyStop: { active: boolean, expectedVersion: number }
  archive: { botId: string, successorPrimaryBotId: string | null, expectedVersion: number }
  restore: { botId: string, expectedVersion: number }
  permanentlyDelete: { botId: string, successorPrimaryBotId: string | null, expectedVersion: number, confirmed: true }
  events: { cursor: HostEventCursor }
  markRead: { bindingId: string, state: MessageReadState }
  alerts: AlertsRequest
  searchMain: { query: string }
  searchRoom: { query: string, roomId?: RoomId, limit?: number }
  searchMemory: Record<string, never>
  createWorkItem: {
    requestId: string
    ownerBotId: string
    originBindingId: string
    originMessageId?: string | null
    parentWorkItemId?: string | null
    title: string
    goal: string
    acceptanceCriteria: string
    audienceScope?: WorkAudienceScope
    maxRetries?: number
  }
  listWorkItems: { ownerBotId?: string, originBindingId?: string, status?: WorkItemStatus }
  getWorkItem: { workItemId: string }
  listAttempts: { workItemId: string }
  cancelWorkItem: { workItemId: string, expectedVersion: number, reason?: string }
  dispatchWorker: {
    requestId: string
    workItemId: string
    callerBotId: string
    taskBrief: string
    cwd?: string | null
    fileRefs?: readonly { path: string }[]
    providerId?: string | null
    modelId?: string | null
    effort?: string | null
    deliveryMode?: WorkResultDeliveryMode
  }
  forkSession: {
    requestId: string
    workItemId: string
    sourceBindingId: string
    cutSeq?: number
    cutMessageId?: string | null
    taskBrief: string
    cwd?: string | null
    fileRefs?: readonly { path: string }[]
    providerId?: string | null
    modelId?: string | null
    effort?: string | null
    deliveryMode?: WorkResultDeliveryMode
  }
  mergeWorkResult: { workItemId: string, attemptId: string, deliveryMode?: WorkResultDeliveryMode }
  listActionRequired: { bindingId?: string, workItemId?: string, includeResolved?: boolean }
  respondActionRequired: {
    actionId: string
    expectedVersion: number
    expectedAttemptEpoch?: number | null
    decision: string
    answers?: Record<string, unknown>
    note?: string
  }
  createRoutine: {
    requestId: string
    ownerBotId: string
    originBindingId: string
    title: string
    sourceKind: RoutineSourceKind
    triggerSpec: Record<string, unknown>
    policyScope: Record<string, unknown>
    cooldownMs: number
  }
  listRoutines: { ownerBotId?: string }
  triggerRoutine: { routineId: string, dedupeKey: string, hasNewEvent: boolean, eventPayload?: Record<string, unknown>, occurrenceAt?: number }
  updateRoutine: { routineId: string, expectedVersion: number, enabled: boolean }
  createRoom: { requestId: string, name: string, initialBotIds?: readonly string[], coordinatorBotId?: string }
  getRoom: { roomId: string }
  listRooms: { includeArchived?: boolean }
  addRoomMember: { roomId: string, botId: string, expectedVersion: number }
  removeRoomMember: { roomId: string, botId: string, expectedVersion: number, nextCoordinatorBotId?: BotId | null }
  handoffCoordinator: { roomId: string, nextCoordinatorBotId: string, expectedVersion: number }
  archiveRoom: { roomId: string, expectedVersion: number }
  restoreRoom: { roomId: string, expectedVersion: number }
  sendRoomMessage: {
    requestId: string
    roomId: string
    text: string
    mentions?: readonly RoomMentionTarget[]
    replyToMessageId?: string | null
    cwd?: string | null
    fileRefs?: readonly { path: string }[]
    quoteRefs?: readonly QuoteRef[]
  }
  cancelRoomDelivery: { roomId: string, roomMessageId: string, deliveryId?: string | null }
  markRoomRead: { roomId: string, roomMessageId: string, seenContentVersion: number, seenIsFinal: boolean }
  roomMessages: { roomId: string, afterSeq?: number | null, beforeSeq?: number | null, limit?: number }
  roomContextUsage: { roomId: string, mentionedBotIds?: readonly string[] }
  bindingContextUsage: { bindingId: string }
  richUiViews: { scope: RichUiScopeRef, afterCreatedAt?: number }
  richUiDataset: { viewId: string, itemId: string, offset: number, limit: number, expectedSourceVersion: string }
  richUiSubmit: {
    actionId: ActionId, viewId: string, itemId: string, kind: 'submit' | 'continue',
    stateDelta: RichUiStateDelta, sourceVersion: string | null, actionSchemaVersion: number
  }
  richUiReconcile: { actionId: ActionId }
  createRoomSummary: {
    requestId: string
    roomId: string
    generatorBotId: string
    fromSeq: number
    toSeq: number
    sourceMessageIds: readonly string[]
    sourceVersions: Readonly<Record<string, number>>
    correctionMessageIds?: readonly string[]
    authorityVersion: number
    modelContract: RoomSummaryModelContract
    summaryText: string
  }
}

export interface HostCommandResults {
  catalog: readonly ModelEntry[]
  listBots: readonly BotRecord[]
  settings: WorkspaceSettings
  usageLedger: UsageLedgerResult
  providerDirectory: readonly ProviderDirectoryEntry[]
  botSkills: BotSkillsView
  lifecycleImpact: LifecycleImpact
  lifecycleOp: LifecycleOp | null
  createBot: BotRecord
  batchCreate: BatchBotResult
  authorizeCreation: null
  updateDefaults: BotRecord
  updateBotProfile: BotProfile
  setBindingCwd: SessionBinding
  updateUserProfile: WorkspaceSettings
  readCharter: CharterDocumentView
  saveCharter: CharterDocumentView
  setPrimary: WorkspaceSettings
  send: SendReceipt
  reconcile: SendReceipt
  queue: QueueSnapshot
  editQueued: number
  removeQueued: null
  stop: StopReceipt
  emergencyStop: null
  archive: LifecycleOp
  restore: LifecycleOp
  permanentlyDelete: LifecycleOp
  events: EventPage
  markRead: null
  alerts: AlertCounts
  searchMain: readonly MainSearchHit[]
  searchRoom: readonly RoomSearchHit[]
  searchMemory: never
  createWorkItem: WorkItem
  listWorkItems: readonly WorkItem[]
  getWorkItem: WorkItem
  listAttempts: readonly WorkAttempt[]
  cancelWorkItem: WorkItem
  dispatchWorker: WorkDispatchReceipt
  forkSession: WorkDispatchReceipt
  mergeWorkResult: WorkResultAnchor
  listActionRequired: readonly ActionRequiredItem[]
  respondActionRequired: ActionRequiredItem
  createRoutine: RoutineRecord
  listRoutines: readonly RoutineRecord[]
  triggerRoutine: RoutineTriggerResult
  updateRoutine: RoutineRecord
  createRoom: RoomDetail
  getRoom: RoomDetail
  listRooms: readonly RoomRecord[]
  addRoomMember: RoomMemberMutationResult
  removeRoomMember: RoomMemberMutationResult
  handoffCoordinator: RoomRecord
  archiveRoom: RoomRecord
  restoreRoom: RoomRecord
  sendRoomMessage: SendRoomMessageResult
  cancelRoomDelivery: CancelRoomDeliveryResult
  markRoomRead: RoomReadState
  roomMessages: RoomMessagesPage
  roomContextUsage: RoomContextUsageResult
  bindingContextUsage: BindingContextUsage
  richUiViews: readonly RichUiView[]
  richUiDataset: RichUiDatasetPage
  richUiSubmit: RichUiActionReceipt
  richUiReconcile: RichUiActionReceipt
  createRoomSummary: RoomBoundedSummary
}

export type HostCommandMethod = keyof HostCommandRequests

/** Both live/native and explicitly mock_unwired clients use this typed contract. */
export type ExodusHostPort = {
  readonly dataSource: 'live' | 'mock_unwired'
  request<K extends HostCommandMethod>(method: K, request: HostCommandRequests[K]): Promise<HostCommandResults[K]>
}

export const HOST_COMMAND_METHODS = Object.freeze(Object.keys(requestSchemas) as HostCommandMethod[])

export function parseHostRequest<K extends HostCommandMethod>(method: K, value: unknown): HostCommandRequests[K] {
  const validate = requestSchemas[method]
  if (!Object.hasOwn(requestSchemas, method) || validate === undefined) throw new Error('unknown Host command')
  validate(value)
  if (method === 'send') {
    const request = value as SendCommand
    if (request.mode === 'steer' && request.targetTurn === undefined) throw new Error('Steer requires explicit targetTurn')
    if (request.mode !== 'steer' && request.targetTurn !== undefined) throw new Error('ordinary send cannot target an existing Turn')
  }
  if (method === 'forkSession') {
    const request = value as HostCommandRequests['forkSession']
    if (request.cutSeq === undefined && request.cutMessageId == null) {
      throw new Error('forkSession requires cutSeq or cutMessageId')
    }
  }
  return value as HostCommandRequests[K]
}

export function parseHostResult<K extends HostCommandMethod>(method: K, value: unknown): HostCommandResults[K] {
  const parse = resultParsers[method]
  if (!Object.hasOwn(resultParsers, method) || parse === undefined) throw new Error('unknown Host command')
  parse(value)
  return value as HostCommandResults[K]
}

export function hostPort(
  dataSource: ExodusHostPort['dataSource'],
  invoke: (method: HostCommandMethod, request: unknown) => Promise<unknown>,
): ExodusHostPort {
  return {
    dataSource,
    async request(method, request) {
      return parseHostResult(method, await invoke(method, parseHostRequest(method, request)))
    },
  }
}
