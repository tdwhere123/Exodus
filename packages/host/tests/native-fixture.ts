import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'

export function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

export function nativeFixture() {
  const entries: { home: string, chain: ExodusHostChain }[] = []
  afterEach(async () => {
    for (const entry of entries.splice(0)) {
      try { await entry.chain.dispose() } finally { rmSync(entry.home, { recursive: true, force: true }) }
    }
  })
  return async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'host-boundary-'))
    const chain = await bootExodusHost(home)
    entries.push({ home, chain })
    const bot = await chain.host.createBot({ requestId: 'fixture-bot', name: 'Private identity', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
    const binding = mainBindingForBot(chain.host.store, bot.botId)!
    const ctx = chain.chain.ctx
    const agent = ctx.agents.get(binding.dshSessionId as never)!
    return { ...chain, home, bot, binding, ctx, agent }
  }
}
