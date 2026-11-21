import {
  botId, isTerminalWorkItemStatus, parseSkillFilterPolicy, roomId, workItemId,
  type BotRecord, type HostCommandRequests, type LifecycleImpact, type LifecycleOp,
  type ProviderDirectoryEntry, type UsageLedgerQuery, type UsageLedgerResult, type UsageLedgerRow,
} from '@exodus/protocol'
import { tokenColumns } from '../profile/usage-ledger-model.ts'
import type { MockHostState } from './mock-host-state.ts'

const dayMs = 86_400_000
const activityDays = 53 * 7

const routes: readonly ProviderDirectoryEntry[] = [
  { providerId: 'deepseek', displayName: 'DeepSeek', registered: true, declared: false,
    defaultBaseURL: null, nativeAuth: { oauth: false, envNames: ['DEEPSEEK_API_KEY'] }, configError: null },
  { providerId: 'openai', displayName: 'OpenAI', registered: false, declared: false,
    defaultBaseURL: null, nativeAuth: { oauth: true, envNames: ['OPENAI_API_KEY'] }, configError: null },
  { providerId: 'anthropic', displayName: 'Anthropic', registered: false, declared: false,
    defaultBaseURL: null, nativeAuth: { oauth: false, envNames: ['ANTHROPIC_API_KEY'] }, configError: null },
  { providerId: 'google', displayName: 'Google', registered: false, declared: false,
    defaultBaseURL: null, nativeAuth: { oauth: false, envNames: ['GEMINI_API_KEY'] }, configError: null },
  { providerId: 'local-gateway', displayName: 'Local Gateway', registered: false, declared: true,
    defaultBaseURL: 'http://localhost:8317/v1', nativeAuth: null, configError: null },
]

export function mockProviders(state: MockHostState): readonly ProviderDirectoryEntry[] {
  const extras = [...new Set(state.catalog.map(model => model.providerId))].filter(id => !routes.some(route => route.providerId === id))
  return [...routes, ...extras.map(providerId => ({
    providerId, displayName: providerId, registered: true, declared: false, defaultBaseURL: null,
    nativeAuth: null, configError: null,
  }))]
}

type Counts = { requestCount: number } & {
  [K in (typeof tokenColumns)[number][0]]: { sum: number, reportedRequests: number }
}

function counts(): Counts {
  return {
    requestCount: 0, input: { sum: 0, reportedRequests: 0 }, output: { sum: 0, reportedRequests: 0 },
    cacheRead: { sum: 0, reportedRequests: 0 }, cacheWrite: { sum: 0, reportedRequests: 0 }, total: { sum: 0, reportedRequests: 0 },
  }
}

const fixtures = [
  { botId: botId('bot-moss'), sessionKind: 'main', modelId: 'deepseek-chat', roomId: null, workItemId: null },
  { botId: botId('bot-linus'), sessionKind: 'main', modelId: 'deepseek-reasoner', roomId: null, workItemId: null },
  { botId: botId('bot-moss'), sessionKind: 'room', modelId: 'deepseek-chat', roomId: roomId('room-garden'), workItemId: null },
  { botId: botId('bot-moss'), sessionKind: 'fork', modelId: 'deepseek-chat', roomId: null, workItemId: workItemId('wi-1') },
  { botId: botId('bot-coral'), sessionKind: 'worker', modelId: 'deepseek-reasoner', roomId: null, workItemId: workItemId('wi-2') },
] as const

