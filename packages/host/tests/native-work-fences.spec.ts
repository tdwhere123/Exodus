import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'
import { recoverNativeProjection } from '../src/projection.ts'
import { getAttempt, getWorkItem, reclaimWorkLease } from '../src/work-items.ts'
import { listWriteLeases } from '../src/workspace-write-gate.ts'
import { deferred } from './native-fixture.ts'

const live: { host: ExodusHostChain, home: string }[] = []
afterEach(async () => {
  for (const item of live.splice(0)) {
    await item.host.dispose()
    rmSync(item.home, { recursive: true, force: true })
  }
})

async function setup() {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'work-fences-'))
  const chain = await bootExodusHost(home, { testFakeProvider: true })
  live.push({ host: chain, home })
  const bot = await chain.host.createBot({
    requestId: 'owner', name: 'Owner', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low',
  })
  const binding = mainBindingForBot(chain.host.store, bot.botId)!
  const agent = chain.chain.ctx.agents.get(binding.dshSessionId as never)!
  return { home, ...chain, bot, binding, agent, ctx: chain.chain.ctx }
}

it('skips planned child identities whose native log is absent during projection recovery', async () => {
  const { host, bot, ctx } = await setup()
  const item = host.createWorkItem({
    requestId: 'ghost-work', ownerBotId: bot.botId, originBindingId: mainBindingForBot(host.store, bot.botId)!.bindingId,
    title: 'Ghost', goal: 'Ghost', acceptanceCriteria: 'absent',
  })
  host.store.transact(() => insertBinding(host.store, {
    kind: 'ephemeral_worker', botId: null, callerBotId: bot.botId, workItemId: item.workItemId,
    dshSessionId: 'ghost-planned-session', cwd: null,
  }))
  await expect(recoverNativeProjection(ctx, host.store)).resolves.toBeUndefined()
})

it('blocks explicit /skill on null-cwd Turns before invoking the native working-directory service', async () => {
  const { host, chain, bot, binding, ctx } = await setup()
  const item = host.createWorkItem({
    requestId: 'skill-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Skill', goal: 'Skill', acceptanceCriteria: 'no crash',
  })
  const worker = await host.dispatchWorker({
    requestId: 'skill-dispatch', workItemId: item.workItemId, callerBotId: bot.botId,
    taskBrief: '/skill', cwd: null,
  })
  const workerAgent = ctx.agents.get(worker.binding.dshSessionId as never)
  await workerAgent?.whenIdle()
  expect(workerAgent).toBeDefined()
  expect(workerAgent!.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('blocked')
  expect(chain.adapter.requests).toHaveLength(0)
  expect(ctx.tools.get('skill', workerAgent)).toBeUndefined()
  await expect.poll(() => getWorkItem(host.store, item.workItemId).status).toBe('failed')
}, 45_000)

it('admits a null-cwd Turn with no global Skill tool registered', async () => {
  const { host, chain, bot, ctx, agent } = await setup()
  const plugin = [...ctx.registry.values()].find(runtime => runtime.name === 'tool-skill')!
  for (const fiber of plugin.fibers) await fiber.dispose()
  expect(ctx.tools.get('skill')).toBeUndefined()
  await expect(host.send({ requestId: 'no-skill-tool', botId: bot.botId, text: 'ordinary null-cwd prompt' }))
    .resolves.toMatchObject({ deliveryState: 'native_accepted' })
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  expect(chain.adapter.requests).toHaveLength(1)
}, 30_000)

it('moves a completed fork turn to waiting_user so a follow-up turn is admitted', async () => {
  const { host, bot, binding, agent, ctx } = await setup()
  await host.send({ requestId: 'main-cut', botId: bot.botId, text: 'close a turn' })
  await agent.whenIdle()
  const closed = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)!
  const item = host.createWorkItem({
    requestId: 'fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Fork', goal: 'Follow-up', acceptanceCriteria: 'waiting_user',
  })
  const forked = await host.forkSession({
    requestId: 'fork-1', workItemId: item.workItemId, sourceBindingId: binding.bindingId,
    cutSeq: Number(closed.seq), taskBrief: 'first fork turn',
  })
  const child = ctx.agents.get(forked.binding.dshSessionId as never)
  await child?.whenIdle()
  await expect.poll(() => getAttempt(host.store, forked.attempt.attemptId).status).toBe('waiting_user')
  expect(getWorkItem(host.store, item.workItemId).status).toBe('waiting_user')
  const follow = await host.send({
    requestId: 'fork-follow', botId: bot.botId, bindingId: forked.binding.bindingId, text: 'continue',
  })
  expect(follow.deliveryState).toBe('native_accepted')
  await child?.whenIdle()
}, 45_000)

