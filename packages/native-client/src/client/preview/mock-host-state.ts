import type {
  ActionRequiredItem,
  AlertCounts,
  BotRecord,
  CharterDocumentView,
  HostEvent,
  HostEventResyncSnapshot,
  HostEventType,
  LatestPreview,
  ModelEntry,
  QueueSnapshot,
  RoomDelivery,
  RoomMember,
  RoomMessage,
  RoomReadState,
  RoomRecord,
  SendReceipt,
  SessionBinding,
  WorkAttempt,
  WorkItem,
  WorkResultAnchor,
  WorkspaceSettings,
} from '@exodus/protocol'
import {
  MOCK_ALERTS,
  MOCK_BINDINGS,
  MOCK_BOTS,
  MOCK_CATALOG,
  MOCK_PREVIEWS,
  MOCK_ROOM_MEMBERS,
  MOCK_ROOM_MESSAGES,
  MOCK_ROOMS,
  MOCK_SETTINGS,
  MOCK_WORK_ITEMS,
} from './fixtures/scenarios.ts'

export type MockDeliveryProjection = HostEventResyncSnapshot['deliveries'][number]
export type MockQueueItemView = QueueSnapshot['remaining'][number]

export interface MockSessionQueueState {
  agentStatus: 'idle' | 'running' | 'missing'
  activeTurn: number | null
  items: MockQueueItemView[]
}

export interface MockHostState {
  readonly instanceId: string
  seq: number
  catalog: readonly ModelEntry[]
  bots: BotRecord[]
  settings: WorkspaceSettings
  bindings: SessionBinding[]
  alerts: Record<string, AlertCounts>
  deliveries: MockDeliveryProjection[]
  rooms: RoomRecord[]
  roomMembers: RoomMember[]
  roomMessages: RoomMessage[]
  roomDeliveries: RoomDelivery[]
  roomReadStates: RoomReadState[]
  previews: LatestPreview[]
  workItems: WorkItem[]
  attempts: WorkAttempt[]
  workResultAnchors: WorkResultAnchor[]
  actionRequired: ActionRequiredItem[]
  events: HostEvent[]
  queuesByBinding: Map<string, MockSessionQueueState>
  sendReceiptsByRequestId: Map<string, SendReceipt>
  charters: Map<string, CharterDocumentView>
  nextSeq(): number
  appendEvent(type: HostEventType, payload: Readonly<Record<string, unknown>>): HostEvent
}

const MOCK_WORK_ORIGIN_MESSAGE: Readonly<Record<string, string>> = {
  'wi-1': 'm-4',
  'wi-2': 'm-4',
  'wi-3': 'l-10',
}

export function createMockHostState(): MockHostState {
  const workItems: WorkItem[] = MOCK_WORK_ITEMS.map(item => (
    MOCK_WORK_ORIGIN_MESSAGE[item.workItemId]
      ? { ...item, originMessageId: MOCK_WORK_ORIGIN_MESSAGE[item.workItemId]! }
      : { ...item }
  ))

  const state: MockHostState = {
    instanceId: 'mock-instance',
    seq: 10,
    catalog: [...MOCK_CATALOG],
    bots: [...MOCK_BOTS],
    settings: { ...MOCK_SETTINGS },
    bindings: [...MOCK_BINDINGS],
    alerts: { ...MOCK_ALERTS },
    deliveries: [],
    rooms: [...MOCK_ROOMS],
    roomMembers: [...MOCK_ROOM_MEMBERS],
    roomMessages: [...MOCK_ROOM_MESSAGES],
    roomDeliveries: [],
    roomReadStates: [],
    previews: [...MOCK_PREVIEWS],
    workItems,
    attempts: [],
    workResultAnchors: [],
    actionRequired: [],
    events: [],
    queuesByBinding: new Map(),
    sendReceiptsByRequestId: new Map(),
    charters: new Map([
      ['shared', {
        scope: 'shared',
        botId: null,
        content: '# 全局共用约定\n\n- 回答优先使用清晰简洁的中文。\n- 涉及文件修改前先说明计划。\n',
        updatedAt: Date.now() - 3600_000,
        version: 1,
      }],
    ]),
    nextSeq() {
      state.seq += 1
      return state.seq
    },
    appendEvent(type, payload) {
      const event: HostEvent = {
        seq: state.nextSeq(),
        type,
        createdAt: Date.now(),
        payload,
      }
      state.events.push(event)
      return event
    },
  }

  return state
}
