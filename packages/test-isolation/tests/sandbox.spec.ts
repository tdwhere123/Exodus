import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { describe, expect, it } from 'vitest'

const repoRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))

describe('isolation runner', () => {
  it('keeps HOME, DSH_HOME, and temp dirs inside the sandbox', () => {
    const sandbox = process.env.EXODUS_SANDBOX
    expect(sandbox).toMatch(/exodus-isolation-/)
    expect(homedir().startsWith(`${sandbox}/`)).toBe(true)
    expect(process.env.DSH_HOME?.startsWith(`${sandbox}/`)).toBe(true)
    expect(process.env.TMPDIR?.startsWith(`${sandbox}/`)).toBe(true)
  })

  it('does not expose sandbox-home secret names', () => {
    expect(existsSync(join(homedir(), '.codex'))).toBe(false)
    expect(existsSync(join(homedir(), '.claude'))).toBe(false)
    expect(existsSync(join(homedir(), '.env'))).toBe(false)
    expect(existsSync(join(homedir(), '.env-local'))).toBe(false)
  })

  it('scrubs secret-like environment variables', () => {
    expect(process.env.DEEPSEEK_API_KEY).toBeUndefined()
    expect(process.env.OPENAI_API_KEY).toBeUndefined()
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('cannot reach the host TCP or UDS canaries and can use owned loopback', async () => {
    const tcp = process.env.EXODUS_HOST_TCP_CANARY
    const uds = process.env.EXODUS_HOST_UDS_CANARY
    expect(tcp).toMatch(/^127\.0\.0\.1:\d+$/)
    expect(uds).toBeTruthy()
    const [host, portText] = tcp!.split(':')
    const tcpProbe = spawnSync(process.execPath, ['-e', `
      const net = require('node:net')
      const socket = net.connect({ host: ${JSON.stringify(host)}, port: ${Number(portText)} })
      socket.setTimeout(400)
      socket.on('connect', () => { console.log('TCP_REACHABLE'); process.exit(2) })
      socket.on('timeout', () => { console.log('TCP_DENIED'); process.exit(0) })
      socket.on('error', () => { console.log('TCP_DENIED'); process.exit(0) })
    `], { encoding: 'utf8' })
    expect(tcpProbe.status).toBe(0)
    expect(tcpProbe.stdout).toContain('TCP_DENIED')
    const udsProbe = spawnSync(process.execPath, ['-e', `
      const net = require('node:net')
      const socket = net.connect({ path: ${JSON.stringify(uds)} })
      socket.setTimeout(400)
      socket.on('connect', () => { console.log('UDS_REACHABLE'); process.exit(2) })
      socket.on('timeout', () => { console.log('UDS_DENIED'); process.exit(0) })
      socket.on('error', () => { console.log('UDS_DENIED'); process.exit(0) })
    `], { encoding: 'utf8' })
    expect(udsProbe.status).toBe(0)
    expect(udsProbe.stdout).toContain('UDS_DENIED')

    const bound = await new Promise<{ port: number }>((resolve, reject) => {
      const server = createServer()
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address === null || typeof address === 'string') {
          reject(new Error('missing loopback address'))
          return
        }
        const client = createConnection({ host: '127.0.0.1', port: address.port }, () => {
          client.end()
          server.close(() => resolve({ port: address.port }))
        })
        client.on('error', reject)
      })
      server.on('error', reject)
    })
    expect(bound.port).toBeGreaterThan(0)
  })

  it('pins DSH and Alaya to the authorized commits', () => {
    const pins = JSON.parse(readFileSync(join(repoRoot, 'pins.json'), 'utf8')) as {
      dsh: { commit: string, version: string }
      alaya: { commit: string, protocolVersion: string, daemonVersion: string, unpublished: boolean }
    }
    expect(pins.dsh.commit).toBe('39163dd30f703a79079e2d2446545cff3c453738')
    expect(pins.dsh.version).toBe('0.2.2-rc.3')
    expect(pins.alaya.commit).toBe('15a435d17c88aad38b681d22e695a3ae09c137e7')
    expect(pins.alaya.protocolVersion).toBe('44.0.0')
    expect(pins.alaya.daemonVersion).toBe('0.3.11')
    expect(pins.alaya.unpublished).toBe(true)
  })
})
