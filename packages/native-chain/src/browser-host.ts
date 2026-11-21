import type { Context } from '@deepseek-ai/cordis'
import type { WebEntryUrl } from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-modules'
import type { NativeChain } from './boot.ts'
import { registerFontsRoute } from './fonts-route.ts'
import type { HostChain } from './host-boot.ts'

export type NativeBrowserOptions = {
  readonly port?: number
}

/** Assemble only the native production web transport and our proof contribution. */
export async function mountNativeBrowser(
  chain: NativeChain | HostChain | { readonly ctx: Context },
  options: NativeBrowserOptions = {},
): Promise<{ origin: string, entryUrl: string }> {
  const ctx = 'ctx' in chain ? chain.ctx : chain.host.ctx
  await ctx.loader.create({ name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: options.port ?? 0 } })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-host-authentication-token', config: { cookieMaxAgeDays: 1 } })
  for (const name of [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-session',
    '@exodus/native-client',
    '@deepseek-ai/dsh-client-modules',
  ]) await ctx.loader.create({ name })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-host-frontend-static', config: {
    distIndex: new URL(import.meta.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html')).pathname,
  } })
  await ctx.loader.await()
  if (ctx.get('webServer') === undefined || ctx.get('clientModules') === undefined) {
    throw new Error('native browser Host failed to activate')
  }
  registerFontsRoute(ctx)
  const disposeCapabilities = ctx.webServer.register({
    kind: 'exact',
    path: '/exodus/capabilities',
    auth: 'anonymous',
    resource: async () => new Response(JSON.stringify({ exodusHost: ctx.get('exodusHost') !== undefined }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    }),
  })
  ctx.effect(() => disposeCapabilities, 'exodus-browser: capabilities route')
  const origin = ctx.webServer.getOrigin()
  const entries: WebEntryUrl[] = []
  ctx.emit('webserver/entry-url', origin, entries)
  const entryUrl = entries[0]?.url
  if (entryUrl === undefined) throw new Error('native token-authenticated entry URL is unavailable')
  return { origin, entryUrl }
}
