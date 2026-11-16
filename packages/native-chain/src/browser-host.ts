import type { WebEntryUrl } from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-modules'
import type { NativeChain } from './boot.ts'

/** Assemble only the native production web transport and our proof contribution. */
export async function mountNativeBrowser(chain: NativeChain): Promise<{ origin: string, entryUrl: string }> {
  const { ctx } = chain.host
  await ctx.loader.create({ name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } })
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
  const origin = ctx.webServer.getOrigin()
  const entries: WebEntryUrl[] = []
  ctx.emit('webserver/entry-url', origin, entries)
  const entryUrl = entries[0]?.url
  if (entryUrl === undefined) throw new Error('native token-authenticated entry URL is unavailable')
  return { origin, entryUrl }
}
