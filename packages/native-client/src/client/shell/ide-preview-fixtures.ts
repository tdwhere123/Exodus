import type { ActiveBranchView } from './branch-view-types.ts'
import type { PreviewResource } from './preview-resource-key.ts'

export interface IdeDiffLine {
  readonly oldLn: string
  readonly newLn: string
  readonly type: 'ctx' | 'add' | 'del'
  readonly code: string
}

export interface IdeDiffHunk {
  readonly header: string
  readonly lines: readonly IdeDiffLine[]
}

export interface IdeDiffFile {
  readonly path: string
  readonly filename: string
  readonly dir: string
  readonly status: 'M' | 'A'
  readonly added: number
  readonly deleted: number
  readonly defaultExpanded: boolean
  readonly hunks: readonly IdeDiffHunk[]
}

export interface IdeTreeNode {
  readonly path: string
  readonly name: string
  readonly kind: 'dir' | 'tsx' | 'css' | 'json' | 'text'
  readonly meta?: string | undefined
  readonly git?: 'M' | 'A' | undefined
  readonly defaultOpen?: boolean | undefined
  readonly children?: readonly IdeTreeNode[] | undefined
}

export interface IdePreviewDocument {
  readonly path: string
  readonly filename: string
  readonly language: 'css' | 'tsx' | 'json' | 'markdown'
  readonly meta: string
  readonly lines: readonly string[]
}

export const MOCK_IDE_WORKSPACE = {
  rootLabel: '~/workspace/Exodus',
  branch: 'mint-mist-ui',
  compareRef: 'origin/main',
} as const

export const MOCK_IDE_DIFFS: readonly IdeDiffFile[] = [
  {
    path: 'packages/native-client/src/client/shell/connector-dock.css',
    filename: 'connector-dock.css',
    dir: 'packages/native-client/src/client/shell/',
    status: 'M',
    added: 54,
    deleted: 24,
    defaultExpanded: true,
    hunks: [
      {
        header: '@@ -14,10 +14,11 @@ .ex-connector-dock',
        lines: [
          { oldLn: '14', newLn: '14', type: 'ctx', code: '.ex-connector-dock {' },
          { oldLn: '15', newLn: '15', type: 'ctx', code: '  display: flex;' },
          { oldLn: '16', newLn: '', type: 'del', code: '  gap: 8px;' },
          { oldLn: '17', newLn: '', type: 'del', code: '  flex-wrap: wrap;' },
          { oldLn: '', newLn: '16', type: 'add', code: '  align-items: center;' },
          { oldLn: '', newLn: '17', type: 'add', code: '  gap: 4px;' },
          { oldLn: '', newLn: '18', type: 'add', code: '  padding: 1px 0 2px;' },
          { oldLn: '18', newLn: '19', type: 'ctx', code: '  margin: 0 -2px;' },
          { oldLn: '19', newLn: '20', type: 'ctx', code: '}' },
        ],
      },
      {
        header: '@@ -42,6 +43,8 @@ .ex-connector-active-pill',
        lines: [
          { oldLn: '42', newLn: '43', type: 'ctx', code: '.ex-connector-active-pill {' },
          { oldLn: '43', newLn: '', type: 'del', code: '  background: var(--ex-surface-sunken);' },
          { oldLn: '', newLn: '44', type: 'add', code: '  background: var(--ex-surface-raised);' },
          { oldLn: '', newLn: '45', type: 'add', code: '  border: 1px solid var(--ex-connector-pill-border);' },
          { oldLn: '44', newLn: '46', type: 'ctx', code: '}' },
        ],
      },
    ],
  },
  {
    path: 'packages/native-client/src/client/shell/session-branch-card.tsx',
    filename: 'session-branch-card.tsx',
    dir: 'packages/native-client/src/client/shell/',
    status: 'M',
    added: 48,
    deleted: 22,
    defaultExpanded: true,
    hunks: [
      {
        header: '@@ -28,7 +28,8 @@ export function SessionBranchCard',
        lines: [
          { oldLn: '28', newLn: '28', type: 'ctx', code: '  return (' },
          { oldLn: '29', newLn: '29', type: 'ctx', code: '    <IdentityStage bot={activeBot} hoverMemory />' },
          { oldLn: '30', newLn: '', type: 'del', code: '    <WorkTrackGraph graph={graph} bots={bots} />' },
          { oldLn: '', newLn: '30', type: 'add', code: '    <ConnectorDock subject={key} activeFirst />' },
          { oldLn: '', newLn: '31', type: 'add', code: '    <DelegationList workers={workers} forks={forks} />' },
          { oldLn: '31', newLn: '32', type: 'ctx', code: '  )' },
        ],
      },
    ],
  },
  {
    path: 'packages/native-client/src/client/shell/connector-dock.tsx',
    filename: 'connector-dock.tsx',
    dir: 'packages/native-client/src/client/shell/',
    status: 'A',
    added: 26,
    deleted: 0,
    defaultExpanded: false,
    hunks: [
      {
        header: '@@ -0,0 +1,8 @@ activeFirst ordering',
        lines: [
          { oldLn: '', newLn: '1', type: 'add', code: 'const orderedEnabled = useMemo(() => {' },
          { oldLn: '', newLn: '2', type: 'add', code: '  const enabled = items.filter(item => item.enabled)' },
          { oldLn: '', newLn: '3', type: 'add', code: '  return [' },
          { oldLn: '', newLn: '4', type: 'add', code: "    ...enabled.filter(item => item.status === 'active')," },
          { oldLn: '', newLn: '5', type: 'add', code: "    ...enabled.filter(item => item.status !== 'active')," },
          { oldLn: '', newLn: '6', type: 'add', code: '  ]' },
          { oldLn: '', newLn: '7', type: 'add', code: '}, [items])' },
        ],
      },
    ],
  },
]

