import { parseActionRequiredItem } from './action-required.ts'
import { parseSessionBindingKind, parseSessionBindingStatus } from './binding.ts'
import { checkSystemPrompt, parseAvatarSpec, parseBotRecord, parseWorkspaceSettings } from './bot.ts'
import { parseCharterDocumentView } from './charter.ts'
import { parseDeliveryState } from './delivery.ts'
import { isRoomEventType, parseAlertCounts, parseLatestPreview, parseMessageReadState, parseRoomEventPayload } from './events.ts'
import type { HostCommandMethod } from './host-command.ts'
import { parseCleanupItemKind, parseCleanupItemState, parseLifecycleOpKind } from './lifecycle.ts'
import { profileRequestSchemas, profileResultParsers } from './profile-command-codecs.ts'
import { quoteRefsCheck, richUiRequestSchemas, richUiResultParsers } from './rich-ui-command-codecs.ts'
import { parseRoomDelivery, parseRoomMember, parseRoomMessage, parseRoomMessageAuthorKind, parseRoomReadState, parseRoomRecord } from './room.ts'
import { roomRequestSchemas, roomResultParsers } from './room-command-codecs.ts'
import { parseRoutineRecord, parseRoutineSourceKind, parseRoutineTriggerResult } from './routine.ts'
import { parseFrozenSendSnapshot } from './snapshot.ts'
import {
  booleanCheck,
  list,
  literal,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  posInt,
  shape,
  stringMap,
  textString,
  type Check,
} from './validation.ts'
import {
  parseMaxRetries,
  parseWorkAttempt,
  parseWorkAudienceScope,
  parseWorkItem,
  parseWorkItemStatus,
  parseWorkResultAnchor,
  parseWorkResultDeliveryMode,
} from './work-item.ts'

const defaults = {
  defaultProviderId: nullable(nonEmptyString),
  defaultModelId: nullable(nonEmptyString),
  defaultEffort: nullable(nonEmptyString),
}
const botRuntimeFields = {
  cwd: nullable(nonEmptyString),
  defaultCwd: nullable(nonEmptyString),
  systemPrompt: nullable(checkSystemPrompt),
}
const batchItem = shape({ itemId: nonEmptyString, name: nonEmptyString }, defaults)
const plainObject: Check = value => { object(value) }
const fileRefsCheck = list(shape({ path: nonEmptyString }))
const nullResult: Check = value => {
  if (value !== null) throw new Error('command requires explicit null result')
}
const unavailableResult: Check = () => {
  throw new Error('unavailable command returned a result')
}

