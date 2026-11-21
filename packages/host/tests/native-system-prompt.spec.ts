import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostPort } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { deferred, nativeFixture } from './native-fixture.ts'
import { scheduleTool } from './native-tool-turn.ts'

const fixture = nativeFixture()

it('assembles scoped literal prompt sections in Main, Fork, and Worker provider requests', async () => {
  const { host, bot, binding, chain, agent, ctx, home } = await fixture()
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'AGENTS.md'), 'Project fallback')
  writeFileSync(join(cwd, 'AGENTS.override.md'), 'Project override {{unknown_project}}')
  host.updateBotProfile({ botId: bot.botId, expectedVersion: bot.version, systemPrompt: 'Private persona {{unknown_persona}}' })
  host.updateUserProfile({ expectedVersion: host.settings().version, userDisplayName: 'Rae {{unknown_owner}}' })
  host.saveCharter({ content: 'Shared charter {{unknown_shared}}', expectedVersion: 0 })
  host.saveCharter({ botId: bot.botId, content: 'Own charter {{unknown_bot}}', expectedVersion: 0 })

  await host.send({ requestId: 'main-prompt', botId: bot.botId, text: 'Hello', cwd })
  await agent.whenIdle()
  const mainRequest = chain.adapter.requests[0]!
  const mainText = JSON.stringify(mainRequest.messages)
  for (const part of [
    'You are Private identity, a persistent personal AI companion in Exodus',
    'Rae {{unknown_owner}}', 'Private persona {{unknown_persona}}', 'Shared charter {{unknown_shared}}',
    'Own charter {{unknown_bot}}', 'Project override {{unknown_project}}', 'read, glob, grep, write, edit, bash',
    'metric_cards', '{{ui:<key>}}', 'exodus_charter_read', 'exodus_create_bots',
  ]) expect(mainText).toContain(part)
  expect(mainText).not.toMatch(/powered by DeepSeek Harness|Project fallback/)
  const assistant = agent.session.snapshotEvents().findLast(event => event.type === 'assistant/message')
  if (assistant?.type !== 'assistant/message') throw new Error('missing assistant message')
  const closed = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const createWork = (id: string) => host.createWorkItem({
    requestId: id, ownerBotId: bot.botId, originBindingId: binding.bindingId, title: id, goal: 'Run it', acceptanceCriteria: 'Done',
  })

  const forkWork = createWork('fork-work')
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({ peer, namespace: 'exodus', method, args: { request } }))
  try {
    const input = { requestId: 'fork-from-message', workItemId: forkWork.workItemId, sourceBindingId: binding.bindingId,
      cutMessageId: assistant.data.message.id, taskBrief: 'Focused task' }
    await expect(port.request('forkSession', { ...input, requestId: 'missing-cut', cutMessageId: 'unknown' })).rejects.toThrow(/does not exist/)
    const fork = await port.request('forkSession', input)
    expect(fork.binding.cutPointRef?.split(':')[0]).toBe(String(closed.seq))
    expect((await port.request('forkSession', input)).binding.bindingId).toBe(fork.binding.bindingId)
    await ctx.agents.get(fork.binding.dshSessionId as never)!.whenIdle()
    const forkText = JSON.stringify(chain.adapter.requests.at(-1)?.messages)
    expect(forkText).toContain('dedicated Fork')
    expect(forkText).toContain(binding.dshSessionId)
    expect(forkText).toContain('Private persona {{unknown_persona}}')
  } finally {
    await peer.dispose()
  }

  const workerWork = createWork('worker-work')
  const before = chain.adapter.requests.length
  scheduleTool(chain, 'exodus_charter_read', { scope: 'shared' }, 'worker-forgery')
  const worker = await host.dispatchWorker({
    requestId: 'worker-prompt', workItemId: workerWork.workItemId, callerBotId: bot.botId, taskBrief: 'Bounded task', cwd: null,
  })
  const workerAgent = ctx.agents.get(worker.binding.dshSessionId as never)!
  await workerAgent.whenIdle()
  const workerRequest = chain.adapter.requests[before]!
  const workerText = JSON.stringify(workerRequest.messages)
  expect(workerText).toContain('temporary background Worker')
  expect(workerText).toContain('No workspace directory is attached')
  expect(workerText).not.toMatch(/Private persona|Shared charter|Own charter|Project override|exodus_charter_write/)
  const tools = workerRequest.tools?.map(tool => tool.name)
  expect(tools).not.toContain('exodus_charter_read')
  expect(tools).not.toContain('exodus_charter_write')
  expect(tools).not.toContain('bash')
  const workerResult = JSON.stringify(workerAgent.session.snapshotEvents().filter(event => event.type === 'tool/result'))
  expect(workerResult).toMatch(/unknown tool/)
  expect(workerResult).not.toContain('Shared charter')
}, 30_000)

it('rejects Fork selection while the selected native user message’s Turn remains open', async () => {
  const { host, bot, binding, chain, agent } = await fixture()
  const entered = deferred()
  const exit = deferred()
  chain.adapter.responder = async function* () {
    entered.resolve()
    await exit.promise
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const item = host.createWorkItem({
    requestId: 'open-fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Open cut', goal: 'Reject the open cut', acceptanceCriteria: 'No attempt',
  })
  await host.send({ requestId: 'open-parent', botId: bot.botId, text: 'This Turn is open' })
  await entered.promise
  try {
    const user = agent.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (user?.type !== 'user/message') throw new Error('missing user message')
    await expect(host.forkSession({
      requestId: 'open-cut', workItemId: item.workItemId, sourceBindingId: binding.bindingId,
      cutMessageId: user.data.id, taskBrief: 'Unsafe open cut',
    })).rejects.toThrow(/does not belong to a closed Turn/)
    expect(host.listAttempts(item.workItemId)).toEqual([])
  } finally {
    exit.resolve()
    await agent.whenIdle()
  }
}, 30_000)
