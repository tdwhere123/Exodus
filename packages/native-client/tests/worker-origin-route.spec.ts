import { describe, expect, it } from 'vitest'
import { botId, roomId, type BotRecord, type RoomRecord, type SessionBinding, type WorkItem } from '@exodus/protocol'
import {
  prependWorkerSupplementDraft,
  resolveWorkerSupplementTarget,
} from '../src/client/shell/branch-origin.ts'

const BOTS: readonly BotRecord[] = [
  {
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
  },
  {
    botId: botId('bot-linus'),
    name: 'Linus',
    avatarSpec: { kind: 'hue', hueIndex: 1 },
    defaultProviderId: 'deepseek',
    defaultModelId: 'deepseek-reasoner',
    defaultEffort: 'high',
    skillFilterPolicy: null,
    readinessState: 'ready',
    lifecycleState: 'active',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
  },
]

const ROOMS: readonly RoomRecord[] = [
  {
    roomId: roomId('room-garden'),
    name: 'Garden Study',
    coordinatorBotId: botId('bot-linus'),
    coordinatorRoleVersion: 2,
    lifecycleState: 'active',
    version: 2,
    createdAt: 1,
    updatedAt: 2,
  },
]

const BINDINGS: readonly SessionBinding[] = [
  {
    bindingId: 'bind-moss-main',
    kind: 'bot_main',
    botId: 'bot-moss',
    callerBotId: null,
    roomId: null,
    workItemId: null,
    dshSessionId: 'dsh-moss-main',
    parentBindingId: null,
    cutPointRef: null,
    cwd: '/repo',
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  },
  {
    bindingId: 'bind-room-moss',
    kind: 'room_member',
    botId: 'bot-moss',
    callerBotId: null,
    roomId: 'room-garden',
    workItemId: null,
    dshSessionId: 'dsh-room-moss',
    parentBindingId: null,
    cutPointRef: null,
    cwd: '/repo',
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  },
  {
    bindingId: 'bind-fork-1',
    kind: 'bot_fork',
    botId: 'bot-moss',
    callerBotId: 'bot-moss',
    roomId: null,
    workItemId: 'wi-fork',
    dshSessionId: 'dsh-fork-1',
    parentBindingId: 'bind-moss-main',
    cutPointRef: '8:2',
    cwd: '/repo',
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  },
  {
    bindingId: 'bind-worker-parent',
    kind: 'ephemeral_worker',
    botId: null,
    callerBotId: 'bot-moss',
    roomId: null,
    workItemId: 'wi-room-parent',
    dshSessionId: 'dsh-worker-parent',
    parentBindingId: 'bind-room-moss',
    cutPointRef: null,
    cwd: '/repo',
    workspaceTarget: null,
    status: 'active',
    leaseVersion: 1,
    version: 1,
  },
  {
    bindingId: 'bind-closed',
    kind: 'bot_main',
    botId: 'bot-moss',
    callerBotId: null,
    roomId: null,
    workItemId: null,
    dshSessionId: 'dsh-closed',
    parentBindingId: null,
    cutPointRef: null,
    cwd: null,
    workspaceTarget: null,
    status: 'closed',
    leaseVersion: 1,
    version: 1,
  },
]

function makeWorkItem(overrides: Partial<WorkItem>): WorkItem {
  return {
    workItemId: 'wi-1',
    parentWorkItemId: null,
    title: '校对文档',
    goal: '核对边界',
    acceptanceCriteria: '无回归',
    ownerBotId: 'bot-moss',
    originBindingId: 'bind-moss-main',
    originMessageId: null,
    audienceScope: { kind: 'bot_private', roomId: null, allowedBotIds: ['bot-moss'] },
    activeAttemptId: null,
    status: 'running',
    cancelRequested: false,
    workPendingReview: false,
    retryBudgetUsed: 0,
    maxRetries: 3,
    nextAttemptAt: null,
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('worker supplement origin routing', () => {
  it('routes room_member worker strictly back to its originating Room regardless of Coordinator handoff', () => {
    const workItems = [makeWorkItem({
      workItemId: 'wi-room',
      originBindingId: 'bind-room-moss',
      audienceScope: { kind: 'room_shared', roomId: 'room-garden', allowedBotIds: ['bot-moss', 'bot-linus'] },
    })]

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-room',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    })).toEqual({
      kind: 'room',
      roomId: 'room-garden',
      draftKey: 'room:room-garden',
    })
  })

  it('routes bot_main and bot_fork workers to their exact originating writable sessions', () => {
    const workItems = [
      makeWorkItem({ workItemId: 'wi-main', originBindingId: 'bind-moss-main' }),
      makeWorkItem({ workItemId: 'wi-from-fork', originBindingId: 'bind-fork-1' }),
    ]

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-main',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    })).toEqual({
      kind: 'bot',
      botId: 'bot-moss',
      draftKey: 'bot:bot-moss',
    })

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-from-fork',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    })).toMatchObject({
      kind: 'fork',
      bindingId: 'bind-fork-1',
      ownerBotId: 'bot-moss',
      draftKey: 'fork:bind-fork-1',
    })
  })

  it('walks parentWorkItemId upward when a nested worker originates from an ephemeral_worker', () => {
    const workItems = [
      makeWorkItem({ workItemId: 'wi-room-parent', originBindingId: 'bind-room-moss' }),
      makeWorkItem({
        workItemId: 'wi-nested-child',
        parentWorkItemId: 'wi-room-parent',
        originBindingId: 'bind-worker-parent',
      }),
    ]

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-nested-child',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    })).toEqual({
      kind: 'room',
      roomId: 'room-garden',
      draftKey: 'room:room-garden',
    })
  })

  it('returns unavailable when origin binding is closed or missing, without guessing Main', () => {
    const workItems = [
      makeWorkItem({ workItemId: 'wi-closed', originBindingId: 'bind-closed' }),
      makeWorkItem({ workItemId: 'wi-missing', originBindingId: 'bind-does-not-exist' }),
    ]

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-closed',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    }).kind).toBe('unavailable')

    expect(resolveWorkerSupplementTarget({
      workItemId: 'wi-missing',
      workItems,
      bindings: BINDINGS,
      bots: BOTS,
      rooms: ROOMS,
    }).kind).toBe('unavailable')
  })

  it('prepends workItemId into the origin draft idempotently', () => {
    const first = prependWorkerSupplementDraft('原有草稿', 'wi-room-9', '检索笔记')
    expect(first).toContain('wi-room-9')
    expect(first).toContain('原有草稿')
    expect(prependWorkerSupplementDraft(first, 'wi-room-9', '检索笔记')).toBe(first)
  })
})
