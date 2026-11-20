import type { ActionRequiredItem } from './action-required.ts'
import type { SessionBinding } from './binding.ts'
import type { BotRecord, WorkspaceSettings } from './bot.ts'
import { parseDeliveryState, type DeliveryState } from './delivery.ts'
import type { BotId, DelegationChainId, DeliveryId, RoomId, RoomMessageId, RoomSummaryId } from './ids.ts'
import {
  parseRoomDelegationChainStatus,
  parseRoomMemberStatus,
  parseRoomMessageFinality,
  type RoomDelegationChainStatus,
  type RoomDelivery,
  type RoomMember,
  type RoomMemberStatus,
  type RoomMessage,
  type RoomMessageAuthorKind,
  type RoomMessageFinality,
  type RoomReadState,
  type RoomRecord,
} from './room.ts'
import type { RoutineRecord } from './routine.ts'
import { booleanCheck, nonEmptyString, nonNegInt, nullable, object, oneOf, shape, textString, type Check } from './validation.ts'
import type { WorkAttempt, WorkItem, WorkResultAnchor } from './work-item.ts'

export type AlertCounts = {
  readonly unreadMessageState: number
  readonly workPendingReview: number
  readonly actionRequiredCount: number
}

export type MessageReadState = {
  readonly messageId: string
  readonly contentVersion: number
}

export const ROOM_EVENT_TYPES = [
  'room/created',
  'room/updated',
  'room/member_changed',
  'room/coordinator_changed',
  'room/archived',
  'room/restored',
  'room/message_updated',
  'room/delivery_updated',
  'room/read_updated',
  'room/summary_updated',
  'room/delegation_stopped',
] as const

export type RoomEventType = (typeof ROOM_EVENT_TYPES)[number]

export const KNOWN_HOST_EVENT_TYPES = [
  'workspace/primary-bot',
  'workspace/emergency-stop',
  'bot/created',
  'bot/defaults',
  'bot/archive-intent',
  'bot/delete-intent',
  'bot/restored',
  'bot/lifecycle_finalized',
  'binding/created',
  'send/accepted',
  'send/delivery-state',
  'send/native-accepted',
  'send/late-native-receipt',
  'turn/stop',
  'message/read',
  'native/message',
  'native/action',
  'work/created',
  'work/cancelled',
  'work/transferred',
  'work/completed',
  'work/result_merged',
  'attempt/planned',
  'attempt/ended',
  'action/updated',
  'action/resolved',
  'routine/created',
  'routine/updated',
  ...ROOM_EVENT_TYPES,
] as const

export type HostEventType = (typeof KNOWN_HOST_EVENT_TYPES)[number] | (string & {})

export type RoomEventPayloads = {
  'room/created': { readonly roomId: RoomId; readonly coordinatorBotId: BotId | null; readonly version: number }
  'room/updated': { readonly roomId: RoomId; readonly version: number; readonly name?: string }
  'room/member_changed': { readonly roomId: RoomId; readonly botId: BotId; readonly status: RoomMemberStatus; readonly roleVersion: number }
  'room/coordinator_changed': { readonly roomId: RoomId; readonly coordinatorBotId: BotId | null; readonly coordinatorRoleVersion: number; readonly version: number }
  'room/archived': { readonly roomId: RoomId; readonly version: number }
  'room/restored': { readonly roomId: RoomId; readonly version: number }
  'room/message_updated': { readonly roomId: RoomId; readonly roomMessageId: RoomMessageId; readonly seq: number; readonly contentVersion: number; readonly finalityState: RoomMessageFinality }
  'room/delivery_updated': { readonly roomId: RoomId; readonly roomMessageId: RoomMessageId; readonly deliveryId: DeliveryId; readonly recipientBotId: BotId; readonly deliveryState: DeliveryState; readonly receiptRef: string | null }
  'room/read_updated': { readonly roomId: RoomId; readonly roomMessageId: RoomMessageId; readonly seenContentVersion: number; readonly seenIsFinal: boolean }
  'room/summary_updated': { readonly roomId: RoomId; readonly summaryId: RoomSummaryId; readonly invalidated: boolean }
  'room/delegation_stopped': { readonly roomId: RoomId; readonly chainId: DelegationChainId; readonly status: RoomDelegationChainStatus; readonly depth: number; readonly totalDispatches: number }
}

export type RoomHostEvent<K extends RoomEventType = RoomEventType> = {
  readonly seq: number
  readonly type: K
  readonly createdAt: number
  readonly payload: RoomEventPayloads[K]
}

export type HostEvent = {
  readonly seq: number
  readonly type: HostEventType
  readonly createdAt: number
  readonly payload: Readonly<Record<string, unknown>>
}

export type HostEventCursor = { readonly kind: 'seq', readonly seq: number, readonly instanceId?: string } | { readonly kind: 'resync' }

export type EventPage =
  | { readonly kind: 'seq', readonly instanceId: string, readonly events: readonly HostEvent[], readonly nextSeq: number }
  | { readonly kind: 'resync', readonly snapshot: HostEventResyncSnapshot }

export type DeliveryProjection = { readonly requestId: string, readonly bindingId: string, readonly deliveryState: DeliveryState, readonly receiptRef: string | null }

/** Native message references only; null means no read acknowledgement exists. */
export type MessageVersionProjection = {
  readonly bindingId: string
  readonly messageId: string
  readonly contentVersion: number
  readonly readContentVersion: number | null
}

