import {
  botId,
  hostPort,
  roomId,
  type BotRecord,
  type ExodusHostPort,
  type HostCommandRequests,
  type HostEventCursor,
  type LifecycleOp,
  type RoomMember,
  type RoomRecord,
} from '@exodus/protocol'
import { MOCK_BOTS } from './fixtures/scenarios.ts'
import { mockBindingContextUsage, mockRoomContextUsage } from './mock-context-usage.ts'
import { createMockHostState, type MockHostState } from './mock-host-state.ts'
import { mockBotSkills, mockLifecycleImpact, mockProviders, mockRetireBot, mockUpdateBotProfile, mockUsageLedger } from './mock-profile-ledger.ts'
import { mockRichUiAction, mockRichUiDataset, mockRichUiViews } from './mock-rich-ui.ts'
import { handleMockSessionCommand, isMockSessionCommand } from './mock-session-commands.ts'
import { handleMockWorkCommand, isMockWorkCommand } from './mock-work-commands.ts'

export type MockHostController = {
  readonly port: ExodusHostPort
  readonly state: MockHostState
  bumpBotToTop(targetBotId: string, previewText: string): void
}

function buildEventsPage(state: MockHostState, cursor: HostEventCursor) {
  if (cursor.kind === 'seq' && cursor.instanceId === state.instanceId && cursor.seq <= state.seq) {
    const events = state.events.filter(ev => ev.seq > cursor.seq)
    return {
      kind: 'seq' as const,
      instanceId: state.instanceId,
      events,
      nextSeq: events.at(-1)?.seq ?? cursor.seq,
    }
  }
  return {
    kind: 'resync' as const,
    snapshot: {
      instanceId: state.instanceId,
      nextSeq: state.seq,
      bots: state.bots,
      settings: state.settings,
      bindings: state.bindings,
      alerts: state.alerts,
      deliveries: state.deliveries,
      messages: [],
      workItems: state.workItems,
      attempts: state.attempts,
      workResultAnchors: state.workResultAnchors,
      actionRequired: state.actionRequired,
      rooms: state.rooms,
      roomMembers: state.roomMembers,
      roomMessages: state.roomMessages,
      roomDeliveries: state.roomDeliveries,
      roomReadStates: state.roomReadStates,
      latestPreviews: state.previews,
    },
  }
}

