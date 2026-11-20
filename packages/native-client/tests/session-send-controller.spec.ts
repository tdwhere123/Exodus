import { describe, expect, it } from 'vitest'
import type { QueueSnapshot, SendCommand, SendReceipt } from '@exodus/protocol'
import {
  beginSendSubmission,
  createInitialSendState,
  getSendLedgerEntry,
  isRequestVisiblyQueued,
  reconcileOrResubmit,
  settleSendReceipt,
  settleSendTransportFailure,
  toSendStateAttr,
  type LedgerStorage,
} from '../src/client/shell/session-send-controller.ts'

function createMemoryStorage(): LedgerStorage {
  const map = new Map<string, string>()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value) },
    removeItem: key => { map.delete(key) },
  }
}

function makeReceipt(overrides: Partial<SendReceipt> = {}): SendReceipt {
  return {
    requestId: 'bot:bot-moss:1:n1',
    bindingId: 'bind-moss',
    dshSessionId: 'dsh-moss',
    nativeRequestId: 'native-1',
    snapshot: {
      providerId: 'deepseek',
      modelId: 'deepseek-chat',
      effort: 'medium',
      cwd: '/workspace',
      fileRefs: [],
      bindingId: 'bind-moss',
      coordinatorRoleVersion: null,
    },
    deliveryState: 'native_accepted',
    receiptRef: 'rcpt-1',
    ...overrides,
  }
}

