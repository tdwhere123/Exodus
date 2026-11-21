import { join } from 'node:path'
import { bootHost, type HostChain } from '@exodus/native-chain'
import { mountExodusHost, type ExodusHost, type HostPluginConfig } from './plugin.ts'

export type ExodusHostChain = {
  readonly chain: HostChain
  readonly host: ExodusHost
  dispose(): Promise<void>
  unloadHost(): Promise<void>
}

export async function bootExodusHost(
  home: string,
  options: Pick<HostPluginConfig, 'importCaptureSink' | 'contextAuthorization' | 'accountConfig'> & { readonly testFakeProvider?: boolean } = {},
): Promise<ExodusHostChain> {
  const { testFakeProvider = false, ...pluginOptions } = options
  const chain = await bootHost(home, { testFakeProvider })
  const plugin = await mountExodusHost(chain.ctx, {
    databasePath: join(home, 'exodus.sqlite'),
    workspaceRoot: home,
    ...pluginOptions,
  })
  const host = plugin.host
  return {
    chain,
    host,
    unloadHost: plugin.dispose,
    async dispose() {
      // A Host unloaded and replaced on the shared native chain has its own SQLite owner.
      await chain.ctx.exodusHost?.dispose()
      await plugin.dispose()
      await chain.dispose()
    },
  }
}
