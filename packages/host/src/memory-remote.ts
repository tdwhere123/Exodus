import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  MEMORY_RPC_METHODS, memoryRef, parseContextDeliveryView, parseConversationViewRef,
  parseExternalSourceView, parseGovernanceAction, parseGraphSlice, parseMemoryDetailView,
  parseMemoryEngineStatusView, parseMemoryPage, parseMemoryScope, parseSaveMemoryEngineConfigRequest,
  parseSurfaceReceipt, parseSurfaceResult, requestId, sourceRef,
  type ContextDeliveryView, type ConversationViewRef, type ExternalSourceView, type GovernanceAction,
  type GraphNodeView, type GraphSlice, type MemoryDetailView, type MemoryEngineStatusView,
  type MemoryItemView, type MemoryPage, type MemoryRef, type MemoryRpcMethod, type MemoryScope,
  type RequestId, type SaveMemoryEngineConfigRequest, type SourceRef, type SurfaceReceipt, type SurfaceResult,
} from '@exodus/protocol'
import { GOVERNANCE_CAPABILITY_REASONS, governanceCapabilitiesView, mapAlayaEdgeToRelationEdge } from './alaya-codec-v2.ts'
import type { AlayaEngineController } from './alaya-engine-controller.ts'
import {
  digestGovernancePayload, isRetiredMemory, readMemoryWorkspaceEntry, readStoredGovernanceReceipt, retireMemory,
  upsertMemoryWorkspaceEntry, writeStoredGovernanceReceipt,
} from './alaya-engine-schema.ts'
import { authorizeAlayaMemory, ownerMemoryCaller, scopeForAlayaWorkspace } from './alaya-memory-access.ts'
import { advanceAlayaGrantVersion, currentAlayaGrantVersion } from './alaya-source-access.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaAclKernel, type AlayaWorkspaceId } from './alaya-ports.ts'
import { AlayaBridgeError } from './alaya-process-client.ts'
import { listBots } from './identity.ts'
import { listRooms } from './rooms.ts'
import type { HostStore } from './store.ts'

export type MemoryRemoteOptions = {
  readonly store: HostStore
  readonly controller: AlayaEngineController
  readonly acl: AlayaAclKernel
  readonly ready?: Promise<void>
}

type MemoryRpcRequests = {
  getEngineStatus: Record<string, never>
  detectEngine: Record<string, never>
  saveEngineConfig: SaveMemoryEngineConfigRequest
  listRecent: { readonly scope: MemoryScope, readonly limit: number }
  search: { readonly scope: MemoryScope, readonly query: string, readonly continuation: string | null }
  getDetail: { readonly memoryRef: MemoryRef }
  getGraph: { readonly scope: MemoryScope, readonly focus: MemoryRef | null }
  getSource: { readonly scope: MemoryScope, readonly sourceRef: SourceRef }
  getContextDelivery: { readonly view: ConversationViewRef }
  submitGovernance: {
    readonly requestId: RequestId
    readonly memoryRef: MemoryRef
    readonly action: GovernanceAction
    readonly note?: string
    readonly correction?: { readonly correctedText: string }
  }
}

function asPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} must be an object`)
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new Error(`${label} must be a plain object`)
  return value as Record<string, unknown>
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed)
  for (const key of Object.keys(obj)) if (!set.has(key)) throw new Error(`undeclared field ${key}`)
}

function requireNonEmptyStr(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

function parseMemoryRpcRequest<M extends MemoryRpcMethod>(method: M, value: unknown): MemoryRpcRequests[M] {
  const obj = asPlainObject(value, `exodus-memory/${method} request`)
  switch (method) {
    case 'getEngineStatus':
    case 'detectEngine':
      assertOnlyKeys(obj, [])
      return {} as MemoryRpcRequests[M]
    case 'saveEngineConfig':
      return parseSaveMemoryEngineConfigRequest(obj) as MemoryRpcRequests[M]
    case 'listRecent': {
      assertOnlyKeys(obj, ['scope', 'limit'])
      if (typeof obj.limit !== 'number' || !Number.isSafeInteger(obj.limit) || obj.limit < 1 || obj.limit > 200) {
        throw new Error('limit must be an integer between 1 and 200')
      }
      return { scope: parseMemoryScope(obj.scope), limit: obj.limit } as MemoryRpcRequests[M]
    }
    case 'search': {
      assertOnlyKeys(obj, ['scope', 'query', 'continuation'])
      if (typeof obj.query !== 'string') throw new Error('query must be a string')
      return {
        scope: parseMemoryScope(obj.scope),
        query: obj.query,
        continuation: obj.continuation === null ? null : requireNonEmptyStr(obj.continuation, 'continuation'),
      } as MemoryRpcRequests[M]
    }
    case 'getDetail':
      assertOnlyKeys(obj, ['memoryRef'])
      return { memoryRef: memoryRef(requireNonEmptyStr(obj.memoryRef, 'memoryRef')) } as MemoryRpcRequests[M]
    case 'getGraph':
      assertOnlyKeys(obj, ['scope', 'focus'])
      return {
        scope: parseMemoryScope(obj.scope),
        focus: obj.focus === null ? null : memoryRef(requireNonEmptyStr(obj.focus, 'focus')),
      } as MemoryRpcRequests[M]
    case 'getSource':
      assertOnlyKeys(obj, ['scope', 'sourceRef'])
      return {
        scope: parseMemoryScope(obj.scope),
        sourceRef: sourceRef(requireNonEmptyStr(obj.sourceRef, 'sourceRef')),
      } as MemoryRpcRequests[M]
    case 'getContextDelivery':
      assertOnlyKeys(obj, ['view'])
      return { view: parseConversationViewRef(obj.view) } as MemoryRpcRequests[M]
    case 'submitGovernance': {
      assertOnlyKeys(obj, ['requestId', 'memoryRef', 'action', 'note', 'correction'])
      const note = obj.note === undefined ? undefined : requireNonEmptyStr(obj.note, 'note')
      let correction: { readonly correctedText: string } | undefined
      if (obj.correction !== undefined) {
        const corrObj = asPlainObject(obj.correction, 'correction')
        assertOnlyKeys(corrObj, ['correctedText'])
        correction = { correctedText: requireNonEmptyStr(corrObj.correctedText, 'correctedText') }
      }
      return {
        requestId: requestId(requireNonEmptyStr(obj.requestId, 'requestId')),
        memoryRef: memoryRef(requireNonEmptyStr(obj.memoryRef, 'memoryRef')),
        action: parseGovernanceAction(obj.action),
        ...(note !== undefined ? { note } : {}),
        ...(correction !== undefined ? { correction } : {}),
      } as MemoryRpcRequests[M]
    }
  }
}

const resultParsers = {
  getEngineStatus: parseSurfaceResult(parseMemoryEngineStatusView),
  detectEngine: parseSurfaceResult(parseMemoryEngineStatusView),
  saveEngineConfig: parseSurfaceResult(parseMemoryEngineStatusView),
  listRecent: parseSurfaceResult(parseMemoryPage),
  search: parseSurfaceResult(parseMemoryPage),
  getDetail: parseSurfaceResult(parseMemoryDetailView),
  getGraph: parseSurfaceResult(parseGraphSlice),
  getSource: parseSurfaceResult(parseExternalSourceView),
  getContextDelivery: parseSurfaceResult(parseContextDeliveryView),
  submitGovernance: parseSurfaceReceipt(value => memoryRef(requireNonEmptyStr(value, 'memoryRef'))),
} satisfies Record<MemoryRpcMethod, (value: unknown) => unknown>

type MemoryPointer = NonNullable<Awaited<ReturnType<AlayaEngineController['bridge']['openPointer']>>>
type ResolvedMemory = {
  workspaceId: AlayaWorkspaceId
  scope: MemoryScope
  pointer: MemoryPointer
  sourceRefs: readonly SourceRef[]
}

function workspacesForScope(store: HostStore, scope: MemoryScope): readonly AlayaWorkspaceId[] {
  const lens = scope.kind === 'user_admin' ? scope.lens : scope
  const bots = listBots(store).filter(b => b.lifecycleState !== 'deleted_tombstone')
  const rooms = listRooms(store)
  return [
    ...bots.filter(b => lens.kind === 'all' || (lens.kind === 'bot' && lens.botId === b.botId)).map(b => botAlayaWorkspaceId(b.botId)),
    ...rooms.filter(r => lens.kind === 'all' || (lens.kind === 'room_shared' && lens.roomId === r.roomId)).map(r => roomAlayaWorkspaceId(r.roomId)),
  ]
}

function mapBridgeFailure<T>(error: unknown): SurfaceResult<T> {
  if (error instanceof AlayaBridgeError) {
    if (error.kind === 'not_configured') return { status: 'unavailable', dataSource: 'live', reason: 'alaya_not_configured' }
    if (error.kind === 'version_mismatch') return { status: 'unavailable', dataSource: 'live', reason: 'version_mismatch' }
    if (error.kind === 'transport_error') return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' }
  }
  return { status: 'unavailable', dataSource: 'live', reason: 'service_unavailable' }
}

const unavailable = <T>(reason: 'alaya_not_configured' | 'alaya_not_connected'): SurfaceResult<T> =>
  ({ status: 'unavailable', dataSource: 'live', reason })

class MemorySurfaceHandler {
  constructor(private readonly options: MemoryRemoteOptions) {}
  private get controller() { return this.options.controller }
  private get store() { return this.options.store }
  private get acl() { return this.options.acl }

  private ensureReady<T>(): SurfaceResult<T> | null {
    if (!this.controller.isEnabled()) return unavailable('alaya_not_configured')
    if (this.controller.getState() !== 'connected' || !this.controller.bridge.isEnabled()) return unavailable('alaya_not_connected')
    return null
  }

  async getEngineStatus(): Promise<SurfaceResult<MemoryEngineStatusView>> {
    return { status: 'ok', dataSource: 'live', value: await this.controller.getEngineStatus() }
  }

  async detectEngine(): Promise<SurfaceResult<MemoryEngineStatusView>> {
    return { status: 'ok', dataSource: 'live', value: await this.controller.detectEngine() }
  }

  async saveEngineConfig(req: SaveMemoryEngineConfigRequest): Promise<SurfaceResult<MemoryEngineStatusView>> {
    try { return { status: 'ok', dataSource: 'live', value: await this.controller.saveEngineConfig(req) } }
    catch (error) {
      return { status: 'denied', dataSource: 'live', reason: error instanceof Error ? error.message : 'invalid_engine_configuration' }
    }
  }

  listRecent(scope: MemoryScope, limit: number): Promise<SurfaceResult<MemoryPage>> {
    return this.queryPages(scope, 'recent memory', null, limit)
  }

  search(scope: MemoryScope, query: string, continuation: string | null): Promise<SurfaceResult<MemoryPage>> {
    return this.queryPages(scope, query.trim().length > 0 ? query.trim() : 'memory', continuation, 20)
  }

  private async queryPages(scope: MemoryScope, query: string, continuation: string | null, limit: number): Promise<SurfaceResult<MemoryPage>> {
    const blocked = this.ensureReady<MemoryPage>()
    if (blocked !== null) return blocked
    const workspaces = workspacesForScope(this.store, scope)
    if (workspaces.length === 0) {
      return { status: 'ok', dataSource: 'live', value: { items: [], continuation: null, completeness: 'complete', grantVersion: null } }
    }
    const items: MemoryItemView[] = []
    const authorized = []
    let nextCont: string | null = null
    let completeness: 'complete' | 'partial' | 'unknown' = 'complete'
    try {
      for (const workspaceId of workspaces) {
        const page = await this.controller.bridge.recall({
          workspaceId, query, maxResults: limit, continuation: workspaces.length === 1 ? continuation : null,
        })
        if (workspaces.length === 1) nextCont = page.continuation
        if (page.completeness !== 'complete') completeness = page.completeness
        for (const candidate of page.items) {
          const sourceRefs = authorizeAlayaMemory(this.store, this.acl, { kind: 'owner_admin', scope },
            workspaceId, candidate.memoryRef, candidate.sourceRefs)
          if (sourceRefs !== null) authorized.push({ ...candidate, sourceRefs })
        }
        if (authorized.length >= limit) break
      }
      const final = this.acl.filterAuthorizedMemories({ kind: 'owner_admin', scope }, authorized)
      for (const candidate of final.allowed.slice(0, limit)) {
        const wsScope = scopeForAlayaWorkspace(candidate.workspaceId)
        upsertMemoryWorkspaceEntry(this.store, { memoryRef: candidate.memoryRef, workspaceId: candidate.workspaceId,
          scope: wsScope, sourceRefs: candidate.sourceRefs })
        items.push({ memoryRef: candidate.memoryRef, scope: wsScope, excerpt: candidate.excerpt,
          updatedAt: candidate.updatedAt, sourceCount: candidate.sourceRefs.length })
      }
      return { status: 'ok', dataSource: 'live', value: { items, continuation: nextCont, completeness, grantVersion: final.grantVersion } }
    } catch (error) { return mapBridgeFailure(error) }
  }

  async getDetail(ref: MemoryRef): Promise<SurfaceResult<MemoryDetailView>> {
    const blocked = this.ensureReady<MemoryDetailView>()
    if (blocked !== null) return blocked
    try {
      const resolved = await this.resolveMemoryWorkspace(ref)
      if (resolved === null) return { status: 'denied', dataSource: 'live', reason: 'memory_not_found' }
      const graph = await this.focusedGraph(ownerMemoryCaller.scope, ref, resolved)
      if (graph === null) return { status: 'denied', dataSource: 'live', reason: 'memory_not_found' }
      const sources = this.acl.resolveSourceViews(ownerMemoryCaller, resolved.sourceRefs)
      return {
        status: 'ok',
        dataSource: 'live',
        value: {
          memoryRef: ref,
          scope: resolved.scope,
          body: resolved.pointer.body,
          updatedAt: resolved.pointer.updatedAt,
          sources,
          graph,
          grantVersion: graph.grantVersion,
          governance: { capabilities: governanceCapabilitiesView(!ref.startsWith('src:')), current: { state: 'idle' } },
        },
      }
    } catch (error) { return mapBridgeFailure(error) }
  }

  async getGraph(scope: MemoryScope, focus: MemoryRef | null): Promise<SurfaceResult<GraphSlice>> {
    const blocked = this.ensureReady<GraphSlice>()
    if (blocked !== null) return blocked
    try {
      if (focus !== null) {
        const resolved = await this.resolveMemoryWorkspace(focus, scope)
        const value = resolved === null ? null : await this.focusedGraph(scope, focus, resolved)
        return value === null ? { status: 'denied', dataSource: 'live', reason: 'memory_not_found' }
          : { status: 'ok', dataSource: 'live', value }
      }
      const recent = await this.listRecent(scope, 24)
      if (recent.status !== 'ok') return recent
      return {
        status: 'ok',
        dataSource: 'live',
        value: {
          nodes: recent.value.items.map(i => ({ memoryRef: i.memoryRef, label: i.excerpt.slice(0, 64), updatedAt: i.updatedAt, layer: 'cognition', group: null })),
          edges: [], focus: null, continuation: recent.value.continuation, completeness: recent.value.completeness, grantVersion: recent.value.grantVersion,
        },
      }
    } catch (error) { return mapBridgeFailure(error) }
  }

  async getSource(scope: MemoryScope, ref: SourceRef): Promise<SurfaceResult<ExternalSourceView>> {
    if (!this.controller.isEnabled()) return unavailable('alaya_not_configured')
    if (this.controller.getState() !== 'connected') return unavailable('alaya_not_connected')
    const view = this.acl.readAuthorizedExternalSource(scope, ref)
    return view === null ? { status: 'denied', dataSource: 'live', reason: 'source_access_denied' } : { status: 'ok', dataSource: 'live', value: view }
  }

  async getContextDelivery(view: ConversationViewRef): Promise<SurfaceResult<ContextDeliveryView>> {
    if (!this.controller.isEnabled()) return unavailable('alaya_not_configured')
    if (this.controller.getState() !== 'connected') return unavailable('alaya_not_connected')
    if (view.kind === 'worker') return { status: 'denied', dataSource: 'live', reason: 'ephemeral_worker_has_no_memory' }
    return { status: 'ok', dataSource: 'live', value: this.acl.readContextDelivery(view) }
  }

  async submitGovernance(req: MemoryRpcRequests['submitGovernance']): Promise<SurfaceReceipt<MemoryRef>> {
    const payloadDigest = digestGovernancePayload({
      memoryRef: req.memoryRef, action: req.action,
      ...(req.note !== undefined ? { note: req.note } : {}),
      ...(req.correction !== undefined ? { correctedText: req.correction.correctedText } : {}),
    })
    const replay = () => {
      const existing = readStoredGovernanceReceipt(this.store, req.requestId)
      return existing === null ? null : existing.payloadDigest === payloadDigest
        ? existing.receipt
        : { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'request_id_conflict' } as const
    }
    const existing = replay()
    if (existing !== null) return existing
    const readiness = this.ensureReady()
    if (readiness?.status === 'unavailable') {
      return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: readiness.reason }
    }
    if (req.action === 'remember') return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: GOVERNANCE_CAPABILITY_REASONS.remember }
    if (req.action === 'manage_grants') return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: GOVERNANCE_CAPABILITY_REASONS.manage_grants }
    if (req.action === 'correct' && !req.correction?.correctedText.trim()) {
      return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'correction_text_required' }
    }
    if (req.memoryRef.startsWith('src:')) return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'source_governance_unavailable' }
    const resolved = await this.resolveMemoryWorkspace(req.memoryRef).catch(() => null)
    const concurrent = replay()
    if (concurrent !== null) return concurrent
    if (resolved === null || isRetiredMemory(this.store, req.memoryRef)) {
      return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'memory_not_found' }
    }

    const retirement = req.action === 'retire'
    const pending = { status: 'unknown_pending_reconcile', dataSource: 'live', requestId: req.requestId } as const
    this.store.transact(() => {
      writeStoredGovernanceReceipt(this.store, { requestId: req.requestId, payloadDigest, receipt: pending,
        ...(retirement ? { pendingRetireRef: req.memoryRef } : {}) })
      if (retirement) advanceAlayaGrantVersion(this.store)
    })
    let receipt: SurfaceReceipt<MemoryRef> = pending
    try {
      const outcome = req.action === 'correct'
        ? await this.controller.bridge.proposeAndAcceptCorrection({
            workspaceId: resolved.workspaceId, memoryId: req.memoryRef,
            correctedText: req.correction!.correctedText, reason: req.note ?? 'user_correction',
          })
        : await this.controller.bridge.proposeAndAcceptRetire({
            workspaceId: resolved.workspaceId, memoryId: req.memoryRef, reason: req.note ?? 'user_retired',
          })
      receipt = outcome.accepted
        ? { status: 'accepted', dataSource: 'live', requestId: req.requestId, ref: req.memoryRef }
        : { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: outcome.reason ?? 'proposal_rejected' }
    } catch (error) {
      if (error instanceof AlayaBridgeError && error.kind === 'tool_error') {
        receipt = { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'governance_failed' }
      }
    }
    if (receipt.status !== 'unknown_pending_reconcile') this.store.transact(() => {
      if (receipt.status === 'accepted' && retirement) retireMemory(this.store, req.memoryRef)
      writeStoredGovernanceReceipt(this.store, { requestId: req.requestId, payloadDigest, receipt })
    })
    return receipt
  }

  private async resolveMemoryWorkspace(ref: MemoryRef, scope: MemoryScope = ownerMemoryCaller.scope): Promise<ResolvedMemory | null> {
    if (isRetiredMemory(this.store, ref)) return null
    const workspaces = workspacesForScope(this.store, scope)
    const cached = workspaces.find(workspace => workspace === readMemoryWorkspaceEntry(this.store, ref)?.workspaceId)
    for (const workspaceId of cached === undefined ? workspaces : [cached, ...workspaces.filter(ws => ws !== cached)]) {
      const pointer = await this.controller.bridge.openPointer({ workspaceId, memoryId: ref })
      if (pointer === null) continue
      const sourceRefs = authorizeAlayaMemory(this.store, this.acl, { kind: 'owner_admin', scope }, workspaceId, ref, pointer.evidenceRefs)
      if (sourceRefs !== null) {
        const wsScope = scopeForAlayaWorkspace(workspaceId)
        upsertMemoryWorkspaceEntry(this.store, { memoryRef: ref, workspaceId, scope: wsScope, sourceRefs })
        return { workspaceId, scope: wsScope, pointer, sourceRefs }
      }
    }
    return null
  }

  private async focusedGraph(scope: MemoryScope, focus: MemoryRef, target: ResolvedMemory): Promise<GraphSlice | null> {
    const workspaceId = target.workspaceId
    const caller = { kind: 'owner_admin', scope } as const
    const neighbors = focus.startsWith('src:') ? [] : await this.controller.bridge.exploreGraph({ workspaceId, memoryId: focus })
    const candidates = await Promise.all(neighbors.map(async edge => {
      const ref = memoryRef(edge.memoryId)
      const pointer = isRetiredMemory(this.store, ref) ? null
        : await this.controller.bridge.openPointer({ workspaceId, memoryId: ref })
      return { edge, ref, pointer }
    }))
    if (authorizeAlayaMemory(this.store, this.acl, caller, workspaceId, focus, target.pointer.evidenceRefs) === null) return null
    const nodes: GraphNodeView[] = [
      { memoryRef: focus, label: target.pointer.body.slice(0, 64), updatedAt: target.pointer.updatedAt, layer: 'cognition', group: null },
    ]
    const edges: GraphSlice['edges'][number][] = []
    for (const { edge, ref, pointer } of candidates) {
      if (pointer === null || authorizeAlayaMemory(this.store, this.acl, caller, workspaceId, ref, pointer.evidenceRefs) === null) continue
      if (!nodes.some(node => node.memoryRef === ref)) {
        nodes.push({ memoryRef: ref, label: pointer.body.slice(0, 64), updatedAt: pointer.updatedAt, layer: 'cognition', group: null })
      }
      edges.push(mapAlayaEdgeToRelationEdge(focus, edge))
    }
    return { nodes, edges, focus, continuation: null, completeness: 'complete', grantVersion: currentAlayaGrantVersion(this.store) }
  }
}

function dispatchMemoryRpc(handler: MemorySurfaceHandler, method: MemoryRpcMethod, value: unknown): Promise<unknown> {
  const req = parseMemoryRpcRequest(method, value)
  switch (method) {
    case 'getEngineStatus': return handler.getEngineStatus()
    case 'detectEngine': return handler.detectEngine()
    case 'saveEngineConfig': return handler.saveEngineConfig(req as MemoryRpcRequests['saveEngineConfig'])
    case 'listRecent': { const r = req as MemoryRpcRequests['listRecent']; return handler.listRecent(r.scope, r.limit) }
    case 'search': { const r = req as MemoryRpcRequests['search']; return handler.search(r.scope, r.query, r.continuation) }
    case 'getDetail': return handler.getDetail((req as MemoryRpcRequests['getDetail']).memoryRef)
    case 'getGraph': { const r = req as MemoryRpcRequests['getGraph']; return handler.getGraph(r.scope, r.focus) }
    case 'getSource': { const r = req as MemoryRpcRequests['getSource']; return handler.getSource(r.scope, r.sourceRef) }
    case 'getContextDelivery': return handler.getContextDelivery((req as MemoryRpcRequests['getContextDelivery']).view)
    case 'submitGovernance': return handler.submitGovernance(req as MemoryRpcRequests['submitGovernance'])
  }
}

function memoryInvocation(method: MemoryRpcMethod): InvocationDescriptor {
  return {
    id: `@exodus/host-memory#${method}`, service: 'exodusMemoryRemote', namespace: 'exodus-memory', method,
    implementation: 'invokeMemory', invocation: { kind: 'direct' },
    parameters: [{ name: 'request', wire: 'request', source: 'json',
      codec: { mode: 'strict', typeSymbol: `MemoryRpcRequests[${method}]`, create: () => ({ parse: v => parseMemoryRpcRequest(method, v) }) } }],
    result: { mode: 'strict', typeSymbol: `MemoryRpcResults[${method}]`, create: () => ({ parse: v => resultParsers[method](v) }) },
  }
}

