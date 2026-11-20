import { expect, it } from 'vitest'
import type { Page } from 'playwright'
import { installPreviewBundle, openNativeBrowser } from './native-browser-fixture.ts'

const memoryTrigger = '[data-action="open-bot-memory"], [data-action="center-bot-memory"]'
const roomMemoryTrigger = '[data-action="open-room-memory"], [data-action="center-room-memory"]'

async function selectMessages(page: Page, crossingSources: boolean) {
  await page.evaluate(crossing => {
    type MessageElement = { readonly childNodes: { readonly length: number } }
    type MessageRange = {
      selectNodeContents(element: MessageElement): void
      setStart(element: MessageElement, offset: number): void
      setEnd(element: MessageElement, offset: number): void
    }
    const doc = (globalThis as unknown as { document: {
      createRange(): MessageRange
      getSelection(): { removeAllRanges(): void, addRange(range: MessageRange): void }
      querySelector(selector: string): (MessageElement & { querySelector(selector: string): MessageElement | null })
      dispatchEvent(event: Event): void
    } }).document
    const range = doc.createRange()
    const reply = doc.querySelector('[data-quote-source="message"][data-message-id="rm-2"]')
    if (crossing) {
      range.setStart(doc.querySelector('[data-quote-source="message"][data-message-id="rm-1"]'), 0)
      range.setEnd(reply, reply.childNodes.length)
    } else {
      range.selectNodeContents(reply.querySelector('.ex-msg-p') ?? reply)
    }
    const selection = doc.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    doc.dispatchEvent(new Event('selectionchange'))
  }, crossingSources)
}