export function mockUsageLedger(state: MockHostState, query: UsageLedgerQuery, now: number): UsageLedgerResult {
  const rows: UsageLedgerRow[] = []
  const totals = counts()
  const providerId = 'deepseek'
  const firstDay = Math.floor((query.untilMs - query.tzOffsetMinutes * 60_000) / dayMs) - activityDays + 1
  const activity = query.includeActivity ? Array.from({ length: activityDays }, (_, index) => ({
    day: new Date((firstDay + index) * dayMs).toISOString().slice(0, 10), requestCount: 0,
  })) : null
  let lastSuccess: number | undefined

  for (const [index, fixture] of fixtures.entries()) {
    if (state.bots.find(bot => bot.botId === fixture.botId)?.lifecycleState === 'deleted_tombstone') continue
    const dims = { ...fixture, providerId }
    const selected = Object.entries(query.filters).every(([key, value]) => dims[key as keyof typeof dims] === value)
    const row = { ...dims, ...counts() }
    for (let offset = index; offset < activityDays; offset += index + 2) {
      const time = now - 15_000 - offset * dayMs
      if (time > query.untilMs) continue
      lastSuccess = Math.max(lastSuccess ?? 0, time)
      if (!selected) continue
      const day = activity?.[Math.floor((time - query.tzOffsetMinutes * 60_000) / dayMs) - firstDay]
      const amount = 1 + (offset * 7 + index) % 13
      if (day) day.requestCount += amount
      if (query.sinceMs !== null && time < query.sinceMs) continue
      const input = 230 + index * 40
      const output = 58 + index * 20
      const cacheRead = 20 * index
      const cacheWrite = index % 2 === 0 ? 30 : undefined
      const tokens = { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + (cacheWrite ?? 0) }
      for (const target of [row, totals]) {
        target.requestCount += amount
        for (const [key] of tokenColumns) {
          const value = tokens[key]
          if (value === undefined) continue
          target[key].sum += value * amount
          target[key].reportedRequests += amount
        }
      }
    }
    if (row.requestCount > 0) rows.push(row)
  }

  const reasons: string[] = []
  if (tokenColumns.some(([key]) => totals[key].reportedRequests !== totals.requestCount)) reasons.push('usage_not_reported')
  if (state.bots.some(bot => bot.lifecycleState === 'deleted_tombstone')) reasons.push('deleted_sessions_purged')
  return {
    rows, totals, activity, completeness: reasons.length > 0 ? 'partial' : 'complete',
    incompleteReasons: reasons, unreadableSessionCount: 0,
    lastKnownSuccessByProvider: lastSuccess === undefined ? {} : { [providerId]: lastSuccess },
  }
}

const previewSkills = [
  { name: 'summarize', description: '整理工作区资料', source: 'project-dsh' },
  { name: 'review', description: '检查变更', source: 'user-dsh' },
]

export function mockBotSkills(state: MockHostState, targetId: string) {
  const bot = requireBot(state, targetId)
  const available = previewSkills
  const policy = bot.skillFilterPolicy === null ? { mode: 'all' as const } : parseSkillFilterPolicy(bot.skillFilterPolicy)
  const missing = policy.mode === 'allow' ? policy.skills.filter(name => !available.some(skill => skill.name === name)) : []
  return { available, policy, missing }
}

export function mockUpdateBotProfile(state: MockHostState, request: HostCommandRequests['updateBotProfile']): BotRecord {
  const bot = requireBot(state, request.botId)
  checkVersion(bot, request.expectedVersion)
  const policy = request.skillFilterPolicy == null ? request.skillFilterPolicy : parseSkillFilterPolicy(request.skillFilterPolicy)
  if (policy?.mode === 'allow') {
    const unknown = policy.skills.find(name => !previewSkills.some(skill => skill.name === name))
    if (unknown) throw new Error(`unknown skill: ${unknown}`)
  }
  const updated = {
    ...bot, name: request.name?.trim() ?? bot.name, avatarSpec: request.avatarSpec ?? bot.avatarSpec,
    ...(request.systemPrompt !== undefined ? { systemPrompt: request.systemPrompt } : {}),
    ...(request.defaultCwd !== undefined ? { defaultCwd: request.defaultCwd } : {}),
    skillFilterPolicy: policy === undefined ? bot.skillFilterPolicy : policy === null ? null : JSON.stringify(policy),
    version: bot.version + 1, updatedAt: Date.now(),
  }
  state.bots = state.bots.map(entry => entry.botId === bot.botId ? updated : entry)
  state.appendEvent('bot/updated', { botId: bot.botId })
  return updated
}