export const requestSchemas: Record<HostCommandMethod, Check> = {
  catalog: shape({}),
  listBots: shape({}),
  settings: shape({}),
  createBot: shape({ requestId: nonEmptyString, name: nonEmptyString }, {
    ...defaults, ...botRuntimeFields, avatarSpec: parseAvatarSpec,
  }),
  batchCreate: shape({ requestId: nonEmptyString, items: list(batchItem) }, { retry: booleanCheck }),
  authorizeCreation: shape({ requestId: nonEmptyString, sessionId: nonEmptyString, delegated: booleanCheck, items: list(batchItem) }),
  updateDefaults: shape({ botId: nonEmptyString, expectedVersion: nonNegInt }, defaults),
  updateBotProfile: shape({ botId: nonEmptyString, expectedVersion: nonNegInt }, {
    ...botRuntimeFields,
    name: nonEmptyString,
    avatarSpec: parseAvatarSpec,
    skillFilterPolicy: nullable(textString),
  }),
  setBindingCwd: shape({ bindingId: nonEmptyString, cwd: nullable(nonEmptyString) }, { expectedVersion: nonNegInt }),
  updateUserProfile: shape({ expectedVersion: nullable(nonNegInt) }, {
    userDisplayName: nullable(textString),
    userAvatarSpec: nullable(parseAvatarSpec),
  }),
  readCharter: shape({ botId: nullable(nonEmptyString) }),
  saveCharter: shape({ botId: nullable(nonEmptyString), content: textString, expectedVersion: nullable(nonNegInt) }),
  setPrimary: shape({ botId: nonEmptyString, expectedVersion: nonNegInt }),
  send: shape({ requestId: nonEmptyString, botId: nonEmptyString, text: nonEmptyString }, {
    bindingId: nonEmptyString,
    cwd: nullable(nonEmptyString),
    fileRefs: fileRefsCheck,
    quoteRefs: quoteRefsCheck,
    targetTurn: nonNegInt,
    mode: value => { if (value !== 'queue' && value !== 'steer') throw new Error('invalid mode') },
    executionOverride: shape({ providerId: nonEmptyString, modelId: nonEmptyString }, { effort: nullable(nonEmptyString) }),
  }),
  reconcile: shape({ requestId: nonEmptyString }),
  queue: shape({ bindingId: nonEmptyString }),
  editQueued: shape({ bindingId: nonEmptyString, itemId: nonEmptyString, expectedVersion: nonNegInt, text: nonEmptyString }),
  removeQueued: shape({ bindingId: nonEmptyString, itemId: nonEmptyString, expectedVersion: nonNegInt }),
  stop: shape({ bindingId: nonEmptyString, turn: nonNegInt }),
  emergencyStop: shape({ active: booleanCheck, expectedVersion: nonNegInt }),
  archive: shape({ botId: nonEmptyString, successorPrimaryBotId: nullable(nonEmptyString), expectedVersion: nonNegInt }),
  restore: shape({ botId: nonEmptyString, expectedVersion: nonNegInt }),
  permanentlyDelete: shape({
    botId: nonEmptyString,
    successorPrimaryBotId: nullable(nonEmptyString),
    expectedVersion: nonNegInt,
    confirmed: value => { if (value !== true) throw new Error('explicit delete confirmation required') },
  }),
  events: shape({ cursor: validateCursor }),
  markRead: shape({ bindingId: nonEmptyString, state: parseMessageReadState }),
  alerts: parseAlertsRequest,
  searchMain: shape({ query: nonEmptyString }),
  searchRoom: shape({ query: nonEmptyString }, { roomId: nonEmptyString, limit: posInt }),
  searchMemory: shape({}),
  createWorkItem: shape({
    requestId: nonEmptyString,
    ownerBotId: nonEmptyString,
    originBindingId: nonEmptyString,
    title: nonEmptyString,
    goal: nonEmptyString,
    acceptanceCriteria: textString,
  }, {
    originMessageId: nullable(nonEmptyString),
    parentWorkItemId: nullable(nonEmptyString),
    audienceScope: parseWorkAudienceScope,
    maxRetries: parseMaxRetries,
  }),
  listWorkItems: shape({}, { ownerBotId: nonEmptyString, originBindingId: nonEmptyString, status: parseWorkItemStatus }),
  getWorkItem: shape({ workItemId: nonEmptyString }),
  listAttempts: shape({ workItemId: nonEmptyString }),
  cancelWorkItem: shape({ workItemId: nonEmptyString, expectedVersion: nonNegInt }, { reason: nonEmptyString }),
  dispatchWorker: shape({
    requestId: nonEmptyString,
    workItemId: nonEmptyString,
    callerBotId: nonEmptyString,
    taskBrief: nonEmptyString,
  }, {
    cwd: nullable(nonEmptyString),
    fileRefs: fileRefsCheck,
    providerId: nullable(nonEmptyString),
    modelId: nullable(nonEmptyString),
    effort: nullable(nonEmptyString),
    deliveryMode: parseWorkResultDeliveryMode,
  }),
  forkSession: shape({
    requestId: nonEmptyString,
    workItemId: nonEmptyString,
    sourceBindingId: nonEmptyString,
    taskBrief: nonEmptyString,
  }, {
    cutSeq: nonNegInt,
    cutMessageId: nullable(nonEmptyString),
    cwd: nullable(nonEmptyString),
    fileRefs: fileRefsCheck,
    providerId: nullable(nonEmptyString),
    modelId: nullable(nonEmptyString),
    effort: nullable(nonEmptyString),
    deliveryMode: parseWorkResultDeliveryMode,
  }),
  mergeWorkResult: shape({ workItemId: nonEmptyString, attemptId: nonEmptyString }, { deliveryMode: parseWorkResultDeliveryMode }),
  listActionRequired: shape({}, { bindingId: nonEmptyString, workItemId: nonEmptyString, includeResolved: booleanCheck }),
  respondActionRequired: shape({ actionId: nonEmptyString, expectedVersion: nonNegInt, decision: nonEmptyString }, {
    expectedAttemptEpoch: nullable(posInt),
    answers: plainObject,
    note: nonEmptyString,
  }),
  createRoutine: shape({
    requestId: nonEmptyString,
    ownerBotId: nonEmptyString,
    originBindingId: nonEmptyString,
    title: nonEmptyString,
    sourceKind: parseRoutineSourceKind,
    triggerSpec: plainObject,
    policyScope: plainObject,
    cooldownMs: nonNegInt,
  }),
  listRoutines: shape({}, { ownerBotId: nonEmptyString }),
  triggerRoutine: shape({ routineId: nonEmptyString, dedupeKey: nonEmptyString, hasNewEvent: booleanCheck }, { eventPayload: plainObject, occurrenceAt: nonNegInt }),
  updateRoutine: shape({ routineId: nonEmptyString, expectedVersion: nonNegInt, enabled: booleanCheck }),
  ...roomRequestSchemas,
  ...richUiRequestSchemas,
  ...profileRequestSchemas,
}