export type HostEventResyncSnapshot = {
  readonly instanceId: string
  readonly nextSeq: number
  readonly bots: readonly BotRecord[]
  readonly settings: WorkspaceSettings
  readonly bindings: readonly SessionBinding[]
  readonly alerts: Readonly<Record<string, AlertCounts>>
  readonly deliveries: readonly DeliveryProjection[]
  readonly messages: readonly MessageVersionProjection[]
  readonly workItems?: readonly WorkItem[]
  readonly attempts?: readonly WorkAttempt[]
  readonly workResultAnchors?: readonly WorkResultAnchor[]
  readonly actionRequired?: readonly ActionRequiredItem[]
  readonly routines?: readonly RoutineRecord[]
  readonly rooms?: readonly RoomRecord[]
  readonly roomMembers?: readonly RoomMember[]
  readonly roomMessages?: readonly RoomMessage[]
  readonly roomDeliveries?: readonly RoomDelivery[]
  readonly roomReadStates?: readonly RoomReadState[]
  readonly latestPreviews?: readonly LatestPreview[]
}

export type MainSearchHit = {
  readonly botId: string
  readonly bindingId: string
  readonly dshSessionId: string
  readonly messageId: string
  readonly excerpt: string
}

export type RoomSearchHit = {
  readonly roomId: RoomId
  readonly roomMessageId: RoomMessageId
  readonly seq: number
  readonly authorKind: RoomMessageAuthorKind
  readonly authorId: string
  readonly excerpt: string
  readonly createdAt: number
}

export type LatestPreview = {
  readonly scopeKind: 'binding' | 'room'
  readonly scopeId: string
  readonly excerpt: string
  readonly updatedAt: number
}

export type SearchRefusal = {
  readonly kind: 'room_search_unavailable'
  readonly reason: 'future_consumer'
}

const ROOM_EVENT_SET = new Set<string>(ROOM_EVENT_TYPES)
const roomEventSchemas: Record<RoomEventType, Check> = {
  'room/created': shape({ roomId: nonEmptyString, coordinatorBotId: nullable(nonEmptyString), version: nonNegInt }),
  'room/updated': shape({ roomId: nonEmptyString, version: nonNegInt }, { name: nonEmptyString }),
  'room/member_changed': shape({ roomId: nonEmptyString, botId: nonEmptyString, status: parseRoomMemberStatus, roleVersion: nonNegInt }),
  'room/coordinator_changed': shape({ roomId: nonEmptyString, coordinatorBotId: nullable(nonEmptyString), coordinatorRoleVersion: nonNegInt, version: nonNegInt }),
  'room/archived': shape({ roomId: nonEmptyString, version: nonNegInt }),
  'room/restored': shape({ roomId: nonEmptyString, version: nonNegInt }),
  'room/message_updated': shape({ roomId: nonEmptyString, roomMessageId: nonEmptyString, seq: nonNegInt, contentVersion: nonNegInt, finalityState: parseRoomMessageFinality }),
  'room/delivery_updated': value => {
    shape({ roomId: nonEmptyString, roomMessageId: nonEmptyString, deliveryId: nonEmptyString, recipientBotId: nonEmptyString, deliveryState: parseDeliveryState, receiptRef: nullable(nonEmptyString) })(value)
    const item = object(value)
    if (item.deliveryState === 'native_accepted' && item.receiptRef === null) {
      throw new Error('native acceptance requires receipt evidence')
    }
  },
  'room/read_updated': shape({ roomId: nonEmptyString, roomMessageId: nonEmptyString, seenContentVersion: nonNegInt, seenIsFinal: booleanCheck }),
  'room/summary_updated': shape({ roomId: nonEmptyString, summaryId: nonEmptyString, invalidated: booleanCheck }),
  'room/delegation_stopped': shape({ roomId: nonEmptyString, chainId: nonEmptyString, status: parseRoomDelegationChainStatus, depth: nonNegInt, totalDispatches: nonNegInt }),
}

export function isRoomEventType(value: string): value is RoomEventType {
  return ROOM_EVENT_SET.has(value)
}

export function parseRoomEventPayload<K extends RoomEventType>(type: K, value: unknown): RoomEventPayloads[K] {
  if (!Object.hasOwn(roomEventSchemas, type)) throw new Error('unknown room event type')
  roomEventSchemas[type](value)
  return value as RoomEventPayloads[K]
}

export function parseAlertCounts(value: unknown): AlertCounts {
  if (typeof value !== 'object' || value === null) throw new Error('alert counts must be an object')
  const record = value as { unreadMessageState?: unknown, workPendingReview?: unknown, actionRequiredCount?: unknown }
  return {
    unreadMessageState: nonNegIntCount(record.unreadMessageState, 'unreadMessageState'),
    workPendingReview: nonNegIntCount(record.workPendingReview, 'workPendingReview'),
    actionRequiredCount: nonNegIntCount(record.actionRequiredCount, 'actionRequiredCount'),
  }
}

export function parseLatestPreview(value: unknown): LatestPreview {
  shape({
    scopeKind: oneOf(['binding', 'room'] as const, 'preview scope'),
    scopeId: nonEmptyString,
    excerpt: textString,
    updatedAt: nonNegInt,
  })(value)
  return value as LatestPreview
}

export function parseMessageReadState(value: unknown): MessageReadState {
  if (typeof value !== 'object' || value === null) throw new Error('read state must be an object')
  const record = value as { messageId?: unknown, contentVersion?: unknown }
  if (typeof record.messageId !== 'string' || record.messageId.length === 0) throw new Error('read state requires messageId')
  return { messageId: record.messageId, contentVersion: nonNegIntCount(record.contentVersion, 'contentVersion') }
}

function nonNegIntCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return value
}

export const EMPTY_ALERT_COUNTS: AlertCounts = {
  unreadMessageState: 0,
  workPendingReview: 0,
  actionRequiredCount: 0,
}
