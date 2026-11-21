import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  BindingId,
  DataSource,
  RoomId,
  SurfaceResult,
  WorkspaceFileDocument,
  WorkspaceGitDiffView,
  WorkspaceIdeContextView,
  WorkspaceScopeRequest,
  WorkspaceTreeNode,
  WorkspaceTreeView,
} from '@exodus/protocol'
import { useOptionalSurfaces } from '../data/surfaces.tsx'
import type { ActiveBranchView } from './branch-view-types.ts'
import type { WorkspaceFileCandidate } from './composer-attachments.tsx'
import type { ContextUsageTarget } from './context-usage-model.ts'
import { previewResourceKey, type PreviewResource } from './preview-resource-key.ts'

export interface FlattenedWorkspaceTreeItem {
  readonly node: WorkspaceTreeNode
  readonly depth: number
  readonly isOpen: boolean
}

export function collectDefaultOpenWorkspaceDirs(
  nodes: readonly WorkspaceTreeNode[],
  out: Set<string> = new Set(),
): Set<string> {
  for (const node of nodes) {
    if (node.kind === 'dir' && node.defaultOpen) out.add(node.path)
    if (node.children) collectDefaultOpenWorkspaceDirs(node.children, out)
  }
  return out
}

export function filterWorkspaceTreeNodes(
  nodes: readonly WorkspaceTreeNode[],
  query: string,
): readonly WorkspaceTreeNode[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return nodes
  const out: WorkspaceTreeNode[] = []
  for (const node of nodes) {
    if (node.kind === 'dir') {
      const matchedChildren = filterWorkspaceTreeNodes(node.children ?? [], normalized)
      if (matchedChildren.length > 0 || node.name.toLowerCase().includes(normalized)) {
        out.push({ ...node, children: matchedChildren })
      }
    } else if (node.name.toLowerCase().includes(normalized) || node.path.toLowerCase().includes(normalized)) {
      out.push(node)
    }
  }
  return out
}

export function flattenWorkspaceTree(
  nodes: readonly WorkspaceTreeNode[],
  openDirs: ReadonlySet<string>,
  forceOpen: boolean,
  depth = 0,
): readonly FlattenedWorkspaceTreeItem[] {
  const out: FlattenedWorkspaceTreeItem[] = []
  for (const node of nodes) {
    const isOpen = node.kind === 'dir' && (forceOpen || openDirs.has(node.path))
    out.push({ node, depth, isOpen })
    if (isOpen && node.children) {
      out.push(...flattenWorkspaceTree(node.children, openDirs, forceOpen, depth + 1))
    }
  }
  return out
}

export function describeWorkspaceDenial(reason: string): string {
  switch (reason) {
    case 'path_outside_workspace': return '目标路径超出已授权工作区范围，宿主已拒绝读取。'
    case 'symlink_denied': return '目标路径经过符号链接，宿主按安全策略拒绝访问。'
    case 'binary_not_supported': return '该文件为二进制内容，预览画布仅支持只读 UTF-8 文本文件。'
    case 'file_not_found': return '目标文件不存在或已被移除。'
    case 'not_a_regular_file': return '目标路径不是常规文本文件。'
    case 'workspace_not_configured': return '当前宿主尚未配置受控工作区根目录。'
    case 'workspace_root_missing': return '工作区目录不存在或暂不可读。'
    case 'binding_not_found':
    case 'binding_revoked': return '当前会话绑定无效或已撤销，工作区读取已拦截。'
    case 'room_not_found': return '目标房间不存在，工作区读取已拦截。'
    case 'service_unavailable':
    case 'transport_error': return '工作区读取服务暂不可用，请稍后刷新重试。'
    default: return `工作区读取受限（${reason}）。`
  }
}

export interface UseWorkspaceIdeOptions {
  readonly open: boolean
  readonly dataSource: DataSource
  readonly workspaceCwd?: string | null | undefined
  readonly resourceOrigin: 'composer' | 'branch'
  readonly activeBotId?: string | null | undefined
  readonly activeRoomId?: string | null | undefined
  readonly activeBranchView?: ActiveBranchView | undefined
}

