import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { validateClosedForkCut } from '../src/fork-session.ts'
import { upsertActionRequired } from '../src/action-required.ts'
import { recoverWorkItems } from '../src/work-recovery.ts'
import { attemptAuthority } from '../src/work-item-queries.ts'
import { commitAttemptOutcome, getAttempt, getWorkItem } from '../src/work-items.ts'
import { listWorkerVisibleTools } from '../src/worker-preset.ts'
import { deferred } from './native-fixture.ts'

const live: { host: ExodusHostChain, home: string }[] = []
afterEach(async () => {
  for (const item of live.splice(0)) {
    await item.host.dispose()
    rmSync(item.home, { recursive: true, force: true })
  }
})

async function setup() {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'worker-fork-'))
  const chain = await bootExodusHost(home, { testFakeProvider: true })
  live.push({ host: chain, home })
  const bot = await chain.host.createBot({
    requestId: 'owner', name: 'Owner', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low',
  })
  const binding = mainBindingForBot(chain.host.store, bot.botId)!
  const agent = chain.chain.ctx.agents.get(binding.dshSessionId as never)!
  return { home, ...chain, bot, binding, agent, ctx: chain.chain.ctx }
}

it('rejects a completed fork cut that still has pending inherited inbox', () => {
  const events = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ kind: 'user' }], removedCount: 0 } },
    { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const result = validateClosedForkCut(events, 2)
  expect(result.valid).toBe(false)
  if (result.valid) throw new Error('expected invalid cut')
  expect(result.reason).toMatch(/pending inherited inbox/)
})

function writeSkill(cwd: string): void {
  const dir = join(cwd, '.dsh', 'skills', 'demo-skill')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: demo-skill\ndescription: Project skill for worker discovery\n---\n# Demo\n')
}

it('isolates public Worker tools, cwd skills, sandbox, and direct send', async () => {
  const { host, chain, ctx, bot, home } = await setup()
  ctx.tools.register(defineTool({
    name: 'alaya_recall', description: 'Forbidden memory tool.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { return 'leaked' },
  }))
  host.store.db.prepare('UPDATE bots SET skill_filter_policy = ? WHERE bot_id = ?')
    .run(JSON.stringify({ deny: ['demo-skill'] }), bot.botId)
  const cwd = join(home, 'worker-a')
  mkdirSync(cwd, { recursive: true })
  writeSkill(cwd)
  const item = host.createWorkItem({
    requestId: 'iso-work', ownerBotId: bot.botId, originBindingId: mainBindingForBot(host.store, bot.botId)!.bindingId,
    title: 'Isolate', goal: 'Run worker', acceptanceCriteria: 'isolated',
  })
  chain.adapter.responder = async function* (_options, index) {
    if (index === 0) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('mem-1'), name: 'alaya_recall', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'worker done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const receipt = await host.dispatchWorker({
    requestId: 'iso-dispatch', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'use project skill', cwd,
  })
  const workerAgent = ctx.agents.get(receipt.binding.dshSessionId as never)!
  await workerAgent.whenIdle()
  expect(listWorkerVisibleTools(ctx, receipt.binding.dshSessionId)).not.toContain('alaya_recall')
  const skills = await ctx.skills.list({ cwd })
  expect(skills.map(skill => skill.name)).toContain('demo-skill')
  expect(JSON.stringify(workerAgent.session.snapshotEvents().filter(event => event.type === 'tool/result'))).toMatch(/ephemeral worker cannot access memory tools/)
  await expect(host.send({
    requestId: 'direct-worker', botId: bot.botId, bindingId: receipt.binding.bindingId, text: 'hello worker',
  })).rejects.toThrow(/causal owner|not active for this Bot/)
  expect(ctx.get('permissionPresets')?.current(workerAgent.session)).toBe('workspace-write')
}, 30_000)