export const resultParsers: Record<HostCommandMethod, Check> = {
  catalog: list(modelEntry),
  listBots: list(parseBotRecord),
  settings: parseWorkspaceSettings,
  createBot: parseBotRecord,
  batchCreate: validateBatchResult,
  authorizeCreation: nullResult,
  updateDefaults: parseBotRecord,
  updateBotProfile: parseBotRecord,
  setBindingCwd: binding,
  updateUserProfile: parseWorkspaceSettings,
  readCharter: parseCharterDocumentView,
  saveCharter: parseCharterDocumentView,
  setPrimary: parseWorkspaceSettings,
  send: sendReceipt,
  reconcile: sendReceipt,
  queue: validateQueue,
  editQueued: nonNegInt,
  removeQueued: nullResult,
  stop: validateStop,
  emergencyStop: nullResult,
  archive: lifecycle,
  restore: lifecycle,
  permanentlyDelete: lifecycle,
  events: eventPage,
  markRead: nullResult,
  alerts: parseAlertCounts,
  searchMain: list(searchHit),
  searchRoom: list(roomSearchHit),
  searchMemory: unavailableResult,
  createWorkItem: parseWorkItem,
  listWorkItems: list(parseWorkItem),
  getWorkItem: parseWorkItem,
  listAttempts: list(parseWorkAttempt),
  cancelWorkItem: parseWorkItem,
  dispatchWorker: workDispatchReceipt,
  forkSession: workDispatchReceipt,
  mergeWorkResult: parseWorkResultAnchor,
  listActionRequired: list(parseActionRequiredItem),
  respondActionRequired: parseActionRequiredItem,
  createRoutine: parseRoutineRecord,
  listRoutines: list(parseRoutineRecord),
  triggerRoutine: parseRoutineTriggerResult,
  updateRoutine: parseRoutineRecord,
  ...roomResultParsers,
  ...richUiResultParsers,
  ...profileResultParsers,
}

function validateCursor(value: unknown): void {
  const item = object(value)
  if (item.kind === 'resync') shape({ kind: nonEmptyString })(value)
  else if (item.kind === 'seq') shape({ kind: nonEmptyString, seq: nonNegInt }, { instanceId: nonEmptyString })(value)
  else throw new Error('invalid cursor')
}

