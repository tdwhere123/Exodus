import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
})

describe('zero-fake default boot', () => {
  it('boots without exodus-fake or fake-model in catalog, providerDirectory, or listConnections', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'zero-fake-boot-'))
    const chain: ExodusHostChain = await bootExodusHost(home)
    const owner = chain.chain.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    cleanups.push(async () => {
      await owner.dispose()
      await chain.dispose()
      rmSync(home, { recursive: true, force: true })
    })

    const catalog = await chain.host.catalog()
    expect(catalog.some(entry => entry.providerId === FAKE_PROVIDER || entry.modelId === FAKE_MODEL)).toBe(false)

    const directory = chain.host.providerDirectory()
    expect(directory.some(entry => entry.providerId === FAKE_PROVIDER)).toBe(false)

    const connections = await chain.chain.ctx.typertGateway.invoke({
      peer: owner,
      namespace: 'exodus-models',
      method: 'listConnections',
      args: { request: {} },
    }) as readonly { providerId: string, registered: boolean, models: readonly { id: string }[] }[]
    expect(connections.some(conn => conn.providerId === FAKE_PROVIDER)).toBe(false)
    expect(connections.every(conn => !conn.models.some(m => m.id === FAKE_MODEL))).toBe(true)
    expect(chain.host.listBots()).toEqual([])
  })
})
