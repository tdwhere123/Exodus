import { expect, it } from 'vitest'
import {
  SEND_LEDGER_STORAGE_KEY,
  type SendLedgerEntry,
} from '../../native-client/src/client/shell/session-send-controller.ts'
import { deferred, nativeFixture } from './native-fixture.ts'
import { gateFakeReply, withBrowser } from './native-workspace-browser.ts'

const fixture = nativeFixture()
const composer = '[data-composer-floating] textarea'
const send = '[data-action="send-message"]'
const sendRpc = '**/api/exodus/send'
const queueRpc = '**/api/exodus/queue'

it('shows acknowledged Inbox items, rejects a stale edit, and keeps the remaining FIFO on Stop', async () => {
  const { host, chain, bot, binding, agent } = await fixture()
  const activeTurn = gateFakeReply()
  const nextTurn = gateFakeReply()
  const allowReceipt = deferred()
  chain.adapter.responder = async function* (options, index) {
    if (index === 0) await activeTurn.wait(options.signal)
    if (index === 1) await nextTurn.wait(options.signal)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  try {
    await withBrowser(chain, async page => {
      const input = page.locator(composer)
      const button = page.locator(send)
      const strip = page.locator('[data-queue-strip]')
      const firstText = 'First queued follow-up'
      const enqueue = async (text: string) => {
        await input.fill(text)
        await button.click()
      }

      await enqueue('Hold the running Turn')
      await activeTurn.entered
      await page.locator(`${send}[data-stopping="true"]`).waitFor()
      expect(host.queue(binding.bindingId)).toMatchObject({ agentStatus: 'running', activeTurn: 1 })

      // A real queue poll can overtake the browser's send receipt.
      const receiptHeld = deferred()
      await page.route(sendRpc, async route => {
        try {
          const response = await route.fetch()
          receiptHeld.resolve()
          await allowReceipt.promise
          await route.fulfill({ response })
        } catch (error) {
          if (!page.isClosed()) throw error
        }
      }, { times: 1 })
      await enqueue(firstText)
      await receiptHeld.promise
      const first = host.queue(binding.bindingId).remaining[0]!
      expect(first).toMatchObject({ text: firstText, target: 'next-turn' })
      const firstRow = strip.locator(`[data-queue-item="${first.itemId}"][data-queue-target="next-turn"]`)
      await page.locator('[data-send-state="sending"]').waitFor()
      for (let poll = 0; poll < 2; poll++) {
        const response = await page.waitForResponse(res => res.url().endsWith('/api/exodus/queue'))
        expect(await response.text()).toContain(first.itemId)
      }
      expect(await firstRow.count()).toBe(0)
      allowReceipt.resolve()
      await firstRow.waitFor()
      await page.locator('[data-send-state="native_accepted"]', { hasText: '已加入等待队列' }).waitFor()

      const edit = firstRow.locator('[data-action="queue-edit"]')
      const editInput = firstRow.getByRole('textbox', { name: '编辑待处理文本' })
      const saveEdit = firstRow.locator('[data-action="queue-edit-save"]')
      await edit.click()
      await editInput.fill('Revised first follow-up')
      await saveEdit.click()
      await firstRow.getByText('Revised first follow-up').waitFor()
      const revised = host.queue(binding.bindingId).remaining[0]!
      expect(revised.version).toBeGreaterThan(first.version)
      expect(await firstRow.getAttribute('data-queue-version')).toBe(String(revised.version))

      await edit.click()
      await editInput.fill('Stale edit must not win')
      const concurrentVersion = await host.editQueued({
        bindingId: binding.bindingId, itemId: first.itemId,
        expectedVersion: revised.version, text: 'First follow-up from another client',
      })
      await firstRow.and(page.locator(`[data-queue-version="${concurrentVersion}"]`)).waitFor()
      const editResponse = page.waitForResponse('**/api/exodus/editQueued')
      await saveEdit.click()
      expect(await (await editResponse).text()).toContain('queue item version conflict')
      await strip.getByRole('status').getByText('已开始处理').waitFor()
      await firstRow.getByText('First follow-up from another client').waitFor()
      const reread = host.queue(binding.bindingId).remaining[0]!
      expect(reread.version).toBeGreaterThan(revised.version)
      expect(await firstRow.getAttribute('data-queue-version')).toBe(String(reread.version))

      await enqueue('Remove this queued item')
      const removed = strip.locator('[data-queue-item]', { hasText: 'Remove this queued item' })
      await removed.waitFor()
      await enqueue('Last retained follow-up')
      await strip.locator('[data-queue-item]', { hasText: 'Last retained follow-up' }).waitFor()
      await removed.locator('[data-action="queue-remove"]').click()
      await removed.waitFor({ state: 'detached' })
      expect(host.queue(binding.bindingId).remaining.map(item => item.text)).toEqual([
        'First follow-up from another client', 'Last retained follow-up',
      ])

      await page.route('**/api/exodus/stop', async route => {
        const response = await route.fetch()
        await nextTurn.entered
        await route.fulfill({ response })
      }, { times: 1 })
      await page.locator(`${send}[data-stopping="true"]`).click()
      await page.locator('[data-stop-notice]', { hasText: '保留 2 条待处理消息' }).waitFor()
      expect(host.queue(binding.bindingId)).toMatchObject({
        activeTurn: 2, remaining: [{ text: 'Last retained follow-up' }],
      })
      nextTurn.release()
      await agent.whenIdle()
      const messages = agent.session.snapshotEvents()
        .filter(event => event.type === 'user/message')
        .filter(event => 'rpcId' in event.data.source)
      expect(messages.map(event => event.data.content)).toEqual([
        [{ type: 'text', text: 'Hold the running Turn' }],
        [{ type: 'text', text: 'First follow-up from another client' }],
        [{ type: 'text', text: 'Last retained follow-up' }],
      ])
      const events = host.events({ kind: 'seq', seq: 0 })
      expect(events).toMatchObject({ kind: 'seq', events: expect.arrayContaining([
        expect.objectContaining({ type: 'turn/stop', payload: { bindingId: binding.bindingId, turn: 1, remaining: 2, result: 'cancellation_requested' } }),
      ]) })
    })
  } finally {
    allowReceipt.resolve()
    activeTurn.release()
    nextTurn.release()
    await agent.whenIdle()
  }
}, 60_000)

it('reconciles a lost send receipt using the original request without sending again', async () => {
  const { host, chain, bot, binding, agent } = await fixture()
  const draftKey = `bot:${bot.botId}`
  const entry: SendLedgerEntry = {
    draftKey, botId: bot.botId, bindingId: binding.bindingId, rev: 1,
    requestId: 'accepted-with-lost-receipt', text: 'Recover the accepted request',
    cwd: null, fileRefs: [], mode: 'queue', status: 'unknown_pending_reconcile', createdAt: Date.now(),
  }
  const accepted = await host.send({
    requestId: entry.requestId, botId: entry.botId, bindingId: binding.bindingId, text: entry.text,
  })
  expect(accepted.deliveryState).toBe('native_accepted')
  await agent.whenIdle()

  await withBrowser(chain, async page => {
    const commands: string[] = []
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (request.method() === 'POST' && ['/api/exodus/send', '/api/exodus/reconcile'].includes(path)) {
        commands.push(path)
      }
    })
    const unknown = page.locator('[data-send-state="unknown_pending_reconcile"]', { hasText: '待核实' })
    await unknown.waitFor()
    expect(await page.locator('[data-queue-strip]').count()).toBe(0)
    await unknown.locator('[data-action="reconcile-send"]').click()
    await page.locator('[data-send-state="native_accepted"]').waitFor()
    expect(commands).toEqual(['/api/exodus/reconcile'])
    expect(await page.evaluate(key => localStorage.getItem(key), SEND_LEDGER_STORAGE_KEY)).toBeNull()

    const events = host.events({ kind: 'seq', seq: 0 })
    if (events.kind !== 'seq') throw new Error('Expected Host event history')
    const sends = events.events.filter(event => event.type === 'send/accepted')
    expect(sends.map(event => event.payload.requestId)).toEqual([entry.requestId])
    const messages = agent.session.snapshotEvents().filter(event =>
      event.type === 'user/message' && 'rpcId' in event.data.source && event.data.source.rpcId === entry.requestId)
    expect(messages).toHaveLength(1)
    expect(chain.adapter.requests).toHaveLength(1)
  }, async page => {
    await page.addInitScript(({ key, entry }) => {
      localStorage.setItem(key, JSON.stringify({ [entry.draftKey]: entry }))
    }, { key: SEND_LEDGER_STORAGE_KEY, entry })
  })
}, 60_000)