describe('session send controller state machine and ledger reconciliation', () => {
  it('persists requestId to ledger before RPC and transitions to unknown_pending_reconcile on failure', () => {
    const storage = createMemoryStorage()
    const initial = createInitialSendState('bot:bot-moss', storage)
    expect(toSendStateAttr(initial.phase)).toBeNull()

    const { state: submitting, entry, command } = beginSendSubmission(initial, {
      draftKey: 'bot:bot-moss',
      nonce: 'abc',
      botId: 'bot-moss',
      bindingId: 'bind-moss',
      text: '请整理文档',
      cwd: '/workspace/notes',
      fileRefs: [{ path: 'README.md' }],
      mode: 'queue',
      storage,
      now: 1000,
    })

    expect(entry.requestId).toBe('bot:bot-moss:1:abc')
    expect(command.requestId).toBe('bot:bot-moss:1:abc')
    expect(toSendStateAttr(submitting.phase)).toBe('sending')
    expect(getSendLedgerEntry(storage, 'bot:bot-moss')?.requestId).toBe('bot:bot-moss:1:abc')

    const failed = settleSendTransportFailure(submitting, {
      entry,
      errorMessage: 'network timeout',
      storage,
    })
    expect(toSendStateAttr(failed.phase)).toBe('unknown_pending_reconcile')
    expect(getSendLedgerEntry(storage, 'bot:bot-moss')?.status).toBe('unknown_pending_reconcile')

    // Reload restores unknown_pending_reconcile with the exact persisted requestId.
    const reloaded = createInitialSendState('bot:bot-moss', storage)
    expect(toSendStateAttr(reloaded.phase)).toBe('unknown_pending_reconcile')
    expect(reloaded.phase.kind === 'admitted' ? reloaded.phase.requestId : null).toBe('bot:bot-moss:1:abc')
  })

  it('calls reconcile first and avoids duplicate send when Host already accepted the request', async () => {
    const storage = createMemoryStorage()
    const { entry } = beginSendSubmission(createInitialSendState('bot:bot-moss', storage), {
      draftKey: 'bot:bot-moss',
      nonce: 'n2',
      botId: 'bot-moss',
      bindingId: 'bind-moss',
      text: '单次提交',
      cwd: null,
      fileRefs: [],
      mode: 'queue',
      storage,
      now: 2000,
    })

    const calls: string[] = []
    const receipt = makeReceipt({ requestId: entry.requestId })
    const result = await reconcileOrResubmit({
      entry,
      hostPort: {
        async request(method, req) {
          calls.push(`${method}:${String((req as { requestId?: string }).requestId)}`)
          if (method === 'reconcile') return receipt as never
          throw new Error('send should not be called when reconcile finds accepted request')
        },
      },
    })

    expect(result).toEqual({ outcome: 'reconciled', receipt })
    expect(calls).toEqual([`reconcile:${entry.requestId}`])
  })

  it('resubmits with the exact same requestId only when reconcile reports not accepted', async () => {
    const storage = createMemoryStorage()
    const { entry } = beginSendSubmission(createInitialSendState('bot:bot-moss', storage), {
      draftKey: 'bot:bot-moss',
      nonce: 'n3',
      botId: 'bot-moss',
      bindingId: 'bind-moss',
      text: '丢回执重发',
      cwd: '/repo',
      fileRefs: [],
      mode: 'queue',
      storage,
      now: 3000,
    })

    const calls: { method: string; req: unknown }[] = []
    const receipt = makeReceipt({ requestId: entry.requestId })
    const result = await reconcileOrResubmit({
      entry,
      hostPort: {
        async request(method, req) {
          calls.push({ method, req })
          if (method === 'reconcile') throw new Error(`request "${entry.requestId}" is not accepted`)
          if (method === 'send') return receipt as never
          throw new Error(`unexpected ${method}`)
        },
      },
    })

    expect(result).toEqual({ outcome: 'resubmitted', receipt })
    expect(calls.map(c => c.method)).toEqual(['reconcile', 'send'])
    expect((calls[1]!.req as SendCommand).requestId).toBe(entry.requestId)
  })

  it('stays unknown_pending_reconcile without resubmitting when reconcile fails with a transport error', async () => {
    const storage = createMemoryStorage()
    const { entry } = beginSendSubmission(createInitialSendState('bot:bot-moss', storage), {
      draftKey: 'bot:bot-moss',
      nonce: 'n4',
      botId: 'bot-moss',
      bindingId: 'bind-moss',
      text: '连接中断',
      cwd: null,
      fileRefs: [],
      mode: 'queue',
      storage,
      now: 4000,
    })

    const calls: string[] = []
    const result = await reconcileOrResubmit({
      entry,
      hostPort: {
        async request(method) {
          calls.push(method)
          throw new Error('socket closed')
        },
      },
    })

    expect(result.outcome).toBe('still_unknown')
    expect(calls).toEqual(['reconcile'])
  })

  it('clears draft only after admission, drops ledger only on native_accepted or rejected, and never marks queued optimistically', () => {
    const storage = createMemoryStorage()
    const { state: submitting, entry } = beginSendSubmission(createInitialSendState('bot:bot-moss', storage), {
      draftKey: 'bot:bot-moss',
      nonce: 'n5',
      botId: 'bot-moss',
      bindingId: 'bind-moss',
      text: '排队消息',
      cwd: null,
      fileRefs: [],
      mode: 'queue',
      storage,
      now: 5000,
    })

    const runningQueue: QueueSnapshot = {
      sessionId: 'dsh-moss',
      bindingId: 'bind-moss',
      agentStatus: 'running',
      activeTurn: 2,
      remaining: [{ itemId: 'q-1', target: 'next-turn', text: '排队消息', version: 1 }],
    }

    // Never queued while submitting.
    expect(isRequestVisiblyQueued({ phase: submitting.phase, queue: runningQueue })).toBe(false)

    // Pending dispatch admits draft but keeps ledger and still is NOT visibly queued.
    const pending = settleSendReceipt(submitting, {
      receipt: makeReceipt({ requestId: entry.requestId, deliveryState: 'pending_dispatch', receiptRef: null }),
      entry,
      storage,
    })
    expect(pending.clearDraft).toBe(true)
    expect(getSendLedgerEntry(storage, 'bot:bot-moss')?.status).toBe('pending_dispatch')
    expect(isRequestVisiblyQueued({ phase: pending.state.phase, queue: runningQueue })).toBe(false)

    // Native accepted drops ledger and shows queued ONLY when queue is running with remaining items.
    const accepted = settleSendReceipt(pending.state, {
      receipt: makeReceipt({ requestId: entry.requestId, deliveryState: 'native_accepted' }),
      entry,
      storage,
    })
    expect(getSendLedgerEntry(storage, 'bot:bot-moss')).toBeNull()
    expect(isRequestVisiblyQueued({ phase: accepted.state.phase, queue: runningQueue })).toBe(true)
    expect(isRequestVisiblyQueued({
      phase: accepted.state.phase,
      queue: { ...runningQueue, agentStatus: 'idle' },
    })).toBe(false)
    expect(isRequestVisiblyQueued({
      phase: accepted.state.phase,
      queue: { ...runningQueue, remaining: [] },
    })).toBe(false)
  })

  it('builds explicit Steer commands with targetTurn and strips cwd, fileRefs, and executionOverride', () => {
    const storage = createMemoryStorage()
    const { command } = beginSendSubmission(createInitialSendState('fork:f1', storage), {
      draftKey: 'fork:f1',
      nonce: 's1',
      botId: 'bot-moss',
      bindingId: 'f1',
      text: '先只检查测试文件',
      cwd: '/should-not-be-sent',
      fileRefs: [{ path: 'ignored.ts' }],
      mode: 'steer',
      targetTurn: 4,
      executionOverride: { providerId: 'deepseek', modelId: 'deepseek-reasoner', effort: 'high' },
      storage,
      now: 6000,
    })

    expect(command.mode).toBe('steer')
    expect(command.targetTurn).toBe(4)
    expect(command.cwd).toBeUndefined()
    expect(command.fileRefs).toBeUndefined()
    expect(command.executionOverride).toBeUndefined()
  })
})