export type OpenWorkspaceFileOutcome =
  | {
    readonly ok: true
    readonly key: string
    readonly resource: PreviewResource
    readonly document: WorkspaceFileDocument
  }
  | { readonly ok: false, readonly message: string }

export function useWorkspaceIde({
  open,
  dataSource,
  workspaceCwd,
  resourceOrigin,
  activeBotId,
  activeRoomId,
  activeBranchView,
}: UseWorkspaceIdeOptions) {
  const surfaces = useOptionalSurfaces()
  const workspacePort = surfaces?.workspacePort ?? null
  const hostPort = surfaces?.hostPort ?? null

  const [mainBindingId, setMainBindingId] = useState<BindingId | null>(null)
  const [refreshEpoch, setRefreshEpoch] = useState(0)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [treeResult, setTreeResult] = useState<SurfaceResult<WorkspaceTreeView> | null>(null)
  const [diffResult, setDiffResult] = useState<SurfaceResult<WorkspaceGitDiffView> | null>(null)
  const [contextResult, setContextResult] = useState<SurfaceResult<WorkspaceIdeContextView> | null>(null)
  const [documentsByKey, setDocumentsByKey] = useState<ReadonlyMap<string, WorkspaceFileDocument>>(() => new Map())
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const fetchSeqRef = useRef(0)
  const fileSeqRef = useRef(0)

  const branchBindingId: BindingId | null = useMemo(() => {
    if (activeBranchView?.kind === 'fork') return activeBranchView.branchId as BindingId
    if (activeBranchView?.kind === 'worker') {
      const id = activeBranchView.branchId || activeBranchView.originBindingId
      return id ? (id as BindingId) : null
    }
    return null
  }, [activeBranchView])

  useEffect(() => {
    if (!open || !hostPort || branchBindingId !== null || !activeBotId) {
      setMainBindingId(null)
      return
    }
    let cancelled = false
    void hostPort.request('events', { cursor: { kind: 'resync' } }).then(
      page => {
        if (cancelled) return
        const bindings = page.kind === 'resync' ? page.snapshot.bindings : []
        const found = bindings.find(b => b.kind === 'bot_main' && b.botId === activeBotId && b.status === 'active')
        setMainBindingId(found ? (found.bindingId as BindingId) : null)
      },
      () => { if (!cancelled) setMainBindingId(null) },
    )
    return () => { cancelled = true }
  }, [open, hostPort, branchBindingId, activeBotId])

  const resolvedBindingId = branchBindingId ?? mainBindingId
  const scopeRequest = useMemo<WorkspaceScopeRequest>(() => ({
    ...(resolvedBindingId ? { bindingId: resolvedBindingId } : {}),
    ...(!resolvedBindingId && activeRoomId ? { roomId: activeRoomId as RoomId } : {}),
    ...(workspaceCwd ? { cwd: workspaceCwd } : {}),
  }), [resolvedBindingId, activeRoomId, workspaceCwd])

  const scopeKey = `${dataSource}|${scopeRequest.bindingId ?? ''}|${scopeRequest.roomId ?? ''}|${scopeRequest.cwd ?? ''}`

  useEffect(() => {
    if (!open || !workspacePort) return
    const seq = ++fetchSeqRef.current
    setLoading(true)
    void Promise.all([
      workspacePort.tree(scopeRequest),
      workspacePort.gitDiff(scopeRequest),
      workspacePort.ideContext(scopeRequest),
    ]).then(([nextTree, nextDiff, nextContext]) => {
      if (seq !== fetchSeqRef.current) return
      setTreeResult(nextTree)
      setDiffResult(nextDiff)
      setContextResult(nextContext)
      setLoading(false)
      setRefreshing(false)
    })
  }, [open, workspacePort, scopeKey, scopeRequest, refreshEpoch])

  const refresh = useCallback(() => {
    setRefreshing(true)
    setRefreshEpoch(prev => prev + 1)
  }, [])

  const openFile = useCallback(async (path: string): Promise<OpenWorkspaceFileOutcome> => {
    if (!workspacePort) return { ok: false, message: '工作区读取服务未挂载。' }
    const seq = ++fileSeqRef.current
    setPreviewLoading(true)
    setPreviewError(null)
    const result = await workspacePort.readFile({ ...scopeRequest, path })
    if (seq !== fileSeqRef.current) return { ok: false, message: '' }
    setPreviewLoading(false)
    if (result.status !== 'ok') {
      const message = describeWorkspaceDenial(result.reason)
      setPreviewError(message)
      return { ok: false, message }
    }
    const doc = result.value
    const isMock = dataSource === 'mock_unwired'
    const resolvedRootLabel = isMock
      ? (workspaceCwd ?? (treeResult?.status === 'ok' ? treeResult.value.rootLabel : '/workspace/notes'))
      : (treeResult?.status === 'ok' ? treeResult.value.rootLabel : (workspaceCwd ?? 'workspace'))
    const branchTarget = activeBranchView && activeBranchView.kind !== 'main' && resourceOrigin === 'branch'
      ? (activeBranchView.kind === 'worker'
        ? (isMock ? `worker:${activeBranchView.workItemId}` : (activeBranchView.branchId || `worker:${activeBranchView.workItemId}`))
        : activeBranchView.branchId)
      : null
    const executionTarget = branchTarget
      ?? (isMock ? 'mock-local' : (resolvedBindingId ?? 'live-workspace'))
    const version = isMock && resourceOrigin === 'branch' ? 'mock-snapshot' : doc.version
    const viewKind = isMock ? 'document' : (doc.language === 'markdown' ? 'markdown' : 'document')
    const resource: PreviewResource = {
      executionTarget,
      workspace: resolvedRootLabel,
      resourceId: doc.path,
      viewKind,
      version,
      origin: resourceOrigin,
    }
    const key = previewResourceKey(resource)
    setDocumentsByKey(prev => new Map(prev).set(key, doc))
    return { ok: true, key, resource, document: doc }
  }, [workspacePort, scopeRequest, treeResult, workspaceCwd, activeBranchView, resourceOrigin, resolvedBindingId, dataSource])

  const clearPreviewError = useCallback(() => setPreviewError(null), [])

  return {
    scopeKey,
    loading,
    refreshing,
    treeResult,
    diffResult,
    contextResult,
    documentsByKey,
    previewLoading,
    previewError,
    refresh,
    openFile,
    clearPreviewError,
  }
}

