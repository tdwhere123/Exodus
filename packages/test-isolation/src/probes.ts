import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createConnection, createServer } from 'node:net'
import { isDeniedEnvName } from './policy.ts'

export class IsolationProbeError extends Error {
  readonly code = 'EXODUS_ISOLATION_PROBE_FAILED'
}

function fail(message: string): never {
  throw new IsolationProbeError(message)
}

function mustBeInsideSandbox(absPath: string, sandboxRoot: string, label: string): void {
  if (absPath !== sandboxRoot && !absPath.startsWith(`${sandboxRoot}/`)) {
    fail(`${label} escaped the sandbox: ${absPath}`)
  }
}

function parseTcpCanary(value: string): { host: string, port: number } {
  const sep = value.lastIndexOf(':')
  const host = value.slice(0, sep)
  const port = Number(value.slice(sep + 1))
  if (host !== '127.0.0.1' || !Number.isInteger(port) || port <= 0) {
    fail('EXODUS_HOST_TCP_CANARY must be 127.0.0.1:<port>')
  }
  return { host, port }
}

function connectMustFail(options: { host: string, port: number } | { path: string }, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = 'path' in options
      ? createConnection({ path: options.path })
      : createConnection({ host: options.host, port: options.port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new IsolationProbeError(`${label} neither refused nor connected`))
    }, 400)
    socket.on('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      reject(new IsolationProbeError(`${label} is reachable from the sandbox`))
    })
    socket.on('error', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function assertOwnedLoopback(): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new IsolationProbeError('owned loopback bind failed'))
        return
      }
      const client = createConnection({ host: '127.0.0.1', port: address.port }, () => {
        client.end()
        server.close(() => resolve())
      })
      client.on('error', (error) => {
        server.close()
        reject(error)
      })
    })
  })
}

export async function runIsolationProbes(): Promise<void> {
  const sandboxRoot = process.env.EXODUS_SANDBOX
  const tcpCanary = process.env.EXODUS_HOST_TCP_CANARY
  const udsCanary = process.env.EXODUS_HOST_UDS_CANARY
  if (sandboxRoot === undefined || sandboxRoot.length === 0) fail('missing EXODUS_SANDBOX')
  if (tcpCanary === undefined || udsCanary === undefined) fail('missing host canary endpoints')
  let pid1 = ''
  try {
    pid1 = readFileSync('/proc/1/comm', 'utf8').trim()
  } catch (error) {
    fail(`cannot read /proc/1/comm: ${String(error)}`)
  }
  if (pid1 !== 'bwrap') fail(`pid 1 is ${pid1}, expected bwrap`)
  mustBeInsideSandbox(homedir(), sandboxRoot, 'HOME')
  for (const key of ['DSH_HOME', 'TMPDIR', 'XDG_CONFIG_HOME'] as const) {
    const value = process.env[key]
    if (value === undefined) fail(`missing ${key}`)
    mustBeInsideSandbox(value, sandboxRoot, key)
  }
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && isDeniedEnvName(name)) {
      fail(`secret-like environment variable leaked into the sandbox: ${name}`)
    }
  }
  await connectMustFail(parseTcpCanary(tcpCanary), 'host TCP canary')
  await connectMustFail({ path: udsCanary }, 'host UDS canary')
  await assertOwnedLoopback()
}
