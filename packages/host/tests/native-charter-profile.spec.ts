import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAKE_MODEL, FAKE_PROVIDER, guestPrincipal } from '@exodus/native-chain'
import { botId as typedBotId, hostPort } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { mainBindingForBot } from '../src/bindings.ts'
import { readCharter, saveCharter } from '../src/charters.ts'
import { createBot } from '../src/identity.ts'
import { HostStore } from '../src/store.ts'
import { nativeFixture } from './native-fixture.ts'
import { approvalCard, scheduleTool } from './native-tool-turn.ts'

const fixture = nativeFixture()

it('persists owner profile and versioned charters through the real Gateway, reconciling external edits and deletion', async () => {
  const { host, home, bot, ctx, restart } = await fixture()
  const botId = typedBotId(bot.botId)
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus', method, args: { request } }))
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  try {
    const settings = await port.request('settings', {})
    const userAvatarSpec = { kind: 'hue' as const, hueIndex: 3 }
    expect(await port.request('updateUserProfile', {
      expectedVersion: settings.version, userDisplayName: 'Rae', userAvatarSpec,
    })).toMatchObject({ userDisplayName: 'Rae', userAvatarSpec, version: settings.version + 1 })
    await expect(port.request('updateUserProfile', { expectedVersion: settings.version, userDisplayName: 'stale' }))
      .rejects.toThrow(/version/)
    const updated = await port.request('updateBotProfile', {
      botId, expectedVersion: bot.version, systemPrompt: 'durable persona', defaultCwd: cwd,
    })
    expect(updated).toMatchObject({ systemPrompt: 'durable persona', defaultCwd: cwd })
    expect(await port.request('listBots', {})).toContainEqual(updated)
    await expect(port.request('updateBotProfile', {
      botId, expectedVersion: updated.version, defaultCwd: join(home, '..'),
    })).rejects.toThrow(/outside/)
    const created = await port.request('createBot', { requestId: 'profile-created', name: 'New persona', systemPrompt: 'new prompt', defaultCwd: cwd })
    expect(created).toMatchObject({ systemPrompt: 'new prompt', defaultCwd: cwd })
    const batch = await host.batchCreate('profiles', [{ itemId: 'one', name: 'Batch persona', systemPrompt: 'batch prompt', defaultCwd: cwd }])
    expect(batch.bots[0]).toMatchObject({ systemPrompt: 'batch prompt', defaultCwd: cwd })

    expect(await port.request('readCharter', { botId: null })).toEqual({
      scope: 'shared', botId: null, content: '', updatedAt: null, version: 0,
    })
    await expect(ctx.typertGateway.invoke({
      peer: guest, namespace: 'exodus', method: 'readCharter', args: { request: { botId: bot.botId } },
    })).rejects.toThrow()
    const shared = join(home, 'charters', 'AGENTS.md')
    const privateFile = join(home, 'charters', 'bots', bot.botId, 'AGENTS.md')
    const saved = await port.request('saveCharter', { botId: null, content: 'Shared authority\n', expectedVersion: 0 })
    expect(saved).toMatchObject({ version: 1, content: 'Shared authority\n' })
    expect(readFileSync(shared, 'utf8')).toBe(saved.content)
    writeFileSync(shared, 'External edit with UTF-8 台灣\n')
    await expect(port.request('saveCharter', { botId: null, content: 'stale', expectedVersion: 1 })).rejects.toThrow(/version/)
    expect(await port.request('readCharter', { botId: null })).toMatchObject({ version: 2, content: 'External edit with UTF-8 台灣\n' })

    const result = await port.request('saveCharter', { botId, content: 'Exclusive charter', expectedVersion: 0 })
    expect(result).toMatchObject({ version: 1, scope: 'bot', botId: bot.botId })
    expect(readFileSync(privateFile, 'utf8')).toBe('Exclusive charter')
    expect(() => host.readCharter({ botId: '../foreign' })).toThrow(/safe path segment/)
    unlinkSync(privateFile)
    symlinkSync(shared, privateFile)
    expect(() => host.readCharter({ botId: bot.botId })).toThrow(/symlink/)
    expect(() => host.saveCharter({ botId: bot.botId, content: 'foreign overwrite', expectedVersion: null })).toThrow(/symlink/)
    unlinkSync(privateFile)
    writeFileSync(privateFile, 'Exclusive charter')

    await port.request('permanentlyDelete', { botId: bot.botId, expectedVersion: updated.version, successorPrimaryBotId: null, confirmed: true })
    expect(existsSync(privateFile)).toBe(false)
    expect(host.store.db.prepare('SELECT 1 FROM charter_documents WHERE bot_id = ?').get(bot.botId)).toBeUndefined()
    expect(() => host.readCharter({ botId: bot.botId })).toThrow(/deleted/)
    expect(host.listBots().find(entry => entry.botId === bot.botId)).toMatchObject({
      lifecycleState: 'deleted_tombstone', systemPrompt: null, defaultCwd: null,
    })
    expect(readFileSync(shared, 'utf8')).toBe('External edit with UTF-8 台灣\n')
    expect(host.store.db.prepare("SELECT count(*) AS count FROM event_log WHERE type = 'charter/updated'").get()).toEqual({ count: 3 })
  } finally {
    await guest.dispose()
    await owner.dispose()
  }
  const reopened = await restart()
  expect(reopened.host.settings()).toMatchObject({ userDisplayName: 'Rae' })
  expect(reopened.host.readCharter({})).toMatchObject({ version: 2, content: 'External edit with UTF-8 台灣\n' })
}, 30_000)

