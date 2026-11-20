import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listActionRequired, respondActionRequired, upsertActionRequired } from '../src/action-required.ts'
import { getBinding, insertBinding } from '../src/bindings.ts'
import { forkSession } from '../src/fork-session.ts'
import { createBot } from '../src/identity.ts'
import { archiveBot, permanentlyDeleteBot } from '../src/lifecycle.ts'
import { cancelWorkItemAndStop } from '../src/queue.ts'
import { recoverPendingRequests } from '../src/send.ts'
import { HostStore } from '../src/store.ts'
import { dispatchWorker, failPlannedAttempt } from '../src/worker-dispatch.ts'
import { recoverWorkItems } from '../src/work-recovery.ts'
import { createWorkItem, getAttempt, getWorkItem, reclaimWorkLease } from '../src/work-items.ts'
import { attemptAuthority } from '../src/work-item-queries.ts'
import { hasDeletedWorkAttribution } from '../src/work-privacy.ts'
import { listWriteLeases } from '../src/workspace-write-gate.ts'
import { FakeNative } from './fake-native.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low'], defaultEffort: 'low' }]

async function seed(cwd?: string) {
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const bot = createBot(store, {
    name: 'Owner', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
  })
  native.ensureSession('main')
  const origin = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'main', cwd: cwd ?? null })
  const item = createWorkItem(store, {
    requestId: 'work-1', ownerBotId: bot.botId, originBindingId: origin.bindingId,
    title: 'Task', goal: 'Do it', acceptanceCriteria: 'Done',
  })
  return { store, native, bot, origin, item }
}