export const MOCK_IDE_TREE: readonly IdeTreeNode[] = [
  {
    path: 'packages',
    name: 'packages',
    kind: 'dir',
    defaultOpen: true,
    children: [
      {
        path: 'packages/native-client',
        name: 'native-client',
        kind: 'dir',
        defaultOpen: true,
        children: [
          {
            path: 'packages/native-client/src',
            name: 'src',
            kind: 'dir',
            defaultOpen: true,
            children: [
              {
                path: 'packages/native-client/src/client',
                name: 'client',
                kind: 'dir',
                defaultOpen: true,
                children: [
                  {
                    path: 'packages/native-client/src/client/orb',
                    name: 'orb',
                    kind: 'dir',
                    defaultOpen: true,
                    children: [
                      { path: 'packages/native-client/src/client/orb/bot-orb.tsx', name: 'bot-orb.tsx', kind: 'tsx', meta: '214 行' },
                      { path: 'packages/native-client/src/client/orb/worker-orb.tsx', name: 'worker-orb.tsx', kind: 'tsx', meta: '58 行' },
                    ],
                  },
                  {
                    path: 'packages/native-client/src/client/rail',
                    name: 'rail',
                    kind: 'dir',
                    defaultOpen: true,
                    children: [
                      { path: 'packages/native-client/src/client/rail/left-rail.tsx', name: 'left-rail.tsx', kind: 'tsx', meta: '284 行' },
                      { path: 'packages/native-client/src/client/orb/room-orb-cluster.tsx', name: 'room-orb-cluster.tsx', kind: 'tsx', meta: '112 行' },
                    ],
                  },
                  {
                    path: 'packages/native-client/src/client/shell',
                    name: 'shell',
                    kind: 'dir',
                    defaultOpen: true,
                    children: [
                      { path: 'packages/native-client/src/client/shell/connector-dock.css', name: 'connector-dock.css', kind: 'css', meta: '312 行', git: 'M' },
                      { path: 'packages/native-client/src/client/shell/session-branch-card.tsx', name: 'session-branch-card.tsx', kind: 'tsx', meta: '364 行', git: 'M' },
                      { path: 'packages/native-client/src/client/shell/connector-dock.tsx', name: 'connector-dock.tsx', kind: 'tsx', meta: '338 行', git: 'A' },
                      { path: 'packages/native-client/src/client/shell/right-panel.tsx', name: 'right-panel.tsx', kind: 'tsx', meta: '318 行' },
                      { path: 'packages/native-client/src/client/shell/composer.tsx', name: 'composer.tsx', kind: 'tsx', meta: '411 行' },
                    ],
                  },
                  {
                    path: 'packages/native-client/src/client/theme',
                    name: 'theme',
                    kind: 'dir',
                    defaultOpen: true,
                    children: [
                      { path: 'packages/native-client/src/client/theme/tokens.css', name: 'tokens.css', kind: 'css', meta: '164 行' },
                      { path: 'packages/native-client/src/client/theme/install-theme.ts', name: 'install-theme.ts', kind: 'tsx', meta: '86 行' },
                    ],
                  },
                ],
              },
              {
                path: 'packages/native-client/src/host',
                name: 'host',
                kind: 'dir',
                meta: '6 项',
                defaultOpen: false,
                children: [
                  { path: 'packages/native-client/src/host/bridge.ts', name: 'bridge.ts', kind: 'tsx', meta: '124 行' },
                ],
              },
              {
                path: 'packages/native-client/src/contracts',
                name: 'contracts',
                kind: 'dir',
                meta: '4 项',
                defaultOpen: false,
                children: [
                  { path: 'packages/native-client/src/contracts/events.ts', name: 'events.ts', kind: 'tsx', meta: '92 行' },
                ],
              },
            ],
          },
          { path: 'packages/native-client/package.json', name: 'package.json', kind: 'json', meta: '1.8 KB' },
        ],
      },
    ],
  },
  { path: 'AGENTS.md', name: 'AGENTS.md', kind: 'text', meta: '9.4 KB' },
  { path: 'package.json', name: 'package.json', kind: 'json', meta: '2.1 KB' },
]

