import {
  botId,
  hostPort,
  roomId,
  roomMessageId,
  type BotRecord,
  type ExodusHostPort,
  type LatestPreview,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkspaceSettings,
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

export type MockHostController = {
  readonly port: ExodusHostPort
  bumpBotToTop(targetBotId: string, previewText: string): void
}

const MOCK_WORK_ORIGIN_MESSAGE: Readonly<Record<string, string>> = {
  'wi-1': 'm-4',
  'wi-2': 'm-4',
  'wi-3': 'l-10',
}

export function createMockHostController(): MockHostController {
  let bots: BotRecord[] = [...MOCK_BOTS]
  let settings: WorkspaceSettings = { ...MOCK_SETTINGS }
  let bindings: SessionBinding[] = [...MOCK_BINDINGS]
  let rooms: RoomRecord[] = [...MOCK_ROOMS]
  let roomMembers: RoomMember[] = [...MOCK_ROOM_MEMBERS]
  let roomMessages: RoomMessage[] = [...MOCK_ROOM_MESSAGES]
  let previews: LatestPreview[] = [...MOCK_PREVIEWS]
  const workItems = MOCK_WORK_ITEMS.map(item => (
    MOCK_WORK_ORIGIN_MESSAGE[item.workItemId]
      ? { ...item, originMessageId: MOCK_WORK_ORIGIN_MESSAGE[item.workItemId]! }
      : item
  ))
  let seq = 10

  const port = hostPort('mock_unwired', async (method, rawRequest) => {
    const req = (rawRequest ?? {}) as Record<string, unknown>
    switch (method) {
      case 'catalog':
        return MOCK_CATALOG
      case 'listBots':
        return bots
      case 'settings':
        return settings
      case 'events':
        return {
          kind: 'resync',
          snapshot: {
            instanceId: 'mock-instance',
            nextSeq: seq,
            bots,
            settings,
            bindings,
            alerts: MOCK_ALERTS,
            deliveries: [],
            messages: [],
            workItems,
            rooms,
            roomMembers,
            roomMessages,
            latestPreviews: previews,
          },
        }
      case 'createBot': {
        const now = Date.now()
        const newId = botId(`bot-mock-${now}`)
        const ready = Boolean(req.defaultProviderId && req.defaultModelId)
        const created: BotRecord = {
          botId: newId,
          name: String(req.name),
          avatarSpec: (req.avatarSpec as BotRecord['avatarSpec'] | undefined) ?? { kind: 'hue', hueIndex: 2 },
          defaultProviderId: (req.defaultProviderId as string | null) ?? null,
          defaultModelId: (req.defaultModelId as string | null) ?? null,
          defaultEffort: (req.defaultEffort as string | null) ?? null,
          skillFilterPolicy: null,
          readinessState: ready ? 'ready' : 'model_unavailable',
          lifecycleState: 'active',
          version: 0,
          createdAt: now,
          updatedAt: now,
        }
        bots = [...bots, created]
        bindings = [
          ...bindings,
          {
            bindingId: `bind-${newId}`,
            kind: 'bot_main',
            botId: newId,
            callerBotId: null,
            roomId: null,
            workItemId: null,
            dshSessionId: `dsh-${newId}`,
            parentBindingId: null,
            cutPointRef: null,
            cwd: null,
            workspaceTarget: null,
            status: 'active',
            leaseVersion: 1,
            version: 0,
          },
        ]
        if (!settings.primaryBotId) {
          settings = { ...settings, primaryBotId: newId, version: settings.version + 1 }
        }
        return created
      }
      case 'batchCreate': {
        const items = (req.items as { itemId: string, name: string }[]) ?? []
        const now = Date.now()
        const createdList: BotRecord[] = items.map((item, idx) => ({
          botId: botId(`bot-retry-${now}-${idx}`),
          name: item.name === 'item-sage' ? 'Sage' : item.name,
          avatarSpec: { kind: 'hue', hueIndex: (idx + 5) % 10 },
          defaultProviderId: 'deepseek',
          defaultModelId: 'deepseek-chat',
          defaultEffort: 'medium',
          skillFilterPolicy: null,
          readinessState: 'ready',
          lifecycleState: 'active',
          version: 0,
          createdAt: now,
          updatedAt: now,
        }))
        bots = [...bots, ...createdList]
        return { requestId: String(req.requestId), bots: [MOCK_BOTS[1], MOCK_BOTS[2], ...createdList], failures: [] }
      }
      case 'updateDefaults': {
        const target = bots.find(b => b.botId === req.botId)
        if (!target) throw new Error('bot not found')
        const updated: BotRecord = {
          ...target,
          defaultProviderId: (req.defaultProviderId as string | null) ?? null,
          defaultModelId: (req.defaultModelId as string | null) ?? null,
          defaultEffort: (req.defaultEffort as string | null) ?? null,
          readinessState: req.defaultProviderId && req.defaultModelId ? 'ready' : 'model_unavailable',
          version: target.version + 1,
          updatedAt: Date.now(),
        }
        bots = bots.map(b => (b.botId === updated.botId ? updated : b))
        return updated
      }
      case 'archive': {
        const target = bots.find(b => b.botId === req.botId)
        if (!target) throw new Error('bot not found')
        bots = bots.map(b => (b.botId === target.botId ? { ...b, lifecycleState: 'archived', version: b.version + 1 } : b))
        if (settings.primaryBotId === target.botId && req.successorPrimaryBotId) {
          settings = { ...settings, primaryBotId: String(req.successorPrimaryBotId), version: settings.version + 1 }
        }
        return { opId: `op-${Date.now()}`, botId: target.botId, version: target.version + 1, kind: 'archive', items: [] }
      }
      case 'restore': {
        const target = bots.find(b => b.botId === req.botId)
        if (!target) throw new Error('bot not found')
        bots = bots.map(b => (b.botId === target.botId ? { ...b, lifecycleState: 'active', version: b.version + 1 } : b))
        return { opId: `op-${Date.now()}`, botId: target.botId, version: target.version + 1, kind: 'restore', items: [] }
      }
      case 'createRoom': {
        const now = Date.now()
        const newRoom: RoomRecord = {
          roomId: roomId(`room-mock-${now}`),
          name: String(req.name),
          coordinatorBotId: (req.coordinatorBotId as ReturnType<typeof botId> | undefined) ?? null,
          coordinatorRoleVersion: 1,
          lifecycleState: 'active',
          version: 0,
          createdAt: now,
          updatedAt: now,
        }
        rooms = [...rooms, newRoom]
        const memberIds = (req.initialBotIds as string[] | undefined) ?? []
        const newMembers: RoomMember[] = memberIds.map(id => ({
          roomId: newRoom.roomId,
          botId: botId(id),
          status: 'active',
          roleVersion: 1,
          joinedAt: now,
          removedAt: null,
        }))
        roomMembers = [...roomMembers, ...newMembers]
        return { room: newRoom, members: newMembers }
      }
      case 'handoffCoordinator': {
        const targetRoomId = String(req.roomId)
        const nextCoordinator = botId(String(req.nextCoordinatorBotId))
        const existing = rooms.find(r => r.roomId === targetRoomId)
        if (!existing) throw new Error('room not found')
        const updated: RoomRecord = {
          ...existing,
          coordinatorBotId: nextCoordinator,
          coordinatorRoleVersion: existing.coordinatorRoleVersion + 1,
          version: existing.version + 1,
          updatedAt: Date.now(),
        }
        rooms = rooms.map(r => (r.roomId === updated.roomId ? updated : r))
        return updated
      }
      case 'roomMessages': {
        const targetRoomId = String(req.roomId)
        return {
          messages: roomMessages.filter(m => m.roomId === targetRoomId),
          deliveries: [],
          readStates: [],
          hasMore: false,
        }
      }
      case 'sendRoomMessage': {
        const now = Date.now()
        const targetRoomId = roomId(String(req.roomId))
        const msg: RoomMessage = {
          roomMessageId: roomMessageId(`rm-${now}`),
          roomId: targetRoomId,
          seq: roomMessages.length + 1,
          authorKind: 'user',
          authorId: 'owner',
          replyToMessageId: null,
          body: String(req.text),
          richAnchors: [],
          contentVersion: 1,
          finalityState: 'committed_complete',
          bindingId: null,
          dshSessionId: null,
          nativeTurn: null,
          nativeStep: null,
          nativeAttemptId: null,
          nativeMessageId: null,
          dshSourceRef: null,
          delegationChainId: null,
          createdAt: now,
          updatedAt: now,
        }
        roomMessages = [...roomMessages, msg]
        return { kind: 'accepted', message: msg, deliveries: [] }
      }
      case 'send': {
        const bot = bots.find(b => b.botId === req.botId)
        if (!bot || bot.readinessState !== 'ready') throw new Error('Bot model is not ready')
        const now = Date.now()
        return {
          requestId: String(req.requestId),
          bindingId: `bind-${bot.botId}`,
          dshSessionId: `dsh-${bot.botId}`,
          nativeRequestId: `native-${now}`,
          snapshot: {
            revision: 1,
            providerId: bot.defaultProviderId ?? 'deepseek',
            modelId: bot.defaultModelId ?? 'deepseek-chat',
            effort: bot.defaultEffort ?? 'medium',
            cwd: null,
            fileRefs: [],
          },
          deliveryState: 'native_accepted',
          receiptRef: `rcpt-${now}`,
        }
      }
      case 'stop':
        return { remaining: 0, stoppedTurn: null, result: 'cancellation_requested' }
      case 'queue':
        return {
          sessionId: `dsh-${String(req.bindingId ?? 'mock')}`,
          bindingId: String(req.bindingId ?? 'bind-moss'),
          agentStatus: 'idle',
          remaining: [],
        }
      case 'searchMain': {
        const q = String(req.query ?? '').toLowerCase()
        return previews
          .filter(p => p.scopeKind === 'binding' && p.excerpt.toLowerCase().includes(q))
          .map(p => ({
            botId: p.scopeId.replace('bind-', ''),
            bindingId: p.scopeId,
            dshSessionId: `dsh-${p.scopeId}`,
            messageId: `msg-${p.scopeId}`,
            excerpt: p.excerpt,
          }))
      }
      case 'searchRoom': {
        const q = String(req.query ?? '').toLowerCase()
        return roomMessages
          .filter(m => m.body.toLowerCase().includes(q))
          .map(m => ({
            roomId: m.roomId,
            roomMessageId: m.roomMessageId,
            seq: m.seq,
            authorKind: m.authorKind,
            authorId: m.authorId,
            excerpt: m.body,
            createdAt: m.createdAt,
          }))
      }
      default:
        throw new Error(`mock method ${method} is not wired`)
    }
  })

  return {
    port,
    bumpBotToTop(targetBotId: string, previewText: string) {
      const now = Date.now()
      seq += 1
      const binding = bindings.find(b => b.botId === targetBotId && b.kind === 'bot_main')
      const scopeId = binding?.bindingId ?? `bind-${targetBotId}`
      previews = [
        ...previews.filter(p => p.scopeId !== scopeId),
        { scopeKind: 'binding', scopeId, excerpt: previewText, updatedAt: now },
      ]
      bots = bots.map(b => (b.botId === targetBotId ? { ...b, updatedAt: now } : b))
    },
  }
}
