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
  const entries: { home: string, chain: ExodusHostChain | undefined }[] = []
  afterEach(async () => {
    for (const entry of entries.splice(0)) {
      try { await entry.chain?.dispose() } finally { rmSync(entry.home, { recursive: true, force: true }) }
    }
  })
  return async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'host-boundary-'))
    const entry: (typeof entries)[number] = { home, chain: undefined }
    entries.push(entry)
    const chain = await bootExodusHost(home, { testFakeProvider: true })
    entry.chain = chain
    const bot = await chain.host.createBot({ requestId: 'fixture-bot', name: 'Private identity', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
    const binding = mainBindingForBot(chain.host.store, bot.botId)!
    const ctx = chain.chain.ctx
    const agent = ctx.agents.get(binding.dshSessionId as never)!
    async function restart() {
      await entry.chain?.dispose()
      entry.chain = undefined
      const next = await bootExodusHost(home, { testFakeProvider: true })
      entry.chain = next
      return next
    }
    return { ...chain, home, bot, binding, ctx, agent, restart }
  }
}
