import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, mountNativeBrowser } from '@exodus/native-chain'
import { botId } from '@exodus/protocol'
import type { Page } from 'playwright'
import type { ExodusHostChain } from '../src/boot.ts'
import { upsertActionRequired } from '../src/action-required.ts'
import { deferred, nativeFixture } from './native-fixture.ts'
import { pendingActionPrefix } from '../../native-client/src/client/shell/pending-action-ledger.ts'

const fixture = nativeFixture()

async function withBrowser(chain: ExodusHostChain['chain'], run: (page: Page) => Promise<void>) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
  const { chromium } = await import('playwright')
  const { entryUrl } = await mountNativeBrowser(chain)
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.overrideNetworkState', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
    })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    const url = new URL(entryUrl)
    url.hash = 'mode=live'
    await page.goto(url.toString())
    await page.locator('[data-exodus-shell][data-mode="live"]').waitFor({ timeout: 20_000 })
    await run(page)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
  }
}

it('persists a submitted action across close and reload, surfaces interrupted denial, and renders and cancels live work', async () => {
  const { host, chain, bot, binding, ctx, agent } = await fixture()
  await host.send({ requestId: 'origin-turn', botId: bot.botId, text: 'Complete a real origin turn' })
  await agent.whenIdle()
  const closed = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const action = upsertActionRequired(host.store, {
    bindingId: binding.bindingId, kind: 'native_approval', nativeRef: 'expired-waiter',
    summary: 'Review the workspace write',
  })

  const conflictInput = {
    bindingId: binding.bindingId, kind: 'native_approval' as const, nativeRef: 'revised-waiter',
    summary: 'Review a new workspace write',
  }
  let reviseActionId: string | null = null
  const responseEntered = deferred()
  const finishResponse = deferred()
  const realResponse = host.respondActionRequired.bind(host)
  const respond = vi.spyOn(host, 'respondActionRequired').mockImplementation(async input => {
    responseEntered.resolve()
    await finishResponse.promise
    if (input.actionId === reviseActionId) {
      reviseActionId = null
      upsertActionRequired(host.store, { ...conflictInput, summary: 'Review the revised workspace write' })
    }
    return realResponse(input)
  })
  const workerEntered = deferred()
  const releaseWorker = deferred()
  const sessions: string[] = []
  let holdNextTurn = false
  const defaultResponder = chain.adapter.responder
  chain.adapter.responder = async function* (options, index) {
    if (holdNextTurn) {
      holdNextTurn = false
      workerEntered.resolve()
      await Promise.race([releaseWorker.promise, new Promise<void>(done =>
        options.signal!.addEventListener('abort', () => done(), { once: true }))])
      options.signal!.throwIfAborted()
    }
    if (defaultResponder) yield* defaultResponder(options, index)
    else {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Finished inspection' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const work = (requestId: string, title: string) => host.createWorkItem({
    requestId, title, ownerBotId: bot.botId, originBindingId: binding.bindingId,
    goal: 'Inspect the local fixture', acceptanceCriteria: 'Report an observation',
  })
  try {
    await withBrowser(chain, async page => {
      const card = page.locator('[data-session-card]')
      const row = card.locator(`[data-action-required="${action.actionId}"]`)
      const ledgerKey = pendingActionPrefix('live') + action.actionId
      const recorded = () => page.evaluate(key => globalThis.localStorage.getItem(key), ledgerKey)
      await row.locator('[data-action="respond-action"][data-decision="allow"]').click({ timeout: 15_000 })
      await responseEntered.promise
      expect(JSON.parse((await recorded())!)).toEqual({
        actionId: action.actionId, expectedVersion: action.version, expectedAttemptEpoch: action.attemptEpoch, decision: 'allow',
      })
      expect(await row.getAttribute('data-action-processing')).toBe('true')

      const toggle = page.locator('[data-action="toggle-session-card"]')
      await toggle.click()
      await card.waitFor({ state: 'hidden' })
      await toggle.click()
      await row.locator('[role="status"]', { hasText: '处理中' }).waitFor()
      await page.reload()
      await row.locator('[role="status"]', { hasText: '处理中' }).waitFor()
      expect(respond).toHaveBeenCalledTimes(1)
      expect(host.listActionRequired({ bindingId: binding.bindingId })[0]?.status).toBe('pending')

      holdNextTurn = true
      const workerWork = work('create-worker', 'Local evidence Worker')
      const worker = await host.dispatchWorker({
        requestId: 'run-worker', workItemId: workerWork.workItemId, callerBotId: bot.botId, taskBrief: 'Hold the worker',
      })
      sessions.push(worker.binding.dshSessionId)
      await workerEntered.promise
      const forkWork = work('create-fork', 'Closed origin Fork')
      const fork = await host.forkSession({
        requestId: 'run-fork', workItemId: forkWork.workItemId, sourceBindingId: binding.bindingId,
        cutSeq: Number(closed.seq), taskBrief: 'Continue from a closed turn',
      })
      sessions.push(fork.binding.dshSessionId)
      await card.locator(`[data-work-attempt="${worker.attempt.attemptId}"]`, { hasText: '执行中' }).waitFor({ timeout: 15_000 })
      await card.locator(`[data-work-attempt="${fork.attempt.attemptId}"]`, { hasText: 'Fork · 第 1 轮' }).waitFor({ timeout: 15_000 })
      expect(await card.locator(`[data-delegation-kind="worker"][data-work-item-id="${forkWork.workItemId}"]`).count()).toBe(0)

      finishResponse.resolve()
      await card.locator(`[data-action-required="${action.actionId}"][data-action-status="interrupted"]`).waitFor({ timeout: 15_000 })
      expect(await row.textContent()).toContain('interrupted')
      await expect.poll(recorded).toBeNull()
      expect(host.listActionRequired({ bindingId: binding.bindingId, includeResolved: true })[0]?.status).toBe('interrupted')

      const revised = upsertActionRequired(host.store, conflictInput)
      reviseActionId = revised.actionId
      const revisedRow = card.locator(`[data-action-required="${revised.actionId}"]`)
      await revisedRow.locator('[data-action="respond-action"][data-decision="allow"]').click({ timeout: 15_000 })
      const versionMessage = `action_required version ${revised.version} does not match ${revised.version + 1}`
      await revisedRow.locator('[role="status"]', { hasText: versionMessage }).waitFor()
      expect(await revisedRow.getAttribute('data-action-status')).toBe('pending')
      await revisedRow.locator('[data-action="respond-action"][data-decision="deny"]').click()
      await revisedRow.locator('[role="status"]', { hasText: 'approval waiter is no longer live; action marked interrupted' }).waitFor()
      expect(await revisedRow.getAttribute('data-action-status')).toBe('interrupted')

      await card.locator(`[data-delegation-kind="worker"][data-work-item-id="${worker.workItem.workItemId}"]`).click()
      const workerView = page.locator(`[data-worker-readonly-view="${worker.workItem.workItemId}"]`)
      await workerView.locator('.ex-worker-step', { hasText: '尝试 1 · 执行中' }).waitFor()
      await card.locator(`[data-action="cancel-work-item"][data-work-item-id="${worker.workItem.workItemId}"]`).click()
      await card.locator(`[data-work-item-id="${worker.workItem.workItemId}"][data-work-status="cancelled"]`).waitFor()
      await workerView.locator('.ex-worker-step', { hasText: '尝试 1 · 已取消' }).waitFor()
      expect(host.getWorkItem(workerWork.workItemId).status).toBe('cancelled')
      expect(host.getWorkItem(forkWork.workItemId).status).not.toBe('cancelled')
      expect(host.settings().globalEmergencyStop).toBe(false)
    })
  } finally {
    finishResponse.resolve()
    releaseWorker.resolve()
    respond.mockRestore()
    if (defaultResponder) chain.adapter.responder = defaultResponder
    else delete chain.adapter.responder
    await Promise.all(sessions.map(id => ctx.agents.get(id as never)?.whenIdle()))
  }
}, 60_000)