it('keeps Main free under parallel Workers and Fork, scopes Stop, and late-writebacks stay archived', async () => {
  const { host, chain, ctx, bot, binding, agent, home } = await setup()
  const entered = deferred()
  const release = deferred()
  ctx.tools.register(defineTool({
    name: 'pause_tool', description: 'Hold a worker turn.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      entered.resolve()
      await Promise.race([release.promise, new Promise<void>(resolve => exec.signal.addEventListener('abort', () => resolve(), { once: true }))])
      exec.signal.throwIfAborted()
      return 'paused'
    },
  }))
  const mainSession = binding.dshSessionId
  let pauseNonMain = false
  chain.adapter.responder = async function* (options, index) {
    if (pauseNonMain && String(options.sessionId ?? '') !== mainSession) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>(`pause-${String(index)}`), name: 'pause_tool', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `done-${String(index)}` } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'main-cut', botId: bot.botId, text: 'close a turn' })
  await agent.whenIdle()
  const closed = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)!
  const dirA = join(home, 'a'); const dirB = join(home, 'b')
  mkdirSync(dirA); mkdirSync(dirB)
  const origin = binding.bindingId
  const workA = host.createWorkItem({ requestId: 'wa', ownerBotId: bot.botId, originBindingId: origin, title: 'A', goal: 'A', acceptanceCriteria: 'A' })
  const workB = host.createWorkItem({ requestId: 'wb', ownerBotId: bot.botId, originBindingId: origin, title: 'B', goal: 'B', acceptanceCriteria: 'B' })
  const workF = host.createWorkItem({ requestId: 'wf', ownerBotId: bot.botId, originBindingId: origin, title: 'F', goal: 'F', acceptanceCriteria: 'F' })
  pauseNonMain = true
  const workerA = await host.dispatchWorker({ requestId: 'da', workItemId: workA.workItemId, callerBotId: bot.botId, taskBrief: 'worker a', cwd: dirA })
  const workerB = await host.dispatchWorker({ requestId: 'db', workItemId: workB.workItemId, callerBotId: bot.botId, taskBrief: 'worker b', cwd: null })
  await entered.promise
  pauseNonMain = false
  const beforeDefaults = host.listBots().find(entry => entry.botId === bot.botId)!
  const forked = await host.forkSession({
    requestId: 'df', workItemId: workF.workItemId, sourceBindingId: origin, cutSeq: Number(closed.seq),
    taskBrief: 'fork closed cut', modelId: 'fake-model-alt',
  })
  expect(host.listBots().find(entry => entry.botId === bot.botId)?.defaultModelId).toBe(beforeDefaults.defaultModelId)
  expect(forked.attempt.frozenConfig.modelId).toBe('fake-model-alt')
  const queued = await host.send({ requestId: 'main-while-work', botId: bot.botId, text: 'main stays free' })
  expect(queued.deliveryState).toBe('native_accepted')
  await agent.whenIdle()
  const fifoWork = host.createWorkItem({ requestId: 'wfifo', ownerBotId: bot.botId, originBindingId: origin, title: 'fifo', goal: 'fifo', acceptanceCriteria: 'fifo' })
  const openCut = agent.session.snapshotEvents().find(event => event.type === 'turn/start')!
  await expect(host.forkSession({
    requestId: 'bad-cut', workItemId: fifoWork.workItemId, sourceBindingId: origin, cutSeq: Number(openCut.seq), taskBrief: 'should reject',
  })).rejects.toThrow(/pending inherited inbox|fork cut/)
  const authority = attemptAuthority(getWorkItem(host.store, workA.workItemId), getAttempt(host.store, workerA.attempt.attemptId))
  const cancelled = await host.cancelWorkItem({ workItemId: workA.workItemId, expectedVersion: getWorkItem(host.store, workA.workItemId).version, reason: 'stop one' })
  expect(cancelled.status).toBe('cancelled')
  expect(getWorkItem(host.store, workB.workItemId).status).not.toBe('cancelled')
  expect(ctx.agents.get(binding.dshSessionId as never)).toBe(agent)
  const late = commitAttemptOutcome(host.store, {
    authority, status: 'completed',
    usage: { kind: 'unknown', reason: 'late' }, deliverableRefs: [], resultSummary: 'stale', error: null,
  })
  expect(late).toMatchObject({ applied: false, archivedLate: true })
  expect(getWorkItem(host.store, workA.workItemId).status).toBe('cancelled')
  release.resolve()
  await ctx.agents.get(workerB.binding.dshSessionId as never)?.whenIdle()
  const beforeCalls = chain.adapter.requests.length
  const anchor = host.mergeWorkResult({ workItemId: workB.workItemId, attemptId: workerB.attempt.attemptId })
  expect(anchor.deliveryMode).toBe('ui_only')
  expect(getWorkItem(host.store, workB.workItemId).workPendingReview).toBe(true)
  expect(chain.adapter.requests.length).toBe(beforeCalls)
}, 45_000)

it('enforces ActionRequired CAS, interrupted approvals, lifecycle work cleanup, and shared retry ceiling', async () => {
  const { host, chain, bot, binding } = await setup()
  const item = host.createWorkItem({
    requestId: 'retry-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Retry', goal: 'Budget', acceptanceCriteria: 'capped',
  })
  const action = upsertActionRequired(host.store, {
    bindingId: binding.bindingId, workItemId: item.workItemId, kind: 'native_approval',
    nativeRef: 'dead-approval', summary: 'Approve write',
  })
  await expect(host.respondActionRequired({
    actionId: action.actionId, expectedVersion: action.version + 3, decision: 'allow',
  })).rejects.toThrow(/version/)
  await recoverWorkItems(host.store, host.native)
  const interrupted = host.listActionRequired({ workItemId: item.workItemId, includeResolved: true })
    .find(entry => entry.actionId === action.actionId)
  expect(interrupted?.status).toBe('interrupted')
  await expect(host.respondActionRequired({
    actionId: action.actionId, expectedVersion: interrupted!.version, decision: 'allow',
  })).rejects.toThrow(/interrupted|already/)

  chain.adapter.responder = async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'busy' } } }
  }
  const worker = await host.dispatchWorker({
    requestId: 'retry-dispatch', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'retry budget',
  })
  const workerAgent = chain.ctx.agents.get(worker.binding.dshSessionId as never)
  await workerAgent?.whenIdle()
  const retried = getWorkItem(host.store, item.workItemId)
  expect(retried.retryBudgetUsed).toBeLessThanOrEqual(3)
  const nativeRetries = workerAgent?.session.snapshotEvents().filter(event => String(event.type) === 'llm/retry').length ?? 0
  expect(nativeRetries + retried.retryBudgetUsed).toBeGreaterThan(0)
  expect(Math.max(nativeRetries, retried.retryBudgetUsed)).toBeLessThanOrEqual(3)

  const archived = await host.archive(bot.botId)
  expect(archived.items.find(entry => entry.kind === 'running_work')?.state).toBe('completed')
  expect(['cancelled', 'failed']).toContain(getWorkItem(host.store, item.workItemId).status)
  const deleted = await host.permanentlyDelete(bot.botId)
  expect(deleted.items.find(entry => entry.kind === 'running_work')?.state).toBe('completed')
  const erased = getWorkItem(host.store, item.workItemId)
  expect(erased.goal).toBe('Deleted')
  expect(erased.acceptanceCriteria).toBe('')
  const attempt = getAttempt(host.store, worker.attempt.attemptId)
  expect(attempt.usage.kind === 'unknown' || attempt.usage.kind === 'known').toBe(true)
}, 45_000)
