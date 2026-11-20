import { afterEach, describe, expect, it } from 'vitest'
import type { FrozenSendSnapshot, Usage, WorkAttemptError } from '@exodus/protocol'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { HostStore } from '../src/store.ts'
import { attemptAuthority, type AttemptAuthority } from '../src/work-item-queries.ts'
import {
  beginWorkTurn,
  bindAttemptSession,
  cancelWorkItem,
  commitAttemptOutcome,
  createWorkItem,
  eraseBotPrivateWorkPayloads,
  getAttempt,
  getWorkItem,
  grantWritableRoot,
  listActiveWritableGrants,
  listAttempts,
  listResultAnchors,
  listWorkItems,
  planAttempt,
  reclaimWorkLease,
  reserveWorkRetry,
  revokeWritableGrantsForBot,
  transferWorkOwnership,
} from '../src/work-items.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function open(): HostStore {
  const store = new HostStore(':memory:')
  stores.push(store)
  return store
}

function frozen(bindingId: string): FrozenSendSnapshot {
  return {
    providerId: 'exodus-fake',
    modelId: 'fake-model',
    effort: null,
    cwd: null,
    fileRefs: [],
    bindingId,
    coordinatorRoleVersion: null,
  }
}

function seed(name = 'Owner') {
  const store = open()
  const bot = createBot(store, { name })
  const binding = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: `main-${bot.botId}`, cwd: null })
  return { store, bot, binding }
}

function createTask(store: HostStore, botId: string, bindingId: string, extra: {
  requestId?: string
  title?: string
  goal?: string
  acceptanceCriteria?: string
  parentWorkItemId?: string | null
  maxRetries?: number
} = {}) {
  return createWorkItem(store, {
    requestId: extra.requestId ?? 'req-1',
    ownerBotId: botId,
    originBindingId: bindingId,
    title: extra.title ?? 'Task',
    goal: extra.goal ?? 'Do the work',
    acceptanceCriteria: extra.acceptanceCriteria ?? 'Done',
    ...(extra.parentWorkItemId === undefined ? {} : { parentWorkItemId: extra.parentWorkItemId }),
    ...(extra.maxRetries === undefined ? {} : { maxRetries: extra.maxRetries }),
  })
}

function plan(store: HostStore, workItemId: string, bindingId: string, leaseOwnerId = 'host-1') {
  return planAttempt(store, {
    workItemId,
    executorKind: 'ephemeral_worker',
    frozenConfig: frozen(bindingId),
    leaseOwnerId,
  })
}

function bind(store: HostStore, attemptId: string, epoch: number, bindingId: string) {
  const attempt = getAttempt(store, attemptId)
  const authority = attemptAuthority(getWorkItem(store, attempt.workItemId), attempt)
  return beginWorkTurn(store, bindAttemptSession(store, { ...authority, leaseEpoch: epoch }, {
    bindingId,
    dshSessionId: `sess-${attemptId}`,
    nativeRequestId: `native-${attemptId}`,
  }))
}

function outcome(
  authority: AttemptAuthority,
  status: 'completed' | 'failed' | 'unknown_pending_reconcile',
  extra: { usage?: Usage, summary?: string | null, error?: WorkAttemptError | null } = {},
) {
  return {
    authority,
    status,
    usage: extra.usage ?? { kind: 'known' as const, inputTokens: 10, outputTokens: 4 },
    deliverableRefs: [{ kind: 'file' as const, ref: '/workspace/out.md', label: 'Out', digest: 'sha256:abc' }],
    resultSummary: extra.summary === undefined ? 'finished' : extra.summary,
    error: extra.error === undefined ? null : extra.error,
  }
}