export function mockLifecycleImpact(state: MockHostState, targetId: string): LifecycleImpact {
  const bot = requireBot(state, targetId)
  const primaryCandidates = state.bots.filter(candidate => candidate.botId !== targetId && candidate.lifecycleState === 'active')
    .map(candidate => ({ botId: botId(candidate.botId), name: candidate.name }))
  const isMember = (id: string, room: string) => state.roomMembers.some(member =>
    member.roomId === room && member.botId === id && member.status === 'active')
  return {
    version: bot.version, isPrimary: state.settings.primaryBotId === targetId, primaryCandidates,
    coordinatorRooms: state.rooms.filter(room => room.coordinatorBotId === targetId).map(({ roomId, name, version }) => ({
      roomId, name, version, eligibleSuccessors: primaryCandidates.filter(candidate => isMember(candidate.botId, roomId)),
    })),
    memberRooms: state.rooms.filter(room => isMember(targetId, room.roomId)).map(({ roomId, name }) => ({ roomId, name })),
    activeWorkItems: state.workItems.filter(work => work.ownerBotId === targetId && !work.cancelRequested && !isTerminalWorkItemStatus(work.status))
      .map(work => ({ workItemId: workItemId(work.workItemId), title: work.title, status: work.status })),
    pendingDeliveryCount: 0, enabledRoutineCount: 0,
  }
}

export function mockRetireBot(
  state: MockHostState, kind: 'archive' | 'permanent_delete',
  request: HostCommandRequests['archive'],
): LifecycleOp {
  const target = requireBot(state, request.botId)
  checkVersion(target, request.expectedVersion)
  const deleted = kind === 'permanent_delete'
  const updated: BotRecord = {
    ...target,
    ...(deleted ? { name: 'Deleted', avatarSpec: { kind: 'hue', hueIndex: 0 }, skillFilterPolicy: null } as const : {}),
    lifecycleState: deleted ? 'deleted_tombstone' : 'archived', version: target.version + 1,
  }
  if (state.settings.primaryBotId === target.botId) {
    state.settings = { ...state.settings, primaryBotId: request.successorPrimaryBotId, version: state.settings.version + 1 }
  }
  state.bots = state.bots.map(bot => bot.botId === target.botId ? updated : bot)
  state.rooms = state.rooms.map(room => room.coordinatorBotId !== target.botId ? room : {
    ...room, coordinatorBotId: null, coordinatorRoleVersion: room.coordinatorRoleVersion + 1, version: room.version + 1,
  })
  state.roomMembers = state.roomMembers.map(member => member.botId !== target.botId ? member : { ...member, status: 'removed', removedAt: Date.now() })
  if (deleted) state.roomMessages = state.roomMessages.map(message =>
    message.authorKind === 'bot' && message.authorId === target.botId
      ? { ...message, authorKind: 'deleted_bot_tombstone', authorId: 'deleted' } : message)
  state.appendEvent('bot/lifecycle_finalized', { botId: target.botId, version: updated.version })
  return {
    opId: `mock-${kind}-${target.botId}-${updated.version}`, botId: target.botId, kind, version: updated.version,
    items: [
      { kind: 'dsh_private_session', state: 'completed', detail: null },
      { kind: 'dsh_private_attachment', state: 'completed', detail: null },
      { kind: 'exodus_private_snapshot', state: 'completed', detail: null },
      { kind: 'running_work', state: 'completed', detail: null },
      { kind: 'room_shared_tombstone', state: 'completed', detail: null },
      { kind: 'alaya_grants', state: 'unwired', detail: null },
      { kind: 'alaya_private_memory', state: 'unwired', detail: null },
    ],
  }
}

function requireBot(state: MockHostState, id: string): BotRecord {
  const bot = state.bots.find(candidate => candidate.botId === id)
  if (!bot || bot.lifecycleState === 'deleted_tombstone') throw new Error('Bot unavailable')
  return bot
}

function checkVersion(bot: BotRecord, expected: number) {
  if (bot.version !== expected) throw new Error(`Bot version ${expected} does not match ${bot.version}`)
}
