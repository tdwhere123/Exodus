import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { openNativeBrowser } from './native-browser-fixture.ts'

const subject = 'bot:bot-moss'
const file = 'packages/native-client/src/client/shell/connector-dock.css'
const factory = "window.__ModuleLoader__.load({id:'@exodus/native-client'"
const factoryEnd = 'return module.exports;}});'

it('deduplicates file and diff previews per subject and keeps historical Worker cwd out of Composer', async () => {
  const { page, origin, entryUrl, dispose } = await openNativeBrowser()
  const preview = readFileSync(new URL('../../native-client/lib/client-preview.js', import.meta.url), 'utf8')
    .replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/, '').trimEnd()
  const external: string[] = []
  const errors: string[] = []
  const checkOrigin = (url: string) => {
    if (url.startsWith('data:') || url.startsWith('blob:')) return
    if (new URL(url).host !== new URL(origin).host) external.push(url)
  }
  try {
    page.on('request', request => checkOrigin(request.url()))
    page.on('websocket', socket => checkOrigin(socket.url()))
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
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
    await page.setViewportSize({ width: 1920, height: 1000 })
    const url = new URL(entryUrl)
    url.hash = 'mode=mock'
    await page.goto(url.toString())
    await page.locator(`[data-rail-item="${subject}"]`).click()
    const cwd = page.locator('[data-composer-cwd] .ex-composer-cwd__path')
    expect(await cwd.textContent()).toBe('/workspace/notes')

    await page.locator('[data-action="open-right-panel"]').click()
    const panel = page.locator('[data-right-panel]')
    const tabs = panel.locator('[data-preview-key]')
    const openFile = async () => {
      await panel.locator('[data-right-tab="files"]').click()
      await panel.locator('[data-ide-file-filter]').fill('connector-dock.css')
      await panel.locator(`[data-tree-path="${file}"]`).click()
    }
    await openFile()
    const originalKey = await tabs.getAttribute('data-preview-key')
    expect(originalKey?.split('|')).toEqual(['mock-local', '/workspace/notes', file, 'document', 'mock-current'])
    await panel.locator('[data-right-tab="changes"]').click()
    await panel.locator(`[data-diff-file="${file}"] [data-action="diff-open-preview"]`).click()
    expect(await tabs.count()).toBe(1)
    expect(await tabs.getAttribute('data-preview-key')).toBe(originalKey)

    await page.locator('[data-delegation-kind="worker"][data-work-item-id="wi-1"]').click()
    await page.locator('[data-center-view="worker"]').waitFor()
    expect(await cwd.count()).toBe(0)
    await openFile()
    expect(await tabs.count()).toBe(2)
    const historical = tabs.locator('xpath=self::*[@data-resource-origin="branch"]')
    expect((await historical.getAttribute('data-preview-key'))?.split('|'))
      .toEqual(['worker:wi-1', '/workspace/notes/archive', file, 'document', 'mock-snapshot'])
    expect(await historical.getAttribute('aria-selected')).toBe('true')
    expect(await panel.getAttribute('data-resource-origin')).toBe('branch')

    await page.locator('[data-action="return-to-origin"]').click()
    expect(await cwd.textContent()).toBe('/workspace/notes')
    await page.locator('[data-rail-item="bot:bot-linus"]').click()
    expect(await tabs.count()).toBe(0)
    await page.locator(`[data-rail-item="${subject}"]`).click()
    expect(await tabs.count()).toBe(2)
    expect(await cwd.textContent()).toBe('/workspace/notes')
    expect(errors).toEqual([])
    expect(external).toEqual([])
  } finally {
    await dispose()
  }
}, 60_000)
