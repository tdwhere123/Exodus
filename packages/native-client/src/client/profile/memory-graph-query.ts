import {
  MemoryUnavailableError,
  requestId as toRequestId,
  type ExternalSourceView,
  type GovernanceAction,
  type GovernanceStatusView,
  type GraphNodeView,
  type GraphSlice,
  type MemoryDetailView,
  type MemoryPage,
  type MemoryRef,
  type MemoryScope,
  type MemorySurfacePort,
  type RelationEdgeView,
  type RequestId,
  type SourceRef,
  type SurfaceResult,
} from '@exodus/protocol'
import { memoryScopeKey } from '../shell/memory-popover-query.ts'
import { MEMORY_GRAPH_MAX_NODES } from './memory-graph-layout.ts'

export type MemoryGraphQueryKey = {
  readonly principal: string
  readonly scopeKey: string
  readonly grantVersion: number | null
  readonly viewGeneration: number
}

export type MemoryGraphState = {
  readonly key: MemoryGraphQueryKey
  readonly scope: MemoryScope
  readonly graphResult: SurfaceResult<GraphSlice> | null
  readonly nodes: readonly GraphNodeView[]
  readonly edges: readonly RelationEdgeView[]
  readonly focus: MemoryRef | null
  readonly capped: boolean
  readonly loadingGraph: boolean
  readonly expandingRef: MemoryRef | null
  readonly detailRef: MemoryRef | null
  readonly detailResult: SurfaceResult<MemoryDetailView> | null
  readonly loadingDetail: boolean
  readonly sourceRef: SourceRef | null
  readonly sourceResult: SurfaceResult<ExternalSourceView> | null
  readonly loadingSource: boolean
  readonly recentResult: SurfaceResult<MemoryPage> | null
  readonly searchQuery: string
  readonly searchResult: SurfaceResult<MemoryPage> | null
  readonly searching: boolean
}

export type MemoryGraphNoticeTarget = Exclude<SurfaceResult<unknown>, { readonly status: 'ok' }>

export function memoryGraphNotice(result: MemoryGraphNoticeTarget): string {
  if (result.status === 'denied') return '无权查看此范围'
  if (result.reason === 'alaya_not_configured') return '长期记忆未开启'
  if (result.reason === 'alaya_not_connected') return 'Alaya 未连接'
  if (result.reason === 'version_mismatch') return '记忆授权或数据版本已变更'
  return '暂时无法读取记忆'
}

function filterEdgesForNodes(
  edges: readonly RelationEdgeView[],
  nodes: readonly GraphNodeView[],
): readonly RelationEdgeView[] {
  const refs = new Set<string>(nodes.map(n => n.memoryRef))
  const seen = new Set<string>()
  const kept: RelationEdgeView[] = []
  for (const edge of edges) {
    if (!refs.has(edge.from) || !refs.has(edge.to)) continue
    const id = `${edge.from}\u0000${edge.to}\u0000${edge.kind}\u0000${edge.edgeClass}`
    if (seen.has(id)) continue
    seen.add(id)
    kept.push(edge)
  }
  return kept
}

function mergeGraphSlice(
  existingNodes: readonly GraphNodeView[],
  existingEdges: readonly RelationEdgeView[],
  incoming: GraphSlice,
  mode: 'replace' | 'expand',
): { readonly nodes: readonly GraphNodeView[]; readonly edges: readonly RelationEdgeView[]; readonly capped: boolean } {
  const nodeMap = new Map<string, GraphNodeView>()
  if (mode === 'expand') for (const node of existingNodes) nodeMap.set(node.memoryRef, node)
  for (const node of incoming.nodes) nodeMap.set(node.memoryRef, node)
  const allNodes = [...nodeMap.values()]
  const capped = allNodes.length > MEMORY_GRAPH_MAX_NODES
  const boundedNodes = capped ? allNodes.slice(0, MEMORY_GRAPH_MAX_NODES) : allNodes
  const mergedEdges = mode === 'expand' ? [...existingEdges, ...incoming.edges] : [...incoming.edges]
  return { nodes: boundedNodes, edges: filterEdgesForNodes(mergedEdges, boundedNodes), capped }
}

