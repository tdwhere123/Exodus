import type { BotRecord, WorkspaceSettings } from './bot.ts'
import { parseBotLifecycleState, parseModelReadiness, parseAvatarSpec } from './bot.ts'
import { parseDeliveryState, type DeliveryState } from './delivery.ts'
import { parseFrozenSendSnapshot, type FrozenSendSnapshot } from './snapshot.ts'
import { parseAlertCounts, parseMessageReadState, type AlertCounts, type HostEventCursor, type EventPage, type MainSearchHit, type MessageReadState } from './events.ts'
import { parseLifecycleOpKind, parseCleanupItemKind, parseCleanupItemState, type LifecycleOp } from './lifecycle.ts'
import { parseSessionBindingKind, parseSessionBindingStatus } from './binding.ts'

export type BotCreation = { name: string, defaultProviderId?: string | null, defaultModelId?: string | null, defaultEffort?: string | null }
export type BatchBotCreation = BotCreation & { itemId: string }
export type BatchBotResult = { requestId: string, bots: readonly BotRecord[], failures: readonly { itemId: string, reason: string }[] }
export type SendCommand = { requestId: string, botId: string, bindingId?: string, text: string, cwd?: string | null, fileRefs?: readonly { path: string }[], mode?: 'queue' | 'steer', targetTurn?: number }
export type SendReceipt = { requestId: string, bindingId: string, dshSessionId: string, nativeRequestId: string, snapshot: FrozenSendSnapshot, deliveryState: DeliveryState, receiptRef: string | null }
export type QueueItemView = { itemId: string, target: 'next-turn' | 'next-step', text: string, version: number }
export type QueueSnapshot = { sessionId: string, bindingId: string, agentStatus: 'idle' | 'running' | 'missing', remaining: readonly QueueItemView[] }
export type StopReceipt = { remaining: number, stoppedTurn: null, result: 'idle' | 'cancellation_requested' }
export type ModelEntry = { providerId: string, modelId: string, efforts: readonly string[], defaultEffort: string | null }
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
}
export type HostCommandMethod = keyof HostCommandRequests
/** Both live/native and explicitly mock_unwired clients use this typed contract. */
export type ExodusHostPort = {
  readonly dataSource: 'live' | 'mock_unwired'
  request<K extends HostCommandMethod>(method: K, request: HostCommandRequests[K]): Promise<HostCommandResults[K]>
}

