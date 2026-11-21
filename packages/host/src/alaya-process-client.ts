import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { memoryRef, sourceRef, type MemoryRef } from '@exodus/protocol'
import { AlayaProtocolError, decodeSourceDisclosurePage, type SourceDisclosureTuple } from './alaya-codec-v2.ts'
import { botAlayaWorkspaceId, type AlayaGraphNeighborRaw, type AlayaProcessBridge, type AlayaRecallCandidate, type AlayaWorkspaceId } from './alaya-ports.ts'

const execFileAsync = promisify(execFile)
const DEFAULT_CALL_TIMEOUT_MS = 20_000
const DEFAULT_PROBE_TIMEOUT_MS = 15_000
const MAX_STDERR_TAIL_BYTES = 4096
const SCRUBBED_KEY_PREFIXES = ['ALAYA_', 'OFFICIAL_'] as const
const SCRUBBED_API_KEYS = new Set([
  'OPENAI_API_KEY', 'OPENAI_EMBEDDING_MODEL', 'OPENAI_EMBEDDING_PROVIDER_URL',
  'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
])

export class AlayaBridgeError extends Error {
  constructor(
    readonly kind: 'not_configured' | 'transport_error' | 'version_mismatch' | 'tool_error',
    message: string,
    readonly errorCode?: string,
  ) {
    super(message)
    this.name = 'AlayaBridgeError'
  }
}

export type AlayaProbeResult = {
  readonly ok: boolean
  readonly binaryPath: string
  readonly daemonVersion: string | null
  readonly protocolVersion: string | null
  readonly completedSteps: readonly string[]
  readonly checkedAt: string | null
  readonly reason: string | null
}

type JsonRpcPending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: NodeJS.Timeout
}

type SourceOpenTargetHint = {
  readonly root_kind: string
  readonly root_id: string
  readonly source_version: string
  readonly content_digest: string
  readonly evidence_object_id: string | null
}

export function detectAlayaBinaryPath(configuredPath?: string | null): string | null {
  const candidates = [
    configuredPath?.trim() || null,
    process.env.EXODUS_ALAYA_BIN?.trim() || null,
    join(homedir(), '.local', 'bin', 'alaya'),
    resolve(process.cwd(), '../Do-SOUL-Alaya/bin/alaya.mjs'),
    resolve(process.cwd(), '../../Do-SOUL-Alaya/bin/alaya.mjs'),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try { if (statSync(candidate).isFile()) return candidate } catch { /* try next */ }
  }
  return null
}

export function buildIsolatedAlayaEnv(isolatedDataRoot: string, workspaceDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SCRUBBED_API_KEYS.has(key) || SCRUBBED_KEY_PREFIXES.some(p => key.startsWith(p))) continue
    env[key] = value
  }
  // Never pass ALAYA_CONFIG_DIR; XDG_CONFIG_HOME + DATA_DIR isolate config and SQLite per workspace.
  delete env.ALAYA_CONFIG_DIR
  env.XDG_CONFIG_HOME = join(isolatedDataRoot, 'xdg-config')
  env.DATA_DIR = workspaceDir
  env.ALAYA_LOG_LEVEL = 'warn'
  return env
}

function readJsonFileVersion(pkgPath: string): string | null {
  try {
    if (!existsSync(pkgPath)) return null
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null
  } catch { return null }
}

export function readAlayaPackageVersions(binaryPath: string): { readonly daemonVersion: string | null, readonly protocolVersion: string | null } {
  try {
    const rootDir = dirname(dirname(realpathSync(binaryPath)))
    return {
      daemonVersion: readJsonFileVersion(join(rootDir, 'apps', 'core-daemon', 'package.json')),
      protocolVersion: readJsonFileVersion(join(rootDir, 'packages', 'protocol', 'package.json')),
    }
  } catch { return { daemonVersion: null, protocolVersion: null } }
}