function sendReceipt(value: unknown): void {
  const item = object(value)
  for (const key of ['requestId', 'bindingId', 'dshSessionId', 'nativeRequestId']) nonEmptyString(item[key])
  parseFrozenSendSnapshot(item.snapshot)
  parseDeliveryState(item.deliveryState)
  nullable(nonEmptyString)(item.receiptRef)
  if (item.deliveryState === 'native_accepted' && item.receiptRef === null) {
    throw new Error('native acceptance requires receipt evidence')
  }
}

function workDispatchReceipt(value: unknown): void {
  shape({
    workItem: parseWorkItem,
    attempt: parseWorkAttempt,
    binding,
    deliveryState: parseDeliveryState,
    receiptRef: nullable(nonEmptyString),
  })(value)
  const item = object(value)
  const work = object(item.workItem)
  const attempt = object(item.attempt)
  if (attempt.workItemId !== work.workItemId) throw new Error('attempt workItemId mismatch')
  if (item.deliveryState === 'native_accepted' && item.receiptRef === null) {
    throw new Error('native acceptance requires receipt evidence')
  }
}

function validateBatchResult(value: unknown): void {
  const item = object(value)
  nonEmptyString(item.requestId)
  list(parseBotRecord)(item.bots)
  list(shape({ itemId: nonEmptyString, reason: nonEmptyString }))(item.failures)
}

function validateQueue(value: unknown): void {
  const item = object(value)
  nonEmptyString(item.sessionId)
  nonEmptyString(item.bindingId)
  if (item.agentStatus !== 'idle' && item.agentStatus !== 'running' && item.agentStatus !== 'missing') throw new Error('invalid Agent status')
  nullable(posInt)(item.activeTurn)
  if (item.agentStatus !== 'running' && item.activeTurn !== null) throw new Error('active Turn requires a running Agent')
  list(shape({
    itemId: nonEmptyString,
    text: textString,
    version: nonNegInt,
    target: target => {
      if (target !== 'next-turn' && target !== 'next-step') throw new Error('invalid Inbox target')
    },
  }))(item.remaining)
}

function validateStop(value: unknown): void {
  const item = object(value)
  nonNegInt(item.remaining)
  if (item.stoppedTurn !== null || (item.result !== 'idle' && item.result !== 'cancellation_requested')) {
    throw new Error('cancel receipt is not stopped proof')
  }
}

function lifecycle(value: unknown): void {
  const item = object(value)
  nonEmptyString(item.opId)
  nonEmptyString(item.botId)
  nonNegInt(item.version)
  parseLifecycleOpKind(item.kind)
  list(entry => {
    const part = object(entry)
    parseCleanupItemKind(part.kind)
    parseCleanupItemState(part.state)
    nullable(textString)(part.detail)
  })(item.items)
}

function modelEntry(value: unknown): void {
  const item = object(value)
  nonEmptyString(item.providerId)
  nonEmptyString(item.modelId)
  list(nonEmptyString)(item.efforts)
  nullable(nonEmptyString)(item.defaultEffort)
  if (item.defaultEffort !== null && !(item.efforts as string[]).includes(item.defaultEffort as string)) {
    throw new Error('model default effort is not supported')
  }
}

function searchHit(value: unknown): void {
  const item = object(value)
  for (const key of ['botId', 'bindingId', 'dshSessionId', 'messageId']) nonEmptyString(item[key])
  textString(item.excerpt)
}

function roomSearchHit(value: unknown): void {
  shape({
    roomId: nonEmptyString,
    roomMessageId: nonEmptyString,
    seq: nonNegInt,
    authorKind: parseRoomMessageAuthorKind,
    authorId: nonEmptyString,
    excerpt: textString,
    createdAt: nonNegInt,
  })(value)
}