class ExodusMemoryRemote extends TypertRemoteService {
  private readonly handler: MemorySurfaceHandler
  private readonly pending = new Set<Promise<unknown>>()
  constructor(ctx: Context, private readonly options: MemoryRemoteOptions) {
    super(ctx, 'exodusMemoryRemote', { namespace: 'exodus-memory' })
    this.handler = new MemorySurfaceHandler(options)
    ctx.effect(() => async () => { await Promise.allSettled(this.pending) }, 'drain Exodus memory RPC calls')
  }
  async invokeMemory(request: unknown): Promise<unknown> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    const call = Promise.resolve(this.options.ready)
      .then(() => dispatchMemoryRpc(this.handler, invocation.request.method as MemoryRpcMethod, request))
    this.pending.add(call)
    try { return await call } finally { this.pending.delete(call) }
  }
}

/** Dedicated Typert remote namespace `exodus-memory/*` for Alaya engine configuration and Memory-Optional reads/governance. */
export function mountMemoryRemote(ctx: Context, options: MemoryRemoteOptions) {
  return ctx.plugin({
    name: 'exodus-memory-remote', inject: ['typert'],
    apply(child: Context) {
      new ExodusMemoryRemote(child, options)
      child.typert.register({
        package: '@exodus/host-memory', face: 'host', schemas: [],
        model: { services: [], events: [], objects: [] }, invocations: MEMORY_RPC_METHODS.map(memoryInvocation),
      })
    },
  })
}

declare module '@deepseek-ai/cordis' { interface Context { exodusMemoryRemote: ExodusMemoryRemote } }
