import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { botId, sourceRef, type GraphSlice, type ImportBatchView, type ImportSessionCandidate, type MemoryDetailView, type MemoryPage, type SurfacePage, type SurfaceReceipt, type SurfaceResult } from '@exodus/protocol'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME, EXODUS_MEMORY_RECALL_TOOL_NAME } from '../src/alaya-dsh-tools.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId } from '../src/alaya-ports.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { seedAlayaMemoryAndEdge } from './alaya-memory-fixture.ts'
import { nativeFixture } from './native-fixture.ts'
import { withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()
const engineCard = '[data-memory-engine-card="true"]'
const firstMemory = '11111111-1111-4111-8111-111111111111'
const secondMemory = '22222222-2222-4222-8222-222222222222'

function alayaChildren(binary: string): string[] {
  return readFileSync(`/proc/self/task/${process.pid}/children`, 'utf8').trim().split(/\s+/)
    .filter(pid => pid && existsSync(`/proc/${pid}/cmdline`) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(binary))
}

async function openMemoryProfile(page: Page) {
  await page.getByRole('button', { name: '个人中心', exact: true }).click()
  await page.getByRole('tab', { name: '记忆', exact: true }).click()
}

async function noUnwiredBoxes(page: Page) {
  expect(await page.locator('[data-provenance="mock_unwired"], [data-unwired-reason]').count()).toBe(0)
}

it('enters the bare production root and completes Bot lifecycle cleanup without configuring Alaya', async () => {
  const { host, chain, bot } = await fixture()
  const successor = await host.createBot({ name: 'Successor' })
  await withBrowser(chain, async page => {
    expect(new URL(page.url()).pathname).toBe('/')
    expect(new URL(page.url()).hash).toBe('')
    await page.locator('[data-exodus-shell="true"][data-mode="live"]').waitFor()
    await noUnwiredBoxes(page)

    await page.locator('[data-action="toggle-context-popover"]').click()
    await page.getByText('Alaya 记忆实际注入', { exact: true }).click()
    await page.locator('[data-memory-optional="not_configured"]').waitFor()
    await noUnwiredBoxes(page)
    await page.keyboard.press('Escape')
    await page.locator('[data-memory-optional="not_configured"]').waitFor({ state: 'hidden' })

    await page.locator('[data-action="open-bot-memory"]').click()
    await page.locator('[data-memory-popover="true"] [data-memory-optional="not_configured"]').waitFor()
    await noUnwiredBoxes(page)
    await page.keyboard.press('Escape')
    await openMemoryProfile(page)
    await page.locator(`${engineCard}[data-engine-state="not_configured"]`).waitFor()
    await noUnwiredBoxes(page)
  }, undefined, false)

  for (const receipt of [await host.archive(bot.botId, successor.botId), await host.permanentlyDelete(bot.botId)]) {
    expect(receipt.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'alaya_grants', state: 'completed' }),
      expect.objectContaining({ kind: 'alaya_private_memory', state: 'completed' }),
    ]))
    expect(receipt.items.some(item => item.state === 'unwired')).toBe(false)
  }
}, 60_000)

