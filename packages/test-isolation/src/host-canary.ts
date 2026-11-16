import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:net'
import { once } from 'node:events'

export type HostCanaries = {
  readonly tcpHost: string
  readonly tcpPort: number
  readonly udsPath: string
  close(): void
}

async function listenTcp(): Promise<{ server: Server, port: number }> {
  const server = createServer()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  } catch (error) {
    server.close()
    throw error
  }
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('host TCP canary did not bind 127.0.0.1')
  }
  return { server, port: address.port }
}

async function listenUds(): Promise<{ server: Server, path: string, dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'exodus-uds-'))
  const path = join(dir, 'canary.sock')
  const server = createServer()
  try {
    server.listen(path)
    await once(server, 'listening')
  } catch (error) {
    server.close()
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return { server, path, dir }
}

export async function listenHostCanaries(): Promise<HostCanaries> {
  const tcp = await listenTcp()
  try {
    const uds = await listenUds()
    return {
      tcpHost: '127.0.0.1',
      tcpPort: tcp.port,
      udsPath: uds.path,
      close() {
        tcp.server.close()
        uds.server.close()
        rmSync(uds.dir, { recursive: true, force: true })
      },
    }
  } catch (error) {
    tcp.server.close()
    throw error
  }
}