function parseLastJsonLine(stdout: string): Record<string, unknown> {
  const candidate = stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('{') && l.endsWith('}')).at(-1)
  if (candidate === undefined) throw new AlayaBridgeError('transport_error', 'Alaya CLI returned no JSON payload on stdout')
  const parsed = JSON.parse(candidate) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AlayaBridgeError('transport_error', 'Alaya CLI JSON output must be an object')
  }
  return parsed as Record<string, unknown>
}

export async function probeAlayaBinary(binaryPath: string, isolatedDataRoot: string): Promise<AlayaProbeResult> {
  const versions = readAlayaPackageVersions(binaryPath)
  if (!existsSync(binaryPath)) {
    return { ok: false, binaryPath, ...versions, completedSteps: [], checkedAt: null, reason: `Alaya binary not found at ${binaryPath}` }
  }
  const probeDir = join(isolatedDataRoot, 'probe')
  mkdirSync(join(isolatedDataRoot, 'xdg-config'), { recursive: true })
  mkdirSync(probeDir, { recursive: true })
  try {
    const { stdout } = await execFileAsync(process.execPath, [binaryPath, 'status', '--json'], {
      cwd: probeDir,
      env: buildIsolatedAlayaEnv(isolatedDataRoot, probeDir),
      timeout: DEFAULT_PROBE_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    })
    const report = parseLastJsonLine(stdout)
    const daemon = report.daemon as { up?: unknown, completed_steps?: unknown } | undefined
    const completedSteps = Array.isArray(daemon?.completed_steps)
      ? daemon.completed_steps.filter((s): s is string => typeof s === 'string') : []
    const checkedAt = typeof report.checked_at === 'string' ? report.checked_at : null
    if (daemon?.up !== true) {
      return { ok: false, binaryPath, ...versions, completedSteps, checkedAt, reason: 'Alaya daemon status reported up=false' }
    }
    return { ok: true, binaryPath, ...versions, completedSteps, checkedAt, reason: null }
  } catch (error) {
    return { ok: false, binaryPath, ...versions, completedSteps: [], checkedAt: null, reason: error instanceof Error ? error.message : String(error) }
  }
}

class WorkspaceMcpSession {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, JsonRpcPending>()
  private readonly readyPromise: Promise<void>
  private stdoutBuffer = ''
  private stderrTail = ''
  private nextId = 1
  private closed = false

