import { describe, expect, it } from 'vitest'
import { botId, roomId, type BotRecord, type RoomRecord } from '@exodus/protocol'
import {
  captureOriginSnapshot,
  computeRestoredScrollTop,
  formatForkSessionLabel,
  validateOriginAvailability,
  type OriginRouteInput,
} from '../src/client/shell/branch-origin.ts'

const ACTIVE_BOT: BotRecord = {
  botId: botId('bot-moss'),
  name: 'Moss',
  avatarSpec: { kind: 'hue', hueIndex: 3 },
  defaultProviderId: 'deepseek',
  defaultModelId: 'deepseek-chat',
  defaultEffort: 'medium',
  skillFilterPolicy: null,
  readinessState: 'ready',
  lifecycleState: 'active',
  version: 1,
  createdAt: 1,
  updatedAt: 1,
}

const ARCHIVED_BOT: BotRecord = {
  ...ACTIVE_BOT,
  botId: botId('bot-old'),
  name: 'OldBot',
  lifecycleState: 'archived',
}

const ACTIVE_ROOM: RoomRecord = {
  roomId: roomId('room-garden'),
  name: 'Garden Study',
  coordinatorBotId: botId('bot-moss'),
  coordinatorRoleVersion: 1,
  lifecycleState: 'active',
  version: 1,
  createdAt: 1,
  updatedAt: 1,
}

const BASE_ROUTE: OriginRouteInput = {
  routeKind: 'bot',
  targetId: 'bot-moss',
  sessionCardOpen: true,
  rightPanelOpen: true,
  rightPanelWidth: 460,
  rightPanelTab: 'preview',
}

describe('branch origin snapshot capture, validation, and scroll restoration', () => {
  it('captures route, scroll anchor, draft key, and panel state when leaving Main or Room', () => {
    const snap = captureOriginSnapshot({
      routeState: BASE_ROUTE,
      draftKey: 'bot:bot-moss',
      scrollTop: 412,
      anchorTurnId: 'chat:m-3',
      anchorOffset: 18,
    })

    expect(snap).toEqual({
      routeKind: 'bot',
      targetId: 'bot-moss',
      anchorTurnId: 'chat:m-3',
      anchorOffset: 18,
      scrollTop: 412,
      draftKey: 'bot:bot-moss',
      rightPanel: { open: true, tab: 'preview', width: 460 },
      sessionCardOpen: true,
    })

    expect(captureOriginSnapshot({
      routeState: { ...BASE_ROUTE, routeKind: 'settings', targetId: null },
      draftKey: '',
      scrollTop: 0,
      anchorTurnId: null,
      anchorOffset: 0,
    })).toBeNull()
  })

  it('rejects return when origin bot or room was archived or deleted', () => {
    const botSnap = captureOriginSnapshot({
      routeState: { ...BASE_ROUTE, routeKind: 'bot', targetId: 'bot-old' },
      draftKey: 'bot:bot-old',
      scrollTop: 100,
      anchorTurnId: null,
      anchorOffset: 0,
    })!

    const archivedCheck = validateOriginAvailability(botSnap, {
      bots: [ACTIVE_BOT, ARCHIVED_BOT],
      rooms: [ACTIVE_ROOM],
    })
    expect(archivedCheck.available).toBe(false)

    const roomSnap = captureOriginSnapshot({
      routeState: { ...BASE_ROUTE, routeKind: 'room', targetId: 'room-garden' },
      draftKey: 'room:room-garden',
      scrollTop: 220,
      anchorTurnId: 'room:rm-2',
      anchorOffset: 10,
    })!

    expect(validateOriginAvailability(roomSnap, {
      bots: [ACTIVE_BOT],
      rooms: [ACTIVE_ROOM],
    })).toEqual({ available: true })

    expect(validateOriginAvailability(roomSnap, {
      bots: [ACTIVE_BOT],
      rooms: [{ ...ACTIVE_ROOM, lifecycleState: 'archived' }],
    }).available).toBe(false)
  })

  it('restores exact scrollTop using anchor element offset and falls back when anchor is absent', () => {
    expect(computeRestoredScrollTop({
      currentScrollTop: 0,
      anchorViewportTop: 340,
      containerViewportTop: 100,
      savedAnchorOffset: 24,
      fallbackScrollTop: 190,
    })).toBe(216)

    expect(computeRestoredScrollTop({
      currentScrollTop: 0,
      anchorViewportTop: null,
      containerViewportTop: 100,
      savedAnchorOffset: 24,
      fallbackScrollTop: 190,
    })).toBe(190)
  })

  it('formats distinct Fork session label from cut-point without conflating with task title', () => {
    expect(formatForkSessionLabel({ cutPointRef: '12:4', branchId: 'fork-abcdef' })).toBe('会话 · 切点 12:4')
    expect(formatForkSessionLabel({ sessionLabel: '分支会话 A', cutPointRef: '12:4', branchId: 'fork-abcdef' })).toBe('分支会话 A')
  })
})