export function useWorkspaceFileCandidates({
  dataSource,
  cwd,
  contextTarget,
  fallbackFiles,
  active,
}: {
  readonly dataSource: DataSource
  readonly cwd: string | null | undefined
  readonly contextTarget: ContextUsageTarget
  readonly fallbackFiles: readonly WorkspaceFileCandidate[]
  readonly active: boolean
}): { readonly files: readonly WorkspaceFileCandidate[], readonly loading: boolean } {
  const surfaces = useOptionalSurfaces()
  const workspacePort = surfaces?.workspacePort ?? null
  const [liveFiles, setLiveFiles] = useState<readonly WorkspaceFileCandidate[]>([])
  const [loading, setLoading] = useState(false)
  const seqRef = useRef(0)

  const request = useMemo<WorkspaceScopeRequest>(() => ({
    ...(contextTarget.kind === 'binding' ? { bindingId: contextTarget.bindingId as BindingId } : {}),
    ...(contextTarget.kind === 'room' ? { roomId: contextTarget.roomId } : {}),
    ...(cwd ? { cwd } : {}),
  }), [contextTarget, cwd])

  const cacheKey = `${request.bindingId ?? ''}|${request.roomId ?? ''}|${request.cwd ?? ''}`

  useEffect(() => {
    if (dataSource !== 'live' || !active || !workspacePort) return
    const seq = ++seqRef.current
    setLoading(true)
    void workspacePort.tree(request).then(result => {
      if (seq !== seqRef.current) return
      setLoading(false)
      if (result.status === 'ok') {
        setLiveFiles(result.value.files)
      } else {
        setLiveFiles([])
      }
    })
  }, [dataSource, active, workspacePort, cacheKey, request])

  if (dataSource !== 'live') {
    return { files: fallbackFiles, loading: false }
  }
  return {
    files: liveFiles.length > 0 ? liveFiles : fallbackFiles,
    loading,
  }
}
