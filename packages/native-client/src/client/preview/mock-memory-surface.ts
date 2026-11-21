import {
  contextSnapshotId,
  memoryRef,
  memoryScopeForView,
  nativeRequestId,
  requestId,
  sourceRef,
  type ContextDeliveryView,
  type ConversationViewRef,
  type GovernanceStatusView,
  type GraphNodeView,
  type GraphSlice,
  type MemoryDetailView,
  type MemoryEngineStatusView,
  type MemoryItemView,
  type MemoryRef,
  type MemoryScope,
  type MemorySurfacePort,
  type SaveMemoryEngineConfigRequest,
  type SourceRef,
  type SurfaceResult,
} from '@exodus/protocol'
import {
  buildInitialMockMemoryEntries,
  GARDEN_ACTIVE_BOT_IDS,
  MOCK_EXTERNAL_SOURCES,
  MOCK_MEMORY_EDGES,
  MOCK_MEMORY_NOW,
  type MockMemoryEntry,
} from './fixtures/memory-fixtures.ts'

const GRANT_VERSION = 1
const SEARCH_PAGE_SIZE = 2
const MOCK_BINARY_PATH = '/mock/alaya/bin/alaya.mjs'
const MOCK_DATA_DIR = '/mock/exodus/data/alaya'

const DEFAULT_GOVERNANCE: GovernanceStatusView = {
  capabilities: {
    correct: { state: 'available' },
    remember: { state: 'not_wired' },
    retire: { state: 'available' },
    manage_grants: { state: 'not_wired' },
  },
  current: { state: 'idle' },
}

const RETIRED_GOVERNANCE: GovernanceStatusView = {
  capabilities: {
    correct: { state: 'denied' },
    remember: { state: 'not_wired' },
    retire: { state: 'denied' },
    manage_grants: { state: 'not_wired' },
  },
  current: { state: 'completed' },
}

function matchesScope(entry: MockMemoryEntry, scope: MemoryScope): boolean {
  if (scope.kind === 'bot') return entry.scope.kind === 'bot' && entry.scope.botId === scope.botId
  if (scope.kind === 'room_shared') return entry.scope.kind === 'room_shared' && entry.scope.roomId === scope.roomId
  if (scope.lens.kind === 'bot') return entry.scope.kind === 'bot' && entry.scope.botId === scope.lens.botId
  if (scope.lens.kind === 'room_shared') return entry.scope.kind === 'room_shared' && entry.scope.roomId === scope.lens.roomId
  return true
}

function toNodeView(entry: MockMemoryEntry): GraphNodeView {
  return {
    memoryRef: entry.ref,
    label: entry.label,
    updatedAt: entry.updatedAt,
    layer: entry.layer,
    group: entry.group,
  }
}

function toItemView(entry: MockMemoryEntry, requestedScope: MemoryScope): MemoryItemView {
  return {
    memoryRef: entry.ref,
    scope: requestedScope.kind === 'user_admin' ? entry.scope : requestedScope,
    excerpt: entry.excerpt,
    updatedAt: entry.updatedAt,
    sourceCount: entry.sources.length,
  }
}

function sliceOneHop(
  entries: readonly MockMemoryEntry[],
  scope: MemoryScope,
  focus: MemoryRef | null,
): GraphSlice {
  const visible = entries.filter(e => matchesScope(e, scope))
  if (visible.length === 0) {
    return { nodes: [], edges: [], focus: null, continuation: null, completeness: 'complete', grantVersion: GRANT_VERSION }
  }
  const byRef = new Map(visible.map(e => [e.ref as string, e]))
  const defaultFocus = scope.kind === 'user_admin' && byRef.has('mem-admin-1')
    ? memoryRef('mem-admin-1')
    : visible[0]!.ref
  const resolvedFocus = focus && byRef.has(focus) ? focus : defaultFocus

  const scopedEdges = MOCK_MEMORY_EDGES.filter(edge => byRef.has(edge.from) && byRef.has(edge.to))
  if (scopedEdges.length === 0) {
    return {
      nodes: visible.map(toNodeView),
      edges: [],
      focus: resolvedFocus,
      continuation: null,
      completeness: 'complete',
      grantVersion: GRANT_VERSION,
    }
  }

  const incident = scopedEdges.filter(edge => edge.from === resolvedFocus || edge.to === resolvedFocus)
  const keptRefs = new Set<string>([resolvedFocus])
  for (const edge of incident) {
    keptRefs.add(edge.from)
    keptRefs.add(edge.to)
  }
  const nodes = [...keptRefs].map(ref => toNodeView(byRef.get(ref)!))
  return {
    nodes,
    edges: incident,
    focus: resolvedFocus,
    continuation: null,
    completeness: 'complete',
    grantVersion: GRANT_VERSION,
  }
}