export function createMemoryGraphController(port: MemorySurfacePort) {
  const principal = `owner:${port.dataSource}`
  const grants = new Map<string, number | null>()
  let generation = 0

  return {
    start(scope: MemoryScope, initialFocus: MemoryRef | null, onChange: (state: MemoryGraphState) => void) {
      const scopeKey = memoryScopeKey(scope)
      const viewGeneration = ++generation
      let detailSeq = 0
      let sourceSeq = 0
      let searchSeq = 0
      let state: MemoryGraphState = {
        key: { principal, scopeKey, grantVersion: grants.get(scopeKey) ?? null, viewGeneration },
        scope, graphResult: null, nodes: [], edges: [], focus: initialFocus, capped: false,
        loadingGraph: false, expandingRef: null, detailRef: null, detailResult: null, loadingDetail: false,
        sourceRef: null, sourceResult: null, loadingSource: false, recentResult: null,
        searchQuery: '', searchResult: null, searching: false,
      }

      const isCurrent = () => generation === viewGeneration
      const unavailable = (reason: 'transport_error' | 'version_mismatch'): SurfaceResult<never> => ({
        status: 'unavailable', reason, dataSource: port.dataSource,
      })
      const publish = (patch: Partial<MemoryGraphState>) => {
        if (!isCurrent()) return
        state = { ...state, ...patch }
        onChange(state)
      }
      const clearAllPrivate = (nextGraphResult: SurfaceResult<GraphSlice>) => {
        detailSeq += 1
        sourceSeq += 1
        searchSeq += 1
        publish({
          graphResult: nextGraphResult, nodes: [], edges: [], focus: null, capped: false,
          loadingGraph: false, expandingRef: null, detailRef: null, detailResult: null, loadingDetail: false,
          sourceRef: null, sourceResult: null, loadingSource: false, recentResult: null, searchResult: null, searching: false,
        })
      }
      const reconcileGrantVersion = (incoming: number | null, refetched: boolean): 'ok' | 'refetch' | 'mismatch' => {
        const previous = grants.get(scopeKey)
        grants.set(scopeKey, incoming)
        state = { ...state, key: { ...state.key, grantVersion: incoming } }
        if (previous !== undefined && previous !== incoming) return refetched ? 'mismatch' : 'refetch'
        return 'ok'
      }

      const loadGraph = async (focusRef: MemoryRef | null, mode: 'replace' | 'expand', refetched = false): Promise<void> => {
        if (!isCurrent()) return
        publish({ loadingGraph: mode === 'replace', expandingRef: mode === 'expand' ? focusRef : null })
        let res: SurfaceResult<GraphSlice>
        try { res = await port.getGraph(scope, focusRef) } catch { res = unavailable('transport_error') }
        if (!isCurrent()) return
        if (res.status === 'denied') { clearAllPrivate(res); return }
        if (res.status === 'unavailable') {
          if (mode === 'replace' || res.reason === 'version_mismatch') clearAllPrivate(res)
          else publish({ graphResult: res, loadingGraph: false, expandingRef: null })
          return
        }
        const drift = reconcileGrantVersion(res.value.grantVersion, refetched)
        if (drift === 'refetch') {
          publish({ nodes: [], edges: [], capped: false, detailRef: null, detailResult: null, sourceRef: null, sourceResult: null })
          return loadGraph(focusRef, 'replace', true)
        }
        if (drift === 'mismatch') { clearAllPrivate(unavailable('version_mismatch')); return }
        const merged = mergeGraphSlice(state.nodes, state.edges, res.value, mode)
        publish({
          graphResult: res, nodes: merged.nodes, edges: merged.edges, capped: merged.capped,
          focus: res.value.focus ?? focusRef ?? merged.nodes[0]?.memoryRef ?? null,
          loadingGraph: false, expandingRef: null,
        })
      }

      const loadRecent = async (refetched = false): Promise<void> => {
        if (!isCurrent()) return
        let res: SurfaceResult<MemoryPage>
        try { res = await port.listRecent(scope, 8) } catch { res = unavailable('transport_error') }
        if (!isCurrent()) return
        if (res.status === 'denied') { clearAllPrivate(res); return }
        if (res.status === 'ok') {
          if (scope.kind !== 'user_admin' && res.value.items.some(item => memoryScopeKey(item.scope) !== scopeKey)) {
            publish({ recentResult: unavailable('version_mismatch') }); return
          }
          const drift = reconcileGrantVersion(res.value.grantVersion, refetched)
          if (drift === 'refetch') return loadRecent(true)
          if (drift === 'mismatch') { publish({ recentResult: unavailable('version_mismatch') }); return }
        }
        publish({ recentResult: res })
      }

      const search = async (query: string, refetched = false): Promise<void> => {
        if (!isCurrent()) return
        const token = ++searchSeq
        const trimmed = query.trim()
        if (!trimmed) { publish({ searchQuery: query, searchResult: null, searching: false }); return }
        publish({ searchQuery: query, searching: true })
        let res: SurfaceResult<MemoryPage>
        try { res = await port.search(scope, trimmed, null) } catch { res = unavailable('transport_error') }
        if (!isCurrent() || token !== searchSeq) return
        if (res.status === 'denied') { clearAllPrivate(res); return }
        if (res.status === 'ok') {
          if (scope.kind !== 'user_admin' && res.value.items.some(item => memoryScopeKey(item.scope) !== scopeKey)) {
            publish({ searchResult: unavailable('version_mismatch'), searching: false }); return
          }
          const drift = reconcileGrantVersion(res.value.grantVersion, refetched)
          if (drift === 'refetch') return search(query, true)
          if (drift === 'mismatch') { publish({ searchResult: unavailable('version_mismatch'), searching: false }); return }
        }
        publish({ searchResult: res, searching: false })
      }

      const loadDetail = async (ref: MemoryRef, refetched = false): Promise<void> => {
        if (!isCurrent()) return
        const token = ++detailSeq
        publish({ detailRef: ref, loadingDetail: true, focus: ref })
        let res: SurfaceResult<MemoryDetailView>
        try { res = await port.getDetail(ref) } catch { res = unavailable('transport_error') }
        if (!isCurrent() || token !== detailSeq) return
        if (res.status === 'denied') { clearAllPrivate(res); return }
        if (res.status === 'ok') {
          if (scope.kind !== 'user_admin' && memoryScopeKey(res.value.scope) !== scopeKey) {
            publish({ detailResult: unavailable('version_mismatch'), loadingDetail: false }); return
          }
          const drift = reconcileGrantVersion(res.value.grantVersion, refetched)
          if (drift === 'refetch') return loadDetail(ref, true)
          if (drift === 'mismatch') { publish({ detailResult: unavailable('version_mismatch'), loadingDetail: false }); return }
        }
        publish({ detailResult: res, loadingDetail: false })
      }

      const loadSource = async (ref: SourceRef): Promise<void> => {
        if (!isCurrent()) return
        const token = ++sourceSeq
        publish({ sourceRef: ref, sourceResult: null, loadingSource: true })
        let res: SurfaceResult<ExternalSourceView>
        try { res = await port.getSource(scope, ref) } catch { res = unavailable('transport_error') }
        if (!isCurrent() || token !== sourceSeq) return
        publish({ sourceResult: res, loadingSource: false })
      }

      return {
        loadInitial: () => Promise.all([loadGraph(initialFocus, 'replace'), loadRecent()]).then(() => undefined),
        focusGraph: (ref: MemoryRef | null) => loadGraph(ref, 'replace'),
        expandNode: (ref: MemoryRef) => loadGraph(ref, 'expand'),
        search: (query: string) => search(query),
        loadDetail: (ref: MemoryRef) => loadDetail(ref),
        loadSource: (ref: SourceRef) => loadSource(ref),
        closeDetail: () => { detailSeq += 1; publish({ detailRef: null, detailResult: null, loadingDetail: false }) },
        closeSource: () => { sourceSeq += 1; publish({ sourceRef: null, sourceResult: null, loadingSource: false }) },
        cancel: () => { if (isCurrent()) generation += 1 },
      }
    },
  }
}

