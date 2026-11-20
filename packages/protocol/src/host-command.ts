import type { ActionRequiredItem } from './action-required.ts'
import type { SessionBinding } from './binding.ts'
import type { BotRecord, WorkspaceSettings } from './bot.ts'
import type { DeliveryState } from './delivery.ts'
import type { AlertCounts, EventPage, HostEventCursor, MainSearchHit, MessageReadState } from './events.ts'
import { requestSchemas, resultParsers } from './host-command-codecs.ts'
import type { LifecycleOp } from './lifecycle.ts'
import type { RoutineRecord, RoutineSourceKind, RoutineTriggerResult } from './routine.ts'
import type { FrozenSendSnapshot } from './snapshot.ts'
import type {
  WorkAttempt,
  WorkAudienceScope,
  WorkItem,
  WorkItemStatus,
  WorkResultAnchor,
  WorkResultDeliveryMode,
} from './work-item.ts'

export type BotCreation = { name: string, defaultProviderId?: string | null, defaultModelId?: string | null, defaultEffort?: string | null }
export type BatchBotCreation = BotCreation & { itemId: string }
export type BatchBotResult = { requestId: string, bots: readonly BotRecord[], failures: readonly { itemId: string, reason: string }[] }
export type SendCommand = { requestId: string, botId: string, bindingId?: string, text: string, cwd?: string | null, fileRefs?: readonly { path: string }[], mode?: 'queue' | 'steer', targetTurn?: number }
export type SendReceipt = { requestId: string, bindingId: string, dshSessionId: string, nativeRequestId: string, snapshot: FrozenSendSnapshot, deliveryState: DeliveryState, receiptRef: string | null }
export type QueueItemView = { itemId: string, target: 'next-turn' | 'next-step', text: string, version: number }
export type QueueSnapshot = { sessionId: string, bindingId: string, agentStatus: 'idle' | 'running' | 'missing', remaining: readonly QueueItemView[] }
export type StopReceipt = { remaining: number, stoppedTurn: null, result: 'idle' | 'cancellation_requested' }
export type ModelEntry = { providerId: string, modelId: string, efforts: readonly string[], defaultEffort: string | null }
export type WorkDispatchReceipt = {
  readonly workItem: WorkItem
  readonly attempt: WorkAttempt
  readonly binding: SessionBinding
  readonly deliveryState: DeliveryState
  readonly receiptRef: string | null
}

export interface HostCommandRequests {
  catalog: Record<string, never>
  listBots: Record<string, never>
  settings: Record<string, never>
  createBot: BotCreation & { requestId: string, cwd?: string | null }
  batchCreate: { requestId: string, items: readonly BatchBotCreation[], retry?: boolean }
  authorizeCreation: { requestId: string, sessionId: string, delegated: boolean, items: readonly BatchBotCreation[] }
  updateDefaults: { botId: string, expectedVersion: number, defaultProviderId?: string | null, defaultModelId?: string | null, defaultEffort?: string | null }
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
  alerts: { bindingId: string }
  searchMain: { query: string }
  searchRoom: Record<string, never>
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
    cutSeq: number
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
}

export interface HostCommandResults {
  catalog: readonly ModelEntry[]
  listBots: readonly BotRecord[]
  settings: WorkspaceSettings
  createBot: BotRecord
  batchCreate: BatchBotResult
  authorizeCreation: null
  updateDefaults: BotRecord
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
  searchRoom: never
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
