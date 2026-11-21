import { FAKE_MODEL, FAKE_MODEL_ALT, FAKE_PROVIDER } from '@exodus/native-chain'
import { expect, it } from 'vitest'
import { nativeFixture } from './native-fixture.ts'
import { gateFakeReply, withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()
const composer = '[data-composer-floating] textarea'

it('keeps a Room-origin Worker read-only and puts the supplement into the Room draft', async () => {
  const { host, chain, ctx, bot } = await fixture()
  const { room } = host.createRoom({
    requestId: 'worker-room', name: 'Room with delegated work', coordinatorBotId: bot.botId,
  })
  const seed = await host.sendRoomMessage({
    requestId: 'worker-room-origin', roomId: room.roomId, text: 'Set up the Room origin',
  })
  if (seed.kind !== 'accepted') throw new Error('Room origin was not accepted')
  const origin = seed.deliveries[0]!
  await ctx.agents.get(origin.dshSessionId as never)!.whenIdle()
  const work = host.createWorkItem({
    requestId: 'room-worker-task', title: 'Review Room evidence', goal: 'Check an observation',
    acceptanceCriteria: 'Report the observation', ownerBotId: bot.botId, originBindingId: origin.bindingId,
    audienceScope: { kind: 'room_shared', roomId: room.roomId, allowedBotIds: [bot.botId] },
  })
  const gate = gateFakeReply()
  chain.adapter.responder = async function* (options) {
    await gate.wait(options.signal)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  try {
    const worker = await host.dispatchWorker({
      requestId: 'run-room-worker', workItemId: work.workItemId, callerBotId: bot.botId,
      taskBrief: 'Review the evidence for this Room',
    })
    expect(worker.workItem.originBindingId).toBe(origin.bindingId)
    await gate.entered

    await withBrowser(chain, async page => {
      const roomRail = `[data-rail-item="room:${room.roomId}"]`
      const botRail = `[data-rail-item="bot:${bot.botId}"]`
      await page.locator(roomRail).click()
      await page.locator(composer).fill('Existing Room draft')
      const workerRow = `[data-delegation-kind="worker"][data-work-item-id="${work.workItemId}"]`
      await page.locator('[data-session-card]').locator(workerRow).click()
      const workerView = page.getByRole('main').filter({ has: page.locator('[data-center-view="worker"]') })
      await workerView.waitFor()
      await workerView.locator(`[data-worker-readonly-view="${work.workItemId}"]`).waitFor()
      expect(await workerView.locator('textarea').count()).toBe(0)
      const before = chain.adapter.requests.length
      await workerView.getByRole('button', { name: '回原对话补充要求' }).click()
      await page.locator(`${roomRail}[aria-current="page"]`).waitFor()
      expect(await page.locator(`${botRail}[aria-current="page"]`).count()).toBe(0)
      expect(await workerView.count()).toBe(0)
      const draft = await page.locator(composer).inputValue()
      expect(draft).toContain(work.workItemId)
      expect(draft).toContain('Existing Room draft')
      expect(chain.adapter.requests).toHaveLength(before)
    })
  } finally {
    gate.release()
    await Promise.all(ctx.agents.list().map(agent => agent.whenIdle()))
  }
}, 60_000)

it('applies a Fork model and effort to its next request and restores the Main scroll and draft', async () => {
  const { host, chain, ctx, bot, binding, agent } = await fixture()
  const defaults = host.listBots()
  for (let turn = 1; turn <= 9; turn++) {
    await host.send({
      requestId: `history-${turn}`, botId: bot.botId,
      text: `Origin message ${turn}\n\nA separate paragraph for this scrollable conversation.`,
    })
    await agent.whenIdle()
  }
  const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const work = host.createWorkItem({
    requestId: 'fork-task', title: 'Try a separate approach', ownerBotId: bot.botId,
    originBindingId: binding.bindingId, goal: 'Continue separately', acceptanceCriteria: 'Reply on the branch',
  })
  const fork = await host.forkSession({
    requestId: 'start-fork', workItemId: work.workItemId, sourceBindingId: binding.bindingId,
    cutSeq: Number(cut.seq), taskBrief: 'Start from a closed Main Turn',
  })
  const forkAgent = ctx.agents.get(fork.binding.dshSessionId as never)!
  await forkAgent.whenIdle()
  const gate = gateFakeReply()
  chain.adapter.responder = async function* (options) {
    await gate.wait(options.signal)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  try {
    await withBrowser(chain, async page => {
      const input = page.locator(composer)
      const scroller = page.locator('.ex-center__scroll[data-follow-state]')
      await scroller.getByText('Origin message 9', { exact: true }).waitFor()
      await scroller.evaluate(element => element.ownerDocument.fonts.ready.then(() => undefined))
      await input.fill('Main draft to restore')
      const savedTop = await scroller.evaluate(element => {
        element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2)
        return element.scrollTop
      })
      expect(savedTop).toBeGreaterThan(100)
      await page.locator('.ex-center__scroll[data-follow-state="detached"]').waitFor()
      await page.locator('[data-session-card]').locator(`[data-fork-branch-id="${fork.binding.bindingId}"]`).click()
      const forkView = page.getByRole('main').filter({ has: page.locator('[data-center-view="fork"]') })
      const execution = forkView.locator('[data-fork-execution="override"]')
      await execution.waitFor()
      await forkView.getByText('Start from a closed Main Turn', { exact: true }).waitFor()
      expect(await input.inputValue()).toBe('')

      await execution.getByRole('button', { name: '模型' }).click()
      await execution.getByRole('menuitemradio', { name: /fake model alt|fake-model-alt/i }).click()
      await execution.getByRole('button', { name: '思考强度' }).click()
      await execution.getByRole('menuitemradio', { name: '高', exact: true }).click()
      await input.fill('Follow up using the Fork override')
      await forkView.locator('[data-action="send-message"]').click()
      await gate.entered
      await forkView.locator('[data-action="send-message"][data-stopping="true"]').waitFor()
      expect(chain.adapter.requests.at(-1)).toMatchObject({
        sessionId: fork.binding.dshSessionId, provider: FAKE_PROVIDER,
        model: FAKE_MODEL_ALT, reasoningEffort: 'high',
      })
      expect(defaults[0]).toMatchObject({ defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
      expect(host.listBots()).toEqual(defaults)

      await forkView.getByRole('button', { name: '返回原对话' }).click()
      await page.locator(`[data-rail-item="bot:${bot.botId}"][aria-current="page"]`).waitFor()
      await scroller.getByText('Origin message 9', { exact: true }).waitFor()
      expect(await forkView.count()).toBe(0)
      expect(await input.inputValue()).toBe('Main draft to restore')
      await expect.poll(async () => Math.abs(await scroller.evaluate(element => element.scrollTop) - savedTop))
        .toBeLessThanOrEqual(4)
      expect(host.listBots()).toEqual(defaults)
    })
  } finally {
    gate.release()
    await forkAgent.whenIdle()
  }
}, 60_000)
