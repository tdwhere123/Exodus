import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { mountNativeBrowser } from '@exodus/native-chain'
import { bootExodusHost } from '../src/boot.ts'

describe('live workspace shell over real ExodusHost and production client bundle', () => {
  it('verifies ?mode=live fail-closed unwired surfaces and model_unavailable gate over real DSH Connection RPC', async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
    const { chromium } = await import('playwright')
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-live-shell-'))
    const hostChain = await bootExodusHost(home)
    let browser: Browser | undefined
    const errors: string[] = []

    try {
      const bot = await hostChain.host.createBot({
        requestId: 'live-shell-bot',
        name: 'LiveMoss',
        avatarSpec: { kind: 'orb', hue: '#4E7D5E' },
        defaultProviderId: null,
        defaultModelId: null,
        defaultEffort: null,
      })
      expect(bot.readinessState).toBe('model_unavailable')

      const { origin, entryUrl } = await mountNativeBrowser(hostChain.chain)
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
      const page = await browser.newPage()
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Network.overrideNetworkState', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
      })
      page.on('pageerror', err => errors.push(err.message))
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
      page.on('response', response => {
        if (response.status() === 404) errors.push(`404 ${response.url()}`)
      })

      await page.setViewportSize({ width: 1440, height: 900 })
      const liveUrl = new URL(entryUrl)
      liveUrl.hash = 'mode=live'
      await page.goto(liveUrl.toString())

      await page.locator('[data-exodus-shell="true"][data-mode="live"]').waitFor({ timeout: 20_000 })
      expect(await page.locator('[data-provenance="mock_unwired"]').count()).toBe(0)
      await page.locator('[data-readiness-gate="model_unavailable"]').waitFor()
      expect(await page.locator('[data-action="send-message"]').isDisabled()).toBe(true)

      await page.locator('button[aria-label="设置"]').click()
      await page.locator('[data-unwired-reason="alaya_not_connected"]').waitFor()
      expect(await page.locator('[data-action="settings-open-import"]').count()).toBe(0)

      await page.locator('button[aria-label="个人中心"]').click()
      await page.locator('[role="tab"]', { hasText: '用量分析' }).click()
      await page.locator('[data-unwired-reason="usage_port_not_wired"]').waitFor()
      await page.locator('[role="tab"]', { hasText: '记忆' }).click()
      await page.locator('[data-unwired-reason="alaya_not_connected"]').waitFor()

      const res = await page.request.get(`${origin}/exodus/fonts/fonts.css`)
      expect(res.status()).toBe(200)
      expect(errors).toEqual([])
    } finally {
      try { await browser?.close() } finally {
        try { await hostChain.dispose() } finally {
          rmSync(home, { recursive: true, force: true })
        }
      }
    }
  }, 60_000)
})
