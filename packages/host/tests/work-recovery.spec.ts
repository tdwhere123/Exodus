import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { HostStore } from '../src/store.ts'
import { listActionRequired } from '../src/action-required.ts'
import { recoverWorkItems } from '../src/work-recovery.ts'
import { attemptAuthority } from '../src/work-item-queries.ts'
import { commitAttemptOutcome, createWorkItem, getAttempt, getWorkItem } from '../src/work-items.ts'
import { dispatchWorker } from '../src/worker-dispatch.ts'
import { FakeNative } from './fake-native.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low'], defaultEffort: 'low' }]

async function seed() {
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const bot = createBot(store, {
    name: 'Owner', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
  })
  const origin = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'main', cwd: null })
  const item = createWorkItem(store, {
    requestId: 'work-1', ownerBotId: bot.botId, originBindingId: origin.bindingId,
    title: 'Task', goal: 'Do it', acceptanceCriteria: 'Done',
  })
  const receipt = await dispatchWorker(store, native, undefined, {
    requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run isolated',
  })
  return { store, native, bot, origin, item, receipt }
}

describe('work recovery', () => {
  it('repairs a completed native turn without re-running and fills a missing result anchor', async () => {
    const { store, native, receipt } = await seed()
    native.completeTurn(receipt.binding.dshSessionId)
    await recoverWorkItems(store, native)
    const item = getWorkItem(store, receipt.workItem.workItemId)
    expect(item.status).toBe('completed')
    expect(item.workPendingReview).toBe(true)
    const attempt = getAttempt(store, receipt.attempt.attemptId)
    expect(attempt.status).toBe('completed')
    expect(attempt.leaseOwnerId).toBe(store.ownerToken)
    store.db.prepare('DELETE FROM work_result_anchors WHERE attempt_id = ?').run(attempt.attemptId)
    await recoverWorkItems(store, native)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM work_result_anchors WHERE attempt_id = ?').get(attempt.attemptId)).toMatchObject({ n: 1 })
    expect(native.promptLog).toHaveLength(1)
  })

  it('lands uncertain in-flight tool execution in reconcile-required without blind replay', async () => {
    const { store, native, receipt } = await seed()
    native.startTool(receipt.binding.dshSessionId, 'call-1', 'write_file')
    await recoverWorkItems(store, native)
    expect(getWorkItem(store, receipt.workItem.workItemId).status).toBe('unknown_pending_reconcile')
    expect(getAttempt(store, receipt.attempt.attemptId).status).toBe('unknown_pending_reconcile')
    const actions = listActionRequired(store, { workItemId: receipt.workItem.workItemId })
    expect(actions.some(action => action.kind === 'reconcile_required' && action.status === 'pending')).toBe(true)
    expect(native.promptLog).toHaveLength(1)
  })

  it('settles a transient native end after restart without spending retry budget', async () => {
    const { store, native, receipt } = await seed()
    const session = native.sessions.get(receipt.binding.dshSessionId)!
    const seq = native.completeTurn(receipt.binding.dshSessionId)
    session.events[seq] = { seq, type: 'turn/end', data: { turn: session.turn, reason: { kind: 'error', error: { code: 'SERVER' } } } }
    await recoverWorkItems(store, native)
    expect(getWorkItem(store, receipt.workItem.workItemId)).toMatchObject({ status: 'failed', retryBudgetUsed: 0, nextAttemptAt: null })
    expect(getAttempt(store, receipt.attempt.attemptId)).toMatchObject({ status: 'failed', retryCount: 0 })
    expect(native.promptLog).toHaveLength(1)
  })

  it('does not resume cancelled work and archives stale-epoch completion', async () => {
    const { store, native, receipt } = await seed()
    const authority = attemptAuthority(receipt.workItem, receipt.attempt)
    store.db.prepare("UPDATE work_items SET cancel_requested = 1, status = 'cancelled', version = version + 1 WHERE work_item_id = ?").run(receipt.workItem.workItemId)
    await recoverWorkItems(store, native)
    native.completeTurn(receipt.binding.dshSessionId)
    const late = commitAttemptOutcome(store, {
      authority, status: 'completed',
      usage: { kind: 'unknown', reason: 'late' }, deliverableRefs: [], resultSummary: 'late', error: null,
    })
    expect(late).toMatchObject({ applied: false, archivedLate: true })
    expect(getWorkItem(store, receipt.workItem.workItemId).status).toBe('cancelled')
  })
})
