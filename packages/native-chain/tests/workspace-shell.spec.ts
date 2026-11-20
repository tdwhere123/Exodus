import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openNativeBrowser } from './native-browser-fixture.ts'

const rootDir = resolve(import.meta.dirname, '..', '..', '..')
const previewBundlePath = join(rootDir, 'packages/native-client/lib/client-preview.js')
const SOURCE_MAP_TRAILER = /(?:\r?\n)?\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/
const NATIVE_CLIENT_FACTORY = "window.__ModuleLoader__.load({id:'@exodus/native-client'"
const NATIVE_CLIENT_FACTORY_END = 'return module.exports;}});'

function withClientMode(entryUrl: string, mode: 'live' | 'mock'): string {
  const url = new URL(entryUrl)
  url.hash = `mode=${mode}`
  return url.toString()
}

function isNativeClientScript(url: string): boolean {
  return url.includes('/plugins/') && url.includes('@exodus/native-client/client.js') && !url.includes('.map')
}

function splicePreviewFactory(comboSource: string, previewBundle: string): string {
  const start = comboSource.indexOf(NATIVE_CLIENT_FACTORY)
  if (start < 0) throw new Error('native-client factory missing from DSH combo script')
  const end = comboSource.indexOf(NATIVE_CLIENT_FACTORY_END, start)
  if (end < 0) throw new Error('native-client factory terminator missing from DSH combo script')
  const preview = previewBundle.replace(SOURCE_MAP_TRAILER, '').trimEnd()
  return `${comboSource.slice(0, start)}${preview}${comboSource.slice(end + NATIVE_CLIENT_FACTORY_END.length)}`
}

