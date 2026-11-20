import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { botId } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { nativeFixture } from './native-fixture.ts'
import { gateFakeReply, withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()

it('routes two Room mentions, cancels only the pending delivery, and stops only the chosen member', async () => {
  const { host, chain, ctx, bot: a } = await fixture()
  const b = await host.createBot({
    requestId: 'second-member', name: 'Beta', defaultProviderId: FAKE_PROVIDER,
    defaultModelId: FAKE_MODEL, defaultEffort: 'low',
  })
  const { room } = host.createRoom({
    requestId: 'delivery-room', name: 'Room delivery controls', coordinatorBotId: a.botId, initialBotIds: [b.botId],
  })
  const busyB = gateFakeReply()
  const replyA = gateFakeReply()
  const replyAStart = 'First part of the Room reply'
  chain.adapter.responder = async function* (options, index) {
    if (index === 0) {
      await busyB.wait(options.signal)
    } else if (index === 1) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: replyAStart }
      await replyA.wait(options.signal)
      yield { type: 'block-end', index: 0, block: { type: 'text', text: replyAStart } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  const roomView = () => host.roomMessages({ roomId: room.roomId })
  const original = 'Compare the evidence together'
  const correction = 'Correction: use the revised evidence'

  try {
    const seed = await host.sendRoomMessage({
      requestId: 'keep-beta-busy', roomId: room.roomId, text: 'Hold the earlier Beta Turn',
      mentions: [{ kind: 'bot', botId: botId(b.botId) }],
    })
    if (seed.kind !== 'accepted') throw new Error('Beta seed was not accepted')
    const bBinding = seed.deliveries[0]!.bindingId
    const bAgent = ctx.agents.get(seed.deliveries[0]!.dshSessionId as never)!
    await busyB.entered
    const betaActiveTurn = host.queue(bBinding).activeTurn
    expect(betaActiveTurn).toBe(1)

    await withBrowser(chain, async page => {
      await page.locator(`[data-rail-item="room:${room.roomId}"]`).click()
      const input = page.locator('[data-composer-floating] textarea')
      const send = page.locator('[data-action="send-message"]')
      const mention = async (name: string) => {
        await page.locator('[data-action="composer-mention"]').click()
        await page.locator('[data-composer-menu="mention"]').getByRole('menuitem', { name: `@${name}`, exact: true }).click()
      }
      await input.fill(original)
      await mention(a.name)
      await mention(b.name)
      expect(await page.locator('[data-composer-tray] [data-attachment-kind="bot"]').count()).toBe(2)
      await send.click()
      const message = page.locator('[data-turn-id^="room:"]', { has: page.getByText(original, { exact: true }) })
      const deliveryRow = message.locator('[data-room-deliveries]')
      await deliveryRow.waitFor()
      await replyA.entered
      const originalId = await deliveryRow.getAttribute('data-room-deliveries')
      const deliveries = roomView().deliveries.filter(delivery => delivery.roomMessageId === originalId)
      expect(deliveries.map(delivery => delivery.recipientBotId).sort()).toEqual([a.botId, b.botId].sort())
      expect(await deliveryRow.locator('[data-delivery-id]').count()).toBe(2)
      const aDelivery = deliveries.find(delivery => delivery.recipientBotId === a.botId)!
      const bDelivery = deliveries.find(delivery => delivery.recipientBotId === b.botId)!
      const aChip = deliveryRow.locator(`[data-delivery-id="${aDelivery.deliveryId}"][data-recipient-bot-id="${a.botId}"]`)
      const bChip = deliveryRow.locator(`[data-delivery-id="${bDelivery.deliveryId}"][data-recipient-bot-id="${b.botId}"]`)
      const deliveryState = (id: string) => roomView().deliveries.find(delivery => delivery.deliveryId === id)?.deliveryState
      expect(host.queue(bBinding).remaining.map(item => item.text)).toEqual([original])
      await bChip.click()
      await deliveryRow.locator('[data-action="cancel-delivery"]').click()
      await bChip.getByText('已取消', { exact: true }).waitFor()
      expect(await bChip.getAttribute('data-delivery-state')).toBe('cancelled')
      expect(deliveryState(bDelivery.deliveryId)).toBe('cancelled')
      expect(deliveryState(aDelivery.deliveryId)).toBe('native_accepted')
      expect(host.queue(aDelivery.bindingId)).toMatchObject({ agentStatus: 'running', activeTurn: 1 })
      const betaAfterCancel = host.queue(bBinding)
      expect(betaAfterCancel).toMatchObject({ agentStatus: 'running', activeTurn: betaActiveTurn, remaining: [] })

      await aChip.getByText('回复中', { exact: true }).waitFor()
      await page.getByText(replyAStart, { exact: true }).waitFor()
      await aChip.click()
      await deliveryRow.locator('[data-action="stop-room-member"]').click()
      await deliveryRow.getByRole('status').getByText(`已停止 ${a.name} · 保留 0 条待处理消息`).waitFor()
      await expect.poll(() => host.queue(aDelivery.bindingId)).toMatchObject({ agentStatus: 'idle', activeTurn: null })
      await expect.poll(() => roomView().messages.find(item =>
        item.bindingId === aDelivery.bindingId && item.nativeTurn === 1)?.finalityState).toBe('committed_interrupted')
      expect(host.queue(bBinding)).toEqual(betaAfterCancel)
      expect(deliveryState(bDelivery.deliveryId)).toBe('cancelled')
      expect(bAgent.status).toBe('running')
      const events = host.events({ kind: 'seq', seq: 0 })
      if (events.kind !== 'seq') throw new Error('Expected Host event history')
      expect(events.events.filter(event => event.type === 'turn/stop').map(event => event.payload)).toEqual([
        { bindingId: aDelivery.bindingId, turn: 1, remaining: 0, result: 'cancellation_requested' },
      ])

      await page.locator('[data-room-correction-hint]', { hasText: '追加说明' }).waitFor()
      const committed = page.locator('[data-turn-id^="room:"]')
      expect(await committed.getByRole('button', { name: /编辑|edit/i }).count()).toBe(0)
      expect(await committed.locator('[data-action*="edit"]').count()).toBe(0)
      await input.fill(correction)
      await mention(a.name)
      await send.click()
      await committed.getByText(correction, { exact: true }).waitFor()
      const appended = roomView().messages.find(item => item.body === correction)!
      const originalMessage = roomView().messages.find(item => item.roomMessageId === originalId)!
      expect(originalMessage.body).toBe(original)
      expect(appended.seq).toBeGreaterThan(originalMessage.seq)
      expect(roomView().deliveries.filter(item => item.roomMessageId === appended.roomMessageId)
        .map(item => item.recipientBotId)).toEqual([a.botId])
      expect(deliveryState(bDelivery.deliveryId)).toBe('cancelled')
    })
  } finally {
    busyB.release()
    replyA.release()
    const sessions = new Set(roomView().deliveries.map(delivery => delivery.dshSessionId))
    await Promise.all([...sessions].map(id => ctx.agents.get(id as never)?.whenIdle()))
  }
}, 60_000)