export function createMockHostController(): MockHostController {
  const state = createMockHostState()
  const usageAsOf = Date.now()
  const lifecycleOps = new Map<string, LifecycleOp>()

  const port = hostPort('mock_unwired', async (method, rawRequest) => {
    const req = (rawRequest ?? {}) as Record<string, unknown>
    if ((method === 'send' || method === 'sendRoomMessage') && (req as Pick<HostCommandRequests['send'], 'quoteRefs'>).quoteRefs?.length) {
      throw new Error('quote_audience_denied')
    }
    if (isMockSessionCommand(method)) return handleMockSessionCommand(state, method, req)
    if (isMockWorkCommand(method)) return handleMockWorkCommand(state, method, req)

    switch (method) {
      case 'catalog':
        return state.catalog
      case 'listBots':
        return state.bots
      case 'settings':
        return state.settings
      case 'usageLedger': return mockUsageLedger(state, req as HostCommandRequests['usageLedger'], usageAsOf)
      case 'providerDirectory': return mockProviders(state)
      case 'botSkills': return mockBotSkills(state, String(req.botId))
      case 'lifecycleImpact': return mockLifecycleImpact(state, String(req.botId))
      case 'lifecycleOp': return lifecycleOps.get(`${String(req.kind)}:${String(req.botId)}`) ?? null
      case 'updateBotProfile': return mockUpdateBotProfile(state, req as HostCommandRequests['updateBotProfile'])
      case 'setBindingCwd': {
        const input = req as HostCommandRequests['setBindingCwd']
        const existing = state.bindings.find(b => b.bindingId === input.bindingId)
        if (!existing) throw new Error('binding not found')
        const updated = { ...existing, cwd: input.cwd, version: existing.version + 1 }
        state.bindings = state.bindings.map(b => (b.bindingId === updated.bindingId ? updated : b))
        state.appendEvent('binding/updated', { bindingId: updated.bindingId, cwd: updated.cwd, version: updated.version })
        return updated
      }
      case 'updateUserProfile': {
        const input = req as HostCommandRequests['updateUserProfile']
        if (input.expectedVersion !== null && input.expectedVersion !== state.settings.version) {
          throw new Error(`version_conflict: settings version ${input.expectedVersion} does not match ${state.settings.version}`)
        }
        const updated = {
          ...state.settings,
          ...(input.userDisplayName !== undefined ? { userDisplayName: input.userDisplayName } : {}),
          ...(input.userAvatarSpec !== undefined ? { userAvatarSpec: input.userAvatarSpec } : {}),
          version: state.settings.version + 1,
        }
        state.settings = updated
        state.appendEvent('settings/updated', { version: updated.version })
        return updated
      }
      case 'readCharter': {
        const input = req as HostCommandRequests['readCharter']
        const key = input.botId === null ? 'shared' : `bot:${input.botId}`
        return state.charters.get(key) ?? {
          scope: input.botId === null ? 'shared' : 'bot',
          botId: input.botId,
          content: '',
          updatedAt: null,
          version: 0,
        }
      }
      case 'saveCharter': {
        const input = req as HostCommandRequests['saveCharter']
        const key = input.botId === null ? 'shared' : `bot:${input.botId}`
        const current = state.charters.get(key) ?? {
          scope: input.botId === null ? 'shared' as const : 'bot' as const,
          botId: input.botId,
          content: '',
          updatedAt: null,
          version: 0,
        }
        if (input.expectedVersion !== null && input.expectedVersion !== current.version) {
          throw new Error(`version_conflict: charter version ${input.expectedVersion} does not match ${current.version}`)
        }
        const saved = {
          scope: current.scope,
          botId: input.botId,
          content: input.content,
          updatedAt: Date.now(),
          version: current.version + 1,
        }
        state.charters.set(key, saved)
        state.appendEvent('charter/updated', { scope: saved.scope, botId: saved.botId, version: saved.version })
        return saved
      }
      case 'events':
        return buildEventsPage(state, req.cursor as HostEventCursor)
      case 'richUiViews':
        return mockRichUiViews(req as HostCommandRequests['richUiViews'])
      case 'richUiDataset':
        return mockRichUiDataset(req as HostCommandRequests['richUiDataset'])
      case 'richUiSubmit':
        return mockRichUiAction(req as HostCommandRequests['richUiSubmit'])
      case 'richUiReconcile':
        return mockRichUiAction(req as HostCommandRequests['richUiReconcile'])
      case 'bindingContextUsage':
        return mockBindingContextUsage(state, (req as HostCommandRequests['bindingContextUsage']).bindingId)
      case 'roomContextUsage':
        return mockRoomContextUsage(state, req as HostCommandRequests['roomContextUsage'])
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
        state.bots = [...state.bots, created]
        state.bindings = [
          ...state.bindings,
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
        if (!state.settings.primaryBotId) {
          state.settings = { ...state.settings, primaryBotId: newId, version: state.settings.version + 1 }
        }
        return created
      }
      case 'batchCreate': {
        const items = (req.items as { itemId: string; name: string }[]) ?? []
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
        state.bots = [...state.bots, ...createdList]
        return { requestId: String(req.requestId), bots: [MOCK_BOTS[1], MOCK_BOTS[2], ...createdList], failures: [] }
      }
      case 'updateDefaults': {
        const target = state.bots.find(b => b.botId === req.botId)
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
        state.bots = state.bots.map(b => (b.botId === updated.botId ? updated : b))
        return updated
      }
      case 'archive':
      case 'permanentlyDelete': {
        const kind = method === 'archive' ? 'archive' : 'permanent_delete'
        const key = `${kind}:${String(req.botId)}`
        const receipt = (kind === 'permanent_delete' ? lifecycleOps.get(key) : undefined)
          ?? mockRetireBot(state, kind, req as HostCommandRequests['archive'])
        lifecycleOps.set(key, receipt)
        return receipt
      }
      case 'restore': {
        const target = state.bots.find(b => b.botId === req.botId)
        if (!target) throw new Error('bot not found')
        state.bots = state.bots.map(b => (b.botId === target.botId ? { ...b, lifecycleState: 'active', version: b.version + 1 } : b))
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
        state.rooms = [...state.rooms, newRoom]
        const memberIds = (req.initialBotIds as string[] | undefined) ?? []
        const newMembers: RoomMember[] = memberIds.map(id => ({
          roomId: newRoom.roomId,
          botId: botId(id),
          status: 'active',
          roleVersion: 1,
          joinedAt: now,
          removedAt: null,
        }))
        state.roomMembers = [...state.roomMembers, ...newMembers]
        return { room: newRoom, members: newMembers }
      }
      case 'handoffCoordinator': {
        const targetRoomId = String(req.roomId)
        const nextCoordinator = botId(String(req.nextCoordinatorBotId))
        const existing = state.rooms.find(r => r.roomId === targetRoomId)
        if (!existing) throw new Error('room not found')
        const updated: RoomRecord = {
          ...existing,
          coordinatorBotId: nextCoordinator,
          coordinatorRoleVersion: existing.coordinatorRoleVersion + 1,
          version: existing.version + 1,
          updatedAt: Date.now(),
        }
        state.rooms = state.rooms.map(r => (r.roomId === updated.roomId ? updated : r))
        return updated
      }
      case 'searchMain': {
        const q = String(req.query ?? '').toLowerCase()
        return state.previews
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
        return state.roomMessages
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
    state,
    bumpBotToTop(targetBotId: string, previewText: string) {
      const now = Date.now()
      state.nextSeq()
      const binding = state.bindings.find(b => b.botId === targetBotId && b.kind === 'bot_main')
      const scopeId = binding?.bindingId ?? `bind-${targetBotId}`
      state.previews = [
        ...state.previews.filter(p => p.scopeId !== scopeId),
        { scopeKind: 'binding', scopeId, excerpt: previewText, updatedAt: now },
      ]
      state.bots = state.bots.map(b => (b.botId === targetBotId ? { ...b, updatedAt: now } : b))
    },
  }
}