/* Idempotent Correction Governance Receipt State Machine */
export type CorrectionPhase =
  | 'idle'
  | 'submitting'
  | 'accepted'
  | 'completed'
  | 'failed'
  | 'retry_needed'
  | 'unknown_pending_reconcile'

export type CorrectionDraft = {
  readonly requestId: RequestId
  readonly memoryRef: MemoryRef
  readonly note: string
  readonly correctedText: string
  readonly phase: CorrectionPhase
  readonly message: string | null
}

export const GOVERNANCE_PHASE_LABELS: Readonly<Record<Exclude<CorrectionPhase, 'idle'>, string>> = {
  submitting: '提交中',
  accepted: '已受理',
  completed: '处理完成',
  failed: '失败',
  retry_needed: '需重试',
  unknown_pending_reconcile: 'unknown_pending_reconcile',
}

export const DEFERRED_GOVERNANCE_ACTIONS: readonly {
  readonly action: Exclude<GovernanceAction, 'correct' | 'retire'>
  readonly label: string
  readonly statusLabel: string
}[] = [
  { action: 'remember', label: '手动记住', statusLabel: '待成本评估' },
  { action: 'manage_grants', label: '撤回授权', statusLabel: '待成本评估' },
]

let correctionSeq = 0

export function allocateCorrectionRequestId(ref: MemoryRef): RequestId {
  correctionSeq += 1
  return toRequestId(`gov-correct-${ref}-${Date.now().toString(36)}-${correctionSeq}`)
}

