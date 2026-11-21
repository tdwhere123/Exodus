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
  options: Pick<HostPluginConfig, 'importCaptureSink' | 'contextAuthorization'> = {},
): Promise<ExodusHostChain> {
  const chain = await bootHost(home)
  const plugin = await mountExodusHost(chain.ctx, {
    databasePath: join(home, 'exodus.sqlite'),
    workspaceRoot: home,
    ...options,
  })
  const host = plugin.host
  return {
    chain,
    host,
    unloadHost: plugin.dispose,
    async dispose() {
      await plugin.dispose()
      await chain.dispose()
    },
  }
}
