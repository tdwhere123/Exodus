import { bootHost, type HostChain } from './host-boot.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import { mountHostPlugin, type HostPluginHandle } from './host-plugin.ts'
import type { FakeLlmAdapter } from './fake-llm.ts'

export type NativeChain = {
  readonly host: HostChain
  readonly adapter: FakeLlmAdapter
  remountHostPlugin(): Promise<HostPluginHandle>
  dispose(): Promise<void>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** A non-owner fixture exercises the native default-deny policy. */
    'test-guest': { readonly kind: 'test-guest', readonly guest: string }
  }
}

export async function bootNativeChain(): Promise<NativeChain> {
  const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'native-chain-'))
  const host = await bootHost(home, { testFakeProvider: true })
  return {
    host,
    adapter: host.adapter,
    remountHostPlugin: () => mountHostPlugin(host.ctx),
    async dispose() {
      try {
        await host.dispose()
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    },
  }
}

export async function invokeSession(
  chain: NativeChain,
  method: string,
  args: Readonly<Record<string, unknown>>,
  principal: Principal = { kind: 'owner' },
): Promise<unknown> {
  const peer = chain.host.ctx.connection.createPeer({ principal })
  try {
    return await chain.host.ctx.typertGateway.invoke({ peer, namespace: 'session', method, args })
  } finally {
    await peer.dispose()
  }
}

export function guestPrincipal(): Principal {
  return { kind: 'test-guest', guest: 'exodus' }
}