it('keeps Enter during an active Chromium CJK composition inside the Composer', async () => {
  const { host, chain, agent } = await fixture()

  await withBrowser(chain, async page => {
    const sends: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/exodus/send') sends.push(request.url())
    })
    const input = page.locator(composer)
    await input.fill('Draft ')
    expect(await page.locator(send).isEnabled()).toBe(true)
    await input.evaluate(element => {
      element.addEventListener('keydown', (event: { key: string, isComposing: boolean }) => {
        if (event.key === 'Enter') element.dataset.testImeEnter = String(event.isComposing)
      })
    })
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 })
      await expect.poll(() => input.inputValue()).toBe('Draft 中文')
      const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
      await cdp.send('Input.dispatchKeyEvent', { ...enterKey, type: 'rawKeyDown' })
      await cdp.send('Input.dispatchKeyEvent', { ...enterKey, type: 'keyUp' })
      expect(await input.getAttribute('data-test-ime-enter')).toBe('true')
      await cdp.send('Input.insertText', { text: '中文' })
      expect(await input.inputValue()).toBe('Draft 中文')
    } finally {
      await cdp.detach()
    }
    await page.waitForResponse(queueRpc)
    expect(sends).toEqual([])
    expect(await page.evaluate(key => localStorage.getItem(key), SEND_LEDGER_STORAGE_KEY)).toBeNull()
    const events = host.events({ kind: 'seq', seq: 0 })
    if (events.kind !== 'seq') throw new Error('Expected Host event history')
    expect(events.events.filter(event => event.type === 'send/accepted')).toEqual([])
    expect(agent.session.snapshotEvents().filter(event =>
      event.type === 'user/message' && 'rpcId' in event.data.source)).toEqual([])
    expect(chain.adapter.requests).toEqual([])
  })
}, 60_000)