describe('work items', () => {
  it('creates idempotently on requestId and payload digest and conflicts on a different payload', () => {
    const { store, bot, binding } = seed()
    const first = createTask(store, bot.botId, binding.bindingId)
    const again = createTask(store, bot.botId, binding.bindingId)
    expect(again.workItemId).toBe(first.workItemId)
    expect(first.status).toBe('open')
    expect(() => createTask(store, bot.botId, binding.bindingId, { title: 'Other' })).toThrow(/different payload/)
    expect(listWorkItems(store, { ownerBotId: bot.botId, status: 'open' })).toHaveLength(1)
  })

  it('refuses a second planned attempt while one is already active', () => {
    const { store, bot, binding } = seed()
    const item = createTask(store, bot.botId, binding.bindingId)
    plan(store, item.workItemId, binding.bindingId)
    expect(() => plan(store, item.workItemId, binding.bindingId)).toThrow(/active attempt/)
    expect(listAttempts(store, item.workItemId)).toHaveLength(1)
  })

  it('fences stale lease epochs and archives late evidence without resurrecting completed or cancelled work', () => {
    const { store, bot, binding } = seed()
    const item = createTask(store, bot.botId, binding.bindingId)
    const attempt = plan(store, item.workItemId, binding.bindingId)
    const authority = bind(store, attempt.attemptId, attempt.leaseEpoch, binding.bindingId)
    const reclaimed = reclaimWorkLease(store, item.workItemId, 'host-2')
    expect(reclaimed[0]?.leaseEpoch).toBe(attempt.leaseEpoch + 1)
    expect(reclaimed[0]?.leaseOwnerId).toBe('host-2')
    const stale = commitAttemptOutcome(store, outcome(authority, 'completed'))
    expect(stale).toEqual({ applied: false, archivedLate: true })
    expect(getWorkItem(store, item.workItemId).status).toBe('running')

    const live = getAttempt(store, attempt.attemptId)
    const current = attemptAuthority(getWorkItem(store, item.workItemId), live)
    const done = commitAttemptOutcome(store, outcome(current, 'completed'))
    expect(done.applied).toBe(true)
    expect(getWorkItem(store, item.workItemId).status).toBe('completed')
    expect(getWorkItem(store, item.workItemId).workPendingReview).toBe(true)
    expect(listResultAnchors(store, { workItemId: item.workItemId })).toHaveLength(1)
    const afterComplete = commitAttemptOutcome(store, outcome(current, 'failed'))
    expect(afterComplete).toEqual({ applied: false, archivedLate: true })
    expect(getWorkItem(store, item.workItemId).status).toBe('completed')

    const other = createTask(store, bot.botId, binding.bindingId, { requestId: 'req-2', title: 'Cancel me' })
    const otherAttempt = plan(store, other.workItemId, binding.bindingId)
    const otherAuthority = bind(store, otherAttempt.attemptId, otherAttempt.leaseEpoch, binding.bindingId)
    const cancelled = cancelWorkItem(store, other.workItemId, getWorkItem(store, other.workItemId).version, 'user stop')
    expect(cancelled.workItem.status).toBe('cancelled')
    expect(cancelled.cancelledAttemptIds).toEqual([otherAttempt.attemptId])
    const afterCancel = commitAttemptOutcome(store, outcome(otherAuthority, 'completed'))
    expect(afterCancel).toEqual({ applied: false, archivedLate: true })
    expect(getWorkItem(store, other.workItemId).status).toBe('cancelled')
    const late = store.db.prepare('SELECT COUNT(*) AS n FROM work_attempt_late_evidence').get() as { n: number }
    expect(late.n).toBe(3)
  })

  it('shares a single retry ceiling of at most 3 across native retries and replacement attempts', () => {
    const { store, bot, binding } = seed()
    const item = createTask(store, bot.botId, binding.bindingId)
    const first = plan(store, item.workItemId, binding.bindingId)
    const authority = bind(store, first.attemptId, first.leaseEpoch, binding.bindingId)
    const now = 1_000
    expect(reserveWorkRetry(store, authority, now))
      .toEqual({ allowed: true, retryBudgetUsed: 1, nextAttemptAt: 1_100 })
    expect(reserveWorkRetry(store, authority, now))
      .toEqual({ allowed: true, retryBudgetUsed: 2, nextAttemptAt: 1_200 })
    expect(reserveWorkRetry(store, authority, now))
      .toEqual({ allowed: true, retryBudgetUsed: 3, nextAttemptAt: 1_400 })
    expect(reserveWorkRetry(store, authority, now))
      .toEqual({ allowed: false, reason: 'retry budget exhausted' })
    expect(() => plan(store, item.workItemId, binding.bindingId)).toThrow(/active attempt/)
    expect(getAttempt(store, first.attemptId).retryCount).toBe(3)
    expect(getWorkItem(store, item.workItemId).retryBudgetUsed).toBe(3)
    expect(listAttempts(store, item.workItemId)).toHaveLength(1)

    const other = createTask(store, bot.botId, binding.bindingId, { requestId: 'req-replacements', title: 'Replacements' })
    for (let index = 0; index < 4; index += 1) {
      const attempt = plan(store, other.workItemId, binding.bindingId)
      expect(getWorkItem(store, other.workItemId).retryBudgetUsed).toBe(Math.max(0, index - 1))
      const started = bind(store, attempt.attemptId, attempt.leaseEpoch, binding.bindingId)
      commitAttemptOutcome(store, outcome(started, 'failed'))
    }
    expect(() => plan(store, other.workItemId, binding.bindingId)).toThrow(/retry budget/)
    expect(listAttempts(store, other.workItemId)).toHaveLength(4)
    expect(getWorkItem(store, other.workItemId).retryBudgetUsed).toBe(3)
  })

  it('compares WorkItem version and bound Session before applying an otherwise current terminal outcome', () => {
    const { store, bot, binding } = seed()
    const item = createTask(store, bot.botId, binding.bindingId)
    const attempt = plan(store, item.workItemId, binding.bindingId)
    const authority = bind(store, attempt.attemptId, attempt.leaseEpoch, binding.bindingId)
    expect(commitAttemptOutcome(store, outcome({ ...authority, workVersion: authority.workVersion - 1 }, 'completed')).applied).toBe(false)
    expect(commitAttemptOutcome(store, outcome({ ...authority, sessionId: 'another-session' }, 'completed')).applied).toBe(false)
    expect(getWorkItem(store, item.workItemId).status).toBe('running')
    expect(listResultAnchors(store, { workItemId: item.workItemId })).toHaveLength(0)
    expect(commitAttemptOutcome(store, outcome(authority, 'completed')).applied).toBe(true)
    expect(getWorkItem(store, item.workItemId).status).toBe('completed')
  })

  it('does not let a child work item auto-complete its parent', () => {
    const { store, bot, binding } = seed()
    const parent = createTask(store, bot.botId, binding.bindingId)
    const child = createTask(store, bot.botId, binding.bindingId, {
      requestId: 'req-child', title: 'Child', parentWorkItemId: parent.workItemId,
    })
    const attempt = plan(store, child.workItemId, binding.bindingId)
    const authority = bind(store, attempt.attemptId, attempt.leaseEpoch, binding.bindingId)
    const result = commitAttemptOutcome(store, outcome(authority, 'completed'))
    expect(result.applied).toBe(true)
    expect(getWorkItem(store, child.workItemId).status).toBe('completed')
    expect(getWorkItem(store, parent.workItemId).status).toBe('open')
    expect(getWorkItem(store, parent.workItemId).workPendingReview).toBe(false)
  })

  it('cascades parent cancellation to dependent children and invalidates pending actions', () => {
    const { store, bot, binding } = seed()
    const parent = createTask(store, bot.botId, binding.bindingId)
    const child = createTask(store, bot.botId, binding.bindingId, {
      requestId: 'req-child', title: 'Child', parentWorkItemId: parent.workItemId,
    })
    const parentAttempt = plan(store, parent.workItemId, binding.bindingId)
    const childAttempt = plan(store, child.workItemId, binding.bindingId)
    store.db.prepare(`
      INSERT INTO action_required_items (
        action_id, binding_id, dsh_session_id, work_item_id, attempt_id, attempt_epoch, kind, native_ref,
        status, version, summary, payload_json, resolution_json, created_at, updated_at
      ) VALUES ('act-1', ?, NULL, ?, ?, ?, 'native_approval', NULL, 'pending', 0, 'approve write', '{}', NULL, 1, 1)
    `).run(binding.bindingId, child.workItemId, childAttempt.attemptId, childAttempt.leaseEpoch)
    const cancelled = cancelWorkItem(store, parent.workItemId, getWorkItem(store, parent.workItemId).version, 'stop lineage')
    expect([...cancelled.cancelledAttemptIds].sort()).toEqual([parentAttempt.attemptId, childAttempt.attemptId].sort())
    expect(getWorkItem(store, parent.workItemId).status).toBe('cancelled')
    expect(getWorkItem(store, child.workItemId).status).toBe('cancelled')
    expect(getWorkItem(store, child.workItemId).cancelRequested).toBe(true)
    const action = store.db.prepare('SELECT status FROM action_required_items WHERE action_id = ?').get('act-1') as { status: string }
    expect(action.status).toBe('invalidated')
    expect(() => cancelWorkItem(store, parent.workItemId, getWorkItem(store, parent.workItemId).version, 'again'))
      .toThrow(/already cancelled/)
  })

  it('transfers ownership and fences active child leases', () => {
    const { store, bot, binding } = seed()
    const successor = createBot(store, { name: 'Successor' })
    const parent = createTask(store, bot.botId, binding.bindingId)
    const child = createTask(store, bot.botId, binding.bindingId, {
      requestId: 'req-child', title: 'Child', parentWorkItemId: parent.workItemId,
    })
    const childAttempt = plan(store, child.workItemId, binding.bindingId)
    const transferred = transferWorkOwnership(store, parent.workItemId, successor.botId, parent.version)
    expect(transferred.ownerBotId).toBe(successor.botId)
    expect(getAttempt(store, childAttempt.attemptId).leaseEpoch).toBe(childAttempt.leaseEpoch + 1)
    expect(getWorkItem(store, child.workItemId).ownerBotId).toBe(bot.botId)
  })

  it('erases private payloads while preserving usage, dedupe identity, and revoking writable grants', () => {
    const { store, bot, binding } = seed()
    const item = createTask(store, bot.botId, binding.bindingId, {
      goal: 'secret goal', acceptanceCriteria: 'secret criteria',
    })
    const attempt = plan(store, item.workItemId, binding.bindingId)
    const authority = bind(store, attempt.attemptId, attempt.leaseEpoch, binding.bindingId)
    const usage: Usage = { kind: 'known', inputTokens: 21, outputTokens: 8 }
    commitAttemptOutcome(store, outcome(authority, 'completed', {
      usage, summary: 'secret summary',
    }))
    grantWritableRoot(store, { bindingId: binding.bindingId, workItemId: item.workItemId, rootPath: '/tmp/work', authorityVersion: 1 })
    expect(listActiveWritableGrants(store, binding.bindingId)).toHaveLength(1)
    store.db.prepare(`
      INSERT INTO action_required_items (
        action_id, binding_id, dsh_session_id, work_item_id, attempt_id, attempt_epoch, kind, native_ref,
        status, version, summary, payload_json, resolution_json, created_at, updated_at
      ) VALUES ('act-secret', ?, NULL, ?, ?, ?, 'native_approval', NULL, 'pending', 0, 'need secret', '{"path":"/home/me"}', NULL, 1, 1)
    `).run(binding.bindingId, item.workItemId, attempt.attemptId, attempt.leaseEpoch)

    eraseBotPrivateWorkPayloads(store, bot.botId)
    const erased = getWorkItem(store, item.workItemId)
    expect(erased.title).toBe('Deleted')
    expect(erased.goal).toBe('Deleted')
    expect(erased.acceptanceCriteria).toBe('')
    expect(getAttempt(store, attempt.attemptId).usage).toEqual(usage)
    expect(getAttempt(store, attempt.attemptId).resultSummary).toBeNull()
    expect(getAttempt(store, attempt.attemptId).deliverableRefs).toEqual([])
    expect(listResultAnchors(store, { workItemId: item.workItemId })[0]?.summary).toBeNull()
    const payload = store.db.prepare('SELECT payload_json FROM action_required_items WHERE action_id = ?').get('act-secret') as { payload_json: string }
    expect(payload.payload_json).toBe('{}')
    expect(listActiveWritableGrants(store, binding.bindingId)).toHaveLength(0)
    const replay = createTask(store, bot.botId, binding.bindingId, {
      goal: 'secret goal', acceptanceCriteria: 'secret criteria',
    })
    expect(replay.workItemId).toBe(item.workItemId)
    revokeWritableGrantsForBot(store, bot.botId)
  })
})
