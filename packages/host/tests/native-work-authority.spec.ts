import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeEvents } from '../src/native-events.ts'
import { getAcceptedRequest } from '../src/send.ts'
import { commitAttemptOutcome, getAttempt, reclaimWorkLease } from '../src/work-items.ts'
import { attemptAuthority } from '../src/work-item-queries.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

function work({ host, bot, binding }: Awaited<ReturnType<typeof fixture>>, requestId: string, originBindingId = binding.bindingId) {
  return host.createWorkItem({
    requestId, ownerBotId: bot.botId, originBindingId,
    title: 'Boundary fixture', goal: 'Private brief', acceptanceCriteria: 'complete',
  })
}

async function cutPoint({ host, bot, binding, agent }: Awaited<ReturnType<typeof fixture>>, text = 'Complete a source Turn', cwd?: string) {
  await host.send({ requestId: 'fork-source', botId: bot.botId, text, ...(cwd === undefined ? {} : { cwd }) })
  await agent.whenIdle()
  return {
    sourceBindingId: binding.bindingId,
    cutSeq: Number(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!.seq),
  }
}

it('denies a Fork when the origin Bot cannot receive the private result', async () => {
  const state = await fixture()
  const other = await state.host.createBot({ requestId: 'ineligible-origin', name: 'Other Bot' })
  const origin = mainBindingForBot(state.host.store, other.botId)!
  const item = work(state, 'no-origin-grant', origin.bindingId)
  const cut = await cutPoint(state)
  await expect(state.host.forkSession({
    ...cut, workItemId: item.workItemId, requestId: 'denied-origin', taskBrief: 'never publish',
  })).rejects.toThrow(/fork origin is not authorized/)
  expect(state.host.listAttempts(item.workItemId)).toEqual([])
})

it.each(['source binding', 'attempt epoch'])('rechecks the %s after native create obtains its writer and before the seed append', async fence => {
  const state = await fixture()
  const { host, ctx, binding } = state
  const cut = await cutPoint(state)
  const item = work(state, 'seed-authority')
  const create = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
  let childId: string | undefined
  ctx.sessionPersistence.create = async (header, options) => {
    const handle = await create(header, options)
    if (header.parentSession === binding.dshSessionId) {
      childId = header.id
      if (fence === 'source binding') {
        host.store.db.prepare("UPDATE session_bindings SET status = 'closed', version = version + 1 WHERE binding_id = ?").run(binding.bindingId)
      } else {
        reclaimWorkLease(host.store, item.workItemId, 'new-owner')
      }
    }
    return handle
  }
  try {
    await expect(host.forkSession({ ...cut, workItemId: item.workItemId, requestId: 'stale-seed', taskBrief: 'never persist' }))
      .rejects.toThrow(/fork source binding|attempt authority|managed Session mutation/)
    expect(childId).toBeDefined()
    expect(await ctx.sessionPersistence.stat(childId as never)).toBeUndefined()
    expect(ctx.agents.get(childId as never)).toBeUndefined()
  } finally {
    ctx.sessionPersistence.create = create
  }
})

it('denies Fork inheritance of native Skill instructions whose resource authority cannot be verified', async () => {
  const state = await fixture()
  const skill = join(state.home, '.dsh', 'skills', 'private-skill')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: private-skill\ndescription: Private project Skill\n---\nPrivate instructions.\n')
  const cut = await cutPoint(state, '/private-skill', state.home)
  const item = work(state, 'skill-history')
  expect(state.agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({
    type: 'user/message', data: expect.objectContaining({ source: expect.objectContaining({ kind: 'skill-invocation' }) }),
  }))
  await expect(state.host.forkSession({
    ...cut, workItemId: item.workItemId, requestId: 'no-skill-copy', taskBrief: 'never copy', cwd: state.home,
  })).rejects.toThrow(/Skill history has no verifiable provenance/)
  expect(state.host.listAttempts(item.workItemId)).toEqual([])
})