export function allocateRetireRequestId(ref: MemoryRef): RequestId {
  correctionSeq += 1
  return toRequestId(`gov-retire-${ref}-${Date.now().toString(36)}-${correctionSeq}`)
}

export function isGovernanceActionEnabled(
  action: GovernanceAction,
  governance: GovernanceStatusView,
): boolean {
  if (action === 'correct') return governance.capabilities.correct.state === 'available'
  if (action === 'retire') return governance.capabilities.retire.state === 'available'
  return false
}

export type RetireDraft = {
  readonly requestId: RequestId
  readonly memoryRef: MemoryRef
  readonly note: string
  readonly phase: CorrectionPhase
  readonly message: string | null
}

export function createRetireDraft(
  ref: MemoryRef,
  nextId: (ref: MemoryRef) => RequestId = allocateRetireRequestId,
): RetireDraft {
  return { requestId: nextId(ref), memoryRef: ref, note: '', phase: 'idle', message: null }
}

export function createCorrectionDraft(
  ref: MemoryRef,
  initialBody: string,
  nextId: (ref: MemoryRef) => RequestId = allocateCorrectionRequestId,
): CorrectionDraft {
  return { requestId: nextId(ref), memoryRef: ref, note: '', correctedText: initialBody, phase: 'idle', message: null }
}

function isRetryableReason(reason: string): boolean {
  const lower = reason.toLowerCase()
  return lower.includes('retry') || lower.includes('busy') || lower.includes('timeout') || lower.includes('temporary')
}

export async function submitCorrectionDraft(
  port: MemorySurfacePort,
  draft: CorrectionDraft,
): Promise<{ readonly draft: CorrectionDraft; readonly refreshedDetail: MemoryDetailView | null }> {
  const correctedText = draft.correctedText.trim()
  if (!correctedText) {
    return { draft: { ...draft, phase: 'failed', message: '请填写更正后的内容后再提交。' }, refreshedDetail: null }
  }
  try {
    const trimmedNote = draft.note.trim()
    const receipt = await port.submitGovernance({
      requestId: draft.requestId,
      memoryRef: draft.memoryRef,
      action: 'correct',
      ...(trimmedNote ? { note: trimmedNote } : {}),
      correction: { correctedText },
    })
    if (receipt.status === 'unknown_pending_reconcile') {
      return {
        draft: { ...draft, phase: 'unknown_pending_reconcile', message: 'Alaya 尚未返回确定终态（unknown_pending_reconcile），正文未本地改写；请使用同一请求 ID 重新核对。' },
        refreshedDetail: null,
      }
    }
    if (receipt.status === 'rejected') {
      const retryable = isRetryableReason(receipt.reason)
      return {
        draft: {
          ...draft,
          phase: retryable ? 'retry_needed' : 'failed',
          message: retryable ? `需重试（${receipt.reason}），重试将复用同一请求 ID。` : `未能受理（${receipt.reason}），原始记忆未改动。`,
        },
        refreshedDetail: null,
      }
    }
    const detailRes = await port.getDetail(draft.memoryRef)
    if (detailRes.status === 'ok') {
      const current = detailRes.value.governance.current
      if (current.state === 'completed') {
        return { draft: { ...draft, phase: 'completed', message: '处理完成，已按 Alaya 返回结果刷新记忆正文。' }, refreshedDetail: detailRes.value }
      }
      if (current.state === 'failed') {
        return { draft: { ...draft, phase: 'failed', message: `Alaya 处理失败：${current.reason}` }, refreshedDetail: detailRes.value }
      }
      if (current.state === 'unknown_pending_reconcile') {
        return { draft: { ...draft, phase: 'unknown_pending_reconcile', message: '回执待核实（unknown_pending_reconcile），请稍后复用同一请求 ID 核对。' }, refreshedDetail: detailRes.value }
      }
      return { draft: { ...draft, phase: 'accepted', message: '已受理（Alaya 异步处理中，前端不会本地改写正文）。' }, refreshedDetail: detailRes.value }
    }
    return { draft: { ...draft, phase: 'accepted', message: '已受理（暂无法刷新详情，正文未本地改写）。' }, refreshedDetail: null }
  } catch (error) {
    if (error instanceof MemoryUnavailableError) {
      return { draft: { ...draft, phase: 'failed', message: 'Alaya 未连接，当前无法提交纠错。' }, refreshedDetail: null }
    }
    return { draft: { ...draft, phase: 'retry_needed', message: '提交中断，需重试（将复用同一请求 ID 防重复）。' }, refreshedDetail: null }
  }
}