function mockContextDelivery(
  entries: readonly MockMemoryEntry[],
  view: ConversationViewRef,
): SurfaceResult<ContextDeliveryView> {
  const dataSource = 'mock_unwired' as const
  const scope = memoryScopeForView(view)
  if (!scope || (view.kind === 'room_member' && view.roomId === 'room-garden' && !GARDEN_ACTIVE_BOT_IDS.has(view.botId))) {
    return { status: 'denied', dataSource, reason: 'scope_denied' }
  }
  if (view.kind === 'room_member' && view.roomId === 'room-garden' && view.botId === 'bot-linus') {
    return { status: 'ok', dataSource, value: { status: 'evidence_unavailable', reason: 'snapshot_not_persisted' } }
  }
  const isRoomSample = view.kind === 'room_member' && view.roomId === 'room-garden' && view.botId === 'bot-moss'
  const isMainSample = view.kind === 'main' && view.botId === 'bot-moss'
  const item = entries.find(e => e.recent && matchesScope(e, scope))
  if ((!isRoomSample && !isMainSample) || !item) return { status: 'ok', dataSource, value: { status: 'no_request_yet' } }
  const sample = isRoomSample ? 'garden-moss' : 'main-moss'
  return {
    status: 'ok',
    dataSource,
    value: {
      status: 'delivered',
      requestId: requestId(`request-${sample}`),
      nativeRequestId: nativeRequestId(`native-${sample}`),
      snapshotId: contextSnapshotId(`snapshot-${sample}`),
      turn: 1,
      entries: [{
        memoryRef: item.ref,
        scope,
        excerpt: item.excerpt,
        sourceRef: sourceRef(`source-${sample}`),
        deliveryRef: `delivery-${sample}`,
        coverage: isRoomSample ? { kind: 'partial', deliveredFragments: 1, totalFragments: 3 } : { kind: 'full' },
      }],
    },
  }
}

