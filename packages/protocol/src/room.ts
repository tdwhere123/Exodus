import { MAX_DISPATCH_ATTEMPTS, parseDeliveryState, type DeliveryState } from './delivery.ts'
import type { BotId, DelegationChainId, DeliveryId, NativeRequestId, RequestId, RoomId, RoomMessageId, RoomSummaryId, SessionBindingId } from './ids.ts'
import { booleanCheck, list, literal, nonEmptyString, nonNegInt, nullable, object, oneOf, posInt, shape, stringMap, textString, typedParser } from './validation.ts'

export const ROOM_LIFECYCLE_STATES = ['active', 'archived'] as const
export type RoomLifecycleState = (typeof ROOM_LIFECYCLE_STATES)[number]

export const ROOM_MEMBER_STATUSES = ['active', 'removed'] as const
export type RoomMemberStatus = (typeof ROOM_MEMBER_STATUSES)[number]

export const ROOM_MESSAGE_AUTHOR_KINDS = ['user', 'bot', 'deleted_bot_tombstone', 'delegation_notice'] as const
export type RoomMessageAuthorKind = (typeof ROOM_MESSAGE_AUTHOR_KINDS)[number]

export const ROOM_MESSAGE_FINALITIES = ['streaming', 'committed_complete', 'committed_interrupted', 'failed'] as const
export type RoomMessageFinality = (typeof ROOM_MESSAGE_FINALITIES)[number]

export const ROOM_DELEGATION_CHAIN_STATUSES = ['active', 'stopped_limit_reached', 'completed', 'cancelled'] as const
export type RoomDelegationChainStatus = (typeof ROOM_DELEGATION_CHAIN_STATUSES)[number]

export const ROOM_USAGE_UNKNOWN_REASONS = ['session_not_initialized', 'no_requests_yet', 'usage_unavailable'] as const
export type RoomUsageUnknownReason = (typeof ROOM_USAGE_UNKNOWN_REASONS)[number]

export const ROOM_TARGET_ERROR_REASONS = ['bot_not_found', 'bot_archived', 'bot_deleted', 'not_room_member', 'room_archived', 'no_coordinator'] as const
export type RoomTargetErrorReason = (typeof ROOM_TARGET_ERROR_REASONS)[number]

