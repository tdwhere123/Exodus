import type { DataSource } from './data-source.ts'
import type { BindingId, RoomId } from './ids.ts'
import { parseSurfaceResult, type SurfaceResult } from './surface-result.ts'
import {
  booleanCheck,
  list,
  nonEmptyString,
  nonNegInt,
  nullable,
  oneOf,
  shape,
  textString,
  typedParser,
  type Check,
} from './validation.ts'

export const WORKSPACE_SURFACE_METHODS = ['tree', 'readFile', 'gitDiff', 'ideContext', 'listDirectories'] as const
export type WorkspaceSurfaceMethod = (typeof WORKSPACE_SURFACE_METHODS)[number]

export const WORKSPACE_NODE_KINDS = ['dir', 'code', 'json', 'text', 'markdown'] as const
export type WorkspaceNodeKind = (typeof WORKSPACE_NODE_KINDS)[number]
export const parseWorkspaceNodeKind = oneOf(WORKSPACE_NODE_KINDS, 'workspace node kind')

export const WORKSPACE_DIFF_STATUSES = ['M', 'A', 'D', 'R', 'U'] as const
export type WorkspaceDiffStatus = (typeof WORKSPACE_DIFF_STATUSES)[number]
export const parseWorkspaceDiffStatus = oneOf(WORKSPACE_DIFF_STATUSES, 'workspace diff status')

export const WORKSPACE_DIFF_LINE_TYPES = ['ctx', 'add', 'del'] as const
export type WorkspaceDiffLineType = (typeof WORKSPACE_DIFF_LINE_TYPES)[number]
export const parseWorkspaceDiffLineType = oneOf(WORKSPACE_DIFF_LINE_TYPES, 'workspace diff line type')

export const WORKSPACE_TERMINAL_ENTRY_STATUSES = ['running', 'completed', 'failed'] as const
export type WorkspaceTerminalEntryStatus = (typeof WORKSPACE_TERMINAL_ENTRY_STATUSES)[number]
export const parseWorkspaceTerminalEntryStatus = oneOf(
  WORKSPACE_TERMINAL_ENTRY_STATUSES,
  'workspace terminal entry status',
)

export const WORKSPACE_TREE_SKIP_DIRS = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.cache',
  '.local',
  '.worktrees',
  '.codegraph',
] as const

export const WORKSPACE_SURFACE_LIMITS = {
  maxTreeEntries: 500,
  maxFileBytes: 256 * 1024,
  maxDiffFiles: 100,
  maxDiffLinesPerFile: 400,
  maxTerminalEntries: 80,
  maxTerminalOutputChars: 4096,
} as const

export type WorkspaceScopeRequest = {
  readonly bindingId?: BindingId | null
  readonly roomId?: RoomId | null
  readonly cwd?: string | null
}

export type WorkspaceReadFileRequest = WorkspaceScopeRequest & {
  readonly path: string
}

export type WorkspaceDirectoryEntry = {
  readonly name: string
  readonly path: string
}

export type WorkspaceListDirectoriesRequest = {
  readonly path?: string | null
}

export type WorkspaceDirectoryListView = {
  readonly defaultRoot: string | null
  readonly currentPath: string
  readonly parentPath: string | null
  readonly ancestors: readonly WorkspaceDirectoryEntry[]
  readonly entries: readonly WorkspaceDirectoryEntry[]
  readonly truncated: boolean
}

export type WorkspaceTreeNode = {
  readonly path: string
  readonly name: string
  readonly kind: WorkspaceNodeKind
  readonly meta?: string
  readonly git?: WorkspaceDiffStatus
  readonly defaultOpen?: boolean
  readonly children?: readonly WorkspaceTreeNode[]
}

export type WorkspaceFileEntry = {
  readonly path: string
  readonly name: string
  readonly dir: string
}

export type WorkspaceTreeView = {
  readonly rootLabel: string
  readonly resolvedRoot: string
  readonly branch: string | null
  readonly truncated: boolean
  readonly nodes: readonly WorkspaceTreeNode[]
  readonly files: readonly WorkspaceFileEntry[]
}

export type WorkspaceFileDocument = {
  readonly path: string
  readonly filename: string
  readonly language: string
  readonly content: string
  readonly lineCount: number
  readonly byteLength: number
  readonly version: string
  readonly truncated: boolean
}

export type WorkspaceDiffLine = {
  readonly oldLn: string
  readonly newLn: string
  readonly type: WorkspaceDiffLineType
  readonly code: string
}

export type WorkspaceDiffHunk = {
  readonly header: string
  readonly lines: readonly WorkspaceDiffLine[]
}