it('scrubs deleted caller resources and late summaries while preserving WorkItem identity and usage', async () => {
  const state = await fixture()
  const { host, ctx, home } = state
  const caller = await host.createBot({ requestId: 'private-caller', name: 'Private Caller', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  const cwd = join(home, 'private-caller-cwd')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'private-source.txt'), 'caller file')
  const item = work(state, 'caller-work')
  const receipt = await host.dispatchWorker({
    requestId: 'caller-delivery', workItemId: item.workItemId, callerBotId: caller.botId,
    taskBrief: 'caller private input', cwd, fileRefs: [{ path: 'private-source.txt' }],
  })
  await ctx.agents.get(receipt.binding.dshSessionId as never)!.whenIdle()
  await expect.poll(() => host.getWorkItem(item.workItemId).status).toBe('completed')
  const usage = { kind: 'known', inputTokens: 17, outputTokens: 9 }
  host.store.db.prepare('UPDATE work_attempts SET usage_json = ? WHERE attempt_id = ?').run(JSON.stringify(usage), receipt.attempt.attemptId)
  const authority = attemptAuthority(host.getWorkItem(item.workItemId), getAttempt(host.store, receipt.attempt.attemptId))
  await host.permanentlyDelete(caller.botId)
  const late = commitAttemptOutcome(host.store, {
    authority, status: 'completed', usage: { kind: 'unknown', reason: 'late private reason' },
    deliverableRefs: [{ kind: 'file', ref: join(cwd, 'late'), label: 'private ref', digest: null }],
    resultSummary: 'late private summary', error: null,
  })
  expect(late.applied).toBe(false)
  const evidence = host.store.db.prepare('SELECT payload_json FROM work_attempt_late_evidence WHERE attempt_id = ?').get(receipt.attempt.attemptId)
  expect(evidence?.payload_json).toBe(JSON.stringify({ status: 'completed', usage: { kind: 'unknown', reason: 'private work payload deleted' } }))
  expect(getAcceptedRequest(host.store, 'caller-delivery')).toBeUndefined()
  expect(await ctx.sessionPersistence.stat(receipt.binding.dshSessionId as never)).toBeUndefined()
  const resync = host.events({ kind: 'resync' })
  if (resync.kind !== 'resync') throw new Error('expected resync')
  expect(resync.snapshot.workItems).toContainEqual(expect.objectContaining({ workItemId: item.workItemId, goal: 'Deleted' }))
  expect(resync.snapshot.bindings).toContainEqual(expect.objectContaining({ bindingId: receipt.binding.bindingId, workItemId: item.workItemId, cwd: null }))
  expect(resync.snapshot.workResultAnchors).toContainEqual(expect.objectContaining({ workItemId: item.workItemId, summary: null }))
  expect(resync.snapshot.attempts).toContainEqual(expect.objectContaining({
    attemptId: receipt.attempt.attemptId, usage, resultSummary: null, deliverableRefs: [],
    frozenConfig: expect.objectContaining({ cwd: null, fileRefs: [] }),
  }))
  expect(JSON.stringify(resync)).not.toContain(cwd)
})

