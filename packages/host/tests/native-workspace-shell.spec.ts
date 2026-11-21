import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { guestPrincipal, mountNativeBrowser } from '@exodus/native-chain'
import { hostPort } from '@exodus/protocol'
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
      await page.getByText('暂无后台导入批次记录。', { exact: true }).waitFor()
      expect(await page.locator('[data-action="settings-open-import"]').isEnabled()).toBe(true)

      await page.locator('button[aria-label="个人中心"]').click()
      await page.getByRole('tabpanel').getByText('暂无记录', { exact: true }).first().waitFor()
      await page.locator('[role="tab"]', { hasText: '用量分析' }).click()
      await page.getByRole('tabpanel').getByText('当前筛选条件下暂无记录', { exact: true }).waitFor()
      await page.locator('[role="tab"]', { hasText: '记忆' }).click()
      await page.locator('[data-memory-engine-card="true"][data-engine-state="not_configured"]').waitFor()
      expect(await page.locator('[data-unwired-reason]').count()).toBe(0)
      await page.getByRole('button', { name: '返回会话' }).click()
      await page.locator('[data-readiness-gate="model_unavailable"]').waitFor()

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

  it('reads live profile projections and validates lifecycle receipts at the owner boundary', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-profile-reads-'))
    const fixture = await bootExodusHost(home, { testFakeProvider: true })
    const { ctx } = fixture.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
    const invoke = (method: string, request: unknown, peer = owner) =>
      ctx.typertGateway.invoke({ peer, namespace: 'exodus', method, args: { request } })
    const port = hostPort('live', invoke)
    try {
      const bot = await fixture.host.createBot({ name: 'Lifecycle receipt' })
      const request = { botId: bot.botId, kind: 'archive' as const }
      await expect(port.request('lifecycleOp', request)).resolves.toBeNull()
      await expect(port.request('usageLedger', {
        sinceMs: null, untilMs: 100, tzOffsetMinutes: 0, includeActivity: false, filters: {},
      })).resolves.toMatchObject({ rows: [], completeness: 'complete' })
      await expect(port.request('providerDirectory', {})).resolves.toContainEqual(expect.objectContaining({ registered: true }))
      await expect(port.request('botSkills', { botId: bot.botId })).resolves.toMatchObject({ policy: { mode: 'all' }, missing: [] })
      await expect(port.request('lifecycleImpact', { botId: bot.botId })).resolves.toMatchObject({ version: bot.version, isPrimary: true })
      const receipt = await port.request('archive', { botId: bot.botId, expectedVersion: bot.version, successorPrimaryBotId: null })
      await expect(port.request('lifecycleOp', request)).resolves.toEqual(receipt)
      await expect(invoke('lifecycleOp', request, guest)).rejects.toMatchObject({ code: 'remote-access/denied' })
      await expect(invoke('lifecycleOp', { ...request, extra: true })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    } finally {
      await Promise.all([owner.dispose(), guest.dispose()])
      try { await fixture.dispose() } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  }, 30_000)
})