export type WorkspaceDiffFile = {
  readonly path: string
  readonly filename: string
  readonly dir: string
  readonly status: WorkspaceDiffStatus
  readonly added: number
  readonly deleted: number
  readonly hunks: readonly WorkspaceDiffHunk[]
}

export type WorkspaceGitDiffView = {
  readonly isGitRepo: boolean
  readonly branch: string | null
  readonly compareRef: string | null
  readonly totalAdded: number
  readonly totalDeleted: number
  readonly files: readonly WorkspaceDiffFile[]
}

export type WorkspaceTerminalEntry = {
  readonly id: string
  readonly seq: number
  readonly toolName: string
  readonly command: string
  readonly status: WorkspaceTerminalEntryStatus
  readonly output: string | null
  readonly timestamp: number | null
}

export type WorkspaceGitSummary = {
  readonly isGitRepo: boolean
  readonly branch: string | null
  readonly upstream: string | null
  readonly remoteUrl: string | null
  readonly ahead: number | null
  readonly behind: number | null
  readonly changedFiles: number
  readonly totalAdded: number
  readonly totalDeleted: number
  readonly hasPullRequest: boolean
}

export type WorkspaceIdeContextView = {
  readonly cwdLabel: string
  readonly resolvedRoot: string
  readonly sandboxMode: string
  readonly terminalLogs: readonly WorkspaceTerminalEntry[]
  readonly git: WorkspaceGitSummary
}

export type WorkspaceSurfaceRequests = {
  readonly tree: WorkspaceScopeRequest
  readonly readFile: WorkspaceReadFileRequest
  readonly gitDiff: WorkspaceScopeRequest
  readonly ideContext: WorkspaceScopeRequest
  readonly listDirectories: WorkspaceListDirectoriesRequest
}

export type WorkspaceSurfaceResults = {
  readonly tree: SurfaceResult<WorkspaceTreeView>
  readonly readFile: SurfaceResult<WorkspaceFileDocument>
  readonly gitDiff: SurfaceResult<WorkspaceGitDiffView>
  readonly ideContext: SurfaceResult<WorkspaceIdeContextView>
  readonly listDirectories: SurfaceResult<WorkspaceDirectoryListView>
}

export type WorkspaceSurfacePort = {
  readonly dataSource: DataSource
  tree(request: WorkspaceScopeRequest): Promise<SurfaceResult<WorkspaceTreeView>>
  readFile(request: WorkspaceReadFileRequest): Promise<SurfaceResult<WorkspaceFileDocument>>
  gitDiff(request: WorkspaceScopeRequest): Promise<SurfaceResult<WorkspaceGitDiffView>>
  ideContext(request: WorkspaceScopeRequest): Promise<SurfaceResult<WorkspaceIdeContextView>>
  listDirectories?(request: WorkspaceListDirectoriesRequest): Promise<SurfaceResult<WorkspaceDirectoryListView>>
}

const optionalScopeFields: Record<string, Check> = {
  bindingId: nullable(nonEmptyString),
  roomId: nullable(nonEmptyString),
  cwd: nullable(textString),
}

export const parseWorkspaceScopeRequest = typedParser<WorkspaceScopeRequest>(shape({}, optionalScopeFields))

export const parseWorkspaceReadFileRequest = typedParser<WorkspaceReadFileRequest>(
  shape({ path: nonEmptyString }, optionalScopeFields),
)

export const parseWorkspaceListDirectoriesRequest = typedParser<WorkspaceListDirectoriesRequest>(
  shape({}, { path: nullable(nonEmptyString) }),
)

export const parseWorkspaceDirectoryEntry = typedParser<WorkspaceDirectoryEntry>(shape({
  name: nonEmptyString,
  path: nonEmptyString,
}))

export const parseWorkspaceDirectoryListView = typedParser<WorkspaceDirectoryListView>(shape({
  defaultRoot: nullable(nonEmptyString),
  currentPath: nonEmptyString,
  parentPath: nullable(nonEmptyString),
  ancestors: list(parseWorkspaceDirectoryEntry),
  entries: list(parseWorkspaceDirectoryEntry),
  truncated: booleanCheck,
}))

const checkWorkspaceTreeNode: Check = value => {
  shape({
    path: nonEmptyString,
    name: nonEmptyString,
    kind: parseWorkspaceNodeKind,
  }, {
    meta: textString,
    git: parseWorkspaceDiffStatus,
    defaultOpen: booleanCheck,
    children: list(child => checkWorkspaceTreeNode(child)),
  })(value)
}

export const parseWorkspaceTreeNode = typedParser<WorkspaceTreeNode>(checkWorkspaceTreeNode)