describe('work fences', () => {
  it('refuses a second worker dispatch while an attempt is already active', async () => {
    const { store, native, bot, item } = await seed()
    await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'first',
    })
    await expect(dispatchWorker(store, native, undefined, {
      requestId: 'worker-2', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'second',
    })).rejects.toThrow(/active attempt/)
  })

  it('fails a planned attempt only with the captured lease epoch', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
    })
    const captured = attemptAuthority(receipt.workItem, receipt.attempt)
    const delivery = store.db.prepare('SELECT delivery_id FROM outbox WHERE binding_id = ?')
      .get(receipt.binding.bindingId) as { delivery_id: string }
    reclaimWorkLease(store, item.workItemId, store.ownerToken)
    failPlannedAttempt(store, captured, receipt.binding.bindingId, delivery.delivery_id, new Error('stale create'))
    expect(getAttempt(store, receipt.attempt.attemptId).status).toBe('planned')
    expect(getWorkItem(store, item.workItemId).status).toBe('running')
    expect(getBinding(store, receipt.binding.bindingId).status).toBe('active')
  })

  it('fences a claimed turn without a durable turn/end even when no tool call exists', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
    })
    await recoverWorkItems(store, native)
    expect(getAttempt(store, receipt.attempt.attemptId).status).toBe('unknown_pending_reconcile')
    expect(getWorkItem(store, item.workItemId).status).toBe('unknown_pending_reconcile')
    expect(listActionRequired(store, { workItemId: item.workItemId }).some(entry => entry.kind === 'reconcile_required')).toBe(true)
  })

  it('recovers a not-accepted worker brief through the owner bot, never a null bot', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
    })
    store.db.prepare("UPDATE outbox SET delivery_state = 'pending_dispatch' WHERE binding_id = ?").run(receipt.binding.bindingId)
    store.db.prepare('UPDATE session_bindings SET caller_bot_id = NULL WHERE binding_id = ?').run(receipt.binding.bindingId)
    native.sessions.get(receipt.binding.dshSessionId)!.prompts = []
    await recoverPendingRequests(store, native)
    expect(native.promptLog.at(-1)?.sessionId).toBe(receipt.binding.dshSessionId)
  })

  it('does not throw when a planned child identity has no native log', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
    })
    native.sessions.delete(receipt.binding.dshSessionId)
    await expect(recoverWorkItems(store, native)).resolves.toBeUndefined()
  })

  it('keeps a write lease when native stop is unknown', async () => {
    const cwd = join(tmpdir(), `exodus-lease-${Date.now()}`)
    mkdirSync(cwd, { recursive: true })
    const { store, native, bot, item } = await seed(cwd)
    const receipt = await dispatchWorker(store, native, cwd, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'write', cwd,
    })
    expect(listWriteLeases(store).some(row => row.owner_id === receipt.attempt.attemptId)).toBe(true)
    native.unknownStop = true
    await cancelWorkItemAndStop(store, native, {
      workItemId: item.workItemId, expectedVersion: getWorkItem(store, item.workItemId).version, reason: 'stop',
    })
    expect(listWriteLeases(store).some(row => row.owner_id === receipt.attempt.attemptId)).toBe(true)
    await recoverWorkItems(store, native)
    expect(listWriteLeases(store)).toEqual([expect.objectContaining({ owner_id: receipt.attempt.attemptId })])
    native.unknownStop = false
    await recoverWorkItems(store, native)
    expect(listWriteLeases(store)).toHaveLength(0)
    expect(store.db.prepare("SELECT payload_json FROM event_log WHERE type = 'work/session-stopped'").get())
      .toMatchObject({ payload_json: expect.stringContaining(`stopped:${receipt.binding.dshSessionId}`) })
  })

  it('runs a null-cwd worker as read-only', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'read', cwd: null,
    })
    expect(native.sessions.get(receipt.binding.dshSessionId)?.permissionMode).toBe('read-only')
    expect(native.sessions.get(receipt.binding.dshSessionId)?.writableRoots).toEqual([])
  })

  it('cancels caller-bound work when the caller bot is archived', async () => {
    const { store, native, origin, item } = await seed()
    const caller = createBot(store, {
      name: 'Caller', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    store.db.prepare('UPDATE work_items SET audience_scope_json = ? WHERE work_item_id = ?').run(
      JSON.stringify({ kind: 'restricted_delegation', roomId: null, allowedBotIds: [origin.botId, caller.botId] }),
      item.workItemId,
    )
    await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: caller.botId, taskBrief: 'run',
    })
    await archiveBot(store, native, caller.botId, null)
    expect(getWorkItem(store, item.workItemId).status).toBe('cancelled')
  })

  it('refuses a fork whose source bot is outside the work item audience', async () => {
    const { store, native, origin, item } = await seed()
    await native.prompt({ sessionId: 'main', requestId: 'cut', text: 'close', mode: 'queue' })
    native.completeTurn('main')
    const cutSeq = native.sessions.get('main')!.events.find(event => event.type === 'turn/end')!.seq
    const other = createBot(store, {
      name: 'Other', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    native.ensureSession('other-main')
    const otherMain = insertBinding(store, { kind: 'bot_main', botId: other.botId, dshSessionId: 'other-main', cwd: null })
    await native.prompt({ sessionId: 'other-main', requestId: 'other-cut', text: 'close', mode: 'queue' })
    native.completeTurn('other-main')
    const otherCut = native.sessions.get('other-main')!.events.find(event => event.type === 'turn/end')!.seq
    await expect(forkSession(store, native, undefined, {
      requestId: 'fork-1', workItemId: item.workItemId, sourceBindingId: otherMain.bindingId,
      cutSeq: otherCut, taskBrief: 'steal',
    })).rejects.toThrow(/not authorized/)
    native.failNextForkCreate = true
    await expect(forkSession(store, native, undefined, {
      requestId: 'fork-fail', workItemId: item.workItemId, sourceBindingId: origin.bindingId,
      cutSeq, taskBrief: 'boom',
    })).rejects.toThrow(/fork creation failed/)
    expect([...native.sessions.keys()].every(id => id === 'main' || id === 'other-main')).toBe(true)
    await forkSession(store, native, undefined, {
      requestId: 'fork-ok', workItemId: item.workItemId, sourceBindingId: origin.bindingId,
      cutSeq, taskBrief: 'ok',
    })
  })

  it('rejects wake_parent delivery and admits user-question steer on a worker', async () => {
    const { store, native, bot, item } = await seed()
    await expect(dispatchWorker(store, native, undefined, {
      requestId: 'wake', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
      deliveryMode: 'wake_parent',
    })).rejects.toThrow(/wake_parent/)
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'ask',
    })
    const action = upsertActionRequired(store, {
      bindingId: receipt.binding.bindingId, dshSessionId: receipt.binding.dshSessionId,
      workItemId: item.workItemId, attemptId: receipt.attempt.attemptId, attemptEpoch: receipt.attempt.leaseEpoch,
      kind: 'native_user_question', nativeRef: 'q1', summary: 'question',
    })
    const answered = await respondActionRequired(store, native, {
      actionId: action.actionId, expectedVersion: action.version, decision: 'answered',
      answers: { q1: { selectedOptions: ['yes'] } },
    })
    expect(answered.status).toBe('resolved')
    store.db.prepare('UPDATE workspace_settings SET global_emergency_stop = 1, version = version + 1 WHERE id = 1').run()
    const next = upsertActionRequired(store, {
      bindingId: receipt.binding.bindingId, dshSessionId: receipt.binding.dshSessionId,
      workItemId: item.workItemId, attemptId: receipt.attempt.attemptId, attemptEpoch: receipt.attempt.leaseEpoch,
      kind: 'native_user_question', nativeRef: 'q2', summary: 'stopped',
    })
    await expect(respondActionRequired(store, native, {
      actionId: next.actionId, expectedVersion: next.version, decision: 'answered',
      answers: { q2: { selectedOptions: ['no'] } },
    })).rejects.toThrow(/emergency stop/)
  })

  it('keeps ephemeral worker work_item_id after permanent delete', async () => {
    const { store, native, bot, item } = await seed()
    const receipt = await dispatchWorker(store, native, undefined, {
      requestId: 'worker-1', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'run',
    })
    await permanentlyDeleteBot(store, native, bot.botId, null)
    const row = store.db.prepare('SELECT work_item_id FROM session_bindings WHERE binding_id = ?')
      .get(receipt.binding.bindingId) as { work_item_id: string | null }
    expect(row.work_item_id).toBe(item.workItemId)
  })

  it('cancels and scrubs a planned cross-bot fork when the executor bot is permanently deleted before binding', async () => {
    const root = join(tmpdir(), `exodus-fork-del-${Date.now()}`)
    mkdirSync(root, { recursive: true })
    const { store, native, bot: owner, origin } = await seed(root)
    const executor = createBot(store, {
      name: 'Executor', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    native.ensureSession('exec-main')
    const execBinding = insertBinding(store, {
      kind: 'bot_main', botId: executor.botId, dshSessionId: 'exec-main', cwd: root,
    })
    const shared = createWorkItem(store, {
      requestId: 'work-shared-fork', ownerBotId: owner.botId, originBindingId: origin.bindingId,
      title: 'Shared task', goal: 'Secret goal', acceptanceCriteria: 'Done',
      audienceScope: { kind: 'restricted_delegation', roomId: null, allowedBotIds: [owner.botId, executor.botId] },
    })
    native.sessions.get('exec-main')!.events.push(
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    )
    const originalCreate = native.createForkSession.bind(native)
    let deleteDuringCreate: Promise<unknown> | undefined
    native.createForkSession = async (input) => {
      deleteDuringCreate = permanentlyDeleteBot(store, native, executor.botId, null)
      await deleteDuringCreate
      return originalCreate(input)
    }
    await expect(forkSession(store, native, root, {
      requestId: 'fork-del-1', workItemId: shared.workItemId, sourceBindingId: execBinding.bindingId,
      cutSeq: 1, taskBrief: 'Secret fork brief', cwd: root,
    })).rejects.toThrow()
    await deleteDuringCreate
    expect(getWorkItem(store, shared.workItemId).status).toBe('cancelled')
    expect(getWorkItem(store, shared.workItemId).goal).toBe('Deleted')
    expect(hasDeletedWorkAttribution(store, shared.workItemId)).toBe(true)
    const forkBinding = store.db.prepare(
      "SELECT work_item_id, cwd FROM session_bindings WHERE kind = 'bot_fork' AND bot_id = ?",
    ).get(executor.botId) as { work_item_id: string | null, cwd: string | null }
    expect(forkBinding).toEqual({ work_item_id: shared.workItemId, cwd: null })
    const attemptRow = store.db.prepare(
      'SELECT frozen_config_json FROM work_attempts WHERE work_item_id = ?',
    ).get(shared.workItemId) as { frozen_config_json: string }
    expect(JSON.parse(attemptRow.frozen_config_json).cwd).toBeNull()
  })
})