export const MOCK_IDE_PREVIEWS: Readonly<Record<string, IdePreviewDocument>> = {
  'packages/native-client/src/client/shell/connector-dock.css': {
    path: 'packages/native-client/src/client/shell/connector-dock.css',
    filename: 'connector-dock.css',
    language: 'css',
    meta: '312 行 · 只读快照',
    lines: [
      '/* Live Active-Left Connector Dock */',
      '.ex-connector-dock {',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 4px;',
      '  margin: 0 -2px;',
      '  padding: 1px 0 2px;',
      '}',
      '',
      '.ex-connector-active-pill {',
      '  flex: 1;',
      '  min-width: 0;',
      '  height: 30px;',
      '  border-radius: 9px;',
      '  background: var(--ex-surface-raised);',
      '  border: 1px solid var(--ex-connector-pill-border);',
      '  box-shadow: var(--ex-connector-pill-shadow);',
      '}',
    ],
  },
  'packages/native-client/src/client/shell/session-branch-card.tsx': {
    path: 'packages/native-client/src/client/shell/session-branch-card.tsx',
    filename: 'session-branch-card.tsx',
    language: 'tsx',
    meta: '364 行 · 只读快照',
    lines: [
      'export function SessionBranchCard({',
      '  open,',
      '  isOverlay,',
      '  dataSource,',
      '  graph,',
      '  activeBot,',
      '  activeRoom,',
      '}: SessionBranchCardProps) {',
      '  // 4-section zero-redundancy Companion Card:',
      '  // 1. Centered IdentityStage (hover name -> 记忆)',
      '  // 2. Live Active-Left ConnectorDock (Slot 0 promotion)',
      '  // 3. Calm DelegationList (6px semantic dot, zero orange fill)',
      '  // 4. Compact Skills / Room Coordinator & Members row',
      '}',
    ],
  },
  'packages/native-client/src/client/shell/connector-dock.tsx': {
    path: 'packages/native-client/src/client/shell/connector-dock.tsx',
    filename: 'connector-dock.tsx',
    language: 'tsx',
    meta: '338 行 · 只读快照',
    lines: [
      '// Signature active-left ordering: promoted connector glides to Slot 0',
      'const orderedEnabled = useMemo(() => {',
      '  const enabled = items.filter(item => item.enabled)',
      '  const active = enabled.filter(item => item.status === "active")',
      '  const idle = enabled.filter(item => item.status !== "active")',
      '  return [...active, ...idle]',
      '}, [items])',
    ],
  },
  'AGENTS.md': {
    path: 'AGENTS.md',
    filename: 'AGENTS.md',
    language: 'markdown',
    meta: '9.4 KB · 只读快照',
    lines: [
      '# AGENTS.md',
      '',
      'Canonical repository instructions for Exodus.',
      '',
      '## Repository',
      'Exodus is a local-first personal multi-Bot workspace built on',
      'DeepSeek Harness (DSH) and Alaya.',
    ],
  },
}

