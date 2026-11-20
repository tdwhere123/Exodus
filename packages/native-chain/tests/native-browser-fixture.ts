import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { bootNativeChain } from '../src/boot.ts'
import { mountNativeBrowser } from '../src/browser-host.ts'

export async function installPreviewBundle(page: Page, transform = (source: string) => source) {
  const factory = "window.__ModuleLoader__.load({id:'@exodus/native-client'"
  const factoryEnd = 'return module.exports;}});'
  const preview = transform(readFileSync(new URL('../../native-client/lib/client-preview.js', import.meta.url), 'utf8')
    .replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/, '').trimEnd())
  await page.route('**/plugins/**', async route => {
    const url = route.request().url()
    if (!url.includes('@exodus/native-client/client.js') || url.includes('.map')) return route.continue()
    const response = await route.fetch()
    const source = await response.text()
    const from = source.indexOf(factory)
    const to = source.indexOf(factoryEnd, from)
    if (from === -1 || to === -1) throw new Error('native-client factory missing from DSH combo script')
    await route.fulfill({ response, body: source.slice(0, from) + preview + source.slice(to + factoryEnd.length) })
  })
}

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
