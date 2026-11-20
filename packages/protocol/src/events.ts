import type { ActionRequiredItem } from './action-required.ts'
import type { BotRecord, WorkspaceSettings } from './bot.ts'
import type { DeliveryState } from './delivery.ts'
import type { RoutineRecord } from './routine.ts'
import type { SessionBinding } from './binding.ts'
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

export type HostEvent = {
  readonly seq: number
  readonly type: string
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
}

export type MainSearchHit = {
  readonly botId: string
  readonly bindingId: string
  readonly dshSessionId: string
  readonly messageId: string
  readonly excerpt: string
}

export type SearchRefusal = {
  readonly kind: 'room_search_unavailable'
  readonly reason: 'future_consumer'
}

function requireCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`)
  }
  return value
}

export function parseAlertCounts(value: unknown): AlertCounts {
  if (typeof value !== 'object' || value === null) throw new Error('alert counts must be an object')
  const record = value as {
    unreadMessageState?: unknown
    workPendingReview?: unknown
    actionRequiredCount?: unknown
  }
  return {
    unreadMessageState: requireCount(record.unreadMessageState, 'unreadMessageState'),
    workPendingReview: requireCount(record.workPendingReview, 'workPendingReview'),
    actionRequiredCount: requireCount(record.actionRequiredCount, 'actionRequiredCount'),
  }
}

export function parseMessageReadState(value: unknown): MessageReadState {
  if (typeof value !== 'object' || value === null) throw new Error('read state must be an object')
  const record = value as { messageId?: unknown, contentVersion?: unknown }
  if (typeof record.messageId !== 'string' || record.messageId.length === 0) {
    throw new Error('read state requires messageId')
  }
  return {
    messageId: record.messageId,
    contentVersion: requireCount(record.contentVersion, 'contentVersion'),
  }
}

export const EMPTY_ALERT_COUNTS: AlertCounts = {
  unreadMessageState: 0,
  workPendingReview: 0,
  actionRequiredCount: 0,
}