export interface FlattenedTreeItem {
  readonly node: IdeTreeNode
  readonly depth: number
  readonly isOpen: boolean
}

export function buildIdeBreadcrumb(filePath: string, rootLabel: string): readonly string[] {
  const parts = filePath.split('/').filter(Boolean)
  if (parts.length <= 1) return [rootLabel]
  const dirs = parts.slice(0, -1)
  if (dirs.length <= 2) return [rootLabel, ...dirs]
  return [rootLabel, '…', dirs[dirs.length - 2]!, dirs[dirs.length - 1]!]
}

export function filterIdeTreeNodes(nodes: readonly IdeTreeNode[], query: string): readonly IdeTreeNode[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return nodes
  const out: IdeTreeNode[] = []
  for (const node of nodes) {
    if (node.kind === 'dir') {
      const matchedChildren = filterIdeTreeNodes(node.children ?? [], normalized)
      if (matchedChildren.length > 0 || node.name.toLowerCase().includes(normalized)) {
        out.push({ ...node, children: matchedChildren })
      }
    } else if (node.name.toLowerCase().includes(normalized) || node.path.toLowerCase().includes(normalized)) {
      out.push(node)
    }
  }
  return out
}

export function flattenIdeTree(
  nodes: readonly IdeTreeNode[],
  openDirs: ReadonlySet<string>,
  forceOpen: boolean,
  depth = 0,
): readonly FlattenedTreeItem[] {
  const out: FlattenedTreeItem[] = []
  for (const node of nodes) {
    const isOpen = node.kind === 'dir' && (forceOpen || openDirs.has(node.path))
    out.push({ node, depth, isOpen })
    if (isOpen && node.children) {
      out.push(...flattenIdeTree(node.children, openDirs, forceOpen, depth + 1))
    }
  }
  return out
}

export function getPreviewDocument(path: string): IdePreviewDocument {
  const existing = MOCK_IDE_PREVIEWS[path]
  if (existing) return existing
  const filename = path.split('/').pop() ?? path
  const ext = filename.split('.').pop() ?? 'text'
  const language = ext === 'css' ? 'css' : ext === 'json' ? 'json' : ext === 'md' ? 'markdown' : 'tsx'
  return {
    path,
    filename,
    language,
    meta: '只读预览快照',
    lines: [
      `// ${path}`,
      '// 模拟预览只读内容，不执行本地脚本也不发起外部网络请求。',
      `export const previewSource = '${filename}'`,
    ],
  }
}

export function mockPreviewResource(
  path: string,
  workspace: string,
  origin: PreviewResource['origin'],
  branch: ActiveBranchView | undefined,
): PreviewResource {
  return {
    executionTarget: branch && branch.kind !== 'main' && origin === 'branch' ? branch.branchId : 'mock-local',
    workspace,
    resourceId: path,
    viewKind: 'document',
    version: origin === 'branch' ? 'mock-snapshot' : 'mock-current',
    origin,
  }
}

export type ExternalPreviewKind = 'rich_ui' | 'markdown' | 'code'

export interface ExternalPreviewPayload {
  readonly key: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly kind: ExternalPreviewKind
  readonly content: string
}

export function isExternalPreviewPayload(value: unknown): value is ExternalPreviewPayload {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  const validKind = candidate.kind === 'rich_ui' || candidate.kind === 'markdown' || candidate.kind === 'code'
  return typeof candidate.key === 'string'
    && candidate.key.trim().length > 0
    && typeof candidate.title === 'string'
    && candidate.title.trim().length > 0
    && validKind
    && typeof candidate.content === 'string'
    && (candidate.subtitle === undefined || typeof candidate.subtitle === 'string')
}