it('settles only the addressed native question after durable Inbox acceptance and returns the same resolution', async () => {
  const state = await fixture()
  const { host, chain, ctx } = state
  const cut = await cutPoint(state)
  const item = work(state, 'questions-work')
  const callIds = ['question-first', 'question-second']
  const indexOfQuestions = chain.adapter.requests.length
  chain.adapter.responder = async function* (_options, index) {
    if (index === indexOfQuestions) {
      for (const [index, callId] of callIds.entries()) {
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield { type: 'block-end', index, block: {
          type: 'tool-call', id: brandString<ToolCallId>(callId), name: 'ask_user_question',
          arguments: JSON.stringify({ timeout: 1, questions: [{ id: 'choice', question: 'Choose one?', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
        } }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Waiting for the reply' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const fork = await host.forkSession({ ...cut, workItemId: item.workItemId, requestId: 'fork-questions', taskBrief: 'ask two questions' })
  const child = ctx.agents.get(fork.binding.dshSessionId as never)!
  await child.whenIdle()
  await expect.poll(() => host.getWorkItem(item.workItemId).status).toBe('waiting_user')
  const cards = () => host.listActionRequired({ workItemId: item.workItemId })
  expect(cards().map(card => card.nativeRef).sort()).toEqual(callIds)
  const first = cards().find(card => card.nativeRef === callIds[0])!
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  const flushEntered = deferred(), release = deferred()
  ctx.sessionPersistence.flush = async () => {
    flushEntered.resolve()
    await release.promise
    await flush()
  }
  const reply = { actionId: first.actionId, expectedVersion: first.version, decision: 'answered', answers: { answers: [{ id: 'choice', selected: ['Yes'] }] } }
  try {
    const responding = host.respondActionRequired(reply)
    await flushEntered.promise
    expect(cards().map(card => card.nativeRef).sort()).toEqual(callIds)
    release.resolve()
    const resolved = await responding
    expect(resolved).toMatchObject({ actionId: first.actionId, status: 'resolved', version: first.version + 1, resolution: { outcome: 'answered' } })
    expect(await host.respondActionRequired(reply)).toEqual(resolved)
    expect(cards().map(card => card.nativeRef)).toEqual([callIds[1]])
    expect(host.alerts('binding', fork.binding.bindingId).actionRequiredCount).toBe(1)
    await child.whenIdle()
    const log = await nativeEvents(ctx, child.id)
    expect(log.filter(event => event.type === 'user/message' && String(event.data.source.kind) === 'user-question-reply')).toHaveLength(1)
  } finally {
    release.resolve()
    ctx.sessionPersistence.flush = flush
  }
}, 30_000)

it.each([false, true])('charges a native retry only after its durable start and authority recheck (stale: %s)', async stale => {
  const state = await fixture()
  const { host, chain, ctx, bot } = state
  const item = work(state, 'retry-admission')
  const first = deferred(), entered = deferred(), release = deferred()
  let retryStarted = false
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  const off = ctx.on('session/event', (_session, event) => {
    if (String(event.type) === 'llm/retry-started') retryStarted = true
  })
  ctx.sessionPersistence.flush = async () => {
    if (retryStarted) {
      entered.resolve()
      await release.promise
    }
    await flush()
  }
  chain.adapter.responder = async function* (_options, index) {
    if (index === 0) {
      await first.promise
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'Once' } } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Retry finished' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    const receipt = await host.dispatchWorker({ requestId: 'native-retry', workItemId: item.workItemId, callerBotId: bot.botId, taskBrief: 'one retry' })
    first.resolve()
    await entered.promise
    expect(host.getWorkItem(item.workItemId).retryBudgetUsed).toBe(0)
    expect(chain.adapter.requests).toHaveLength(1)
    if (stale) reclaimWorkLease(host.store, item.workItemId, 'replacement')
    release.resolve()
    await ctx.agents.get(receipt.binding.dshSessionId as never)!.whenIdle()
    expect(host.getWorkItem(item.workItemId).retryBudgetUsed).toBe(stale ? 0 : 1)
    expect(getAttempt(host.store, receipt.attempt.attemptId).retryCount).toBe(stale ? 0 : 1)
    expect(chain.adapter.requests).toHaveLength(stale ? 1 : 2)
  } finally {
    first.resolve()
    release.resolve()
    off()
    ctx.sessionPersistence.flush = flush
  }
}, 30_000)

it('dispatches a matched Routine through the live Gateway after commit and dedupes the replay', async () => {
  const state = await fixture()
  const { host, chain, ctx, agent, bot, binding } = state
  const routine = host.createRoutine({
    requestId: 'live-routine', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Inbox event', sourceKind: 'event', triggerSpec: { source: 'inbox', event: 'new' },
    policyScope: { allowedBotIds: [bot.botId] }, cooldownMs: 0,
  })
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const trigger = (eventPayload: Record<string, unknown>) => ctx.typertGateway.invoke({
    peer, namespace: 'exodus', method: 'triggerRoutine',
    args: { request: { routineId: routine.routineId, dedupeKey: 'new-inbox', hasNewEvent: true, eventPayload } },
  })
  try {
    await expect(trigger({ source: 'inbox', botId: bot.botId })).resolves.toMatchObject({ status: 'policy_denied', deliveryId: null })
    expect(chain.adapter.requests).toHaveLength(0)
    const evidence = { source: 'inbox', event: 'new', botId: bot.botId }
    const result = await trigger(evidence)
    expect(result).toMatchObject({ status: 'dispatched', deliveryId: expect.any(String) })
    const requestId = `routine:${routine.routineId}:new-inbox`
    expect(getAcceptedRequest(host.store, requestId)).toMatchObject({ deliveryState: 'native_accepted', receiptRef: expect.any(String) })
    await expect(trigger(evidence)).resolves.toMatchObject({ status: 'deduped' })
    await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(1)
  } finally {
    await peer.dispose()
  }
}, 30_000)
