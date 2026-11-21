import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

function skill(root: string, name: string, body = 'Follow the testing steps.'): string {
  const dir = join(root, '.dsh', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test project skill ${name}\n---\n${body}\n`)
  return dir
}

it('validates and persists the policy against the Main workspace and reports a removed skill', async () => {
  const { host, home, restart } = await fixture()
  const cwd = join(home, 'bot-project')
  const dir = skill(cwd, 'project-test')
  const bot = await host.createBot({ name: 'Project Bot', cwd })
  await expect(host.botSkills(bot.botId)).resolves.toMatchObject({ available: [expect.objectContaining({ name: 'project-test', source: 'project-dsh' })] })
  const patch = { botId: bot.botId, expectedVersion: bot.version }
  await expect(host.updateBotProfile({ ...patch, skillFilterPolicy: '{"mode":"allow","skills":["unknown"]}' }))
    .rejects.toMatchObject({ code: 'invalid', message: 'unknown skill: unknown' })
  await expect(host.updateBotProfile({ ...patch, skillFilterPolicy: '{' })).rejects.toMatchObject({ code: 'invalid' })
  expect(host.listBots().find(entry => entry.botId === bot.botId)?.version).toBe(bot.version)
  const policy = { mode: 'allow', skills: ['project-test'] }
  const saved = await host.updateBotProfile({ ...patch, skillFilterPolicy: JSON.stringify(policy) })
  expect(saved.skillFilterPolicy).toBe(JSON.stringify(policy))
  rmSync(dir, { recursive: true })
  const restarted = await restart()
  await expect(restarted.host.botSkills(bot.botId)).resolves.toMatchObject({ policy, missing: ['project-test'] })
})

it('keeps a public Worker on native cwd Skill discovery without consulting the Bot filter', async () => {
  const { host, home, ctx, chain } = await fixture()
  const cwd = join(home, 'worker-project')
  skill(cwd, 'worker-project-test')
  const bot = await host.createBot({ name: 'Worker caller', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  await host.updateBotProfile({
    botId: bot.botId, expectedVersion: bot.version, skillFilterPolicy: '{"mode":"allow","skills":[]}',
  })
  const lookup = vi.spyOn(host.native, 'listSkills')
  const work = host.createWorkItem({
    requestId: 'worker-skill-work', ownerBotId: bot.botId, originBindingId: mainBindingForBot(host.store, bot.botId)!.bindingId,
    title: 'Worker skills', goal: 'Discover project skills', acceptanceCriteria: 'Use native project discovery',
  })
  const worker = await host.dispatchWorker({
    requestId: 'worker-skill-dispatch', workItemId: work.workItemId, callerBotId: bot.botId, taskBrief: 'Discover skills', cwd,
  })
  const agent = ctx.agents.get(worker.binding.dshSessionId as never)!
  await agent.whenIdle()
  expect(worker.binding).toMatchObject({ kind: 'ephemeral_worker', botId: null, cwd })
  expect(lookup).not.toHaveBeenCalled()
  expect((await ctx.skills.list({ cwd })).map(skill => skill.name)).toContain('worker-project-test')
  expect(JSON.stringify(chain.adapter.requests.at(-1))).toContain('worker-project-test')
})

it('enforces saved skillFilterPolicy at runtime on bot_main for catalog, skill tool, and /skill invocation', async () => {
  const { host, home, ctx, chain } = await fixture()
  const cwd = join(home, 'main-skill-project')
  skill(cwd, 'alpha-skill', 'ALPHA_SECRET_INSTRUCTION')
  skill(cwd, 'beta-skill', 'BETA_SECRET_INSTRUCTION')
  const bot = await host.createBot({ name: 'Filtered Main Bot', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  const updated = await host.updateBotProfile({
    botId: bot.botId,
    expectedVersion: bot.version,
    skillFilterPolicy: '{"mode":"allow","skills":["alpha-skill"]}',
  })
  const binding = mainBindingForBot(host.store, bot.botId)!
  const agent = ctx.agents.get(binding.dshSessionId as never)!

  // 1. Catalog injection exposes only alpha-skill and omits beta-skill.
  await host.send({ requestId: 'main-cat-1', botId: bot.botId, bindingId: binding.bindingId, mode: 'queue', text: 'hello main', cwd })
  await agent.whenIdle()
  const firstReq = JSON.stringify(chain.adapter.requests.at(-1))
  expect(firstReq).toContain('alpha-skill')
  expect(firstReq).not.toContain('beta-skill')

  // 2. Disallowed /beta-skill invocation is rejected before entering LLM or persisting skill-invocation.
  const callsBeforeRejected = chain.adapter.requests.length
  await host.send({ requestId: 'main-slash-deny', botId: bot.botId, bindingId: binding.bindingId, mode: 'queue', text: '/beta-skill run now', cwd })
  await agent.whenIdle()
  expect(chain.adapter.requests.length).toBe(callsBeforeRejected)
  expect(JSON.stringify(agent.session.snapshotEvents())).not.toContain('BETA_SECRET_INSTRUCTION')

  // 3. Allowed /alpha-skill invocation succeeds and injects ALPHA_SECRET_INSTRUCTION.
  await host.send({ requestId: 'main-slash-allow', botId: bot.botId, bindingId: binding.bindingId, mode: 'queue', text: '/alpha-skill run now', cwd })
  await agent.whenIdle()
  expect(chain.adapter.requests.length).toBe(callsBeforeRejected + 1)
  expect(JSON.stringify(chain.adapter.requests.at(-1))).toContain('ALPHA_SECRET_INSTRUCTION')

  // 4. Direct model skill tool call: beta-skill is denied, alpha-skill succeeds.
  let step = 0
  chain.adapter.responder = async function* () {
    step += 1
    if (step === 1) {
      const id = brandString<ToolCallId>('call-beta')
      const args = JSON.stringify({ name: 'beta-skill' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: 'skill', argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'skill', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (step === 2) {
      const id = brandString<ToolCallId>('call-alpha')
      const args = JSON.stringify({ name: 'alpha-skill' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: 'skill', argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'skill', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'tool-checked' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'tool-checked' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'main-tool-check', botId: bot.botId, bindingId: binding.bindingId, mode: 'queue', text: 'load skills', cwd })
  await agent.whenIdle()
  delete chain.adapter.responder

  const toolResults = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
  const betaResult = toolResults.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call-beta')
  const alphaResult = toolResults.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call-alpha')
  expect(betaResult?.type === 'tool/result' && betaResult.data.message.isError).toBe(true)
  expect(JSON.stringify(betaResult)).not.toContain('BETA_SECRET_INSTRUCTION')
  expect(alphaResult?.type === 'tool/result' && alphaResult.data.message.isError).toBe(false)
  expect(JSON.stringify(alphaResult)).toContain('ALPHA_SECRET_INSTRUCTION')

  // 5. Updating to empty allowlist masks the skill tool schema from subsequent turns.
  await host.updateBotProfile({
    botId: bot.botId, expectedVersion: updated.version, skillFilterPolicy: '{"mode":"allow","skills":[]}',
  })
  await host.send({ requestId: 'main-empty-allow', botId: bot.botId, bindingId: binding.bindingId, mode: 'queue', text: 'no skills now', cwd })
  await agent.whenIdle()
  const emptyPolicyReq = chain.adapter.requests.at(-1)!
  expect((emptyPolicyReq.tools ?? []).map(tool => tool.name)).not.toContain('skill')
})

it('enforces per-Bot skillFilterPolicy on room_member and bot_fork independently', async () => {
  const { host, home, ctx, chain } = await fixture()
  const cwd = join(home, 'room-fork-skills')
  skill(cwd, 'alpha-skill', 'ALPHA_ROOM_BODY')
  skill(cwd, 'beta-skill', 'BETA_ROOM_BODY')

  const restricted = await host.createBot({ name: 'RestrictedBot', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  await host.updateBotProfile({
    botId: restricted.botId, expectedVersion: restricted.version, skillFilterPolicy: '{"mode":"allow","skills":["alpha-skill"]}',
  })
  const unrestricted = await host.createBot({ name: 'OpenBot', cwd, defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })

  // Room member enforcement: restricted bot only sees alpha-skill, open bot sees both.
  const { room } = host.createRoom({
    requestId: 'skill-room',
    name: 'Skill Room',
    initialBotIds: [restricted.botId, unrestricted.botId],
    coordinatorBotId: restricted.botId,
  })
  await host.sendRoomMessage({
    requestId: 'room-skill-msg-1',
    roomId: room.roomId,
    text: '@RestrictedBot check your skills',
    cwd,
  })
  for (const agent of ctx.agents.list()) await agent.whenIdle()
  await host.sendRoomMessage({
    requestId: 'room-skill-msg-2',
    roomId: room.roomId,
    text: '@OpenBot check your skills',
    cwd,
  })
  for (const agent of ctx.agents.list()) await agent.whenIdle()
  expect(chain.adapter.requests.length).toBeGreaterThanOrEqual(2)
  const roomRequests = chain.adapter.requests.map(req => JSON.stringify(req))
  expect(roomRequests.some(req => req.includes('alpha-skill') && !req.includes('beta-skill'))).toBe(true)
  expect(roomRequests.some(req => req.includes('alpha-skill') && req.includes('beta-skill'))).toBe(true)

  // Fork enforcement: fork inherits owner Bot's skillFilterPolicy and rejects disallowed /beta-skill.
  // Pre-fork turn runs with cwd: null so no unverifiable Skill catalog enters inherited history.
  const mainBinding = mainBindingForBot(host.store, restricted.botId)!
  const mainAgent = ctx.agents.get(mainBinding.dshSessionId as never)!
  await host.send({ requestId: 'main-before-fork', botId: restricted.botId, bindingId: mainBinding.bindingId, mode: 'queue', text: 'prepare fork', cwd: null })
  await mainAgent.whenIdle()
  const cutSeq = mainAgent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!.seq
  const work = host.createWorkItem({
    requestId: 'fork-skill-work', ownerBotId: restricted.botId, originBindingId: mainBinding.bindingId,
    title: 'Fork skill test', goal: 'Verify fork filter', acceptanceCriteria: 'Respect owner skillFilterPolicy',
  })
  const forked = await host.forkSession({
    requestId: 'fork-skill-dispatch',
    workItemId: work.workItemId,
    sourceBindingId: mainBinding.bindingId,
    cutSeq,
    taskBrief: 'check fork catalog',
    cwd,
  })
  const forkAgent = ctx.agents.get(forked.binding.dshSessionId as never)!
  await forkAgent.whenIdle()
  const forkCatalogReq = JSON.stringify(chain.adapter.requests.at(-1))
  expect(forkCatalogReq).toContain('alpha-skill')
  expect(forkCatalogReq).not.toContain('beta-skill')

  const beforeForkReject = chain.adapter.requests.length
  await host.send({ requestId: 'fork-slash-deny', botId: restricted.botId, bindingId: forked.binding.bindingId, mode: 'queue', text: '/beta-skill blocked on fork', cwd })
  await forkAgent.whenIdle()
  expect(chain.adapter.requests.length).toBe(beforeForkReject)
  expect(JSON.stringify(forkAgent.session.snapshotEvents())).not.toContain('BETA_ROOM_BODY')
})
