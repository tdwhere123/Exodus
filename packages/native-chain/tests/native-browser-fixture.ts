import { resolve } from 'node:path'
import type { Browser } from 'playwright'
import { bootNativeChain } from '../src/boot.ts'
import { mountNativeBrowser } from '../src/browser-host.ts'

/** Own browser and Host cleanup even if native composition or launch fails. */
export async function openNativeBrowser() {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
  const { chromium } = await import('playwright')
  const chain = await bootNativeChain()
  let browser: Browser | undefined
  try {
    const { origin, entryUrl } = await mountNativeBrowser(chain)
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
    const page = await browser.newPage()
    // The outer namespace has only owned loopback. Set Chromium's online
    // sensor, not its IO carrier: real sockets stay in the isolated namespace.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.overrideNetworkState', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
    })
    const ownedBrowser = browser
    return { chain, page, origin, entryUrl, async dispose() {
      try { await ownedBrowser.close() } finally { await chain.dispose() }
    } }
  } catch (error) {
    try { await browser?.close() } finally { await chain.dispose() }
    throw error
  }
}