it('enables the confined runtime in Chromium and applies real capture, ACL, graph and retirement across Host entry points', async () => {
  const { host, chain, ctx, home, bot, agent, binding, restart } = await fixture()
  const other = await host.createBot({ name: 'Other', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const { room } = host.createRoom({ requestId: 'alaya-live-room', name: 'Shared Room', coordinatorBotId: other.botId, initialBotIds: [bot.botId] })
  const privateWorkspace = botAlayaWorkspaceId(bot.botId)
  const roomWorkspace = roomAlayaWorkspaceId(room.roomId)
  const expectedBinary = '/opt/exodus-alaya-runtime/bin/alaya.mjs'
  expect(process.env.EXODUS_ALAYA_BIN).toBe(expectedBinary)
  expect(existsSync(expectedBinary)).toBe(true)

  await withBrowser(chain, async page => {
    await openMemoryProfile(page)
    const card = page.locator(engineCard)
    await card.locator('[data-action="detect-alaya-engine"]').click()
    await card.getByText(/已检测到本机 Alaya 入口/).waitFor()
    expect(await card.getByLabel('Alaya 可执行文件路径').inputValue()).toBe(expectedBinary)
    expect(await card.locator('[data-engine-version="true"]').textContent()).toMatch(/0\.3\.11.*44\.0\.0/)
    await card.locator('[data-action="enable-alaya-engine"]').click()
    await page.locator(`${engineCard}[data-engine-state="connected"]`).waitFor()
  })

  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const rpc = <T>(method: string, request: unknown, namespace = 'exodus-memory') => ctx.typertGateway.invoke({
    peer: owner, namespace, method, args: { request },
  }) as Promise<T>
  const botScope = { kind: 'bot', botId: bot.botId }
  const roomScope = { kind: 'room_shared', roomId: room.roomId }
  const search = (scope: object, query: string) => rpc<SurfaceResult<MemoryPage>>('search', { scope, query, continuation: null })
  const graph = (scope: object, focus: string) => rpc<SurfaceResult<GraphSlice>>('getGraph', { scope, focus })
  const recallTool = ctx.tools.get(EXODUS_MEMORY_RECALL_TOOL_NAME)!
  const toolOptions = (nativeAgent: typeof agent) => ({ agent: nativeAgent, callId: 'alaya-live', signal: new AbortController().signal }) as never
  const captured = (workspace: string, author: string) => host.store.db.prepare(`SELECT source_ref, alaya_root_id FROM alaya_sources
    WHERE workspace_id = ? AND json_extract(author_json, '$.kind') = ? ORDER BY source_version`).all(workspace, author) as
    { source_ref: string, alaya_root_id: string }[]

  try {
    const privateText = 'My private studio color code is nephridiumsage for the hand-painted compass.'
    await host.send({ requestId: 'alaya-live-main', botId: bot.botId, bindingId: binding.bindingId, text: privateText })
    await agent.whenIdle()
    await expect.poll(() => captured(privateWorkspace, 'user').length, { timeout: 12_000 }).toBe(1)
    await expect.poll(() => captured(privateWorkspace, 'bot').length, { timeout: 12_000 }).toBe(1)
    const privateSource = captured(privateWorkspace, 'user')[0]!
    const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
    const work = host.createWorkItem({
      requestId: 'alaya-fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
      title: 'Fork memory fixture', goal: 'Capture a settled Fork Turn', acceptanceCriteria: 'A separate reply',
    })
    const fork = await host.forkSession({
      requestId: 'alaya-fork-send', workItemId: work.workItemId, sourceBindingId: binding.bindingId,
      cutSeq: Number(cut.seq), taskBrief: 'Record a separate Fork observation.',
    })
    await ctx.agents.get(fork.binding.dshSessionId as never)!.whenIdle()
    await expect.poll(() => host.store.db.prepare(`SELECT COUNT(*) AS n FROM alaya_sources
      WHERE channel = 'fork' AND container_id = ?`).get(fork.binding.dshSessionId), { timeout: 12_000 }).toEqual({ n: 2 })
    const dataDir = host.memory.engine.getDataDir()
    // Formation can require a model. Seed two formed objects with real Host
    // capture lineage to exercise Alaya's reads and governance without a provider.
    seedAlayaMemoryAndEdge(join(dataDir, 'workspaces', privateWorkspace), firstMemory, secondMemory, privateSource.alaya_root_id)
    const privateRecall = await recallTool.execute({ query: 'sage green' }, toolOptions(agent))
    expect(privateRecall).toMatchObject({ status: 'ok', items: expect.arrayContaining([
      expect.objectContaining({ memoryRef: firstMemory, sourceRefs: [privateSource.source_ref] }),
    ]) })

    const roomSend = await host.sendRoomMessage({ requestId: 'alaya-room-capture', roomId: room.roomId,
      text: 'Shared planting calendar for the community garden.', mentions: [{ kind: 'bot', botId: botId(bot.botId) }] })
    if (roomSend.kind !== 'accepted') throw new Error('Room send was not accepted')
    const roomAgent = ctx.agents.get(roomSend.deliveries[0]!.dshSessionId as never)!
    await roomAgent.whenIdle()
    await expect.poll(() => captured(roomWorkspace, 'user').length, { timeout: 12_000 }).toBe(1)
    await expect.poll(() => captured(roomWorkspace, 'bot').length, { timeout: 12_000 }).toBe(1)
    const otherBinding = mainBindingForBot(host.store, other.botId)!
    const otherAgent = ctx.agents.get(otherBinding.dshSessionId as never)!
    for (const forbidden of [roomAgent, otherAgent]) {
      const open = ctx.tools.get(EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME)!
      await expect(open.execute({ sourceRef: privateSource.source_ref }, toolOptions(forbidden))).rejects.toThrow(/not authorized/)
      const forbiddenRecall = JSON.stringify(await recallTool.execute({ query: 'sage green', maxResults: 20 }, toolOptions(forbidden)))
      expect(forbiddenRecall).not.toContain(privateSource.source_ref)
      expect(forbiddenRecall).not.toContain(firstMemory)
    }

    const result = await search(botScope, 'sage green')
    expect(result).toMatchObject({ status: 'ok', value: { items: expect.arrayContaining([expect.objectContaining({ memoryRef: firstMemory })]) } })
    expect(await graph(botScope, firstMemory)).toMatchObject({ status: 'ok', value: { edges: [
      expect.objectContaining({ from: firstMemory, to: secondMemory, kind: 'supports' }),
    ] } })
    expect(await graph(roomScope, firstMemory)).toMatchObject({ status: 'denied' })
    expect(await graph({ kind: 'bot', botId: other.botId }, firstMemory)).toMatchObject({ status: 'denied' })
    expect(await rpc<SurfaceResult<MemoryDetailView>>('getDetail', { memoryRef: firstMemory })).toMatchObject({
      status: 'ok', value: { sources: [expect.objectContaining({ sourceRef: privateSource.source_ref })] },
    })

    const correctedText = 'User prefers muted mineral sage green in Exodus workspace.'
    expect(await rpc<SurfaceReceipt<string>>('submitGovernance', {
      requestId: 'alaya-live-correct', memoryRef: firstMemory, action: 'correct', correction: { correctedText },
    })).toMatchObject({ status: 'accepted', ref: firstMemory })
    expect(await rpc('getDetail', { memoryRef: firstMemory })).toMatchObject({ status: 'ok', value: { body: correctedText } })
    const retire = { requestId: 'alaya-live-retire', memoryRef: firstMemory, action: 'retire' }
    const receipt = await rpc('submitGovernance', retire)
    expect(receipt).toMatchObject({ status: 'accepted', ref: firstMemory })
    expect(await rpc('submitGovernance', retire)).toEqual(receipt)
    expect(await rpc('getDetail', { memoryRef: firstMemory })).toMatchObject({ status: 'denied' })
    expect(await graph(botScope, firstMemory)).toMatchObject({ status: 'denied' })
    expect(await graph(botScope, secondMemory)).toMatchObject({ status: 'ok', value: { edges: [] } })
    for (const result of [await search(botScope, 'mineral sage green'), await rpc('listRecent', { scope: botScope, limit: 20 }),
      await recallTool.execute({ query: 'mineral sage green' }, toolOptions(agent))]) {
      expect(result).toMatchObject({ status: 'ok' })
      expect(JSON.stringify(result)).not.toContain(firstMemory)
    }
    const importRoot = join(home, 'import-fixture')
    mkdirSync(importRoot)
    const importedFile = join(importRoot, 'rollout-source.jsonl')
    writeFileSync(importedFile, [
      { type: 'session_meta', payload: { id: 'alaya-source-fixture', cwd: '/workspace', timestamp: '2026-11-21T08:00:00Z' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'I keep an imported botanical journal.' }] } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    const importRpc = <T>(method: string, request: unknown) => rpc<T>(method, request, 'exodus-import')
    const scan = await importRpc<SurfaceReceipt<string>>('startScan', { requestId: 'alaya-live-import-scan', tool: 'codex_cli', rootPath: importRoot })
    if (scan.status !== 'accepted') throw new Error('Import scan was not accepted')
    const candidate = await importRpc<SurfaceResult<SurfacePage<ImportSessionCandidate>>>('listCandidates', { scanId: scan.ref, continuation: null })
    if (candidate.status !== 'ok') throw new Error('Import scan candidates unavailable')
    const batch = await importRpc<SurfaceReceipt<string>>('submitBatch', {
      requestId: 'alaya-live-import', scanId: scan.ref, authorizedBotId: bot.botId,
      selection: { selectedSessionKeys: [candidate.value.items[0]!.sessionKey], excludedSessionKeys: [] },
    })
    if (batch.status !== 'accepted') throw new Error('Import batch was not accepted')
    expect(await importRpc<SurfaceResult<ImportBatchView>>('getBatch', { batchId: batch.ref })).toMatchObject({
      status: 'ok', value: { counts: { submittedSources: 1 }, processing: { state: 'submitted' } },
    })
    const importSource = host.store.db.prepare("SELECT source_ref FROM alaya_sources WHERE channel = 'import' AND workspace_id = ?")
      .get(privateWorkspace) as { source_ref: string }
    expect(importSource).toBeDefined()
    const children = alayaChildren(expectedBinary)
    expect(children.length).toBeGreaterThan(0)
    await owner.dispose()
    const reopened = await restart()
    for (const pid of children) expect(existsSync(`/proc/${pid}`)).toBe(false)
    expect(reopened.host.store.db.prepare('SELECT retired_at FROM alaya_memory_retirements WHERE memory_ref = ?').get(firstMemory))
      .toMatchObject({ retired_at: expect.any(Number) })
    expect((await reopened.host.permanentlyDelete(bot.botId, other.botId)).items).toContainEqual(
      expect.objectContaining({ kind: 'alaya_private_memory', state: 'completed' }),
    )
    expect(existsSync(join(dataDir, 'workspaces', privateWorkspace))).toBe(false)
    expect(existsSync(join(dataDir, 'workspaces', roomWorkspace))).toBe(true)
    expect(existsSync(join(dataDir, 'imported-workspaces', privateWorkspace, 'alaya.db'))).toBe(true)
    expect(existsSync(importedFile)).toBe(true)
    expect(reopened.host.memory.acl.readAuthorizedExternalSource({ kind: 'user_admin', lens: { kind: 'all' } }, sourceRef(importSource.source_ref)))
      .toMatchObject({ kind: 'external', available: true })
  } finally { await owner.dispose() }
}, 120_000)