  constructor(
    readonly workspaceDir: string,
    binaryPath: string,
    isolatedDataRoot: string,
    onExit: () => void,
  ) {
    mkdirSync(join(isolatedDataRoot, 'xdg-config'), { recursive: true })
    mkdirSync(workspaceDir, { recursive: true })
    this.child = spawn(process.execPath, [binaryPath, 'mcp', 'stdio'], {
      cwd: workspaceDir,
      env: buildIsolatedAlayaEnv(isolatedDataRoot, workspaceDir),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', chunk => this.handleStdout(String(chunk)))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', chunk => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-MAX_STDERR_TAIL_BYTES)
    })
    this.child.once('error', error => this.failAll(new AlayaBridgeError('transport_error', error.message)))
    this.child.once('exit', (code, signal) => {
      this.closed = true
      onExit()
      const detail = this.stderrTail.trim()
      this.failAll(new AlayaBridgeError('transport_error',
        `Alaya MCP exited (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail.slice(-300)}` : ''}`))
    })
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
    while (true) {
      const nl = this.stdoutBuffer.indexOf('\n')
      if (nl === -1) break
      const line = this.stdoutBuffer.slice(0, nl).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1)
      if (!line) continue
      let parsed: { id?: unknown, result?: unknown, error?: { message?: unknown } }
      try { parsed = JSON.parse(line) as typeof parsed } catch { continue }
      if (typeof parsed.id !== 'number') continue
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
    if (this.closed) return Promise.reject(new AlayaBridgeError('transport_error', 'Alaya MCP session is closed'))
    const id = this.nextId++
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new AlayaBridgeError('transport_error', `Alaya MCP ${method} timed out after ${String(timeoutMs)}ms`))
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
    if (this.closed) return Promise.resolve()
    return new Promise<void>(resolveClose => {
      const timer = setTimeout(() => { if (!this.closed) this.child.kill('SIGKILL'); resolveClose() }, 2000)
      this.child.once('exit', () => { clearTimeout(timer); resolveClose() })
      try { this.child.stdin.end(); this.child.kill('SIGTERM') } catch { clearTimeout(timer); resolveClose() }
    })
  }
}

export type AlayaSubprocessBridgeConfig = {
  readonly enabled: boolean
  readonly binaryPath: string | null
  readonly dataDir: string
}

export class AlayaSubprocessBridge implements AlayaProcessBridge {
  private config: AlayaSubprocessBridgeConfig
  private readonly sessions = new Map<AlayaWorkspaceId, WorkspaceMcpSession>()
  private readonly sourceTargetHints = new Map<MemoryRef, SourceOpenTargetHint>()

  constructor(initial: AlayaSubprocessBridgeConfig) { this.config = initial }
  isEnabled(): boolean { return this.config.enabled && this.config.binaryPath !== null }
  getDataDir(): string { return this.config.dataDir }
  getBinaryPath(): string | null { return this.config.binaryPath }

  async reconfigure(next: AlayaSubprocessBridgeConfig): Promise<void> {
    if (next.binaryPath !== this.config.binaryPath || next.dataDir !== this.config.dataDir || !next.enabled) {
      await this.dispose()
    }
    this.config = next
  }

  private workspaceDir(workspaceId: AlayaWorkspaceId): string {
    return join(this.config.dataDir, 'workspaces', workspaceId)
  }

  private requireSession(workspaceId: AlayaWorkspaceId): WorkspaceMcpSession {
    if (!this.isEnabled() || this.config.binaryPath === null) {
      throw new AlayaBridgeError('not_configured', 'Alaya engine is not enabled')
    }
    const existing = this.sessions.get(workspaceId)
    if (existing !== undefined) return existing
    const created = new WorkspaceMcpSession(this.workspaceDir(workspaceId), this.config.binaryPath, this.config.dataDir, () => {
      if (this.sessions.get(workspaceId) === created) this.sessions.delete(workspaceId)
    })
    this.sessions.set(workspaceId, created)
    return created
  }

  async captureRound(input: Parameters<AlayaProcessBridge['captureRound']>[0]) {
    const out = await this.requireSession(input.workspaceId).callTool<{
      admitted_message_count: number
      replayed_message_count: number
      message_sources?: readonly { message_id: string, source: { source_id: string, root_id: string, content_digest: string, occurrence_id: string } }[]
    }>('soul.capture_host_session', {
      container: input.container,
      messages: input.messages.map(m => ({
        message_id: m.messageId, position: m.position, role: m.role, content: m.content, completeness: m.completeness, fidelity: m.fidelity,
      })),
      ...(input.closesTail !== undefined ? { closes_tail: input.closesTail } : {}),
    })
    return {
      admittedCount: out.admitted_message_count,
      replayedCount: out.replayed_message_count,
      messageSources: (out.message_sources ?? []).map(ms => ({
        messageId: ms.message_id, sourceId: ms.source.source_id, rootId: ms.source.root_id,
        contentDigest: ms.source.content_digest, occurrenceId: ms.source.occurrence_id,
      })),
    }
  }

  async recall(input: Parameters<AlayaProcessBridge['recall']>[0]) {
    const parsedContinuation = input.continuation != null ? JSON.parse(input.continuation) as unknown : undefined
    const out = await this.requireSession(input.workspaceId).callTool<{
      delivery_id?: string | null
      index?: { continuation?: unknown, completeness?: { logical_index?: string }, representation?: { disclosure_codec?: string } }
      results: readonly {
        object_id?: string
        target: { kind: 'memory_entry' | 'source_evidence', object_id?: string, root_kind?: string, root_id?: string, source_version?: string, content_digest?: string, evidence_object_id?: string | null }
        content_preview: string
        evidence_pointers: readonly string[]
        source_disclosure?: unknown
      }[]
    }>('soul.recall', {
      query: input.query,
      ...(input.maxResults !== undefined ? { max_results: input.maxResults } : {}),
      supports_source_evidence: true,
      supported_result_kinds: ['memory_entry', 'source_evidence'],
      ...(parsedContinuation !== undefined ? { continuation: parsedContinuation } : {}),
    })

    let disclosures: readonly (SourceDisclosureTuple | null)[]
    try { disclosures = decodeSourceDisclosurePage(out.results, out.index?.representation?.disclosure_codec) }
    catch (error) { throw error instanceof AlayaProtocolError ? new AlayaBridgeError(error.reason, error.message) : error }

    const items: AlayaRecallCandidate[] = out.results.map((row, idx) => {
      const ref = row.target.kind === 'memory_entry'
        ? memoryRef(row.object_id ?? row.target.object_id!)
        : memoryRef(`src:${row.target.root_kind ?? 'source_record'}:${row.target.root_id!}`)
      if (row.target.kind === 'source_evidence' && row.target.root_id && row.target.source_version && row.target.content_digest) {
        this.sourceTargetHints.set(ref, {
          root_kind: row.target.root_kind ?? 'source_record', root_id: row.target.root_id,
          source_version: row.target.source_version, content_digest: row.target.content_digest,
          evidence_object_id: row.target.evidence_object_id ?? null,
        })
      }
      return {
        workspaceId: input.workspaceId,
        memoryRef: ref,
        excerpt: row.content_preview,
        updatedAt: parseDisclosureTimestamp(disclosures[idx] ?? null),
        sourceRefs: row.evidence_pointers.map(sourceRef),
        deliveryId: out.delivery_id ?? null,
        originGroup: row.target.kind === 'source_evidence'
          ? 'user_stated' : input.workspaceId.startsWith('exodus_room_') ? 'shared_knowledge' : 'bot_understanding',
      }
    })
    const nextCont = out.index?.continuation
    const logical = out.index?.completeness?.logical_index
    const completeness: 'complete' | 'partial' | 'unknown' = logical === 'complete'
      ? 'complete'
      : logical === 'partial' || logical === 'open' ? 'partial' : 'unknown'
    return {
      deliveryId: out.delivery_id ?? null,
      items,
      continuation: nextCont == null ? null : JSON.stringify(nextCont),
      completeness,
    }
  }

  async openPointer(input: Parameters<AlayaProcessBridge['openPointer']>[0]) {
    const hint = this.sourceTargetHints.get(memoryRef(input.memoryId))
    try {
      const out = await this.requireSession(input.workspaceId).callTool<{
        content: { content: string | null, gist?: string | null, excerpt?: string | null, evidence_refs: readonly string[] }
      }>('soul.open_pointer', hint !== undefined ? { source_target: hint } : { object_id: input.memoryId })
      return { body: out.content.content ?? out.content.excerpt ?? out.content.gist ?? '', updatedAt: null, evidenceRefs: out.content.evidence_refs ?? [] }
    } catch (error) {
      if (error instanceof AlayaBridgeError && error.errorCode === 'NOT_FOUND') return null
      throw error
    }
  }

  async exploreGraph(input: Parameters<AlayaProcessBridge['exploreGraph']>[0]): Promise<readonly AlayaGraphNeighborRaw[]> {
    const out = await this.requireSession(input.workspaceId).callTool<{
      neighbors: readonly { memory_id: string, edge_type: string, direction: 'inbound' | 'outbound', edge_id: string }[]
    }>('soul.explore_graph', { memory_id: input.memoryId, direction: 'both' })
    return out.neighbors.map(n => ({ memoryId: n.memory_id, edgeType: n.edge_type, direction: n.direction, edgeId: n.edge_id }))
  }

  async reportContextUsage(input: Parameters<AlayaProcessBridge['reportContextUsage']>[0]): Promise<void> {
    await this.requireSession(input.workspaceId).callTool('soul.report_context_usage', {
      delivery_id: input.deliveryId,
      usage_state: input.usageState,
      ...(input.usedObjectIds && input.usedObjectIds.length > 0 ? { used_object_ids: input.usedObjectIds } : {}),
    })
  }

  proposeAndAcceptCorrection(input: Parameters<AlayaProcessBridge['proposeAndAcceptCorrection']>[0]) {
    return this.proposeAndAcceptUpdate(input.workspaceId, input.memoryId, { content: input.correctedText }, input.reason)
  }

  proposeAndAcceptRetire(input: Parameters<AlayaProcessBridge['proposeAndAcceptRetire']>[0]) {
    return this.proposeAndAcceptUpdate(input.workspaceId, input.memoryId, { retention_state: 'tombstoned' }, input.reason)
  }

  private async proposeAndAcceptUpdate(
    workspaceId: AlayaWorkspaceId,
    memoryId: string,
    proposedChanges: Record<string, unknown>,
    reason: string,
  ): Promise<{ readonly accepted: boolean, readonly reason?: string }> {
    const proposed = await this.requireSession(workspaceId).callTool<{ proposal_id: string, status: 'created' | 'rejected' }>(
      'soul.propose_memory_update',
      { target_object_id: memoryId, operation: 'memory_update', proposed_changes: proposedChanges, reason },
    )
    if (proposed.status !== 'created') return { accepted: false, reason: 'proposal_rejected' }
    if (!this.isEnabled() || this.config.binaryPath === null) return { accepted: false, reason: 'alaya_not_configured' }
    // Release the workspace daemon/temporal lock held by mcp stdio before invoking CLI review accept.
    const active = this.sessions.get(workspaceId)
    if (active !== undefined) {
      this.sessions.delete(workspaceId)
      await active.close()
    }
    const wsDir = this.workspaceDir(workspaceId)
    const { stdout } = await execFileAsync(
      process.execPath,
      [this.config.binaryPath, 'review', 'accept', proposed.proposal_id, '--reviewer', 'exodus-owner', '--reason', reason, '--json'],
      { cwd: wsDir, env: buildIsolatedAlayaEnv(this.config.dataDir, wsDir), timeout: DEFAULT_CALL_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    )
    const state = parseLastJsonLine(stdout).resolution_state
    return state === 'accepted' || state === 'auto_applied'
      ? { accepted: true }
      : { accepted: false, reason: `proposal_resolution_${String(state ?? 'unknown')}` }
  }

  async purgeBotPrivateWorkspace(botId: string): Promise<{ readonly purged: boolean, readonly detail: string }> {
    const workspaceId = botAlayaWorkspaceId(botId)
    const active = this.sessions.get(workspaceId)
    if (active !== undefined) { this.sessions.delete(workspaceId); await active.close() }
    const wsDir = this.workspaceDir(workspaceId)
    rmSync(wsDir, { recursive: true, force: true })
    return { purged: !existsSync(wsDir), detail: `purged isolated workspace ${workspaceId}` }
  }

  async dispose(): Promise<void> {
    const active = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(active.map(session => session.close()))
  }
}

function parseDisclosureTimestamp(tuple: SourceDisclosureTuple | null): number | null {
  if (tuple === null) return null
  const sourceTime = tuple[5]
  if (sourceTime && sourceTime.kind === 'known' && typeof sourceTime.at === 'string') {
    const ms = Date.parse(sourceTime.at)
    if (Number.isFinite(ms) && ms >= 0) return ms
  }
  const evalMs = Date.parse(tuple[4])
  return Number.isFinite(evalMs) && evalMs >= 0 ? evalMs : null
}
