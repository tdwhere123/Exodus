import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { AlayaBridgeError, alayaCommand, buildIsolatedAlayaEnv, DEFAULT_CALL_TIMEOUT_MS } from './alaya-process-runtime.ts'
import { checkedAlayaDirectory } from './alaya-runtime-paths.ts'

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

type JsonRpcPending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: NodeJS.Timeout
}

export class WorkspaceMcpSession {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, JsonRpcPending>()
  private readonly readyPromise: Promise<void>
  private stdoutBuffer = ''
  private nextId = 1
  private closed = false
  private readonly childClosed: Promise<void>
  private closing: Promise<void> | undefined

  constructor(
    readonly workspaceDir: string,
    binaryPath: string,
    isolatedDataRoot: string,
    onExit: () => void,
  ) {
    const command = alayaCommand(binaryPath, ['mcp', 'stdio'])
    mkdirSync(checkedAlayaDirectory(isolatedDataRoot, 'xdg-config'), { recursive: true, mode: 0o700 })
    mkdirSync(workspaceDir, { recursive: true, mode: 0o700 })
    this.child = spawn(command.command, command.args, {
      cwd: workspaceDir,
      env: buildIsolatedAlayaEnv(isolatedDataRoot, workspaceDir),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', chunk => this.handleStdout(String(chunk)))
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.failAll(new AlayaBridgeError('transport_error', 'Alaya MCP input closed')))
    this.child.once('error', () => this.failAll(new AlayaBridgeError('transport_error', 'Alaya MCP could not start')))
    this.childClosed = new Promise(resolve => this.child.once('close', (code, signal) => {
      this.closed = true
      onExit()
      this.failAll(new AlayaBridgeError('transport_error',
        `Alaya MCP exited (code=${String(code)}, signal=${String(signal)})`))
      resolve()
    }))
    this.readyPromise = this.handshake()
  }

  private async handshake(): Promise<void> {
    await this.sendRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'exodus-host', version: '0.1.0' },
    })
    if (this.closed) throw new AlayaBridgeError('transport_error', 'Alaya MCP stdio closed during initialize')
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    if (this.stdoutBuffer.length > MAX_RESPONSE_BYTES) {
      void this.close()
      return
    }
    while (true) {
      const nl = this.stdoutBuffer.indexOf('\n')
      if (nl === -1) break
      const line = this.stdoutBuffer.slice(0, nl).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1)
      if (!line) continue
      let parsed: { id?: unknown, result?: unknown, error?: { message?: unknown } }
      try { parsed = JSON.parse(line) as typeof parsed } catch { continue }
      if (parsed === null || typeof parsed !== 'object' || typeof parsed.id !== 'number') continue
      const waiter = this.pending.get(parsed.id)
      if (!waiter) continue
      this.pending.delete(parsed.id)
      clearTimeout(waiter.timer)
      if (parsed.error !== undefined) waiter.reject(new AlayaBridgeError('transport_error', String(parsed.error.message ?? 'JSON-RPC error')))
      else waiter.resolve(parsed.result)
    }
  }

  private failAll(error: Error): void {
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
      this.pending.delete(id)
    }
  }

  private sendRequest(method: string, params: Record<string, unknown>, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.closed || this.closing !== undefined) return Promise.reject(new AlayaBridgeError('transport_error', 'Alaya MCP session is closed'))
    const id = this.nextId++
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        rejectPromise(new AlayaBridgeError('transport_error', `Alaya MCP ${method} timed out after ${String(timeoutMs)}ms`))
        void this.close()
      }, timeoutMs)
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    await this.readyPromise
    const result = await this.sendRequest('tools/call', { name, arguments: args }) as {
      isError?: boolean
      structuredContent?: { ok?: boolean, output?: T, error?: { code?: string, message?: string } }
    } | undefined
    const structured = result?.structuredContent
    if (result?.isError || structured?.ok === false) {
      throw new AlayaBridgeError('tool_error', structured?.error?.message ?? `Alaya tool ${name} failed`, structured?.error?.code)
    }
    if (structured?.ok !== true || structured.output === undefined) {
      throw new AlayaBridgeError('transport_error', `Alaya tool ${name} returned invalid structuredContent`)
    }
    return structured.output
  }

  close(): Promise<void> {
    if (this.closed) return this.childClosed
    if (this.closing !== undefined) return this.closing
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 2000)
    this.closing = this.childClosed.finally(() => clearTimeout(timer))
    this.failAll(new AlayaBridgeError('transport_error', 'Alaya MCP session is closing'))
    this.child.stdin.end()
    this.child.kill('SIGTERM')
    return this.closing
  }
}