export type RoomRecord = {
  readonly roomId: RoomId
  readonly name: string
  readonly coordinatorBotId: BotId | null
  readonly coordinatorRoleVersion: number
  readonly lifecycleState: RoomLifecycleState
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type RoomMember = {
  readonly roomId: RoomId
  readonly botId: BotId
  readonly status: RoomMemberStatus
  readonly roleVersion: number
  readonly joinedAt: number
  readonly removedAt: number | null
}

export type RoomMessage = {
  readonly roomMessageId: RoomMessageId
  readonly roomId: RoomId
  readonly seq: number
  readonly authorKind: RoomMessageAuthorKind
  readonly authorId: string
  readonly replyToMessageId: RoomMessageId | null
  readonly body: string
  readonly richAnchors: readonly string[]
  readonly contentVersion: number
  readonly finalityState: RoomMessageFinality
  readonly bindingId: SessionBindingId | null
  readonly dshSessionId: string | null
  readonly nativeTurn: number | null
  readonly nativeStep: number | null
  readonly nativeAttemptId: string | null
  readonly nativeMessageId: string | null
  readonly dshSourceRef: string | null
  readonly delegationChainId: DelegationChainId | null
  readonly createdAt: number
  readonly updatedAt: number
}

export type RoomBotMentionTarget = { readonly kind: 'bot'; readonly botId: BotId; readonly label?: string | null }
export type RoomFileMentionTarget = { readonly kind: 'file'; readonly path: string; readonly label?: string | null }
export type RoomMentionTarget = RoomBotMentionTarget | RoomFileMentionTarget

export type RoomDelivery = {
  readonly deliveryId: DeliveryId
  readonly requestId: RequestId
  readonly roomId: RoomId
  readonly roomMessageId: RoomMessageId
  readonly recipientBotId: BotId
  readonly bindingId: SessionBindingId
  readonly dshSessionId: string
  readonly nativeRequestId: NativeRequestId
  readonly coordinatorRoleVersion: number | null
  readonly deliveryState: DeliveryState
  readonly receiptRef: string | null
  readonly retryCount: number
  readonly leaseVersion: number
  readonly createdAt: number
  readonly updatedAt: number
}

export type RoomReadState = {
  readonly roomId: RoomId
  readonly roomMessageId: RoomMessageId
  readonly seenContentVersion: number
  readonly seenIsFinal: boolean
  readonly updatedAt: number
}

export type RoomSummaryModelContract = { readonly providerId: string; readonly modelId: string; readonly effort: string | null }

export type RoomBoundedSummary = {
  readonly summaryId: RoomSummaryId
  readonly roomId: RoomId
  readonly fromSeq: number
  readonly toSeq: number
  readonly sourceMessageIds: readonly RoomMessageId[]
  readonly sourceVersions: Readonly<Record<string, number>>
  readonly correctionMessageIds: readonly RoomMessageId[]
  readonly authorityVersion: number
  readonly generatorBotId: BotId
  readonly modelContract: RoomSummaryModelContract
  readonly summaryText: string
  readonly invalidated: boolean
  readonly invalidationReason: string | null
  readonly createdAt: number
}

export type RoomDelegationChain = {
  readonly chainId: DelegationChainId
  readonly roomId: RoomId
  readonly rootUserRequestId: RequestId
  readonly rootRoomMessageId: RoomMessageId
  readonly parentChainId: DelegationChainId | null
  readonly depth: number
  readonly totalDispatches: number
  readonly maxDepth: number
  readonly maxTotalDispatches: number
  readonly status: RoomDelegationChainStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export type RoomRecipientUsageValue =
  | { readonly kind: 'known'; readonly pressureTokens: number; readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number | null; readonly cacheReadTokens: number | null; readonly cacheWriteTokens: number | null }
  | { readonly kind: 'unknown'; readonly reason: RoomUsageUnknownReason }

export type RoomRecipientContextUsage = {
  readonly botId: BotId
  readonly bindingId: SessionBindingId | null
  readonly dshSessionId: string | null
  readonly usage: RoomRecipientUsageValue
  readonly contextWindow: number | null
}

export type RoomTargetFailure = { readonly botId: BotId | null; readonly label: string | null; readonly reason: RoomTargetErrorReason }
export type RoomTargetError = {
  readonly kind: 'room_target_invalid'
  readonly roomId: RoomId
  readonly allInvalid: boolean
  readonly invalidTargets: readonly RoomTargetFailure[]
  readonly message: string
}

export const parseRoomLifecycleState = oneOf(ROOM_LIFECYCLE_STATES, 'room lifecycle state')
export const parseRoomMemberStatus = oneOf(ROOM_MEMBER_STATUSES, 'room member status')
export const parseRoomMessageAuthorKind = oneOf(ROOM_MESSAGE_AUTHOR_KINDS, 'room message author kind')
export const parseRoomMessageFinality = oneOf(ROOM_MESSAGE_FINALITIES, 'room message finality')
export const parseRoomDelegationChainStatus = oneOf(ROOM_DELEGATION_CHAIN_STATUSES, 'room delegation chain status')
export const parseRoomTargetErrorReason = oneOf(ROOM_TARGET_ERROR_REASONS, 'room target error reason')
const parseUsageUnknownReason = oneOf(ROOM_USAGE_UNKNOWN_REASONS, 'room usage unknown reason')

export function isTerminalRoomMessageFinality(state: RoomMessageFinality): boolean { return state !== 'streaming' }
export function canTransitionRoomMessageFinality(from: RoomMessageFinality, to: RoomMessageFinality): boolean {
  return from === to || from === 'streaming'
}

export const parseRoomRecord = typedParser<RoomRecord>(shape({
  roomId: nonEmptyString, name: nonEmptyString, coordinatorBotId: nullable(nonEmptyString),
  coordinatorRoleVersion: nonNegInt, lifecycleState: parseRoomLifecycleState,
  version: nonNegInt, createdAt: nonNegInt, updatedAt: nonNegInt,
}))

export const parseRoomMember = typedParser<RoomMember>(shape({
  roomId: nonEmptyString, botId: nonEmptyString, status: parseRoomMemberStatus,
  roleVersion: nonNegInt, joinedAt: nonNegInt, removedAt: nullable(nonNegInt),
}), member => {
  if (member.status === 'active' && member.removedAt !== null) throw new Error('active room member cannot carry removedAt')
  if (member.status === 'removed' && member.removedAt === null) throw new Error('removed room member requires removedAt')
})

export const parseRoomMessage = typedParser<RoomMessage>(shape({
  roomMessageId: nonEmptyString, roomId: nonEmptyString, seq: nonNegInt, authorKind: parseRoomMessageAuthorKind,
  authorId: nonEmptyString, replyToMessageId: nullable(nonEmptyString), body: textString,
  richAnchors: list(nonEmptyString), contentVersion: nonNegInt, finalityState: parseRoomMessageFinality,
  bindingId: nullable(nonEmptyString), dshSessionId: nullable(nonEmptyString),
  nativeTurn: nullable(nonNegInt), nativeStep: nullable(nonNegInt), nativeAttemptId: nullable(nonEmptyString),
  nativeMessageId: nullable(nonEmptyString), dshSourceRef: nullable(nonEmptyString),
  delegationChainId: nullable(nonEmptyString), createdAt: nonNegInt, updatedAt: nonNegInt,
}), message => {
  if (message.replyToMessageId === message.roomMessageId) throw new Error('room message cannot reply to itself')
})

const botMentionShape = shape({ kind: literal('bot'), botId: nonEmptyString }, { label: nullable(nonEmptyString) })
const fileMentionShape = shape({ kind: literal('file'), path: nonEmptyString }, { label: nullable(nonEmptyString) })
export function parseRoomMentionTarget(value: unknown): RoomMentionTarget {
  const item = object(value)
  if (item.kind === 'bot') { botMentionShape(item); return item as RoomMentionTarget }
  if (item.kind === 'file') { fileMentionShape(item); return item as RoomMentionTarget }
  throw new Error('room mention kind must be bot or file')
}

export const parseRoomDelivery = typedParser<RoomDelivery>(shape({
  deliveryId: nonEmptyString, requestId: nonEmptyString, roomId: nonEmptyString, roomMessageId: nonEmptyString,
  recipientBotId: nonEmptyString, bindingId: nonEmptyString, dshSessionId: nonEmptyString, nativeRequestId: nonEmptyString,
  coordinatorRoleVersion: nullable(nonNegInt), deliveryState: parseDeliveryState, receiptRef: nullable(nonEmptyString),
  retryCount: value => {
    nonNegInt(value)
    if ((value as number) > MAX_DISPATCH_ATTEMPTS) throw new Error('delivery submission limit exceeded')
  }, leaseVersion: nonNegInt, createdAt: nonNegInt, updatedAt: nonNegInt,
}), delivery => {
  if (delivery.deliveryState === 'native_accepted' && delivery.receiptRef === null) {
    throw new Error('native acceptance requires receipt evidence')
  }
})

export const parseRoomReadState = typedParser<RoomReadState>(shape({
  roomId: nonEmptyString, roomMessageId: nonEmptyString,
  seenContentVersion: nonNegInt, seenIsFinal: booleanCheck, updatedAt: nonNegInt,
}))

export const parseRoomBoundedSummary = typedParser<RoomBoundedSummary>(shape({
  summaryId: nonEmptyString, roomId: nonEmptyString, fromSeq: nonNegInt, toSeq: nonNegInt,
  sourceMessageIds: list(nonEmptyString), sourceVersions: stringMap(nonNegInt), correctionMessageIds: list(nonEmptyString),
  authorityVersion: nonNegInt, generatorBotId: nonEmptyString,
  modelContract: shape({ providerId: nonEmptyString, modelId: nonEmptyString, effort: nullable(nonEmptyString) }),
  summaryText: nonEmptyString, invalidated: booleanCheck, invalidationReason: nullable(nonEmptyString), createdAt: nonNegInt,
}), summary => {
  if (summary.toSeq < summary.fromSeq) throw new Error('summary toSeq must be >= fromSeq')
  for (const id of summary.sourceMessageIds) {
    if (!Object.hasOwn(summary.sourceVersions, id)) throw new Error('summary sourceVersions must cover every sourceMessageId')
  }
  if (summary.invalidated && summary.invalidationReason === null) throw new Error('invalidated summary requires invalidationReason')
  if (!summary.invalidated && summary.invalidationReason !== null) throw new Error('valid summary cannot carry invalidationReason')
})

export const parseRoomDelegationChain = typedParser<RoomDelegationChain>(shape({
  chainId: nonEmptyString, roomId: nonEmptyString, rootUserRequestId: nonEmptyString, rootRoomMessageId: nonEmptyString,
  parentChainId: nullable(nonEmptyString), depth: nonNegInt, totalDispatches: nonNegInt,
  maxDepth: posInt, maxTotalDispatches: posInt, status: parseRoomDelegationChainStatus,
  createdAt: nonNegInt, updatedAt: nonNegInt,
}), chain => {
  if (chain.parentChainId === chain.chainId) throw new Error('delegation chain cannot reference itself as parent')
  if (chain.status === 'active' && (chain.depth > chain.maxDepth || chain.totalDispatches > chain.maxTotalDispatches)) {
    throw new Error('active delegation chain cannot exceed configured limits')
  }
})

const knownUsageShape = shape({
  kind: literal('known'), pressureTokens: nonNegInt, inputTokens: nonNegInt, outputTokens: nonNegInt,
  totalTokens: nullable(nonNegInt), cacheReadTokens: nullable(nonNegInt), cacheWriteTokens: nullable(nonNegInt),
})
const unknownUsageShape = shape({ kind: literal('unknown'), reason: parseUsageUnknownReason })
export function parseRoomRecipientUsageValue(value: unknown): RoomRecipientUsageValue {
  const item = object(value)
  if (item.kind === 'known') { knownUsageShape(item); return item as RoomRecipientUsageValue }
  if (item.kind === 'unknown') { unknownUsageShape(item); return item as RoomRecipientUsageValue }
  throw new Error('room recipient usage kind must be known or unknown')
}

export const parseRoomRecipientContextUsage = typedParser<RoomRecipientContextUsage>(shape({
  botId: nonEmptyString, bindingId: nullable(nonEmptyString), dshSessionId: nullable(nonEmptyString),
  usage: parseRoomRecipientUsageValue, contextWindow: nullable(posInt),
}), entry => {
  if (entry.bindingId === null && entry.dshSessionId !== null) throw new Error('dshSessionId requires bindingId')
  if (entry.bindingId === null && entry.usage.kind === 'known') throw new Error('uninitialized session cannot report known usage')
})

const targetFailureShape = shape({ botId: nullable(nonEmptyString), label: nullable(nonEmptyString), reason: parseRoomTargetErrorReason })
export const parseRoomTargetError = typedParser<RoomTargetError>(shape({
  kind: literal('room_target_invalid'), roomId: nonEmptyString, allInvalid: booleanCheck,
  invalidTargets: list(targetFailureShape), message: nonEmptyString,
}), err => {
  if (err.invalidTargets.length === 0) throw new Error('room target error requires at least one invalid target')
  for (const target of err.invalidTargets) {
    if (target.reason !== 'no_coordinator' && target.reason !== 'room_archived' && target.botId === null) {
      throw new Error('bot target failure requires botId')
    }
  }
})
