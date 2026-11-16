import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const live: { host: ExodusHostChain, home: string }[] = []
afterEach(async () => {
  for (const item of live.splice(0)) {
    await item.host.dispose()
    rmSync(item.home, { recursive: true, force: true })
  }
})
async function setup() {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'execution-'))
  const host = await bootExodusHost(home)
  live.push({ host, home })
  const bot = await host.host.createBot({ name: 'A', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const binding = mainBindingForBot(host.host.store, bot.botId)!
  const agent = host.chain.ctx.agents.get(binding.dshSessionId as never)!
  return { home, ...host, bot, binding, agent, ctx: host.chain.ctx }
}

it('freezes actual tool-continuation Steps, target-bound Steer, queued defaults and same-Bot independent execution', async () => {
  const { home, host, chain, bot, binding, agent, ctx } = await setup()
  const first = join(home, 'first'); const second = join(home, 'second')
  mkdirSync(first); mkdirSync(second)
  writeFileSync(join(first, 'ref.txt'), 'frozen resource content')
  const entered = deferred(); const release = deferred()
  const observedCwds: string[] = []
  const cwdService = ctx.get('workingDirectory') as { get(session: unknown): string, set(agent: unknown, cwd: string): Promise<string> }
  ctx.tools.register(defineTool({
    name: 'pause_tool', description: 'Pause a real native tool Step.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      observedCwds.push(cwdService.get(agent.session)); entered.resolve()
      await Promise.race([release.promise, new Promise<void>(resolve => exec.signal.addEventListener('abort', () => resolve(), { once: true }))])
      exec.signal.throwIfAborted()
      observedCwds.push(cwdService.get(agent.session)); return 'tool done'
    },
  }))
  chain.adapter.responder = async function* (_options, index) {
    if (index === 0) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('pause-1'), name: 'pause_tool', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
    }
    if (index === 2) { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry once' } } }; return }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `done-${index}` } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'start', botId: bot.botId, text: 'start', cwd: first, fileRefs: [{ path: 'ref.txt' }] })
  await entered.promise
  await host.send({ requestId: 'old', botId: bot.botId, text: 'old queued', cwd: first })
  await host.updateDefaults(bot.botId, { expectedVersion: null, defaultModelId: 'fake-model-alt', defaultEffort: 'high' })
  await ctx.sessionController.selectModel({ sessionId: agent.id, provider: FAKE_PROVIDER, model: 'fake-model-alt', reasoningEffort: 'high' })
  await cwdService.set(agent, second)
  await host.send({ requestId: 'new', botId: bot.botId, text: 'new queued', cwd: second })
  await host.send({ requestId: 'remove', botId: bot.botId, text: 'remove before claim' })
  const removed = host.queue(binding.bindingId).remaining.find(item => item.text === 'remove before claim')!
  await host.removeQueued({ bindingId: binding.bindingId, itemId: removed.itemId, expectedVersion: removed.version })
  await expect(host.removeQueued({ bindingId: binding.bindingId, itemId: removed.itemId, expectedVersion: removed.version })).rejects.toThrow()
  const before = host.queue(binding.bindingId).remaining
  const edit = before.find(item => item.text === 'new queued')!
  await host.editQueued({ bindingId: binding.bindingId, itemId: edit.itemId, expectedVersion: edit.version, text: 'new edited' })
  await expect(host.editQueued({ bindingId: binding.bindingId, itemId: edit.itemId, expectedVersion: edit.version, text: 'stale' })).rejects.toThrow(/version/)
  expect(() => host.refuseQueuedSteer()).toThrow(/not atomically recoverable/)
  const steer = await host.send({ requestId: 'steer', botId: bot.botId, text: 'adjust current', mode: 'steer', targetTurn: 1 })
  expect(steer.snapshot.modelId).toBe(FAKE_MODEL)
  await expect(host.send({ requestId: 'late-steer', botId: bot.botId, text: 'wrong target', mode: 'steer', targetTurn: 2 })).rejects.toThrow(/no longer current/)
  // Contract-level independent binding, not E02 Fork creation behavior.
  const otherSession = await host.native.createSession(null)
  const other = host.store.transact(() => insertBinding(host.store, { kind: 'bot_fork', botId: bot.botId, dshSessionId: otherSession, cwd: null, parentBindingId: binding.bindingId, cutPointRef: 'closed-fixture-cut' }))
  await host.send({ requestId: 'independent', botId: bot.botId, bindingId: other.bindingId, text: 'parallel' })
  await ctx.agents.get(otherSession as never)!.whenIdle()
  expect(agent.status).toBe('running')
  expect(observedCwds).toEqual([first])
  release.resolve(); await agent.whenIdle()
  expect(observedCwds).toEqual([first, first])
  const requests = chain.adapter.requests
  // The independent binding used the changed defaults; the original continuation did not.
  expect(requests.map(request => [request.model, request.reasoningEffort])).toEqual([
    [FAKE_MODEL, 'low'], ['fake-model-alt', 'high'], [FAKE_MODEL, 'low'], [FAKE_MODEL, 'low'], [FAKE_MODEL, 'low'], ['fake-model-alt', 'high'],
  ])
  expect(JSON.stringify(requests[2])).toContain('frozen resource content')
  expect(JSON.stringify(requests[2])).toContain('adjust current')
  expect(JSON.stringify(requests.at(-1))).toContain('new edited')
  expect(agent.session.snapshotEvents().filter(event => String(event.type) === 'llm/retry')).toHaveLength(1)
  expect(await host.searchMain('tool done', [bot.botId])).toEqual([])
  expect(await host.searchMain('frozen resource content', [bot.botId])).toEqual([])
  await expect(host.editQueued({ bindingId: binding.bindingId, itemId: edit.itemId, expectedVersion: edit.version, text: 'claimed' })).rejects.toThrow(/already started/)
  expect(host.store.db.prepare("SELECT COUNT(*) AS n FROM accepted_requests WHERE text != ''").get()).toMatchObject({ n: 0 })
}, 30_000)

it('Stop requests only its captured Turn, preserves FIFO and emergency stop actually aborts execution', async () => {
  const { host, chain, bot, binding, agent } = await setup()
  const entered = deferred()
  chain.adapter.responder = async function* (options, index) {
    if (index === 0 || index === 4) {
      entered.resolve()
      await new Promise<void>(resolve => options.signal!.addEventListener('abort', () => resolve(), { once: true }))
      options.signal!.throwIfAborted()
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `done-${index}` } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'active', botId: bot.botId, text: 'active' }); await entered.promise
  await host.send({ requestId: 'stop-steer', botId: bot.botId, text: 'belongs only to stopped Turn', mode: 'steer', targetTurn: 1 })
  await host.send({ requestId: 'fifo1', botId: bot.botId, text: 'fifo one' })
  await host.send({ requestId: 'fifo2', botId: bot.botId, text: 'fifo two' })
  await expect(host.stop({ bindingId: binding.bindingId, turn: 2 })).rejects.toThrow(/no longer current/)
  const receipt = await host.stop({ bindingId: binding.bindingId, turn: 1 })
  expect(receipt).toMatchObject({ result: 'cancellation_requested', stoppedTurn: null, remaining: 2 })
  await host.send({ requestId: 'after-stop', botId: bot.botId, text: 'new message stays at FIFO tail' })
  await agent.whenIdle()
  expect(chain.adapter.requests).toHaveLength(4)
  const ends = agent.session.snapshotEvents().filter(event => event.type === 'turn/end')
  expect(ends.map(event => event.data.reason.kind)).toEqual(['aborted', 'completed', 'completed', 'completed'])
  const users = agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' && 'rpcId' in event.data.source ? [event.data.source.rpcId] : [])
  expect(users).toEqual(['active', 'fifo1', 'fifo2', 'after-stop'])
  await host.send({ requestId: 'emergency', botId: bot.botId, text: 'emergency' })
  await host.setEmergencyStop(true); await agent.whenIdle()
  expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('aborted')
  await expect(host.send({ requestId: 'denied', botId: bot.botId, text: 'denied' })).rejects.toThrow(/emergency stop/)
}, 30_000)