describe('workspace shell and Mint Mist visual invariants', () => {
  it('verifies Mint Mist tokens, offline fonts, zero external requests, all orb states, responsive 3-column shell, rail FLIP freeze, AvatarPicker, and Import Wizard in mock mode', async () => {
    const fixture = await openNativeBrowser()
    const { origin, entryUrl, page } = fixture
    const errors: string[] = []
    const externalRequests: string[] = []
    const previewBundle = readFileSync(previewBundlePath, 'utf8')

    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    page.on('response', response => {
      if (response.status() === 404) errors.push(`404 ${response.url()}`)
    })
    page.on('request', req => {
      const url = req.url()
      if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:') && !url.startsWith('ws://')) {
        externalRequests.push(url)
      }
    })
    await page.route('**/*', async route => {
      const url = route.request().url()
      if (!isNativeClientScript(url)) {
        await route.continue()
        return
      }
      const response = await route.fetch()
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: splicePreviewFactory(await response.text(), previewBundle),
      })
    })

    try {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(withClientMode(entryUrl, 'mock'))

      await page.locator('[data-exodus-shell="true"]').waitFor({ timeout: 20_000 })

      // 1. Offline fonts & Mint Mist tokens + Giverny glaze tokens
      const themeFacts = await page.evaluate(async () => {
        const g = globalThis as unknown as {
          document: {
            fonts: { ready: Promise<unknown> }
            documentElement: { dataset: Record<string, string | undefined> }
            getElementById(id: string): { getAttribute(name: string): string | null } | null
          }
          getComputedStyle(el: unknown): { getPropertyValue(prop: string): string }
        }
        await g.document.fonts.ready
        const style = g.getComputedStyle(g.document.documentElement)
        const fontLink = g.document.getElementById('exodus-offline-fonts-link')
        return {
          theme: g.document.documentElement.dataset.exodusTheme,
          canvas: style.getPropertyValue('--ex-canvas').trim().toUpperCase(),
          sidebar: style.getPropertyValue('--ex-sidebar').trim().toUpperCase(),
          celadon: style.getPropertyValue('--ex-glaze-celadon').trim().toUpperCase(),
          moss: style.getPropertyValue('--ex-glaze-moss').trim().toUpperCase(),
          sun: style.getPropertyValue('--ex-glaze-sun').trim().toUpperCase(),
          fontHref: fontLink?.getAttribute('href') ?? null,
        }
      })
      expect(themeFacts.theme).toBe('mint-mist')
      expect(themeFacts.canvas).toBe('#FAFCFB')
      expect(themeFacts.sidebar).toBe('#F1F6F3')
      expect(themeFacts.celadon).toBe('#CFE3D6')
      expect(themeFacts.moss).toBe('#5E7F62')
      expect(themeFacts.sun).toBe('#FFF8EC')
      expect(themeFacts.fontHref).toBe('./exodus/fonts/fonts.css')
      expect(externalRequests).toEqual([])
      expect(await page.locator('[data-provenance="mock_unwired"]').first().textContent()).toContain('模拟数据 · 未接线')

      // 2. Left rail 3 independent badges & hover-frozen FLIP reorder
      const linusRow = page.locator('[data-rail-item="bot:bot-linus"]')
      expect(await linusRow.locator('[data-badge="unread"]').textContent()).toBe('3')
      expect(await linusRow.locator('[data-badge="action-required"]').count()).toBe(1)
      expect(await linusRow.locator('[data-badge="work-pending"]').count()).toBe(1)

      const botsBeforeHover = await page.locator('[data-rail-section="bots"] [data-rail-item]').evaluateAll(
        els => els.map(el => el.getAttribute('data-rail-item')),
      )
      await linusRow.hover()
      expect(await page.locator('[data-rail-section="bots"]').getAttribute('data-reorder-frozen')).toBe('true')
      await page.locator('[data-action="simulate-reorder"]').click()
      await linusRow.hover()
      await page.locator('[data-rail-item="bot:bot-coral"]').filter({ hasText: '最新回复' }).waitFor()
      expect(await page.locator('[data-rail-section="bots"]').getAttribute('data-reorder-frozen')).toBe('true')
      const botsWhileFrozen = await page.locator('[data-rail-section="bots"] [data-rail-item]').evaluateAll(
        els => els.map(el => el.getAttribute('data-rail-item')),
      )
      expect(botsWhileFrozen).toEqual(botsBeforeHover)

      // Move pointer away and wait >300ms for deferred reorder
      await page.mouse.move(700, 400)
      await page.waitForTimeout(450)
      const botsAfterLeave = await page.locator('[data-rail-section="bots"] [data-rail-item]').evaluateAll(
        els => els.map(el => el.getAttribute('data-rail-item')),
      )
      expect(botsAfterLeave[0]).toBe('bot:bot-coral')

      // 3. Cmd/Ctrl+K search overlay & Esc focus restoration
      const searchBtn = page.locator('.ex-rail__search-btn')
      await searchBtn.focus()
      await page.keyboard.press('Control+k')
      await page.locator('[data-search-overlay="true"]').waitFor()
      await page.locator('[data-search-overlay="true"] input').fill('Garden')
      expect(await page.locator('.ex-search-modal__hit').first().textContent()).toContain('Garden Study')
      await page.keyboard.press('Escape')
      expect(await page.locator('[data-search-overlay="true"]').count()).toBe(0)
      const focusedClass = await page.evaluate(() => {
        const g = globalThis as unknown as { document: { activeElement: { className?: string } | null } }
        return g.document.activeElement?.className ?? ''
      })
      expect(focusedClass).toContain('ex-rail__search-btn')

      // 4. Responsive 3-column shell (1440x900, 860x700, 390x844)
      await page.locator('[data-action="open-right-panel"]').click()
      await page.locator('[data-right-panel="true"]').waitFor()
      const wideLayout = await page.evaluate(() => {
        const g = globalThis as unknown as {
          window: { innerWidth: number }
          document: {
            documentElement: { scrollWidth: number }
            querySelector(sel: string): { getBoundingClientRect(): { width: number } } | null
          }
          getComputedStyle(el: unknown): { position: string }
        }
        const panel = g.document.querySelector('[data-right-panel="true"]')!
        return {
          position: g.getComputedStyle(panel).position,
          width: panel.getBoundingClientRect().width,
          overflow: g.document.documentElement.scrollWidth > g.window.innerWidth,
        }
      })
      expect(wideLayout.position).toBe('static')
      expect(wideLayout.width).toBeGreaterThanOrEqual(320)
      expect(wideLayout.overflow).toBe(false)

      for (const vp of [{ width: 860, height: 700 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(vp)
        const narrowLayout = await page.evaluate(() => {
          const g = globalThis as unknown as {
            window: { innerWidth: number }
            document: {
              documentElement: { scrollWidth: number }
              querySelector(sel: string): unknown
            }
            getComputedStyle(el: unknown): { position: string }
          }
          const panel = g.document.querySelector('[data-right-panel="true"]')!
          return {
            position: g.getComputedStyle(panel).position,
            overflow: g.document.documentElement.scrollWidth > g.window.innerWidth,
          }
        })
        expect(narrowLayout.position).toBe('fixed')
        expect(narrowLayout.overflow).toBe(false)
      }
      await page.setViewportSize({ width: 1440, height: 900 })

      // 5. Gallery: Orbs, size eye breakpoints, Worker/Room, AvatarPicker, Onboarding honesty, Import Wizard
      await page.locator('[data-preview-tab="gallery"]').click()
      await page.locator('[data-state-gallery="true"]').waitFor()

      const orbAudit = await page.evaluate(() => {
        type El = {
          innerHTML: string
          textContent: string | null
          getAttribute(name: string): string | null
          querySelectorAll(sel: string): { length: number }
        }
        const doc = (globalThis as unknown as {
          document: {
            querySelector(sel: string): El | null
            querySelectorAll(sel: string): Iterable<El>
          }
        }).document
        const allOrbs = [...doc.querySelectorAll('.ex-orb-wrap')]
        const totalEyes = allOrbs.reduce((sum, el) => sum + el.querySelectorAll('.ex-orb__eye').length, 0)
        const paintOrbs = allOrbs.filter(
          el => el.getAttribute('data-photo') === 'false' && el.getAttribute('data-visual-state') !== 'deleted_tombstone',
        )
        const paintOrbsHaveCanvas = paintOrbs.length > 0 && paintOrbs.every(
          el => el.querySelectorAll('.ex-orb__weather-canvas').length === 1,
        )
        const moods = [...new Set(allOrbs.map(el => el.getAttribute('data-weather-mood')).filter(Boolean))].sort()
        const tombstone = doc.querySelector('[data-visual-state="deleted_tombstone"] .ex-orb')!
        const unready = doc.querySelector('[data-visual-state="model_unavailable"] .ex-orb')!
        const archived = doc.querySelector('[data-visual-state="archived"] .ex-orb')!
        const photoOrb = doc.querySelector('[data-photo="true"]')!
        const worker = doc.querySelector('.ex-worker-orb')!
        const clusterOverflow = doc.querySelector('[data-cluster-overflow]')!
        return {
          totalEyes,
          paintOrbsHaveCanvas,
          moods,
          tombstoneCanvasCount: tombstone.querySelectorAll('.ex-orb__weather-canvas').length,
          tombstoneTempo: tombstone.getAttribute('data-tempo'),
          unreadyTempo: unready.getAttribute('data-tempo'),
          archivedTempo: archived.getAttribute('data-tempo'),
          photoCanvasCount: photoOrb.querySelectorAll('.ex-orb__weather-canvas').length,
          photoImgCount: photoOrb.querySelectorAll('.ex-orb__photo-img').length,
          workerCanvasCount: worker.querySelectorAll('.ex-orb__weather-canvas').length,
          workerDashed: worker.innerHTML.includes('stroke-dasharray="2 2"'),
          clusterOverflowText: clusterOverflow.textContent,
        }
      })
      expect(orbAudit.totalEyes).toBe(0)
      expect(orbAudit.paintOrbsHaveCanvas).toBe(true)
      expect(orbAudit.moods).toEqual(['breeze', 'clear', 'mist', 'rain', 'still', 'sunbreak', 'tombstone'])
      expect(orbAudit.tombstoneCanvasCount).toBe(0)
      expect(orbAudit.tombstoneTempo).toBe('paused')
      expect(orbAudit.unreadyTempo).toBe('paused')
      expect(orbAudit.archivedTempo).toBe('paused')
      expect(orbAudit.photoCanvasCount).toBe(0)
      expect(orbAudit.photoImgCount).toBe(1)
      expect(orbAudit.workerCanvasCount).toBe(0)
      expect(orbAudit.workerDashed).toBe(true)
      expect(orbAudit.clusterOverflowText).toBe('+2')

      // Reduced motion pauses animations
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reducedAnim = await page.evaluate(() => {
        const g = globalThis as unknown as {
          document: { querySelector(sel: string): unknown }
          getComputedStyle(el: unknown): { animationName: string }
        }
        const ring = g.document.querySelector('.ex-worker-orb__ring')!
        return g.getComputedStyle(ring).animationName
      })
      expect(reducedAnim).toBe('none')
      await page.emulateMedia({ reducedMotion: 'no-preference' })

      // Onboarding readiness honesty: model_unavailable shows no "开始对话" button
      expect(await page.locator('[data-onboarding="first-bot"] [data-action="continue-connect-model"]').count()).toBe(1)
      expect(await page.locator('[data-onboarding="first-bot"] [data-action="start-chat"]').count()).toBe(0)

      // AvatarPicker custom color & photo upload
      const picker = page.locator('[data-avatar-picker="true"]').first()
      await picker.locator('[data-custom-color-input="true"]').fill('#2A6F5E')
      await picker.locator('[data-avatar-upload-input="true"]').setInputFiles({
        name: 'avatar.svg',
        mimeType: 'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#3E9469"/></svg>'),
      })
      await picker.locator('[data-photo-crop="true"]').waitFor()
      expect(await picker.locator('[data-photo="true"] img').count()).toBe(1)

      // Import Wizard tri-state selection survives filter & collapse
      await page.locator('button:has-text("打开导入向导")').click()
      await page.locator('[data-import-wizard="true"]').waitFor()
      await page.locator('[data-action="scan-codex_cli"]').click()
      await page.locator('[data-import-tree="true"]').waitFor()
      expect(await page.locator('[data-import-counts="true"]').textContent()).toBe('发现 4 · 已选 2 · 排除 2')

      await page.locator('[aria-label="筛选扫描结果"]').fill('莫奈')
      expect(await page.locator('[data-import-project="exodus-workspace"]').count()).toBe(0)
      await page.locator('[aria-label="筛选扫描结果"]').fill('')
      await page.locator('[aria-label="折叠 exodus-workspace"]').click()
      await page.locator('[aria-label="展开 exodus-workspace"]').click()
      expect(await page.locator('[data-import-counts="true"]').textContent()).toBe('发现 4 · 已选 2 · 排除 2')

      await page.locator('[data-action="import-next-review"]').click()
      await page.locator('[data-redaction-review="true"]').waitFor()
      expect(await page.locator('[data-detector-state="partial"]').count()).toBe(1)
      await page.locator('[data-action="import-submit-batch"]').click()
      const wizard = page.locator('[data-import-wizard="true"]')
      await wizard.locator('[data-batch-detail]').waitFor()
      expect(await wizard.locator('[data-zero-memory="true"]').count()).toBe(1)

      expect(errors).toEqual([])
      expect(externalRequests).toEqual([])
    } finally {
      await fixture.dispose()
    }
  }, 60_000)
})
