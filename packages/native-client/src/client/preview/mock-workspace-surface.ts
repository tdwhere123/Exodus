import type {
  WorkspaceFileEntry,
  WorkspaceNodeKind,
  WorkspaceSurfacePort,
  WorkspaceTreeNode,
} from '@exodus/protocol'
import { MOCK_WORKSPACE_FILES } from '../shell/branch-preview-fixtures.ts'
import {
  getPreviewDocument,
  MOCK_IDE_DIFFS,
  MOCK_IDE_TREE,
  MOCK_IDE_WORKSPACE,
  type IdeTreeNode,
} from '../shell/ide-preview-fixtures.ts'

function mapMockKind(node: IdeTreeNode): WorkspaceNodeKind {
  if (node.kind === 'dir') return 'dir'
  if (node.kind === 'json') return 'json'
  if (node.kind === 'tsx' || node.kind === 'css') return 'code'
  return node.name.toLowerCase().endsWith('.md') ? 'markdown' : 'text'
}

function convertMockTree(nodes: readonly IdeTreeNode[]): readonly WorkspaceTreeNode[] {
  return nodes.map(node => ({
    path: node.path,
    name: node.name,
    kind: mapMockKind(node),
    ...(node.meta ? { meta: node.meta } : {}),
    ...(node.git ? { git: node.git } : {}),
    ...(node.defaultOpen !== undefined ? { defaultOpen: node.defaultOpen } : {}),
    ...(node.children ? { children: convertMockTree(node.children) } : {}),
  }))
}

function collectMockFileEntries(nodes: readonly IdeTreeNode[], out: WorkspaceFileEntry[], seen: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === 'dir') {
      if (node.children) collectMockFileEntries(node.children, out, seen)
      continue
    }
    if (seen.has(node.path)) continue
    seen.add(node.path)
    const idx = node.path.lastIndexOf('/')
    const dir = idx >= 0 ? node.path.slice(0, idx) : ''
    out.push({ path: node.path, name: node.name, dir })
  }
}

export function createMockWorkspaceSurface(): WorkspaceSurfacePort {
  const nodes = convertMockTree(MOCK_IDE_TREE)
  const seen = new Set(MOCK_WORKSPACE_FILES.map(f => f.path))
  const files: WorkspaceFileEntry[] = [...MOCK_WORKSPACE_FILES]
  collectMockFileEntries(MOCK_IDE_TREE, files, seen)

  const totalAdded = MOCK_IDE_DIFFS.reduce((sum, f) => sum + f.added, 0)
  const totalDeleted = MOCK_IDE_DIFFS.reduce((sum, f) => sum + f.deleted, 0)

  return {
    dataSource: 'mock_unwired',
    async tree(request) {
      const root = request.cwd ?? MOCK_IDE_WORKSPACE.rootLabel
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          rootLabel: root,
          resolvedRoot: root,
          branch: MOCK_IDE_WORKSPACE.branch,
          truncated: false,
          nodes,
          files,
        },
      }
    },
    async readFile(request) {
      const doc = getPreviewDocument(request.path)
      const content = doc.lines.join('\n')
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          path: doc.path,
          filename: doc.filename,
          language: doc.language,
          content,
          lineCount: doc.lines.length,
          byteLength: new TextEncoder().encode(content).byteLength,
          version: 'mock-current',
          truncated: false,
        },
      }
    },
    async gitDiff() {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          isGitRepo: true,
          branch: MOCK_IDE_WORKSPACE.branch,
          compareRef: MOCK_IDE_WORKSPACE.compareRef,
          totalAdded,
          totalDeleted,
          files: MOCK_IDE_DIFFS.map(f => ({
            path: f.path,
            filename: f.filename,
            dir: f.dir,
            status: f.status,
            added: f.added,
            deleted: f.deleted,
            hunks: f.hunks,
          })),
        },
      }
    },
    async ideContext(request) {
      const root = request.cwd ?? MOCK_IDE_WORKSPACE.rootLabel
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          cwdLabel: root,
          resolvedRoot: root,
          sandboxMode: 'Workspace Write · ask',
          terminalLogs: [],
          git: {
            isGitRepo: true,
            branch: MOCK_IDE_WORKSPACE.branch,
            upstream: MOCK_IDE_WORKSPACE.compareRef,
            remoteUrl: null,
            ahead: 2,
            behind: 0,
            changedFiles: MOCK_IDE_DIFFS.length,
            totalAdded,
            totalDeleted,
            hasPullRequest: false,
          },
        },
      }
    },
    async listDirectories(request) {
      const dirs: Readonly<Record<string, readonly { readonly name: string; readonly path: string }[]>> = {
        '/': [{ name: 'workspace', path: '/workspace' }],
        '/workspace': [
          { name: 'notes', path: '/workspace/notes' },
          { name: 'exodus', path: '/workspace/exodus' },
          { name: 'papers', path: '/workspace/papers' },
        ],
        '/workspace/notes': [
          { name: 'archive', path: '/workspace/notes/archive' },
          { name: 'drafts', path: '/workspace/notes/drafts' },
        ],
        '/workspace/notes/archive': [],
        '/workspace/notes/drafts': [],
        '/workspace/exodus': [
          { name: 'packages', path: '/workspace/exodus/packages' },
          { name: 'docs', path: '/workspace/exodus/docs' },
        ],
        '/workspace/exodus/packages': [],
        '/workspace/exodus/docs': [],
        '/workspace/papers': [],
      }
      const raw = request.path?.trim() || MOCK_IDE_WORKSPACE.rootLabel
      const normalized = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
      if (!Object.hasOwn(dirs, normalized)) {
        return { status: 'denied', dataSource: 'mock_unwired', reason: 'workspace_root_missing' }
      }
      const parts = normalized.split('/').filter(Boolean)
      const ancestors: { readonly name: string; readonly path: string }[] = [{ name: '/', path: '/' }]
      let acc = ''
      for (const part of parts) {
        acc += `/${part}`
        ancestors.push({ name: part, path: acc })
      }
      const parentPath = ancestors.length > 1 ? ancestors[ancestors.length - 2]!.path : null
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          defaultRoot: MOCK_IDE_WORKSPACE.rootLabel,
          currentPath: normalized,
          parentPath,
          ancestors,
          entries: dirs[normalized] ?? [],
          truncated: false,
        },
      }
    },
  }
}
