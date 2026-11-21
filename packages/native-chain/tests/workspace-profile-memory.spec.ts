import { expect, it } from 'vitest'
import { installPreviewBundle, openNativeBrowser } from './native-browser-fixture.ts'

const botMemoryTrigger = '[data-action="open-bot-memory"], [data-action="center-bot-memory"]'

it('explores bounded 1-hop memory graph, list fallback, source viewer, correction governance, and jump-back', async () => {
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

    // 1. Jump from MemoryPopover into Personal Center Memory tab preserving scope & focused node
    await page.locator('[data-rail-item="bot:bot-moss"]').click()
    await page.locator(botMemoryTrigger).click()
    const popover = page.locator('[data-memory-popover]')
    await popover.locator('[data-memory-ref="mem-mock-3"]').click()

    await page.locator('[data-profile-memory="true"]').waitFor()
    expect(await page.locator('[data-profile-tab="memory"]').getAttribute('aria-selected')).toBe('true')
    await page.locator('[data-graph-node="mem-mock-3"][data-focused="true"]').waitFor()
    await page.locator('[data-memory-detail-drawer="true"][data-detail-ref="mem-mock-3"]').waitFor()

    // 2. Real Room list in 共享范围 (no hardcoded fixture id)
    const roomSelect = page.getByLabel('切换查看的 Room 共享记忆范围')
    expect(await roomSelect.locator('option').allTextContents()).toEqual(['Garden Study'])
    await page.getByRole('button', { name: '共享范围', exact: true }).click()
    await page.locator('[data-graph-node="mem-room-1"]').waitFor()

    // 3. Switch back to Moss, check 3 edge classes, constant stroke width, pan, zoom, and 1-hop stability
    await page.getByLabel('切换查看的 Bot 记忆范围').selectOption('bot-moss')
    await page.locator('[data-graph-node="mem-mock-1"]').waitFor()

    const edgeAudit = await page.evaluate(() => {
      type El = {
        getAttribute(name: string): string | null
        textContent: string | null
        querySelector(sel: string): El | null
      }
      const g = globalThis as unknown as {
        document: { querySelectorAll(sel: string): Iterable<El> }
        getComputedStyle(el: El): { strokeWidth: string }
      }
      const edges = [...g.document.querySelectorAll('[data-graph-edge="true"]')]
      return edges.map(el => ({
        edgeClass: el.getAttribute('data-edge-class'),
        text: el.textContent ?? '',
        strokeWidth: g.getComputedStyle(el.querySelector('line')!).strokeWidth,
      }))
    })
    expect(edgeAudit.map(e => e.edgeClass).sort()).toEqual(['assertion', 'exploratory', 'path_projection'])
    expect(edgeAudit.find(e => e.edgeClass === 'exploratory')?.text).toContain('探索性')
    expect(new Set(edgeAudit.map(e => e.strokeWidth)).size).toBe(1)

    // Zoom buttons + wheel clamped within 0.5–2.0
    const zoomReadout = page.locator('[data-zoom-level]')
    await page.locator('[data-action="zoom-in"]').click()
    expect(Number(await zoomReadout.getAttribute('data-zoom-level'))).toBeCloseTo(1.2, 2)
    await page.locator('[data-action="zoom-out"]').click()
    await page.locator('[data-action="zoom-out"]').click()
    expect(Number(await zoomReadout.getAttribute('data-zoom-level'))).toBeCloseTo(0.8, 2)

    // Pointer-drag pan on SVG background
    const svg = page.locator('.ex-memory-svg')
    const box = (await svg.boundingBox())!
    await page.mouse.move(box.x + 24, box.y + 24)
    await page.mouse.down()
    await page.mouse.move(box.x + 84, box.y + 64, { steps: 4 })
    await page.mouse.up()
    expect(Number(await svg.getAttribute('data-pan-x'))).not.toBe(0)

    // Toggle neighbors-only & reset view
    await page.locator('[data-action="toggle-neighbors-only"]').click()
    expect(await page.locator('[data-action="toggle-neighbors-only"]').getAttribute('aria-pressed')).toBe('true')
    await page.locator('[data-action="reset-graph-view"]').click()
    expect(Number(await zoomReadout.getAttribute('data-zoom-level'))).toBe(1)
    expect(Number(await svg.getAttribute('data-pan-x'))).toBe(0)

    // 1-hop expand preserves existing node coordinates and adds new neighbor
    const node1Before = {
      x: await page.locator('[data-graph-node="mem-mock-1"]').getAttribute('data-x'),
      y: await page.locator('[data-graph-node="mem-mock-1"]').getAttribute('data-y'),
    }
    const node2Before = {
      x: await page.locator('[data-graph-node="mem-mock-2"]').getAttribute('data-x'),
      y: await page.locator('[data-graph-node="mem-mock-2"]').getAttribute('data-y'),
    }
    await page.locator('[data-graph-node="mem-mock-2"]').click()
    await page.locator('[data-graph-node="mem-mock-5"]').waitFor()
    expect(await page.locator('[data-graph-node="mem-mock-1"]').getAttribute('data-x')).toBe(node1Before.x)
    expect(await page.locator('[data-graph-node="mem-mock-1"]').getAttribute('data-y')).toBe(node1Before.y)
    expect(await page.locator('[data-graph-node="mem-mock-2"]').getAttribute('data-x')).toBe(node2Before.x)
    expect(await page.locator('[data-graph-node="mem-mock-2"]').getAttribute('data-y')).toBe(node2Before.y)

    // Search-to-locate
    await page.getByLabel('搜索并定位记忆节点').fill('薄荷雾')
    await page.locator('[data-locate-ref="mem-mock-1"]').click()
    await page.locator('[data-memory-detail-drawer="true"][data-detail-ref="mem-mock-1"]').waitFor()

    // 4. Detail Drawer 4-stage honesty + External unavailable-file Source Viewer + Escape close
    const drawer = page.locator('[data-memory-detail-drawer="true"]')
    const stagesText = await drawer.locator('[data-memory-stages="true"]').textContent()
    for (const label of ['来源已录入', '可能可召回', '请求实际注入', '模型确实采用']) {
      expect(stagesText).toContain(label)
    }

    await drawer.locator('[data-action="open-external-source"][data-source-ref="src-ext-missing"]').click()
    const viewer = page.locator('[data-memory-source-viewer="true"]')
    await viewer.locator('[data-source-unavailable="true"]').waitFor()
    expect(await viewer.textContent()).toContain('原始文件不可用/路径已改变')
    expect(await viewer.textContent()).toContain('经脱敏确认的获授权摘录')
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })

    // 5. Idempotent Correction governance + always-disabled deferred actions
    for (const deferred of ['remember', 'manage_grants']) {
      const btn = drawer.locator(`[data-deferred-action="${deferred}"]`)
      expect(await btn.isDisabled()).toBe(true)
      expect(await btn.textContent()).toContain('待成本评估')
    }
    expect(await drawer.locator('[data-action="open-retire-form"]').isEnabled()).toBe(true)
    await drawer.locator('[data-action="open-correction-form"]').click()
    const form = drawer.locator('[data-correction-form="true"]')
    const reqId = await form.getAttribute('data-request-id')
    expect(reqId).toBeTruthy()
    await form.getByLabel('更正内容').fill('薄荷雾浅色系确认更正正文：保留矿物质中性底与细描边。')
    await form.locator('[data-action="submit-correction"]').click()
    await form.locator('[data-governance-state="completed"]').waitFor()
    expect(await drawer.locator('[data-memory-detail-body="true"]').textContent()).toContain('薄荷雾浅色系确认更正正文')

    // 6. Auto list fallback with 关系暂不可用 & natural-language groups on Coral (no edges)
    await page.getByLabel('切换查看的 Bot 记忆范围').selectOption('bot-coral')
    const listFallback = page.locator('[data-memory-list-fallback="true"]')
    await listFallback.locator('[data-relations-unavailable="true"]').waitFor()
    const listText = await listFallback.textContent()
    for (const group of ['我明确说过的', 'Bot 长期理解', '共享知识']) {
      expect(listText).toContain(group)
    }

    // 7. Responsive zero-overflow check on Personal Center Memory tab
    await page.getByLabel('切换查看的 Bot 记忆范围').selectOption('bot-moss')
    await page.locator('[data-graph-node="mem-mock-1"]').waitFor()
    for (const [width, height] of [[1440, 900], [860, 700], [390, 844]] as const) {
      await page.setViewportSize({ width, height })
      const overflow = await page.evaluate(() => {
        const g = globalThis as unknown as { innerWidth: number; document: { documentElement: { scrollWidth: number } } }
        return g.document.documentElement.scrollWidth > g.innerWidth
      })
      expect(overflow).toBe(false)
    }
    await page.setViewportSize({ width: 1440, height: 900 })

    // 8. Jump back to Exodus original message from Detail Drawer
    await page.locator('[data-graph-node="mem-mock-1"]').click()
    await page.locator('[data-action="jump-to-source-message"]').first().click()
    await page.locator('[data-rail-item="bot:bot-moss"]').waitFor()
    expect(await page.locator('[data-profile-view]').count()).toBe(0)

    expect(chain.adapter.requests).toEqual([])
    expect(external).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await dispose()
  }
}, 60_000)