it('filters Room companion tracks without changing the center, sending Host commands, or waking a model', async () => {
  const { host, chain, ctx, bot } = await fixture()
  const member = await host.createBot({
    requestId: 'room-member', name: 'Second member', defaultProviderId: FAKE_PROVIDER,
    defaultModelId: FAKE_MODEL, defaultEffort: 'low',
  })
  const { room } = host.createRoom({ requestId: 'create-room', name: 'Live collaboration', coordinatorBotId: bot.botId, initialBotIds: [member.botId] })
  const sent = await host.sendRoomMessage({ requestId: 'initialize-room', roomId: room.roomId, text: 'Review the Room fixture', mentions: [{ kind: 'bot', botId: botId(member.botId), label: member.name }] })
  if (sent.kind !== 'accepted') throw new Error('Room seed was not accepted')
  const coordinator = await host.sendRoomMessage({ requestId: 'room-coordinator-turn', roomId: room.roomId, text: 'Coordinator, add another observation' })
  if (coordinator.kind !== 'accepted') throw new Error('Room coordinator seed was not accepted')
  for (const delivery of [...sent.deliveries, ...coordinator.deliveries]) {
    await ctx.agents.get(delivery.dshSessionId as never)?.whenIdle()
  }
  const snapshot = host.events({ kind: 'resync' })
  if (snapshot.kind !== 'resync') throw new Error('Expected Host snapshot')
  const workItems = [bot, member].map(owner => {
    const binding = snapshot.snapshot.bindings.find(entry => entry.kind === 'room_member'
      && entry.roomId === room.roomId && entry.botId === owner.botId)
    if (!binding) throw new Error(`Missing Room binding for ${owner.name}`)
    return host.createWorkItem({
      requestId: `room-work:${owner.botId}`, title: `Work for ${owner.name}`, goal: 'Inspect Room fixture',
      acceptanceCriteria: 'Record an observation', ownerBotId: owner.botId, originBindingId: binding.bindingId,
      audienceScope: { kind: 'room_shared', roomId: room.roomId, allowedBotIds: [bot.botId, member.botId] },
    })
  })
  await withBrowser(chain, async page => {
    const commands: string[] = []
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (request.method() === 'POST' && path.startsWith('/api/exodus/')) commands.push(path.slice('/api/exodus/'.length))
    })
    await page.locator(`[data-rail-item="room:${room.roomId}"]`).click()
    const card = page.locator('[data-session-card]')
    const row = (id: string) => card.locator(`[data-delegation-kind="worker"][data-work-item-id="${id}"]`)
    await row(workItems[0]!.workItemId).waitFor()
    await row(workItems[1]!.workItemId).waitFor()
    const timeline = page.locator('.ex-reading-lane')
    const composer = page.locator('[data-composer-floating] textarea')
    await composer.fill('Unsubmitted Room draft')
    const before = await timeline.innerHTML()
    expect(before).toContain('Coordinator, add another observation')
    await expect.poll(() => commands.includes('roomMessages')).toBe(true)
    commands.length = 0
    const modelCalls = chain.adapter.requests.length
    await card.locator(`[data-stage-bot="${member.botId}"][data-stage-tier="secondary"]`).click()
    await row(workItems[0]!.workItemId).waitFor({ state: 'detached' })
    expect(await row(workItems[1]!.workItemId).count()).toBe(1)
    expect(await timeline.innerHTML()).toBe(before)
    expect(await composer.inputValue()).toBe('Unsubmitted Room draft')
    await card.locator('[data-action="reset-room-focus"]').click()
    await row(workItems[0]!.workItemId).waitFor()
    expect(await timeline.innerHTML()).toBe(before)
    const reads = new Set([
      'events', 'catalog', 'roomMessages', 'listWorkItems', 'listAttempts', 'listActionRequired',
      'alerts', 'getRoom', 'roomContextUsage', 'queue',
    ])
    expect(commands.filter(command => !reads.has(command))).toEqual([])
    expect(chain.adapter.requests).toHaveLength(modelCalls)
  })
}, 60_000)