type Check = (value: unknown) => void
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected object')
  return value as Record<string, unknown>
}
const string: Check = value => { if (typeof value !== 'string' || !value.trim()) throw new Error('expected nonempty string') }
const integer: Check = value => { if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error('expected nonnegative integer') }
const boolean: Check = value => { if (typeof value !== 'boolean') throw new Error('expected boolean') }
const nullable = (check: Check): Check => value => { if (value !== null) check(value) }
const list = (check: Check): Check => value => { if (!Array.isArray(value)) throw new Error('expected array'); value.forEach(check) }
function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  return value => {
    const item = object(value)
    for (const key of Object.keys(item)) if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) throw new Error(`undeclared field ${key}`)
    for (const [key, check] of Object.entries(required)) check(item[key])
    for (const [key, check] of Object.entries(optional)) if (item[key] !== undefined) check(item[key])
  }
}
const defaults = { defaultProviderId: nullable(string), defaultModelId: nullable(string), defaultEffort: nullable(string) }
const batchItem = shape({ itemId: string, name: string }, defaults)
const schemas: Record<HostCommandMethod, Check> = {
  catalog: shape({}), listBots: shape({}), settings: shape({}),
  createBot: shape({ requestId: string, name: string }, { ...defaults, cwd: nullable(string) }),
  batchCreate: shape({ requestId: string, items: list(batchItem) }, { retry: boolean }),
  authorizeCreation: shape({ requestId: string, sessionId: string, delegated: boolean, items: list(batchItem) }),
  updateDefaults: shape({ botId: string, expectedVersion: integer }, defaults),
  setPrimary: shape({ botId: string, expectedVersion: integer }),
  send: shape({ requestId: string, botId: string, text: string }, {
    bindingId: string, cwd: nullable(string), fileRefs: list(shape({ path: string })), targetTurn: integer,
    mode: value => { if (value !== 'queue' && value !== 'steer') throw new Error('invalid mode') },
  }),
  reconcile: shape({ requestId: string }), queue: shape({ bindingId: string }),
  editQueued: shape({ bindingId: string, itemId: string, expectedVersion: integer, text: string }),
  removeQueued: shape({ bindingId: string, itemId: string, expectedVersion: integer }),
  stop: shape({ bindingId: string, turn: integer }), emergencyStop: shape({ active: boolean, expectedVersion: integer }),
  archive: shape({ botId: string, successorPrimaryBotId: nullable(string), expectedVersion: integer }), restore: shape({ botId: string, expectedVersion: integer }),
  permanentlyDelete: shape({ botId: string, successorPrimaryBotId: nullable(string), expectedVersion: integer, confirmed: value => { if (value !== true) throw new Error('explicit delete confirmation required') } }),
  events: shape({ cursor: value => {
    const item = object(value)
    if (item.kind === 'resync') shape({ kind: string })(value)
    else if (item.kind === 'seq') shape({ kind: string, seq: integer }, { instanceId: string })(value)
    else throw new Error('invalid cursor')
  } }),
  markRead: shape({ bindingId: string, state: parseMessageReadState }), alerts: shape({ bindingId: string }),
  searchMain: shape({ query: string }), searchRoom: shape({}), searchMemory: shape({}),
}
export const HOST_COMMAND_METHODS = Object.freeze(Object.keys(schemas) as HostCommandMethod[])
export function parseHostRequest<K extends HostCommandMethod>(method: K, value: unknown): HostCommandRequests[K] {
  const validate = schemas[method]
  if (!Object.hasOwn(schemas, method) || validate === undefined) throw new Error('unknown Host command')
  validate(value)
  if (method === 'send') {
    const request = value as SendCommand
    if (request.mode === 'steer' && request.targetTurn === undefined) throw new Error('Steer requires explicit targetTurn')
    if (request.mode !== 'steer' && request.targetTurn !== undefined) throw new Error('ordinary send cannot target an existing Turn')
  }
  return value as HostCommandRequests[K]
}
export function parseHostResult<K extends HostCommandMethod>(method: K, value: unknown): HostCommandResults[K] {
  if (['authorizeCreation', 'removeQueued', 'emergencyStop', 'markRead'].includes(method)) {
    if (value !== null) throw new Error('command requires explicit null result')
  } else if (method === 'send' || method === 'reconcile') {
    const item = object(value)
    for (const key of ['requestId', 'bindingId', 'dshSessionId', 'nativeRequestId']) string(item[key])
    parseFrozenSendSnapshot(item.snapshot); parseDeliveryState(item.deliveryState); nullable(string)(item.receiptRef)
    if (item.deliveryState === 'native_accepted' && item.receiptRef === null) throw new Error('native acceptance requires receipt evidence')
  } else if (method === 'createBot' || method === 'updateDefaults') validateBot(value)
  else if (method === 'listBots') list(validateBot)(value)
  else if (method === 'alerts') parseAlertCounts(value)
  else if (method === 'editQueued') integer(value)
  else if (method === 'stop') {
    const item = object(value); integer(item.remaining)
    if (item.stoppedTurn !== null || (item.result !== 'idle' && item.result !== 'cancellation_requested')) throw new Error('cancel receipt is not stopped proof')
  } else if (method === 'searchMain') list(searchHit)(value)
  else if (method === 'catalog') list(modelEntry)(value)
  else if (method === 'settings' || method === 'setPrimary') settings(value)
  else if (method === 'batchCreate') {
    const item = object(value); string(item.requestId); list(validateBot)(item.bots)
    list(shape({ itemId: string, reason: string }))(item.failures)
  } else if (method === 'queue') {
    const item = object(value); string(item.sessionId); string(item.bindingId)
    if (!['idle', 'running', 'missing'].includes(String(item.agentStatus))) throw new Error('invalid Agent status')
    list(shape({ itemId: string, text: text, version: integer, target: target => {
      if (target !== 'next-turn' && target !== 'next-step') throw new Error('invalid Inbox target')
    } }))(item.remaining)
  } else if (method === 'archive' || method === 'restore' || method === 'permanentlyDelete') lifecycle(value)
  else if (method === 'events') eventPage(value)
  else throw new Error('unavailable command returned a result')
  return value as HostCommandResults[K]
}
function validateBot(value: unknown): void {
  const item = object(value)
  string(item.botId); string(item.name); integer(item.version)
  parseBotLifecycleState(item.lifecycleState); parseModelReadiness(item.readinessState); parseAvatarSpec(item.avatarSpec)
  for (const key of Object.keys(defaults)) nullable(string)(item[key])
  integer(item.createdAt); integer(item.updatedAt)
}
const text: Check = value => { if (typeof value !== 'string') throw new Error('expected text') }
function settings(value: unknown): void {
  const item = object(value)
  nullable(string)(item.primaryBotId); string(item.permissionPresetRef); boolean(item.globalEmergencyStop); integer(item.version)
}
function lifecycle(value: unknown): void {
  const item = object(value)
  string(item.opId); string(item.botId); integer(item.version); parseLifecycleOpKind(item.kind)
  list(entry => {
    const part = object(entry)
    parseCleanupItemKind(part.kind); parseCleanupItemState(part.state); nullable(text)(part.detail)
  })(item.items)
}
function modelEntry(value: unknown): void {
  const item = object(value)
  string(item.providerId); string(item.modelId); list(string)(item.efforts); nullable(string)(item.defaultEffort)
  if (item.defaultEffort !== null && !(item.efforts as string[]).includes(item.defaultEffort as string)) throw new Error('model default effort is not supported')
}
function searchHit(value: unknown): void {
  const item = object(value)
  for (const key of ['botId', 'bindingId', 'dshSessionId', 'messageId']) string(item[key])
  text(item.excerpt)
}
function binding(value: unknown): void {
  const item = object(value)
  parseSessionBindingKind(item.kind); parseSessionBindingStatus(item.status)
  string(item.bindingId); string(item.dshSessionId); integer(item.version); integer(item.leaseVersion)
  for (const key of ['botId','callerBotId','roomId','workItemId','parentBindingId','cutPointRef','cwd','workspaceTarget']) nullable(string)(item[key])
  if (item.kind === 'ephemeral_worker') {
    if (item.botId !== null || item.callerBotId === null || item.workItemId === null) throw new Error('Worker binding identity mismatch')
  } else if (item.botId === null) throw new Error('persistent binding requires Bot identity')
  if (item.kind === 'room_member' && item.roomId === null) throw new Error('Room member requires Room identity')
}
function eventPage(value: unknown): void {
  const page = object(value)
  if (page.kind === 'seq') {
    string(page.instanceId); integer(page.nextSeq)
    list(entry => {
      const event = object(entry)
      integer(event.seq); integer(event.createdAt); string(event.type); object(event.payload)
    })(page.events)
    return
  }
  if (page.kind !== 'resync') throw new Error('invalid event page')
  const snapshot = object(page.snapshot)
  string(snapshot.instanceId); integer(snapshot.nextSeq)
  list(validateBot)(snapshot.bots); settings(snapshot.settings); list(binding)(snapshot.bindings)
  for (const counts of Object.values(object(snapshot.alerts))) parseAlertCounts(counts)
  list(entry => {
    shape({ bindingId: string, messageId: string, contentVersion: integer, readContentVersion: nullable(integer) })(entry)
    const message = object(entry)
    if (message.readContentVersion !== null && (message.readContentVersion as number) > (message.contentVersion as number)) {
      throw new Error('read version exceeds native message evidence')
    }
  })(snapshot.messages)
  list(entry => {
    const delivery = object(entry)
    string(delivery.requestId); string(delivery.bindingId); parseDeliveryState(delivery.deliveryState); nullable(string)(delivery.receiptRef)
    if (delivery.deliveryState === 'native_accepted' && delivery.receiptRef === null) throw new Error('native acceptance requires receipt evidence')
  })(snapshot.deliveries)
}

export function hostPort(dataSource: ExodusHostPort['dataSource'], invoke: (method: HostCommandMethod, request: unknown) => Promise<unknown>): ExodusHostPort {
  return { dataSource, async request(method, request) {
    return parseHostResult(method, await invoke(method, parseHostRequest(method, request)))
  } }
}