it('uses the same charter version and content contract for in-memory Hosts', () => {
  const store = new HostStore(':memory:')
  try {
    const bot = createBot(store, { name: 'Memory only' })
    const saved = saveCharter({ store }, { botId: bot.botId, content: 'private notes', expectedVersion: 0 })
    expect(saved).toMatchObject({ version: 1, botId: bot.botId })
    expect(readCharter({ store }, { botId: bot.botId })).toEqual(saved)
    expect(readCharter({ store }, {})).toMatchObject({ version: 0, content: '' })
    expect(() => saveCharter({ store }, { botId: bot.botId, content: '', expectedVersion: 0 })).toThrow(/version/)
  } finally {
    store.close()
  }
})

it('uses native approval for charter writes and conversational primary Bot creation', async () => {
  const { host, bot, binding, chain, agent, ctx } = await fixture()
  const other = await host.createBot({ name: 'Other', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
  host.saveCharter({ botId: other.botId, content: 'other-exclusive', expectedVersion: 0 })
  host.saveCharter({ botId: bot.botId, content: 'own-exclusive', expectedVersion: 0 })

  async function tool(name: string, args: Record<string, unknown>, id: string, ownerDecision?: 'allow' | 'deny') {
    const cursor = agent.session.snapshotEvents().length
    scheduleTool(chain, name, args, id)
    await host.send({ requestId: id, botId: bot.botId, text: id })
    try {
      if (ownerDecision !== undefined) {
        const card = await approvalCard(host, binding.bindingId, id)
        expect(card.summary).toContain(name === 'exodus_charter_write' ? 'AGENTS.md' : 'Conversational Bot')
        expect(card.summary).toContain(name === 'exodus_charter_write' ? 'requested note' : FAKE_MODEL)
        await host.respondActionRequired({ actionId: card.actionId, expectedVersion: card.version, decision: ownerDecision })
      }
    } finally {
      const turn = host.native.currentTurn(agent.session.id)
      if (turn !== null && host.listActionRequired({ bindingId: binding.bindingId }).length > 0) await host.stop({ bindingId: binding.bindingId, turn })
      await agent.whenIdle()
    }
    return JSON.stringify(agent.session.snapshotEvents().slice(cursor).filter(event => event.type === 'tool/result'))
  }

  const read = await tool('exodus_charter_read', { scope: 'bot' }, 'charter-read')
  expect(read).toContain('own-exclusive')
  expect(read).not.toContain('other-exclusive')
  expect(await tool('exodus_charter_read', { scope: 'bot', botId: other.botId }, 'charter-foreign')).not.toContain('other-exclusive')
  const change = { scope: 'bot', content: 'approved charter', summary: 'requested note' }
  await tool('exodus_charter_write', change, 'charter-reject', 'deny')
  expect(host.readCharter({ botId: bot.botId }).content).toBe('own-exclusive')
  await tool('exodus_charter_write', change, 'charter-allow', 'allow')
  expect(host.readCharter({ botId: bot.botId })).toMatchObject({ version: 2, content: 'approved charter' })
  expect(host.readCharter({ botId: other.botId }).content).toBe('other-exclusive')

  const proposal = { items: [{ name: 'Conversational Bot', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL }] }
  await tool('exodus_create_bots', proposal, 'create-reject', 'deny')
  expect(host.listBots().find(entry => entry.name === 'Conversational Bot')).toBeUndefined()
  await tool('exodus_create_bots', { ...proposal, requestId: '' }, 'create-allow', 'allow')
  expect(host.listBots().filter(entry => entry.name === 'Conversational Bot')).toEqual([
    expect.objectContaining({ defaultModelId: FAKE_MODEL, readinessState: 'ready' }),
  ])
  const secondary = mainBindingForBot(host.store, other.botId)!
  scheduleTool(chain, 'exodus_create_bots', proposal, 'secondary-proposal')
  await host.send({ requestId: 'secondary-proposal', botId: other.botId, text: 'make another' })
  await ctx.agents.get(secondary.dshSessionId as never)!.whenIdle()
  expect(host.listActionRequired({ bindingId: secondary.bindingId, includeResolved: true })).toEqual([])
  expect(host.listBots().filter(entry => entry.name === 'Conversational Bot')).toHaveLength(1)
}, 30_000)