it('pages scoped memory, renders independent Room context usage, and recovers a denied selection quote', async () => {
  const { chain, page, origin, entryUrl, dispose } = await openNativeBrowser()
  const errors: string[] = []
  const external: string[] = []
  const observeUrl = (url: string) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return
    if (new URL(url).host !== new URL(origin).host) external.push(url)
  }

  try {
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => observeUrl(request.url()))
    page.on('websocket', socket => observeUrl(socket.url()))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1440, height: 900 })
    await installPreviewBundle(page)
    const url = new URL(entryUrl)
    url.hash = 'mode=mock'
    await page.goto(url.toString())
    await page.locator('[data-rail-item="bot:bot-moss"]').click()

    const memory = page.locator('[data-memory-popover]')
    const anchor = page.locator(memoryTrigger)
    const botDraft = page.getByRole('textbox', { name: '消息输入框', exact: true })
    await botDraft.fill('返回后继续编辑')
    await anchor.click()
    await memory.locator('[data-memory-ref="mem-mock-3"]').waitFor()
    expect(await memory.locator('[data-memory-ref]').count()).toBe(3)
    expect(await memory.locator('[data-provenance="mock_unwired"]').count()).toBe(1)
    expect(await memory.locator('[data-memory-ref="mem-mock-3"]').textContent()).not.toContain('时间未标明')
    await page.keyboard.press('Escape')
    await memory.waitFor({ state: 'hidden' })
    expect(await page.locator(`${memoryTrigger.split(', ').map(selector => `${selector}:focus`).join(', ')}`).count()).toBe(1)

    await anchor.click()
    await memory.getByRole('searchbox', { name: '搜索记忆' }).fill('记忆')
    const more = memory.getByRole('button', { name: '加载更多' })
    await more.waitFor()
    expect(await memory.locator('[data-memory-ref]').count()).toBe(2)
    await more.click()
    await memory.locator('[data-memory-ref="mem-mock-3"]').click()
    await page.locator('[data-profile-view]').waitFor()
    expect(await page.locator('[data-profile-tab="memory"]').getAttribute('aria-selected')).toBe('true')
    const route = await page.evaluate(() => {
      const storage = (globalThis as unknown as { sessionStorage: { getItem(key: string): string | null } }).sessionStorage
      return JSON.parse(storage.getItem('exodus.workspace.routeState.v1') ?? '{}')
    })
    expect(route).toMatchObject({
      routeKind: 'profile', memoryFocus: { scope: { kind: 'bot', botId: 'bot-moss' }, memoryRef: 'mem-mock-3' },
      returnContext: { routeKind: 'bot', targetId: 'bot-moss', anchorMessageId: expect.any(String) },
    })

    const returnButton = page.getByRole('button', { name: '返回会话', exact: true })
    await page.reload()
    await returnButton.click()
    expect(await botDraft.inputValue()).toBe('返回后继续编辑')
    await page.locator('[data-action="stage-primary-orb"], [data-action="center-bot-memory"]').click({ button: 'right' })
    await page.locator('[data-menu-action="archive-bot"]').click()
    const archiveRow = page.locator('.ex-editorial-row:focus').filter({ hasText: 'Moss' })
    await archiveRow.getByRole('button', { name: '归档', exact: true }).waitFor()
    await returnButton.click()
    expect(await botDraft.inputValue()).toBe('返回后继续编辑')
    await page.locator('[data-stage-worker="wi-1"]').click()
    await page.locator('[data-action="supplement-worker"]').waitFor()
    expect(await page.locator(memoryTrigger).count()).toBe(0)
    await page.locator('[data-rail-item="room:room-garden"]').click()
    const focusMember = page.locator('button[data-stage-bot="bot-linus"][data-stage-tier="secondary"]')
    await focusMember.click()
    await page.locator(roomMemoryTrigger).click()
    await memory.locator('[data-memory-ref="mem-room-1"]').waitFor()
    expect(await memory.locator('[data-memory-ref="mem-mock-1"]').count()).toBe(0)
    await page.keyboard.press('Escape')

    const composer = page.locator('.ex-composer')
    const ring = composer.locator('[data-action="toggle-context-popover"]')
    await expect.poll(() => ring.getAttribute('aria-label')).toBe('上下文用量 · 22%')
    const mention = composer.locator('[data-action="composer-mention"]')
    for (const name of ['Moss', 'Linus']) {
      await mention.click()
      await composer.getByRole('menuitem', { name: `@${name}`, exact: true }).click()
    }
    expect(await ring.getAttribute('aria-label')).toBe('2 位收件人 · 分别查看')
    expect(await ring.locator('circle[stroke-dasharray="1.5 2"]').count()).toBe(1)
    expect(await ring.locator('.ex-ctx-ring__fill').count()).toBe(0)
    await ring.click()
    const usage = composer.locator('[data-context-popover]')
    const moss = usage.locator('[data-context-recipient="bot-moss"]')
    const linus = usage.locator('[data-context-recipient="bot-linus"]')
    expect(await moss.locator('summary').first().textContent()).toContain('22%')
    expect(await linus.locator('summary').first().textContent()).toContain('43%')
    expect(await usage.locator('[data-context-recipient] > summary svg[width="12"]').count()).toBe(2)
    await moss.locator('summary').first().click()
    await moss.getByText('Alaya 记忆实际注入', { exact: true }).click()
    await moss.getByText('部分片段 1/3', { exact: true }).waitFor()
    for (const ref of ['snapshot-garden-moss', 'native-garden-moss', 'delivery-garden-moss']) {
      expect(await moss.locator('code').getByText(ref, { exact: true }).count()).toBe(1)
    }
    await linus.locator('summary').first().click()
    await linus.getByText('Alaya 记忆实际注入', { exact: true }).click()
    await linus.getByText('证据不可核实', { exact: true }).waitFor()

    for (const [width, height] of [[1440, 900], [860, 700], [390, 844]] as const) {
      await page.setViewportSize({ width, height })
      const box = await usage.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      const overflow = await page.evaluate(() => {
        const g = globalThis as unknown as { innerWidth: number, document: { documentElement: { scrollWidth: number } } }
        return g.document.documentElement.scrollWidth > g.innerWidth
      })
      expect(overflow).toBe(false)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.keyboard.press('Escape')

    const selection = page.locator('[data-selection-quote]')
    const input = composer.getByRole('textbox', { name: 'Room 消息输入框' })
    const reply = page.locator('[data-quote-source="message"][data-message-id="rm-2"]')
    await reply.scrollIntoViewIfNeeded()
    await input.dispatchEvent('compositionstart')
    await selectMessages(page, false)
    expect(await selection.count()).toBe(0)
    await input.dispatchEvent('compositionend')
    await selection.waitFor()
    await selectMessages(page, true)
    await selection.waitFor({ state: 'hidden' })
    await selectMessages(page, false)
    await selection.getByRole('button', { name: '复制', exact: true }).waitFor()
    expect(await selection.evaluate(element => {
      const style = (globalThis as unknown as { getComputedStyle(element: unknown): { animationName: string } }).getComputedStyle(element)
      return style.animationName
    })).toBe('none')
    await selection.getByRole('button', { name: '引用', exact: true }).click()
    const chip = composer.locator('[data-attachment-kind="quote"]')
    expect(await chip.getAttribute('title')).toContain('我已整理出三条主线')
    await input.fill('请继续说明')
    await composer.locator('[data-action="send-message"]').click()
    await composer.getByRole('alert').getByText('收件人无权查看这次引用。').waitFor()
    expect(await input.inputValue()).toBe('请继续说明')
    expect(await chip.count()).toBe(1)
    await composer.getByRole('button', { name: '移除引用并保留纯文本' }).click()
    await chip.waitFor({ state: 'hidden' })
    expect(await input.inputValue()).toContain('\n\n> 我已整理出三条主线')
    await composer.locator('[data-action="send-message"]').click()
    await expect.poll(() => input.inputValue()).toBe('')

    expect(chain.adapter.requests).toEqual([])
    expect(external).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await dispose()
  }
}, 60_000)
