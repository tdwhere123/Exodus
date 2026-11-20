import { mkdirSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import {
  actionId, botId, hostPort, RICH_UI_LIMITS, RICH_UI_TOOL_NAME,
  type HostCommandRequests, type RichUiItemInput, type RichUiView,
} from '@exodus/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { bindingBySession } from '../src/bindings.ts'
import * as richUiTool from '../src/rich-ui-tool.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()
type Fixture = Awaited<ReturnType<typeof fixture>>

afterEach(() => vi.restoreAllMocks())

function ownerGateway(ctx: Fixture['ctx']) {
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  return {
    port: hostPort('live', (method, request) => ctx.typertGateway.invoke({ peer, namespace: 'exodus', method, args: { request } })),
    async [Symbol.asyncDispose]() { await peer.dispose() },
  }
}

function table(key: string, path: string): RichUiItemInput {
  return { key, type: 'table', componentVersion: 1, params: {}, source: { kind: 'workspace_file', path, format: 'csv' } }
}

function provideCards(adapter: Fixture['chain']['adapter'], items: readonly RichUiItemInput[], partial?: () => Promise<void>) {
  const firstStep = adapter.requests.length
  adapter.responder = async function* (_options, index) {
    if (index === firstStep) {
      const id = brandString<ToolCallId>('render-workspace-cards')
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      if (partial) {
        yield { type: 'tool-call-delta', index: 0, id, name: RICH_UI_TOOL_NAME, argumentsDelta: '{"items":[' }
        await partial()
      }
      yield { type: 'block-end', index: 0, block: {
        type: 'tool-call', id, name: RICH_UI_TOOL_NAME, arguments: JSON.stringify({ items }),
      } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const text = `Workspace results\n\n${items.map(item => `{{ui:${item.key}}}`).join('\n\n')}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function datasetRequest(view: RichUiView, index = 0): HostCommandRequests['richUiDataset'] {
  const item = view.items[index]!
  return { viewId: view.viewId, itemId: item.itemId, expectedSourceVersion: item.dataset!.sourceVersion, offset: 0, limit: 1 }
}

it('admits only complete calls and keeps disallowed files and revoked author data out of Host projections', async () => {
  const { ctx, host, home, bot, binding, agent, chain } = await fixture()
  await using gateway = ownerGateway(ctx)
  const { port } = gateway
  const workspace = join(home, 'workspace')
  const outside = join(home, 'escape.csv')
  const marker = 'fixture-outside-workspace'
  mkdirSync(workspace)
  writeFileSync(outside, `name,score\n${marker},1\n`)
  symlinkSync(outside, join(workspace, 'linked.csv'))
  writeFileSync(join(workspace, 'large.csv'), 'name,score\n')
  truncateSync(join(workspace, 'large.csv'), RICH_UI_LIMITS.maxFileBytes + 1)
  const validPath = join(workspace, 'scores.csv')
  writeFileSync(validPath, 'name,score\nallowed,7\n')

  const execute = vi.spyOn(ctx.tools.get(RICH_UI_TOOL_NAME)!, 'execute')
  const partial = deferred(), complete = deferred()
  provideCards(chain.adapter, [
    table('absolute', outside), table('parent', relative(workspace, outside)), table('link', 'linked.csv'),
    table('large', 'large.csv'), table('allowed', 'scores.csv'),
  ], async () => {
    partial.resolve()
    await complete.promise
  })
  const scope = { kind: 'binding', bindingId: binding.bindingId } as const
  try {
    await port.request('send', { requestId: 'validate-files', botId: bot.botId, text: 'Show the workspace scores', cwd: workspace })
    await partial.promise
    expect(execute).not.toHaveBeenCalled()
    expect(await port.request('richUiViews', { scope })).toEqual([])
  } finally {
    complete.resolve()
  }
  await agent.whenIdle()
  expect(execute).toHaveBeenCalledTimes(1)
  const [view] = await port.request('richUiViews', { scope })
  expect(view!.items.map(({ key, ord, status, degradedReason, dataset }) => [key, ord, status, degradedReason, dataset?.displayName ?? null])).toEqual([
    ['absolute', 0, 'degraded', 'path_denied', null],
    ['parent', 1, 'degraded', 'path_denied', null],
    ['link', 2, 'degraded', 'path_denied', null],
    ['large', 3, 'degraded', 'source_too_large', null],
    ['allowed', 4, 'ready', null, 'scores.csv'],
  ])
  const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(results).toHaveLength(1)
  expect(JSON.stringify(results)).toContain(view!.viewId)
  const exposed = JSON.stringify([view, results])
  for (const sensitive of [home, marker, 'escape.csv', 'linked.csv', 'large.csv']) expect(exposed).not.toContain(sensitive)

  const dataset = datasetRequest(view!, 4)
  expect(await port.request('richUiDataset', dataset)).toMatchObject({ status: 'ok', rows: [['allowed', 7]] })
  unlinkSync(validPath)
  symlinkSync(outside, validPath)
  expect(await port.request('richUiDataset', dataset)).toEqual({ status: 'denied', reason: 'path_denied' })
  unlinkSync(validPath)
  writeFileSync(validPath, 'name,score\nallowed,7\n')
  const backup = await port.request('createBot', { requestId: 'backup', name: 'Backup' })
  await port.request('archive', { botId: bot.botId, successorPrimaryBotId: backup.botId, expectedVersion: bot.version })
  expect(await port.request('richUiDataset', dataset)).toEqual({ status: 'denied', reason: 'access_revoked' })
  const [revoked] = await port.request('richUiViews', { scope })
  expect(revoked!.items[4]).toMatchObject({ status: 'degraded', degradedReason: 'access_revoked', dataset: null })
  const archivedAction = actionId('archived-author')
  expect(await port.request('richUiSubmit', {
    actionId: archivedAction, viewId: dataset.viewId, itemId: dataset.itemId, kind: 'continue',
    sourceVersion: dataset.expectedSourceVersion, actionSchemaVersion: view!.actionSchemaVersion, stateDelta: {},
  })).toEqual({ status: 'rejected', actionId: archivedAction, reason: 'author_archived' })
  await expect(port.request('send', { requestId: 'archived-send', botId: bot.botId, text: 'Show the scores again' })).rejects.toThrow()
  expect(execute).toHaveBeenCalledTimes(1)
  expect(host.store.db.prepare('SELECT view_id FROM rich_ui_views').all()).toEqual([{ view_id: view!.viewId }])
}, 30_000)

it('restores the original card anchors and reads live pages after restarting without executing the tool again', async () => {
  const executions = vi.fn()
  const mount = richUiTool.mountRichUiTool
  const mounted = vi.spyOn(richUiTool, 'mountRichUiTool').mockImplementation((ctx, host) => {
    const dispose = mount(ctx, host)
    const tool = ctx.tools.get(RICH_UI_TOOL_NAME)!
    const execute = tool.execute.bind(tool)
    vi.spyOn(tool, 'execute').mockImplementation((args, context) => {
      executions()
      return execute(args, context)
    })
    return dispose
  })
  const { ctx, home, bot, binding, agent, chain, restart } = await fixture()
  const file = join(home, 'scores.csv')
  writeFileSync(file, 'name,score\nfirst,7\nsecond,9\n')
  provideCards(chain.adapter, [table('scores', 'scores.csv')])
  const scope = { kind: 'binding', bindingId: binding.bindingId } as const
  const original = await (async () => {
    await using gateway = ownerGateway(ctx)
    await gateway.port.request('send', { requestId: 'create-card', botId: bot.botId, text: 'Show the scores', cwd: home })
    await agent.whenIdle()
    const result = agent.session.snapshotEvents().find(event => event.type === 'assistant/message'
      && JSON.stringify(event.data).includes('{{ui:scores}}'))
    if (result?.type !== 'assistant/message') throw new Error('expected the anchored assistant message')
    const views = await gateway.port.request('richUiViews', { scope })
    expect(views).toHaveLength(1)
    expect(views[0]!.anchorScope.messageIds).toContain(result.data.message.id)
    expect(executions).toHaveBeenCalledTimes(1)
    return views[0]!
  })()

  const rebooted = await restart()
  expect(mounted).toHaveBeenCalledTimes(2)
  await using gateway = ownerGateway(rebooted.chain.ctx)
  const { port } = gateway
  expect(await port.request('richUiViews', { scope })).toEqual([original])
  const dataset = datasetRequest(original)
  expect(await port.request('richUiDataset', dataset)).toEqual({
    status: 'ok', sourceVersion: dataset.expectedSourceVersion, offset: 0, rows: [['first', 7]], total: 2, nextOffset: 1,
  })
  expect(await port.request('richUiDataset', { ...dataset, offset: 1 })).toEqual({
    status: 'ok', sourceVersion: dataset.expectedSourceVersion, offset: 1, rows: [['second', 9]], total: 2, nextOffset: null,
  })
  writeFileSync(file, 'name,score\ncurrent,11\n')
  const stale = await port.request('richUiDataset', dataset)
  expect(stale).toMatchObject({ status: 'stale', currentSourceVersion: expect.any(String) })
  if (stale.status !== 'stale' || stale.currentSourceVersion === null) throw new Error('expected updated source version')
  expect(await port.request('richUiDataset', { ...dataset, expectedSourceVersion: stale.currentSourceVersion }))
    .toMatchObject({ status: 'ok', rows: [['current', 11]] })
  expect(executions).toHaveBeenCalledTimes(1)
  expect(rebooted.chain.adapter.requests).toEqual([])
}, 30_000)

it('keeps a restricted Room action with its original author after handoff and settles only one native Turn', async () => {
  const { ctx, host, home, bot, chain } = await fixture()
  await using gateway = ownerGateway(ctx)
  const { port } = gateway
  const peer = await port.request('createBot', {
    requestId: 'peer', name: 'Peer', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low',
  })
  const { room } = await port.request('createRoom', {
    requestId: 'review-room', name: 'Review', coordinatorBotId: bot.botId, initialBotIds: [peer.botId],
  })
  const file = join(home, 'scores.csv')
  writeFileSync(file, 'name,score\nfirst,7\n')
  provideCards(chain.adapter, [table('scores', 'scores.csv')])
  const initial = await port.request('sendRoomMessage', { requestId: 'show-card', roomId: room.roomId, text: 'Show the review card', cwd: home })
  if (initial.kind !== 'accepted') throw new Error('expected delivery to the original Coordinator')
  expect(initial.deliveries.map(delivery => delivery.recipientBotId)).toEqual([bot.botId])
  const roomSession = initial.deliveries[0]!.dshSessionId
  const authorBinding = bindingBySession(host.store, roomSession)!
  const author = ctx.agents.get(roomSession as never)!
  await author.whenIdle()
  const sourceScope = { kind: 'binding', bindingId: authorBinding.bindingId } as const
  const [created] = await port.request('richUiViews', { scope: sourceScope })
  expect(created).toMatchObject({ authorBotId: bot.botId, audience: { kind: 'room_shared' } })
  // Seed a historical restricted audience. Production grant provisioning is a later integration boundary.
  host.store.db.prepare('UPDATE rich_ui_views SET audience_json = ? WHERE view_id = ?').run(
    JSON.stringify({ kind: 'bot_private', roomId: null, allowedBotIds: [bot.botId] }), created!.viewId,
  )
  const [view] = await port.request('richUiViews', { scope: sourceScope })
  expect(view).toMatchObject({ authorBotId: bot.botId, audience: { kind: 'bot_private', allowedBotIds: [bot.botId] } })
  expect(await port.request('richUiViews', { scope: { kind: 'room', roomId: room.roomId } })).toEqual([])
  const handed = await port.request('handoffCoordinator', { roomId: room.roomId, nextCoordinatorBotId: peer.botId, expectedVersion: room.version })
  expect(handed.coordinatorBotId).toBe(peer.botId)

  const { itemId, expectedSourceVersion } = datasetRequest(view!)
  const action = {
    actionId: actionId('private-sort'), viewId: view!.viewId, itemId, kind: 'continue',
    sourceVersion: expectedSourceVersion, actionSchemaVersion: view!.actionSchemaVersion,
    stateDelta: { sortBy: 'score', sortDir: 'asc' },
  } as const satisfies HostCommandRequests['richUiSubmit']
  const privateReply = 'Private review reply with draft scores'
  chain.adapter.responder = async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: privateReply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: privateReply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const rows = () => host.store.db.prepare('SELECT * FROM room_messages WHERE room_id = ? ORDER BY seq').all(room.roomId)
  const storedBefore = rows()
  const timelineInput = { roomId: room.roomId }
  const timelineBefore = await port.request('roomMessages', timelineInput)
  expect(timelineBefore.messages.some(message => message.authorId === bot.botId && message.finalityState === 'committed_complete')).toBe(true)
  const before = await port.request('events', { cursor: { kind: 'resync' } })
  if (before.kind !== 'resync') throw new Error('expected Room projection snapshot')
  const requestsBefore = chain.adapter.requests.length
  const [first, second] = await Promise.all([
    port.request('richUiSubmit', action), port.request('richUiSubmit', action),
  ])
  await author.whenIdle()
  const receipt = await port.request('richUiReconcile', { actionId: action.actionId })
  expect(receipt).toMatchObject({ status: 'accepted', requestId: 'ui:private-sort', routedBindingId: authorBinding.bindingId })
  expect([first.status, second.status]).not.toContain('rejected')
  expect([first.status, second.status]).toContain('accepted')
  expect([first, second]).toContainEqual(receipt)
  expect(await port.request('richUiSubmit', action)).toEqual(receipt)
  expect(await port.request('richUiSubmit', { ...action, stateDelta: { sortBy: 'name' } })).toEqual({
    status: 'rejected', actionId: action.actionId, reason: 'payload_conflict',
  })
  expect(chain.adapter.requests.slice(requestsBefore).map(request => String(request.sessionId))).toEqual([roomSession])
  expect(author.session.snapshotEvents().filter(event => event.type === 'turn/start')).toHaveLength(2)
  expect(JSON.stringify(author.session.snapshotEvents().filter(event => event.type === 'assistant/message'))).toContain(privateReply)
  expect(rows()).toEqual(storedBefore)
  expect((await port.request('roomMessages', timelineInput)).messages).toEqual(timelineBefore.messages)

  await expect(port.request('sendRoomMessage', {
    requestId: 'unauthorized-quote', roomId: room.roomId, text: 'Discuss this card',
    mentions: [{ kind: 'bot', botId: botId(peer.botId), label: peer.name }],
    quoteRefs: [{ kind: 'rich_ui', viewId: view!.viewId, itemId, sourceVersion: expectedSourceVersion, snippet: 'Review scores' }],
  })).rejects.toThrow(/quote_audience_denied/)
  writeFileSync(file, 'name,score\nupdated,11\n')
  const driftId = actionId('stale-sort')
  expect(await port.request('richUiSubmit', { ...action, actionId: driftId })).toEqual({
    status: 'rejected', actionId: driftId, reason: 'source_version_drift',
  })
  expect(chain.adapter.requests).toHaveLength(requestsBefore + 1)
  expect(rows()).toEqual(storedBefore)
  expect((await port.request('roomMessages', timelineInput)).messages).toEqual(timelineBefore.messages)
  const updates = await port.request('events', {
    cursor: { kind: 'seq', seq: before.snapshot.nextSeq, instanceId: before.snapshot.instanceId },
  })
  if (updates.kind !== 'seq') throw new Error('expected Room projection updates')
  expect(updates.events.filter(event => event.type === 'room/message_updated')).toEqual([])
}, 30_000)