export function createMockMemorySurface(options?: {
  readonly initialEngineState?: MemoryEngineStatusView['state']
}): MemorySurfacePort {
  const entries = new Map<string, MockMemoryEntry>(
    buildInitialMockMemoryEntries().map(entry => [entry.ref as string, entry]),
  )
  const retiredRefs = new Set<string>()
  const governanceByRef = new Map<string, GovernanceStatusView>()
  const receiptsByRequestId = new Map<string, {
    readonly status: 'accepted' | 'rejected' | 'unknown_pending_reconcile'
    readonly reason?: string
    readonly ref: MemoryRef
  }>()

  const initialState = options?.initialEngineState ?? 'connected'
  let engineStatus: MemoryEngineStatusView = {
    enabled: initialState !== 'not_configured',
    state: initialState,
    binaryPath: initialState === 'not_configured' ? null : MOCK_BINARY_PATH,
    detectedBinaryPath: initialState === 'connected' ? MOCK_BINARY_PATH : null,
    dataDir: MOCK_DATA_DIR,
    daemonVersion: initialState === 'connected' ? '0.3.11' : null,
    protocolVersion: initialState === 'connected' ? '44.0.0' : null,
    message: initialState === 'degraded' ? '本机 Alaya 守护进程未响应，请检查可执行路径后重试。' : null,
    updatedAt: MOCK_MEMORY_NOW,
  }

  const engineUnavailable = <T>(): SurfaceResult<T> | null => {
    if (!engineStatus.enabled || engineStatus.state === 'not_configured') {
      return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'alaya_not_configured' }
    }
    if (engineStatus.state === 'degraded') {
      return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'alaya_not_connected' }
    }
    return null
  }

  const activeEntries = () => [...entries.values()].filter(entry => !retiredRefs.has(entry.ref))

  return {
    dataSource: 'mock_unwired',
    async getEngineStatus() {
      return { status: 'ok', dataSource: 'mock_unwired', value: engineStatus }
    },
    async detectEngine() {
      engineStatus = {
        ...engineStatus,
        detectedBinaryPath: MOCK_BINARY_PATH,
        daemonVersion: '0.3.11',
        protocolVersion: '44.0.0',
        updatedAt: Date.now(),
      }
      return { status: 'ok', dataSource: 'mock_unwired', value: engineStatus }
    },
    async saveEngineConfig(request: SaveMemoryEngineConfigRequest) {
      const nextBinary = request.binaryPath?.trim() || null
      const nextDataDir = request.dataDir?.trim() || engineStatus.dataDir
      if (!request.enabled) {
        engineStatus = {
          ...engineStatus,
          enabled: false,
          state: 'not_configured',
          binaryPath: nextBinary ?? engineStatus.binaryPath,
          dataDir: nextDataDir,
          message: null,
          updatedAt: Date.now(),
        }
        return { status: 'ok', dataSource: 'mock_unwired', value: engineStatus }
      }
      if (!nextBinary) {
        engineStatus = {
          ...engineStatus,
          enabled: true,
          state: 'degraded',
          binaryPath: null,
          dataDir: nextDataDir,
          daemonVersion: null,
          protocolVersion: null,
          message: '请指定有效的 Alaya 可执行入口（alaya.mjs）后再启用。',
          updatedAt: Date.now(),
        }
        return { status: 'ok', dataSource: 'mock_unwired', value: engineStatus }
      }
      engineStatus = {
        ...engineStatus,
        enabled: true,
        state: 'connected',
        binaryPath: nextBinary,
        detectedBinaryPath: engineStatus.detectedBinaryPath ?? nextBinary,
        dataDir: nextDataDir,
        daemonVersion: '0.3.11',
        protocolVersion: '44.0.0',
        message: null,
        updatedAt: Date.now(),
      }
      return { status: 'ok', dataSource: 'mock_unwired', value: engineStatus }
    },
    async listRecent(scope, limit) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      const items = activeEntries()
        .filter(e => e.recent && matchesScope(e, scope))
        .slice(0, limit)
        .map(e => toItemView(e, scope))
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { items, continuation: null, completeness: 'complete', grantVersion: GRANT_VERSION },
      }
    },
    async search(scope, query, continuation) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      const q = query.trim().toLowerCase()
      const matched = activeEntries()
        .filter(e => matchesScope(e, scope))
        .filter(e => !q || e.excerpt.toLowerCase().includes(q) || e.label.toLowerCase().includes(q) || e.body.toLowerCase().includes(q))
        .map(e => toItemView(e, scope))
      const cursorFor = (offset: number) => JSON.stringify([scope, q, GRANT_VERSION, offset])
      let offset = 0
      if (continuation !== null) {
        const offsets = matched.map((_, index) => index).filter(index => index > 0 && index % SEARCH_PAGE_SIZE === 0)
        const match = offsets.find(candidate => cursorFor(candidate) === continuation)
        if (match === undefined) return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'version_mismatch' }
        offset = match
      }
      const next = offset + SEARCH_PAGE_SIZE
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          items: matched.slice(offset, next),
          continuation: next < matched.length ? cursorFor(next) : null,
          completeness: 'complete',
          grantVersion: GRANT_VERSION,
        },
      }
    },
    async getDetail(ref) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      const entry = entries.get(ref)
      if (!entry) {
        return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'service_unavailable' }
      }
      const detail: MemoryDetailView = {
        memoryRef: entry.ref,
        scope: entry.scope,
        body: entry.body,
        updatedAt: entry.updatedAt,
        sources: entry.sources,
        graph: sliceOneHop(activeEntries(), entry.scope, entry.ref),
        grantVersion: GRANT_VERSION,
        governance: governanceByRef.get(ref) ?? (retiredRefs.has(ref) ? RETIRED_GOVERNANCE : DEFAULT_GOVERNANCE),
      }
      return { status: 'ok', dataSource: 'mock_unwired', value: detail }
    },
    async getGraph(scope, focus) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: sliceOneHop(activeEntries(), scope, focus),
      }
    },
    async getSource(scope, ref: SourceRef) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      const record = MOCK_EXTERNAL_SOURCES.get(ref)
      if (!record) {
        return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'service_unavailable' }
      }
      const allowed = scope.kind === 'user_admin'
        || (scope.kind === 'bot' && record.scopeKind === 'bot' && scope.botId === record.scopeTarget)
        || (scope.kind === 'room_shared' && record.scopeKind === 'room_shared' && scope.roomId === record.scopeTarget)
      if (!allowed) {
        return { status: 'denied', dataSource: 'mock_unwired', reason: 'scope_denied' }
      }
      return { status: 'ok', dataSource: 'mock_unwired', value: record.view }
    },
    async getContextDelivery(view) {
      const blocked = engineUnavailable<never>()
      if (blocked) return blocked
      return mockContextDelivery(activeEntries(), view)
    },
    async submitGovernance(request) {
      if (!engineStatus.enabled || engineStatus.state === 'not_configured') {
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'alaya_not_configured' }
      }
      if (engineStatus.state === 'degraded') {
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'alaya_not_connected' }
      }
      const existing = receiptsByRequestId.get(request.requestId)
      if (existing) {
        if (existing.status === 'accepted') {
          return { status: 'accepted', dataSource: 'mock_unwired', requestId: request.requestId, ref: existing.ref }
        }
        if (existing.status === 'unknown_pending_reconcile') {
          return { status: 'unknown_pending_reconcile', dataSource: 'mock_unwired', requestId: request.requestId }
        }
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: existing.reason ?? 'rejected' }
      }

      if (request.action !== 'correct' && request.action !== 'retire') {
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'action_not_wired' }
      }
      const entry = entries.get(request.memoryRef)
      if (!entry) {
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'memory_not_found' }
      }

      if (request.action === 'retire') {
        const note = request.note?.trim() ?? ''
        if (note.includes('__reconcile__')) {
          receiptsByRequestId.set(request.requestId, { status: 'unknown_pending_reconcile', ref: request.memoryRef })
          governanceByRef.set(request.memoryRef, { ...DEFAULT_GOVERNANCE, current: { state: 'unknown_pending_reconcile' } })
          return { status: 'unknown_pending_reconcile', dataSource: 'mock_unwired', requestId: request.requestId }
        }
        if (note.includes('__fail__')) {
          governanceByRef.set(request.memoryRef, { ...DEFAULT_GOVERNANCE, current: { state: 'failed', reason: 'retryable_storage_busy' } })
          return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'retryable_storage_busy' }
        }
        retiredRefs.add(request.memoryRef)
        governanceByRef.set(request.memoryRef, RETIRED_GOVERNANCE)
        receiptsByRequestId.set(request.requestId, { status: 'accepted', ref: request.memoryRef })
        return { status: 'accepted', dataSource: 'mock_unwired', requestId: request.requestId, ref: request.memoryRef }
      }

      const correctedText = request.correction?.correctedText.trim() ?? ''
      if (!correctedText) {
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'empty_correction' }
      }
      if (correctedText.includes('__reconcile__')) {
        receiptsByRequestId.set(request.requestId, { status: 'unknown_pending_reconcile', ref: request.memoryRef })
        governanceByRef.set(request.memoryRef, { ...DEFAULT_GOVERNANCE, current: { state: 'unknown_pending_reconcile' } })
        return { status: 'unknown_pending_reconcile', dataSource: 'mock_unwired', requestId: request.requestId }
      }
      if (correctedText.includes('__fail__')) {
        governanceByRef.set(request.memoryRef, { ...DEFAULT_GOVERNANCE, current: { state: 'failed', reason: 'retryable_storage_busy' } })
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'retryable_storage_busy' }
      }

      entries.set(request.memoryRef, { ...entry, body: correctedText, excerpt: correctedText })
      governanceByRef.set(request.memoryRef, { ...DEFAULT_GOVERNANCE, current: { state: 'completed' } })
      receiptsByRequestId.set(request.requestId, { status: 'accepted', ref: request.memoryRef })
      return { status: 'accepted', dataSource: 'mock_unwired', requestId: request.requestId, ref: request.memoryRef }
    },
  }
}
