import { expect, it, vi } from 'vitest'
import { parseUsageLedgerResult, type UsageLedgerQuery } from '@exodus/protocol'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { permanentlyDeleteBot } from '../src/lifecycle.ts'
import { HostStore } from '../src/store.ts'
import { bindTurnSnapshot } from '../src/turn-bindings.ts'
import { readUsageLedger } from '../src/usage-ledger.ts'
import { FakeNative } from './fake-native.ts'
import { nativeFixture } from './native-fixture.ts'

const timestamp = Date.UTC(2026, 6, 1, 18)
const fixture = nativeFixture()

it('folds each request once, retains field-level reporting, and invalidates deleted Session data', async () => {
  const store = new HostStore(':memory:')
  const native = new FakeNative()
  const query: UsageLedgerQuery = { sinceMs: null, untilMs: timestamp + 5, tzOffsetMinutes: -480, includeActivity: true, filters: {} }
  try {
    const bot = createBot(store, { name: 'Usage owner', catalog: [] })
    const main = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'main', cwd: null })
    native.ensureSession('main')
    bindTurnSnapshot(store, 'main', 1, 'bound-turn', {
      providerId: 'frozen-route', modelId: 'frozen-model', effort: null, fileRefs: [],
      cwd: null, bindingId: main.bindingId, coordinatorRoleVersion: null,
    })
    const usage = { inputTokens: 4, outputTokens: 0 }
    native.pushSessionEvent('main', 'assistant/attempt', {
      turn: 1, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 2 } } }],
    }, timestamp - 1)
    const last = native.pushSessionEvent('main', 'assistant/message', {
      turn: 1, usage, stream: [{ type: 'chunk', chunk: { type: 'usage', usage } }],
    }, timestamp)
    await native.createForkSession({ sourceSessionId: 'main', childSessionId: 'fork', cutSeq: last.seq, cwd: null, writableRoots: [], admit() {} })
    insertBinding(store, {
      kind: 'bot_fork', dshSessionId: 'fork', botId: bot.botId, parentBindingId: main.bindingId, cutPointRef: `${last.seq}:1`, cwd: null,
    })
    native.pushSessionEvent('fork', 'assistant/attempt', { turn: 2 }, timestamp + 1)
    const read = vi.spyOn(native, 'readSessionEvents')
    const changes = () => store.db.prepare('SELECT total_changes() AS count').get()?.count
    const before = changes()
    const [all, onlyFork] = await Promise.all([
      readUsageLedger(store, native, query),
      readUsageLedger(store, native, { ...query, filters: { sessionKind: 'fork' }, sinceMs: timestamp + 1 }),
    ])
    expect(read).toHaveBeenCalledTimes(2)
    expect(changes()).toBe(before)
    expect(parseUsageLedgerResult(all)).toMatchObject({
      totals: {
        requestCount: 3, input: { sum: 6, reportedRequests: 2 },
        output: { sum: 0, reportedRequests: 1 }, total: { sum: 0, reportedRequests: 0 },
      },
      completeness: 'partial', lastKnownSuccessByProvider: { 'frozen-route': timestamp },
    })
    expect(all.activity).toHaveLength(371)
    expect(all.activity?.at(-1)).toEqual({ day: '2026-07-02', requestCount: 3 })
    expect(onlyFork.rows).toMatchObject([{ providerId: null, modelId: null, requestCount: 1, sessionKind: 'fork' }])
    expect(onlyFork.lastKnownSuccessByProvider).toEqual(all.lastKnownSuccessByProvider)

    native.pushSessionEvent('fork', 'assistant/message', { turn: 2 }, timestamp + 4)
    expect((await readUsageLedger(store, native, query)).totals.requestCount).toBe(4)
    await permanentlyDeleteBot(store, native, bot.botId, null)
    const deleted = await readUsageLedger(store, native, query)
    expect(deleted).toMatchObject({
      rows: [], unreadableSessionCount: 0, completeness: 'unavailable',
      incompleteReasons: ['deleted_sessions_purged'], lastKnownSuccessByProvider: {},
    })
  } finally { store.close() }
})

it('counts a real Worker retry once per provider request and attributes it beside a Room turn', async () => {
  const { host, ctx, bot, binding, chain } = await fixture()
  const { room } = host.createRoom({ requestId: 'usage-room', name: 'Usage Room', coordinatorBotId: bot.botId })
  const sent = await host.sendRoomMessage({ requestId: 'usage-room-turn', roomId: room.roomId, text: 'Room request' })
  if (sent.kind !== 'accepted') throw new Error('Expected Room request')
  await ctx.agents.get(sent.deliveries[0]!.dshSessionId as never)!.whenIdle()
  const item = host.createWorkItem({
    requestId: 'usage-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Worker usage', goal: 'Check usage', acceptanceCriteria: 'Report usage',
  })
  chain.adapter.responder = async function* (_options, index) {
    if (index === 1) {
      yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'Retry once' } } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Retry finished' } }
    yield { type: 'usage', usage: { inputTokens: 2, outputTokens: 6 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const worker = await host.dispatchWorker({ requestId: 'usage-worker', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'Worker request' })
  await ctx.agents.get(worker.binding.dshSessionId as never)!.whenIdle()
  expect(chain.adapter.requests).toHaveLength(3)
  expect((await host.native.readSessionEvents(worker.binding.dshSessionId)).filter(event => event.type === 'assistant/attempt')).toHaveLength(1)
  host.store.db.prepare('DELETE FROM turn_bindings WHERE dsh_session_id = ?').run(worker.binding.dshSessionId)
  const result = await host.usageLedger({ sinceMs: null, untilMs: Date.now(), tzOffsetMinutes: 0, includeActivity: false, filters: {} })
  expect(result.totals.requestCount).toBe(chain.adapter.requests.length)
  expect(result.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionKind: 'room', roomId: room.roomId, botId: bot.botId, providerId: 'exodus-fake', requestCount: 1 }),
    expect.objectContaining({
      sessionKind: 'worker', workItemId: item.workItemId, botId: bot.botId, providerId: 'exodus-fake', requestCount: 2,
      input: { sum: 6, reportedRequests: 2 }, output: { sum: 6, reportedRequests: 2 },
    }),
  ]))
})