export async function submitRetireDraft(
  port: MemorySurfacePort,
  draft: RetireDraft,
): Promise<{ readonly draft: RetireDraft; readonly refreshedDetail: MemoryDetailView | null }> {
  try {
    const trimmedNote = draft.note.trim()
    const receipt = await port.submitGovernance({
      requestId: draft.requestId,
      memoryRef: draft.memoryRef,
      action: 'retire',
      ...(trimmedNote ? { note: trimmedNote } : {}),
    })
    if (receipt.status === 'unknown_pending_reconcile') {
      return {
        draft: { ...draft, phase: 'unknown_pending_reconcile', message: 'Alaya 尚未返回确定终态（unknown_pending_reconcile），条目未本地移除；请复用同一请求 ID 核对。' },
        refreshedDetail: null,
      }
    }
    if (receipt.status === 'rejected') {
      const retryable = isRetryableReason(receipt.reason)
      return {
        draft: {
          ...draft,
          phase: retryable ? 'retry_needed' : 'failed',
          message: retryable ? `需重试（${receipt.reason}），重试将复用同一请求 ID。` : `未能受理（${receipt.reason}），原始记忆未改动。`,
        },
        refreshedDetail: null,
      }
    }
    const detailRes = await port.getDetail(draft.memoryRef)
    if (detailRes.status === 'ok') {
      const current = detailRes.value.governance.current
      if (current.state === 'completed') {
        return { draft: { ...draft, phase: 'completed', message: '已完成软移除，该记忆已归入冷存墓碑，原始对话来源仍予以保留。' }, refreshedDetail: detailRes.value }
      }
      if (current.state === 'failed') {
        return { draft: { ...draft, phase: 'failed', message: `Alaya 处理失败：${current.reason}` }, refreshedDetail: detailRes.value }
      }
      if (current.state === 'unknown_pending_reconcile') {
        return { draft: { ...draft, phase: 'unknown_pending_reconcile', message: '回执待核实（unknown_pending_reconcile），请稍后复用同一请求 ID 核对。' }, refreshedDetail: detailRes.value }
      }
      return { draft: { ...draft, phase: 'accepted', message: '已受理（Alaya 异步软移除中，原始来源保持只读）。' }, refreshedDetail: detailRes.value }
    }
    return { draft: { ...draft, phase: 'accepted', message: '已受理软移除请求（详情暂不可刷新，等待后端同步）。' }, refreshedDetail: null }
  } catch (error) {
    if (error instanceof MemoryUnavailableError) {
      return { draft: { ...draft, phase: 'failed', message: 'Alaya 未连接，当前无法提交软移除。' }, refreshedDetail: null }
    }
    return { draft: { ...draft, phase: 'retry_needed', message: '提交中断，需重试（将复用同一请求 ID 防重复）。' }, refreshedDetail: null }
  }
}
