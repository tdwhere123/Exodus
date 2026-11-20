import { readFile, realpath } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'

export const EXODUS_FONTS_PREFIX = '/exodus/fonts'

const FONT_ASSET_META: Record<string, { readonly contentType: string, readonly cacheControl: string }> = {
  '.woff2': { contentType: 'font/woff2', cacheControl: 'public, max-age=31536000, immutable' },
  '.css': { contentType: 'text/css; charset=utf-8', cacheControl: 'public, max-age=3600' },
}

const MISS_CODES: ReadonlySet<string | undefined> = new Set(['ENOENT', 'EISDIR', 'ENOTDIR'])

export function resolveExodusFontsRoot(): string {
  const pkgPath = new URL(import.meta.resolve('@exodus/native-client/package.json')).pathname
  return resolve(dirname(pkgPath), 'lib', 'fonts')
}

export async function serveFontAsset(request: Request, fontsRoot: string): Promise<Response> {
  request.signal.throwIfAborted()
  const pathname = new URL(request.url).pathname
  if (!pathname.startsWith(`${EXODUS_FONTS_PREFIX}/`)) {
    return new Response(null, { status: 404 })
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname.slice(EXODUS_FONTS_PREFIX.length + 1))
  } catch {
    return new Response(null, { status: 400 })
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return new Response(null, { status: 403 })
  }
  const segments = decoded.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    return new Response(null, { status: segments.includes('..') ? 403 : 404 })
  }
  const resolvedRoot = resolve(fontsRoot)
  const target = resolve(resolvedRoot, decoded)
  if (!target.startsWith(resolvedRoot + sep)) {
    return new Response(null, { status: 403 })
  }
  const meta = FONT_ASSET_META[extname(target).toLowerCase()]
  if (meta === undefined) {
    return new Response(null, { status: 404 })
  }
  let realRoot: string
  let realTarget: string
  try {
    [realRoot, realTarget] = await Promise.all([realpath(resolvedRoot), realpath(target)])
  } catch (error) {
    if (!MISS_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    return new Response(null, { status: 404 })
  }
  if (!realTarget.startsWith(realRoot + sep)) {
    return new Response(null, { status: 403 })
  }
  try {
    const bytes = await readFile(realTarget)
    const headers = { 'content-type': meta.contentType, 'cache-control': meta.cacheControl }
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
    return new Response(bytes, { status: 200, headers })
  } catch (error) {
    if (!MISS_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    return new Response(null, { status: 404 })
  }
}

export function registerFontsRoute(ctx: Context, fontsRoot = resolveExodusFontsRoot()): void {
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: EXODUS_FONTS_PREFIX,
    auth: 'anonymous',
    resource: request => serveFontAsset(request, fontsRoot),
  })
  ctx.effect(() => dispose, 'exodus-fonts: static font route')
}
