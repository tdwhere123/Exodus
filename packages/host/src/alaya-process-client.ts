import { existsSync, rmSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { memoryRef, sourceRef, type MemoryRef } from '@exodus/protocol'
import { AlayaProtocolError, decodeSourceDisclosurePage, type SourceDisclosureTuple } from './alaya-codec-v2.ts'
import { WorkspaceMcpSession } from './alaya-mcp-session.ts'
import { AlayaBridgeError, runAlayaCli } from './alaya-process-runtime.ts'
import { botAlayaWorkspaceId, type AlayaGraphNeighborRaw, type AlayaProcessBridge, type AlayaRecallCandidate, type AlayaWorkspaceId } from './alaya-ports.ts'
import { alayaWorkspacePath, checkAlayaDatabase, checkedAlayaDirectory } from './alaya-runtime-paths.ts'

export { AlayaBridgeError } from './alaya-process-runtime.ts'

type SourceOpenTargetHint = {
  readonly root_kind: string
  readonly root_id: string
  readonly source_version: string
  readonly content_digest: string
  readonly evidence_object_id: string | null
}

export type AlayaSubprocessBridgeConfig = {
  readonly enabled: boolean
  readonly binaryPath: string | null
  readonly dataDir: string
}

type Storage = 'live' | 'import'
type PhysicalWorkspace = `${AlayaWorkspaceId}:${Storage}`
type RecallInput = Parameters<AlayaProcessBridge['recall']>[0]
type RecallCursor = { workspaceId: AlayaWorkspaceId, storage: Storage, upstream: unknown }

function recallCursor(input: RecallInput): RecallCursor {
  if (input.continuation == null) return { workspaceId: input.workspaceId, storage: 'live', upstream: null }
  if (input.continuation.length > 64 * 1024) throw new AlayaBridgeError('tool_error', 'Alaya continuation is too large')
  const cursor = JSON.parse(input.continuation) as Partial<RecallCursor> | null
  if (cursor?.workspaceId !== input.workspaceId || (cursor.storage !== 'live' && cursor.storage !== 'import')) {
    throw new AlayaBridgeError('tool_error', 'Alaya continuation belongs to a different scope')
  }
  return { workspaceId: input.workspaceId, storage: cursor.storage, upstream: cursor.upstream ?? null }
}

export class AlayaSubprocessBridge implements AlayaProcessBridge {
  private config: AlayaSubprocessBridgeConfig
  private readonly sessions = new Map<PhysicalWorkspace, WorkspaceMcpSession>()
  private readonly sourceTargetHints = new Map<PhysicalWorkspace, Map<MemoryRef, SourceOpenTargetHint>>()
  private readonly deliveryStorage = new Map<string, PhysicalWorkspace>()
  private readonly updating = new Map<AlayaWorkspaceId, Promise<unknown>>()
  private readonly purged = new Set<AlayaWorkspaceId>()
  private closed = false

  constructor(initial: AlayaSubprocessBridgeConfig) { this.config = initial }
  isEnabled(): boolean { return !this.closed && this.config.enabled && this.config.binaryPath !== null }
  getDataDir(): string { return this.config.dataDir }
  getBinaryPath(): string | null { return this.config.binaryPath }

  async reconfigure(next: AlayaSubprocessBridgeConfig): Promise<void> {
    if (this.closed) throw new AlayaBridgeError('not_configured', 'Alaya bridge is closed')
    if (next.binaryPath !== this.config.binaryPath || next.dataDir !== this.config.dataDir || !next.enabled) {
      this.config = { ...this.config, enabled: false }
      await this.stopSessions()
    }
    this.config = next
  }

  private workspaceDir(workspaceId: AlayaWorkspaceId, storage: Storage): string {
    const path = alayaWorkspacePath(this.config.dataDir, workspaceId, storage === 'import')
    const directory = checkedAlayaDirectory(dirname(path), basename(path))
    checkAlayaDatabase(directory)
    return directory
  }

  private requireSession(workspaceId: AlayaWorkspaceId, storage: Storage = 'live'): WorkspaceMcpSession {
    if (!this.isEnabled() || this.config.binaryPath === null) {
      throw new AlayaBridgeError('not_configured', 'Alaya engine is not enabled')
    }
    if (this.purged.has(workspaceId) || this.updating.has(workspaceId)) {
      throw new AlayaBridgeError('transport_error', 'Alaya workspace is unavailable during maintenance')
    }
    const key = `${workspaceId}:${storage}` as const
    const existing = this.sessions.get(key)
    if (existing !== undefined) return existing
    const created = new WorkspaceMcpSession(this.workspaceDir(workspaceId, storage), this.config.binaryPath, this.config.dataDir, () => {
      if (this.sessions.get(key) === created) this.sessions.delete(key)
    })
    this.sessions.set(key, created)
    return created
  }

  async captureRound(input: Parameters<AlayaProcessBridge['captureRound']>[0]) {
    // Keep the user's imported source corpus outside Bot-private deletion
    // while granting access through that Bot's logical workspace.
    const storage = input.container.scope === 'exodus_import' ? 'import' : 'live'
    const out = await this.requireSession(input.workspaceId, storage).callTool<{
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

  async recall(input: RecallInput): ReturnType<AlayaProcessBridge['recall']> {
    let cursor = recallCursor(input)
    const maxResults = input.maxResults ?? 10
    const first = await this.recallWorkspace(input, cursor)
    const items = [...first.items]
    let { deliveryId, continuation, completeness } = first
    if (cursor.storage === 'live' && continuation === null && existsSync(this.workspaceDir(input.workspaceId, 'import'))) {
      cursor = { workspaceId: input.workspaceId, storage: 'import', upstream: null }
      if (items.length >= maxResults) {
        return { items, deliveryId, continuation: JSON.stringify(cursor), completeness: 'partial' }
      }
      const imported = await this.recallWorkspace({ ...input, maxResults: maxResults - items.length }, cursor)
      if (items.length > 0 && imported.items.length > 0) deliveryId = null
      else if (items.length === 0) deliveryId = imported.deliveryId
      items.push(...imported.items)
      continuation = imported.continuation
      if (completeness === 'complete') completeness = imported.completeness
    }
    return { items, deliveryId, completeness, continuation: continuation == null ? null
      : JSON.stringify({ ...cursor, upstream: continuation }) }
  }

  private async recallWorkspace(input: RecallInput, cursor: RecallCursor) {
    if (!existsSync(this.workspaceDir(input.workspaceId, cursor.storage))) {
      return { deliveryId: null, items: [], continuation: null, completeness: 'complete' as const }
    }
    const out = await this.requireSession(input.workspaceId, cursor.storage).callTool<{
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
      protocol_version: 1,
      supports_source_evidence: true,
      supported_result_kinds: ['memory_entry', 'source_evidence'],
      ...(cursor.upstream !== null ? { continuation: cursor.upstream } : {}),
    })

    let disclosures: readonly (SourceDisclosureTuple | null)[]
    try { disclosures = decodeSourceDisclosurePage(out.results, out.index?.representation?.disclosure_codec) }
    catch (error) { throw error instanceof AlayaProtocolError ? new AlayaBridgeError(error.reason, error.message) : error }

    const items: AlayaRecallCandidate[] = out.results.map((row, idx) => {
      const id = row.target.kind === 'memory_entry' ? row.object_id ?? row.target.object_id : row.target.root_id
      if (typeof id !== 'string' || id.length === 0 || typeof row.content_preview !== 'string') {
        throw new AlayaBridgeError('transport_error', 'Alaya Recall returned an invalid target')
      }
      const ref = row.target.kind === 'memory_entry'
        ? memoryRef(id)
        : memoryRef(`src:${row.target.root_kind ?? 'source_record'}:${id}`)
      if (row.target.kind === 'source_evidence' && row.target.root_id && row.target.source_version && row.target.content_digest) {
        const key = `${input.workspaceId}:${cursor.storage}` as const
        const hints = this.sourceTargetHints.get(key) ?? new Map()
        this.sourceTargetHints.set(key, hints)
        if (hints.size >= 2048) hints.delete(hints.keys().next().value!)
        hints.set(ref, {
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
        sourceRefs: (row.target.kind === 'source_evidence' && row.target.root_id
          ? [row.target.root_id] : row.evidence_pointers ?? []).map(sourceRef),
        deliveryId: out.delivery_id ?? null,
        originGroup: row.target.kind === 'source_evidence'
          ? 'user_stated' : input.workspaceId.startsWith('exodus_room_') ? 'shared_knowledge' : 'bot_understanding',
      }
    })
    const nextCont = out.index?.continuation
    if (out.delivery_id != null) {
      if (this.deliveryStorage.size >= 2048) this.deliveryStorage.delete(this.deliveryStorage.keys().next().value!)
      this.deliveryStorage.set(out.delivery_id, `${input.workspaceId}:${cursor.storage}`)
    }
    const logical = out.index?.completeness?.logical_index
    const completeness: 'complete' | 'partial' | 'unknown' = logical === 'complete'
      ? 'complete'
      : logical === 'partial' || logical === 'open' ? 'partial' : 'unknown'
    return {
      deliveryId: out.delivery_id ?? null,
      items,
      continuation: nextCont ?? null,
      completeness,
    }
  }

  async openPointer(input: Parameters<AlayaProcessBridge['openPointer']>[0]) {
    return (await this.findPointer(input))?.pointer ?? null
  }

  private async findPointer(input: Parameters<AlayaProcessBridge['openPointer']>[0]) {
    for (const storage of ['live', 'import'] as const) {
      const pointer = await this.openWorkspacePointer(input, storage)
      if (pointer !== null) return { pointer, storage }
    }
    return null
  }

  private async openWorkspacePointer(input: Parameters<AlayaProcessBridge['openPointer']>[0], storage: Storage) {
    if (!existsSync(this.workspaceDir(input.workspaceId, storage))) return null
    const hint = this.sourceTargetHints.get(`${input.workspaceId}:${storage}`)?.get(memoryRef(input.memoryId))
    if (input.memoryId.startsWith('src:') && hint === undefined) return null
    try {
      const out = await this.requireSession(input.workspaceId, storage).callTool<{
        content: { content: string | null, gist?: string | null, excerpt?: string | null, evidence_refs: readonly string[] }
      }>('soul.open_pointer', hint !== undefined ? { source_target: hint } : { object_id: input.memoryId })
      return { body: out.content.content ?? out.content.excerpt ?? out.content.gist ?? '', updatedAt: null,
        evidenceRefs: hint === undefined ? out.content.evidence_refs ?? [] : [hint.root_id] }
    } catch (error) {
      if (error instanceof AlayaBridgeError && error.errorCode === 'NOT_FOUND') return null
      throw error
    }
  }

  async exploreGraph(input: Parameters<AlayaProcessBridge['exploreGraph']>[0]): Promise<readonly AlayaGraphNeighborRaw[]> {
    const target = await this.findPointer(input)
    if (target === null) return []
    const out = await this.requireSession(input.workspaceId, target.storage).callTool<{
      neighbors: readonly { memory_id: string, edge_type: string, direction: 'inbound' | 'outbound', edge_id: string }[]
    }>('soul.explore_graph', { memory_id: input.memoryId, direction: 'both' })
    return out.neighbors.map(n => ({ memoryId: n.memory_id, edgeType: n.edge_type, direction: n.direction, edgeId: n.edge_id }))
  }

  async reportContextUsage(input: Parameters<AlayaProcessBridge['reportContextUsage']>[0]): Promise<void> {
    const storage = this.deliveryStorage.get(input.deliveryId)
    if (storage !== `${input.workspaceId}:live` && storage !== `${input.workspaceId}:import`) {
      throw new AlayaBridgeError('tool_error', 'Alaya delivery is outside this workspace')
    }
    await this.requireSession(input.workspaceId, storage === `${input.workspaceId}:import` ? 'import' : 'live').callTool('soul.report_context_usage', {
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
    const target = await this.findPointer({ workspaceId, memoryId })
    if (target === null) return { accepted: false, reason: 'memory_not_found' }
    const session = this.requireSession(workspaceId, target.storage)
    const operation = this.updateMemory(session, this.workspaceDir(workspaceId, target.storage), memoryId, proposedChanges, reason)
    this.updating.set(workspaceId, operation)
    try { return await operation }
    finally { this.updating.delete(workspaceId) }
  }

  private async updateMemory(
    session: WorkspaceMcpSession,
    wsDir: string,
    memoryId: string,
    proposedChanges: Record<string, unknown>,
    reason: string,
  ): Promise<{ readonly accepted: boolean, readonly reason?: string }> {
    const config = this.config
    const proposed = await session.callTool<{ proposal_id: string, status: 'created' | 'rejected' }>(
      'soul.propose_memory_update',
      { target_object_id: memoryId, operation: 'memory_update', proposed_changes: proposedChanges, reason },
    )
    if (proposed.status !== 'created') return { accepted: false, reason: 'proposal_rejected' }
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(proposed.proposal_id)) {
      throw new AlayaBridgeError('transport_error', 'Alaya returned an invalid proposal identity')
    }
    await session.close()
    const report = await runAlayaCli(
      config.binaryPath!, ['review', 'accept', proposed.proposal_id, '--reviewer', 'exodus-owner', '--json'],
      config.dataDir, wsDir,
    )
    const state = report.resolution_state
    return state === 'accepted' || state === 'auto_applied'
      ? { accepted: true }
      : { accepted: false, reason: `proposal_resolution_${String(state ?? 'unknown')}` }
  }

  async purgeBotPrivateWorkspace(botId: string, dataDir = this.config.dataDir): Promise<{ readonly purged: boolean, readonly detail: string }> {
    const workspaceId = botAlayaWorkspaceId(botId)
    this.purged.add(workspaceId)
    await this.updating.get(workspaceId)?.catch(() => undefined)
    for (const storage of ['live', 'import'] as const) {
      const key = `${workspaceId}:${storage}` as const
      const session = this.sessions.get(key)
      if (session !== undefined) await session.close()
      this.sourceTargetHints.delete(key)
    }
    const wsDir = alayaWorkspacePath(dataDir, workspaceId)
    rmSync(wsDir, { recursive: true, force: true })
    return { purged: !existsSync(wsDir), detail: `purged isolated workspace ${workspaceId}` }
  }

  private async stopSessions(): Promise<void> {
    await Promise.allSettled(this.updating.values())
    const active = [...this.sessions.values()]
    this.sessions.clear()
    this.sourceTargetHints.clear()
    this.deliveryStorage.clear()
    await Promise.all(active.map(session => session.close()))
  }

  async dispose(): Promise<void> {
    this.closed = true
    await this.stopSessions()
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