it('rejects the failed Fork predecessor while its replacement is planned and settles only the final active Attempt', async () => {
  const { host, home, bot, binding, agent, ctx } = await setup()
  await host.send({ requestId: 'merge-cut', botId: bot.botId, text: 'close the source' })
  await agent.whenIdle()
  const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const item = host.createWorkItem({
    requestId: 'merge-item', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Merge', goal: 'Replace failed Fork', acceptanceCriteria: 'one active result',
  })
  const input = { workItemId: item.workItemId, sourceBindingId: binding.bindingId, cutSeq: Number(cut.seq) }
  const first = await host.forkSession({ ...input, requestId: 'merge-failed', taskBrief: '/skill' })
  await expect.poll(() => host.getWorkItem(item.workItemId).status).toBe('failed')
  const creating = deferred(), resume = deferred()
  const create = host.native.createForkSession.bind(host.native)
  host.native.createForkSession = async args => {
    creating.resolve()
    await resume.promise
    return create(args)
  }
  const replacement = host.forkSession({ ...input, requestId: 'merge-active', taskBrief: 'finish the result', cwd: home })
  try {
    await creating.promise
    const [, next] = host.listAttempts(item.workItemId)
    expect(next?.status).toBe('planned')
    expect(host.getWorkItem(item.workItemId).retryBudgetUsed).toBe(0)
    expect(() => host.mergeWorkResult({ ...input, attemptId: first.attempt.attemptId })).toThrow(/current attempt/)
    expect(host.getWorkItem(item.workItemId)).toMatchObject({ activeAttemptId: next!.attemptId, status: 'running' })
  } finally {
    resume.resolve()
    host.native.createForkSession = create
  }
  const finished = await replacement
  await ctx.agents.get(finished.binding.dshSessionId as never)!.whenIdle()
  await expect.poll(() => host.getWorkItem(item.workItemId).status).toBe('waiting_user')
  expect(listWriteLeases(host.store)).toEqual([expect.objectContaining({ owner_id: finished.attempt.attemptId })])
  const merged = { workItemId: item.workItemId, attemptId: finished.attempt.attemptId }
  host.store.db.prepare("UPDATE session_bindings SET status = 'closed' WHERE binding_id = ?").run(binding.bindingId)
  expect(() => host.mergeWorkResult(merged)).toThrow(/fork source binding/)
  expect(getAttempt(host.store, finished.attempt.attemptId).status).toBe('waiting_user')
  expect(listWriteLeases(host.store)).toHaveLength(1)
  host.store.db.prepare("UPDATE session_bindings SET status = 'active' WHERE binding_id = ?").run(binding.bindingId)
  const anchor = host.mergeWorkResult(merged)
  expect(anchor).toMatchObject({ status: 'completed', attemptId: finished.attempt.attemptId })
  expect(host.mergeWorkResult(merged)).toEqual(anchor)
  expect(host.getWorkItem(item.workItemId)).toMatchObject({ activeAttemptId: finished.attempt.attemptId, status: 'completed', retryBudgetUsed: 1 })
  expect(host.listAttempts(item.workItemId).map(attempt => attempt.status)).toEqual(['failed', 'completed'])
  expect(listWriteLeases(host.store)).toHaveLength(0)
}, 30_000)

