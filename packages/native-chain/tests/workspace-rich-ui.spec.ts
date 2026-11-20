import type { HostCommandRequests } from '@exodus/protocol'
import type { Locator, Page } from 'playwright'
import { expect, it } from 'vitest'
import { installPreviewBundle, openNativeBrowser } from './native-browser-fixture.ts'

function observeSubmissions(source: string): string {
  // The preview has an in-process Host port. Observe its submit dispatch before the mock receipt.
  const dispatch = 'case "richUiSubmit":'
  if (source.split(dispatch).length !== 2) throw new Error('expected one preview richUiSubmit dispatch')
  return source.replace(dispatch, `${dispatch}\n(globalThis.__richUiSubmissions ??= []).push(req);`)
}

function submissions(page: Page) {
  return page.evaluate(() => (globalThis as typeof globalThis & {
    __richUiSubmissions?: HostCommandRequests['richUiSubmit'][]
  }).__richUiSubmissions ?? [])
}

async function checkResponsiveCards(page: Page, cards: readonly Locator[]) {
  for (const [width, height] of [[1440, 900], [860, 700], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    for (const card of cards) {
      await expect.poll(() => card.evaluate(element => {
        const root = element.ownerDocument.documentElement
        const center = element.closest('.ex-center__scroll')!
        const box = element.getBoundingClientRect()
        return {
          document: root.scrollWidth > root.clientWidth,
          stream: center.scrollWidth > center.clientWidth,
          card: box.left < 0 || box.right > root.clientWidth,
        }
      })).toEqual({ document: false, stream: false, card: false })
    }
  }
}

it('renders controlled cards in the Center stream and dispatches only explicit submissions', async () => {
  const { chain, page, origin, entryUrl, dispose } = await openNativeBrowser()
  const errors: string[] = []
  const external: string[] = []
  const observeUrl = (url: string) => {
    const parsed = new URL(url)
    if (parsed.protocol !== 'data:' && parsed.protocol !== 'blob:' && parsed.host !== new URL(origin).host) external.push(url)
  }
  try {
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => observeUrl(request.url()))
    page.on('websocket', socket => observeUrl(socket.url()))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1440, height: 900 })
    await installPreviewBundle(page, observeSubmissions)
    const url = new URL(entryUrl)
    url.hash = 'mode=mock'
    await page.goto(url.toString())
    await page.locator('[data-rail-item="bot:bot-moss"]').click()

    const stream = page.locator('.ex-center__scroll')
    const table = stream.locator('[data-rich-ui-card="table"]')
    const chart = stream.locator('[data-rich-ui-card="chart"]')
    const tabs = stream.locator('[data-rich-ui-card="tabs"]')
    await table.getByRole('table').waitFor()
    await chart.locator('svg[role="img"]').waitFor()
    expect(await table.locator('tbody tr').count()).toBe(4)
    expect(await chart.getAttribute('data-rich-ui-status')).toBe('ready')

    const toolbar = table.getByRole('toolbar', { name: '组件操作' })
    const expand = toolbar.getByRole('button', { name: '放大视图' })
    const quote = toolbar.getByRole('button', { name: '引用继续提问' })
    const more = toolbar.getByRole('button', { name: '更多操作' })
    expect(await expand.getAttribute('title')).toBe('放大')
    expect(await quote.getAttribute('title')).toBe('引用')
    expect(await more.getAttribute('title')).toBe('更多')
    await more.click()
    await toolbar.getByRole('menuitem', { name: '复制数据引用' }).waitFor()
    await more.click()

    const sort = table.getByRole('button', { name: '当前比值' })
    await sort.click()
    expect(await table.locator('tbody tr').first().textContent()).toContain('强调绿')
    const filter = table.getByRole('searchbox', { name: '筛选表格' })
    await filter.fill('绿')
    expect(await table.locator('tbody tr').count()).toBe(1)
    expect(await table.locator('tbody tr').textContent()).toContain('强调绿')
    await expand.click()
    const expanded = page.getByRole('dialog', { name: '薄荷雾对比度校对表' })
    await expanded.waitFor()
    expect(await expanded.getByRole('searchbox', { name: '筛选表格' }).inputValue()).toBe('绿')
    expect(await expanded.locator('tbody tr').count()).toBe(1)
    await expanded.getByRole('searchbox', { name: '筛选表格' }).clear()
    expect(await expanded.locator('tbody tr').first().textContent()).toContain('强调绿')
    await page.keyboard.press('Escape')
    await expanded.waitFor({ state: 'hidden' })
    await quote.click()
    const chip = page.locator('.ex-composer [data-attachment-kind="quote"]')
    expect(await chip.getAttribute('title')).toContain('薄荷雾对比度校对表')
    expect(await chip.getAttribute('title')).toContain('按 当前比值 升序')

    const choice = tabs.getByRole('radio', { name: '保持柔和纸面层次' })
    await choice.click()
    expect(await choice.getAttribute('aria-checked')).toBe('true')
    const notesTab = tabs.getByRole('tab', { name: '备注' })
    await notesTab.click()
    expect(await notesTab.getAttribute('aria-selected')).toBe('true')
    const form = tabs.getByRole('tabpanel').locator('[data-rich-ui-card="form"]')
    const note = form.getByRole('textbox', { name: '备注' })
    await note.fill('保留现有对比度')
    expect(await note.inputValue()).toBe('保留现有对比度')
    expect(await submissions(page)).toEqual([])
    await form.getByRole('button', { name: '提交', exact: true }).click()
    const accepted = form.getByRole('status')
    await accepted.getByText('已接收（交回原作者处理）').waitFor()
    expect(await form.textContent()).not.toContain('已保存')
    expect(await submissions(page)).toEqual([expect.objectContaining({
      kind: 'submit', stateDelta: { note: '保留现有对比度' }, actionId: expect.any(String),
    })])
    await checkResponsiveCards(page, [table, chart, tabs])
    await page.setViewportSize({ width: 1440, height: 900 })

    await page.locator('[data-rail-item="room:room-garden"]').click()
    const metrics = stream.locator('[data-rich-ui-card="metric"]')
    await metrics.getByText('已完成交叉核对', { exact: true }).waitFor()
    expect(await metrics.locator('.ex-rui-metric__value').allTextContents()).toEqual(['3', '2', '4'])
    await checkResponsiveCards(page, [metrics])
    expect(await submissions(page)).toHaveLength(1)
    expect(chain.adapter.requests).toEqual([])
    expect(external).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await dispose()
  }
}, 60_000)
