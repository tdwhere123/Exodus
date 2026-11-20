import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bootNativeChain, type NativeChain } from '../src/boot.ts'
import { mountNativeBrowser } from '../src/browser-host.ts'
import { serveFontAsset } from '../src/fonts-route.ts'

const chains: NativeChain[] = []
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(chains.splice(0).map(chain => chain.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function rawHttpGet(url: string, rawPath: string): Promise<number> {
  const parsed = new URL(url)
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: rawPath,
      method: 'GET',
    }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('static offline font route', () => {
  it('serves fonts.css and woff2 assets with strict mime/cache headers and denies traversal or non-font files', async () => {
    const chain = await bootNativeChain()
    chains.push(chain)
    const { origin } = await mountNativeBrowser(chain)

    const cssRes = await fetch(`${origin}/exodus/fonts/fonts.css`)
    expect(cssRes.status).toBe(200)
    expect(cssRes.headers.get('content-type')).toContain('text/css')
    expect(cssRes.headers.get('cache-control')).toBe('public, max-age=3600')
    const css = await cssRes.text()
    expect(css).not.toMatch(/https?:\/\//i)
    for (const family of ['Inter Variable', 'JetBrains Mono Variable', 'Noto Sans SC Variable', 'LXGW WenKai']) {
      expect(css).toContain(`'${family}'`)
    }

    const woffMatch = css.match(/url\(\.\/([^)]+\.woff2)\)/)
    expect(woffMatch).not.toBeNull()
    const woffRes = await fetch(`${origin}/exodus/fonts/${woffMatch![1]}`)
    expect(woffRes.status).toBe(200)
    expect(woffRes.headers.get('content-type')).toBe('font/woff2')
    expect(woffRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect((await woffRes.arrayBuffer()).byteLength).toBeGreaterThan(0)

    const encodedTraversal = await fetch(`${origin}/exodus/fonts/%2e%2e/%2e%2e/package.json`)
    expect([403, 404]).toContain(encodedTraversal.status)
    expect([403, 404]).toContain(await rawHttpGet(origin, '/exodus/fonts/../../package.json'))

    const nonWhitelisted = await fetch(`${origin}/exodus/fonts/foo.js`)
    expect(nonWhitelisted.status).toBe(404)
  }, 30_000)

  it('rejects symlinks escaping the font root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-font-symlink-'))
    tempDirs.push(dir)
    const fontsRoot = join(dir, 'fonts')
    const outside = join(dir, 'outside.css')
    mkdirSync(fontsRoot)
    writeFileSync(outside, 'body {}')
    symlinkSync(outside, join(fontsRoot, 'escape.css'))

    const response = await serveFontAsset(new Request('http://127.0.0.1/exodus/fonts/escape.css'), fontsRoot)
    expect(response.status).toBe(403)
  })
})