it.each([false, true])('settles a Worker only after durable Turn evidence and its original epoch still match (reclaimed: %s)', async reclaimed => {
  const { host, chain, home, bot, binding, ctx } = await setup()
  const finish = deferred(), flushEntered = deferred(), releaseFlush = deferred()
  let ended = false
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  const off = ctx.on('session/event', (_session, event) => { if (event.type === 'turn/end') ended = true })
  ctx.sessionPersistence.flush = async () => {
    if (ended) {
      flushEntered.resolve()
      await releaseFlush.promise
    }
    await flush()
  }
  chain.adapter.responder = async function* () {
    await finish.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'durable output' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    const item = host.createWorkItem({
      requestId: 'durable-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
      title: 'Flush', goal: 'Wait for disk', acceptanceCriteria: 'one durable outcome',
    })
    const receipt = await host.dispatchWorker({ requestId: 'durable-worker', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'finish late', cwd: home })
    finish.resolve()
    await flushEntered.promise
    expect(host.getWorkItem(item.workItemId).status).toBe('running')
    expect(listWriteLeases(host.store)).toHaveLength(1)
    if (reclaimed) reclaimWorkLease(host.store, item.workItemId, 'replacement-owner')
    releaseFlush.resolve()
    if (reclaimed) {
      await expect.poll(() => host.store.db.prepare('SELECT 1 FROM work_attempt_late_evidence WHERE attempt_id = ?')
        .get(receipt.attempt.attemptId)).toBeDefined()
      expect(host.getWorkItem(item.workItemId).status).toBe('running')
      expect(listWriteLeases(host.store)[0]?.lease_epoch).toBe(receipt.attempt.leaseEpoch + 1)
    } else {
      await expect.poll(() => host.getWorkItem(item.workItemId).status).toBe('completed')
      expect(listWriteLeases(host.store)).toHaveLength(0)
    }
  } finally {
    finish.resolve()
    releaseFlush.resolve()
    off()
    ctx.sessionPersistence.flush = flush
  }
}, 30_000)

it.each([null, 'scoped'])('holds a Main tool write lease for execution and excludes overlapping Workers (%s)', async scope => {
  const { host, chain, home, bot, binding, agent, ctx } = await setup()
  const cwd = scope === null ? null : join(home, scope)
  if (cwd !== null) mkdirSync(cwd)
  const workerCwd = join(cwd ?? home, 'worker-scope')
  mkdirSync(workerCwd)
  const entered = deferred(), release = deferred(), workerEntered = deferred(), workerRelease = deferred()
  let writes = 0
  ctx.tools.register(defineTool({
    name: 'leased_write', description: 'Exercise native write admission.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      writes++
      entered.resolve()
      await release.promise
      return 'wrote'
    },
  }))
  let callIndex = 0
  let holdWorker = false
  chain.adapter.responder = async function* () {
    if (holdWorker) {
      workerEntered.resolve()
      await workerRelease.promise
    } else if (callIndex < 2) {
      const index = callIndex++
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>(`write-${index}`), name: 'leased_write', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    const item = host.createWorkItem({
      requestId: 'writer-item', ownerBotId: bot.botId, originBindingId: binding.bindingId,
      title: 'Workspace writer', goal: 'Hold worker scope', acceptanceCriteria: 'exclusive',
    })
    await host.send({ requestId: 'main-first', botId: bot.botId, text: 'write once', cwd })
    await entered.promise
    const input = { requestId: 'writer-dispatch', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'write later', cwd: workerCwd }
    await expect(host.dispatchWorker(input)).rejects.toThrow(/locked by active writer/)
    callIndex = 2
    release.resolve()
    await agent.whenIdle()
    holdWorker = true
    const worker = await host.dispatchWorker(input)
    await workerEntered.promise
    holdWorker = false
    callIndex = 1
    await host.send({ requestId: 'main-second', botId: bot.botId, text: 'write twice', cwd })
    await agent.whenIdle()
    expect(writes).toBe(1)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'tool/result')?.data.message).toMatchObject({
      isError: true, content: [expect.objectContaining({ text: expect.stringContaining('locked by active writer') })],
    })
    workerRelease.resolve()
    await ctx.agents.get(worker.binding.dshSessionId as never)!.whenIdle()
  } finally {
    release.resolve()
    workerRelease.resolve()
  }
}, 30_000)

it('keeps Main chat concurrent while a worker holds a nested write lease', async () => {
  const { host, bot, binding, agent, home } = await setup()
  const dir = join(home, 'leased')
  mkdirSync(dir)
  writeFileSync(join(dir, 'keep.txt'), 'ok')
  const item = host.createWorkItem({
    requestId: 'lease-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Lease', goal: 'Hold write', acceptanceCriteria: 'denied',
  })
  await host.dispatchWorker({
    requestId: 'lease-dispatch', workItemId: item.workItemId, callerBotId: bot.botId,
    taskBrief: 'hold the directory', cwd: dir,
  })
  const queued = await host.send({ requestId: 'main-while-lease', botId: bot.botId, text: 'ordinary chat stays concurrent' })
  expect(queued.deliveryState).toBe('native_accepted')
  await agent.whenIdle()
}, 45_000)
