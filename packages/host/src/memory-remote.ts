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
  digestGovernancePayload, readMemoryWorkspaceEntry, readStoredGovernanceReceipt,
  upsertMemoryWorkspaceEntry, writeStoredGovernanceReceipt,
} from './alaya-engine-schema.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaAclKernel, type AlayaWorkspaceId } from './alaya-ports.ts'
import { AlayaBridgeError } from './alaya-process-client.ts'
import { listBots } from './identity.ts'
import { listRooms } from './rooms.ts'
import type { HostStore } from './store.ts'

export type MemoryRemoteOptions = {
  readonly store: HostStore
  readonly controller: AlayaEngineController
  readonly acl?: AlayaAclKernel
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

function scopeForWorkspace(workspaceId: AlayaWorkspaceId): MemoryScope {
  if (workspaceId.startsWith('exodus_room_')) {
    return { kind: 'room_shared', roomId: workspaceId.slice('exodus_room_'.length) as never }
  }
  return { kind: 'bot', botId: workspaceId.slice('exodus_bot_'.length) as never }
}

function workspacesForScope(store: HostStore, scope: MemoryScope): readonly AlayaWorkspaceId[] {
  if (scope.kind === 'bot') return [botAlayaWorkspaceId(scope.botId)]
  if (scope.kind === 'room_shared') return [roomAlayaWorkspaceId(scope.roomId)]
  if (scope.lens.kind === 'bot') return [botAlayaWorkspaceId(scope.lens.botId)]
  if (scope.lens.kind === 'room_shared') return [roomAlayaWorkspaceId(scope.lens.roomId)]
  return [
    ...listBots(store).filter(b => b.lifecycleState !== 'deleted_tombstone').map(b => botAlayaWorkspaceId(b.botId)),
    ...listRooms(store).map(r => roomAlayaWorkspaceId(r.roomId)),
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
    return { status: 'ok', dataSource: 'live', value: await this.controller.saveEngineConfig(req) }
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
    let grantVersion: number | null = null
    let nextCont: string | null = null
    let completeness: 'complete' | 'partial' | 'unknown' = 'complete'
    try {
      for (const workspaceId of workspaces) {
        const page = await this.controller.bridge.recall({
          workspaceId, query, maxResults: limit, continuation: workspaces.length === 1 ? continuation : null,
        })
        if (workspaces.length === 1) nextCont = page.continuation
        if (page.completeness !== 'complete') completeness = page.completeness
        const auth = this.acl !== undefined
          ? this.acl.filterAuthorizedMemories({ kind: 'owner_admin', scope }, page.items)
          : { allowed: page.items, grantVersion: null }
        if (auth.grantVersion !== null) grantVersion = auth.grantVersion
        const wsScope = scopeForWorkspace(workspaceId)
        for (const cand of auth.allowed) {
          upsertMemoryWorkspaceEntry(this.store, { memoryRef: cand.memoryRef, workspaceId, scope: wsScope, sourceRefs: cand.sourceRefs })
          items.push({ memoryRef: cand.memoryRef, scope: wsScope, excerpt: cand.excerpt, updatedAt: cand.updatedAt, sourceCount: cand.sourceRefs.length })
          if (items.length >= limit) break
        }
        if (items.length >= limit) break
      }
      return { status: 'ok', dataSource: 'live', value: { items, continuation: nextCont, completeness, grantVersion } }
    } catch (error) { return mapBridgeFailure(error) }
  }

  async getDetail(ref: MemoryRef): Promise<SurfaceResult<MemoryDetailView>> {
    const blocked = this.ensureReady<MemoryDetailView>()
    if (blocked !== null) return blocked
    try {
      const resolved = await this.resolveMemoryWorkspace(ref)
      if (resolved === null) return { status: 'denied', dataSource: 'live', reason: 'memory_not_found' }
      const adminScope: MemoryScope = { kind: 'user_admin', lens: { kind: 'all' } }
      const rawRefs = resolved.pointer.evidenceRefs.map(sourceRef)
      const authorizedRefs = this.acl ? rawRefs.filter(sr => this.acl!.canCallerReadSource({ kind: 'owner_admin', scope: adminScope }, sr)) : rawRefs
      const sources = this.acl ? this.acl.resolveSourceViews({ kind: 'owner_admin', scope: adminScope }, authorizedRefs) : []
      const neighbors = await this.controller.bridge.exploreGraph({ workspaceId: resolved.workspaceId, memoryId: ref })
      const nodes: GraphNodeView[] = [
        { memoryRef: ref, label: resolved.pointer.body.slice(0, 64), updatedAt: resolved.pointer.updatedAt, layer: 'cognition', group: null },
        ...neighbors.map(n => ({ memoryRef: memoryRef(n.memoryId), label: n.memoryId, updatedAt: null, layer: 'cognition' as const, group: null })),
      ]
      return {
        status: 'ok',
        dataSource: 'live',
        value: {
          memoryRef: ref,
          scope: resolved.scope,
          body: resolved.pointer.body,
          updatedAt: resolved.pointer.updatedAt,
          sources,
          graph: {
            nodes,
            edges: neighbors.map(n => mapAlayaEdgeToRelationEdge(ref, n)),
            focus: ref,
            continuation: null,
            completeness: 'complete',
            grantVersion: null,
          },
          grantVersion: null,
          governance: { capabilities: governanceCapabilitiesView(), current: { state: 'idle' } },
        },
      }
    } catch (error) { return mapBridgeFailure(error) }
  }

  async getGraph(scope: MemoryScope, focus: MemoryRef | null): Promise<SurfaceResult<GraphSlice>> {
    const blocked = this.ensureReady<GraphSlice>()
    if (blocked !== null) return blocked
    try {
      if (focus !== null) {
        const resolved = await this.resolveMemoryWorkspace(focus)
        if (resolved === null) return { status: 'denied', dataSource: 'live', reason: 'memory_not_found' }
        const neighbors = await this.controller.bridge.exploreGraph({ workspaceId: resolved.workspaceId, memoryId: focus })
        return {
          status: 'ok',
          dataSource: 'live',
          value: {
            nodes: [
              { memoryRef: focus, label: resolved.pointer.body.slice(0, 64), updatedAt: resolved.pointer.updatedAt, layer: 'cognition', group: null },
              ...neighbors.map(n => ({ memoryRef: memoryRef(n.memoryId), label: n.memoryId, updatedAt: null, layer: 'cognition' as const, group: null })),
            ],
            edges: neighbors.map(n => mapAlayaEdgeToRelationEdge(focus, n)),
            focus,
            continuation: null,
            completeness: 'complete',
            grantVersion: null,
          },
        }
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
    if (this.acl === undefined) return { status: 'unavailable', dataSource: 'live', reason: 'service_unavailable' }
    const view = this.acl.readAuthorizedExternalSource(scope, ref)
    return view === null ? { status: 'denied', dataSource: 'live', reason: 'source_access_denied' } : { status: 'ok', dataSource: 'live', value: view }
  }

  async getContextDelivery(view: ConversationViewRef): Promise<SurfaceResult<ContextDeliveryView>> {
    if (!this.controller.isEnabled()) return unavailable('alaya_not_configured')
    if (this.controller.getState() !== 'connected') return unavailable('alaya_not_connected')
    if (view.kind === 'worker') return { status: 'denied', dataSource: 'live', reason: 'ephemeral_worker_has_no_memory' }
    return { status: 'ok', dataSource: 'live', value: this.acl ? this.acl.readContextDelivery(view) : { status: 'no_request_yet' } }
  }

  async submitGovernance(req: MemoryRpcRequests['submitGovernance']): Promise<SurfaceReceipt<MemoryRef>> {
    if (!this.controller.isEnabled()) return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'alaya_not_configured' }
    if (this.controller.getState() !== 'connected' || !this.controller.bridge.isEnabled()) {
      return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'alaya_not_connected' }
    }
    const payloadDigest = digestGovernancePayload({
      memoryRef: req.memoryRef, action: req.action,
      ...(req.note !== undefined ? { note: req.note } : {}),
      ...(req.correction !== undefined ? { correctedText: req.correction.correctedText } : {}),
    })
    const existing = readStoredGovernanceReceipt(this.store, req.requestId)
    if (existing !== null) {
      return existing.payloadDigest === payloadDigest
        ? existing.receipt
        : { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'request_id_conflict' }
    }
    if (req.action === 'remember') return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: GOVERNANCE_CAPABILITY_REASONS.remember }
    if (req.action === 'manage_grants') return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: GOVERNANCE_CAPABILITY_REASONS.manage_grants }
    if (req.action === 'correct' && !req.correction?.correctedText.trim()) {
      return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'correction_text_required' }
    }
    const resolved = await this.resolveMemoryWorkspace(req.memoryRef).catch(() => null)
    if (resolved === null) return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'memory_not_found' }

    let receipt: SurfaceReceipt<MemoryRef>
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
      receipt = error instanceof AlayaBridgeError && error.kind === 'transport_error'
        ? { status: 'unknown_pending_reconcile', dataSource: 'live', requestId: req.requestId }
        : { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: error instanceof Error && error.message.trim() ? error.message : 'governance_failed' }
    }
    if (receipt.status !== 'unknown_pending_reconcile') writeStoredGovernanceReceipt(this.store, { requestId: req.requestId, payloadDigest, receipt })
    return receipt
  }

  private async resolveMemoryWorkspace(ref: MemoryRef) {
    const cached = readMemoryWorkspaceEntry(this.store, ref)
    if (cached !== null) {
      const wsId = cached.workspaceId as AlayaWorkspaceId
      const pointer = await this.controller.bridge.openPointer({ workspaceId: wsId, memoryId: ref })
      if (pointer !== null) return { workspaceId: wsId, scope: cached.scope, pointer }
    }
    for (const wsId of workspacesForScope(this.store, { kind: 'user_admin', lens: { kind: 'all' } })) {
      const pointer = await this.controller.bridge.openPointer({ workspaceId: wsId, memoryId: ref })
      if (pointer !== null) {
        const scope = scopeForWorkspace(wsId)
        upsertMemoryWorkspaceEntry(this.store, { memoryRef: ref, workspaceId: wsId, scope, sourceRefs: pointer.evidenceRefs.map(sourceRef) })
        return { workspaceId: wsId, scope, pointer }
      }
    }
    return null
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
  constructor(ctx: Context, private readonly options: MemoryRemoteOptions) {
    super(ctx, 'exodusMemoryRemote', { namespace: 'exodus-memory' })
    this.handler = new MemorySurfaceHandler(options)
  }
  async invokeMemory(request: unknown): Promise<unknown> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    if (this.options.ready !== undefined) await this.options.ready
    return dispatchMemoryRpc(this.handler, invocation.request.method as MemoryRpcMethod, request)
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