export const parseWorkspaceFileEntry = typedParser<WorkspaceFileEntry>(shape({
  path: nonEmptyString,
  name: nonEmptyString,
  dir: textString,
}))

export const parseWorkspaceTreeView = typedParser<WorkspaceTreeView>(shape({
  rootLabel: nonEmptyString,
  resolvedRoot: nonEmptyString,
  branch: nullable(nonEmptyString),
  truncated: booleanCheck,
  nodes: list(checkWorkspaceTreeNode),
  files: list(v => { parseWorkspaceFileEntry(v) }),
}))

export const parseWorkspaceFileDocument = typedParser<WorkspaceFileDocument>(shape({
  path: nonEmptyString,
  filename: nonEmptyString,
  language: nonEmptyString,
  content: textString,
  lineCount: nonNegInt,
  byteLength: nonNegInt,
  version: nonEmptyString,
  truncated: booleanCheck,
}))

const checkWorkspaceDiffLine = shape({
  oldLn: textString,
  newLn: textString,
  type: parseWorkspaceDiffLineType,
  code: textString,
})

const checkWorkspaceDiffHunk = shape({
  header: nonEmptyString,
  lines: list(checkWorkspaceDiffLine),
})

export const parseWorkspaceDiffFile = typedParser<WorkspaceDiffFile>(shape({
  path: nonEmptyString,
  filename: nonEmptyString,
  dir: textString,
  status: parseWorkspaceDiffStatus,
  added: nonNegInt,
  deleted: nonNegInt,
  hunks: list(checkWorkspaceDiffHunk),
}))

export const parseWorkspaceGitDiffView = typedParser<WorkspaceGitDiffView>(shape({
  isGitRepo: booleanCheck,
  branch: nullable(nonEmptyString),
  compareRef: nullable(nonEmptyString),
  totalAdded: nonNegInt,
  totalDeleted: nonNegInt,
  files: list(v => { parseWorkspaceDiffFile(v) }),
}))

export const parseWorkspaceTerminalEntry = typedParser<WorkspaceTerminalEntry>(shape({
  id: nonEmptyString,
  seq: nonNegInt,
  toolName: nonEmptyString,
  command: textString,
  status: parseWorkspaceTerminalEntryStatus,
  output: nullable(textString),
  timestamp: nullable(nonNegInt),
}))

export const parseWorkspaceGitSummary = typedParser<WorkspaceGitSummary>(shape({
  isGitRepo: booleanCheck,
  branch: nullable(nonEmptyString),
  upstream: nullable(nonEmptyString),
  remoteUrl: nullable(nonEmptyString),
  ahead: nullable(nonNegInt),
  behind: nullable(nonNegInt),
  changedFiles: nonNegInt,
  totalAdded: nonNegInt,
  totalDeleted: nonNegInt,
  hasPullRequest: booleanCheck,
}))

export const parseWorkspaceIdeContextView = typedParser<WorkspaceIdeContextView>(shape({
  cwdLabel: nonEmptyString,
  resolvedRoot: nonEmptyString,
  sandboxMode: nonEmptyString,
  terminalLogs: list(v => { parseWorkspaceTerminalEntry(v) }),
  git: v => { parseWorkspaceGitSummary(v) },
}))

const REQUEST_PARSERS: { readonly [K in WorkspaceSurfaceMethod]: (value: unknown) => WorkspaceSurfaceRequests[K] } = {
  tree: parseWorkspaceScopeRequest,
  readFile: parseWorkspaceReadFileRequest,
  gitDiff: parseWorkspaceScopeRequest,
  ideContext: parseWorkspaceScopeRequest,
  listDirectories: parseWorkspaceListDirectoriesRequest,
}

const RESULT_PARSERS: { readonly [K in WorkspaceSurfaceMethod]: (value: unknown) => WorkspaceSurfaceResults[K] } = {
  tree: parseSurfaceResult(parseWorkspaceTreeView),
  readFile: parseSurfaceResult(parseWorkspaceFileDocument),
  gitDiff: parseSurfaceResult(parseWorkspaceGitDiffView),
  ideContext: parseSurfaceResult(parseWorkspaceIdeContextView),
  listDirectories: parseSurfaceResult(parseWorkspaceDirectoryListView),
}

export function parseWorkspaceRequest<K extends WorkspaceSurfaceMethod>(
  method: K,
  value: unknown,
): WorkspaceSurfaceRequests[K] {
  return REQUEST_PARSERS[method](value)
}

export function parseWorkspaceResult<K extends WorkspaceSurfaceMethod>(
  method: K,
  value: unknown,
): WorkspaceSurfaceResults[K] {
  return RESULT_PARSERS[method](value)
}
