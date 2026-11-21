import { resolve } from 'node:path'
import { mountNativeBrowser } from '@exodus/native-chain'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import type { ExodusHostChain } from '../src/boot.ts'
import { deferred } from './native-fixture.ts'

export async function withBrowser(
  chain: ExodusHostChain['chain'],
  run: (page: Page) => Promise<void>,
  initialize?: (page: Page) => Promise<void>,
  liveHash = true,
) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
  const { chromium } = await import('playwright')
  const { entryUrl } = await mountNativeBrowser(chain)
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(12_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.overrideNetworkState', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
    })
    await cdp.detach()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    const url = new URL(entryUrl)
    if (liveHash) url.hash = 'mode=live'
    await initialize?.(page)
    await page.goto(url.toString())
    await page.locator('[data-exodus-shell][data-mode="live"]').waitFor({ timeout: 20_000 })
    await run(page)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
  }
}

export function gateFakeReply() {
  const entered = deferred()
  const released = deferred()
  return {
    entered: entered.promise,
    release: released.resolve,
    async wait(signal?: AbortSignal) {
      signal?.throwIfAborted()
      const aborted = deferred()
      const onAbort = () => aborted.resolve()
      signal?.addEventListener('abort', onAbort, { once: true })
      entered.resolve()
      try {
        await Promise.race([released.promise, aborted.promise])
        signal?.throwIfAborted()
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
    },
  }
}