function parseAlertsRequest(value: unknown): void {
  const item = object(value)
  if (item.scopeKind === 'room') {
    shape({ scopeKind: literal('room'), roomId: nonEmptyString })(value)
    return
  }
  if (item.scopeKind === 'binding') {
    shape({ scopeKind: literal('binding'), bindingId: nonEmptyString })(value)
    return
  }
  if (item.scopeKind !== undefined) throw new Error('invalid alerts scope')
  shape({ bindingId: nonEmptyString })(value)
}

function binding(value: unknown): void {
  const item = object(value)
  parseSessionBindingKind(item.kind)
  parseSessionBindingStatus(item.status)
  nonEmptyString(item.bindingId)
  nonEmptyString(item.dshSessionId)
  nonNegInt(item.version)
  nonNegInt(item.leaseVersion)
  for (const key of ['botId', 'callerBotId', 'roomId', 'workItemId', 'parentBindingId', 'cutPointRef', 'cwd', 'workspaceTarget']) {
    nullable(nonEmptyString)(item[key])
  }
  if (item.kind === 'ephemeral_worker') {
    if (item.botId !== null || item.callerBotId === null || item.workItemId === null) {
      throw new Error('Worker binding identity mismatch')
    }
  } else if (item.botId === null) {
    throw new Error('persistent binding requires Bot identity')
  }
  if (item.kind === 'room_member' && item.roomId === null) throw new Error('Room member requires Room identity')
}

function eventPage(value: unknown): void {
  const page = object(value)
  if (page.kind === 'seq') {
    seqEventPage(page)
    return
  }
  resyncEventPage(page)
}

const hostEvent = shape({ seq: nonNegInt, createdAt: nonNegInt, type: nonEmptyString, payload: stringMap(() => {}) })
const seqEventPage = shape({
  kind: literal('seq'), instanceId: nonEmptyString, nextSeq: nonNegInt,
  events: list(entry => {
    hostEvent(entry)
    const event = entry as { type: string, payload: unknown }
    if (isRoomEventType(event.type)) parseRoomEventPayload(event.type, event.payload)
  }),
})
const resyncEventPage = shape({ kind: literal('resync'), snapshot: shape({
  instanceId: nonEmptyString, nextSeq: nonNegInt, bots: list(parseBotRecord), settings: parseWorkspaceSettings,
  bindings: list(binding), alerts: stringMap(shape({
    unreadMessageState: nonNegInt, workPendingReview: nonNegInt, actionRequiredCount: nonNegInt,
  })),
  messages: list(validateMessageVersion), deliveries: list(validateDeliveryProjection),
}, {
  workItems: list(parseWorkItem), attempts: list(parseWorkAttempt), workResultAnchors: list(parseWorkResultAnchor),
  actionRequired: list(parseActionRequiredItem), routines: list(parseRoutineRecord),
  rooms: list(parseRoomRecord), roomMembers: list(parseRoomMember), roomMessages: list(parseRoomMessage),
  roomDeliveries: list(parseRoomDelivery), roomReadStates: list(parseRoomReadState),
  latestPreviews: list(parseLatestPreview),
}) })

function validateMessageVersion(entry: unknown): void {
  shape({ bindingId: nonEmptyString, messageId: nonEmptyString, contentVersion: nonNegInt, readContentVersion: nullable(nonNegInt) })(entry)
  const message = object(entry)
  if (message.readContentVersion !== null && (message.readContentVersion as number) > (message.contentVersion as number)) {
    throw new Error('read version exceeds native message evidence')
  }
}

function validateDeliveryProjection(entry: unknown): void {
  shape({ requestId: nonEmptyString, bindingId: nonEmptyString, deliveryState: parseDeliveryState, receiptRef: nullable(nonEmptyString) })(entry)
  const delivery = object(entry)
  if (delivery.deliveryState === 'native_accepted' && delivery.receiptRef === null) {
    throw new Error('native acceptance requires receipt evidence')
  }
}
