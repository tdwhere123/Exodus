import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs'
import { basename, extname, join, relative } from 'node:path'
import {
  WORKSPACE_SURFACE_LIMITS,
  WORKSPACE_TREE_SKIP_DIRS,
  type SurfaceResult,
  type WorkspaceDiffStatus,
  type WorkspaceFileDocument,
  type WorkspaceFileEntry,
  type WorkspaceGitDiffView,
  type WorkspaceIdeContextView,
  type WorkspaceNodeKind,
  type WorkspaceReadFileRequest,
  type WorkspaceScopeRequest,
  type WorkspaceTerminalEntry,
  type WorkspaceTreeNode,
  type WorkspaceTreeView,
} from '@exodus/protocol'
import { HostError } from './errors.ts'
import type { NativeSessionEvent } from './native-runtime.ts'
import type { ExodusHost } from './plugin.ts'
import {
  readGitBranchName,
  readGitStatusMap,
  readWorkspaceGitDiff,
  readWorkspaceGitSummary,
  type WorkspaceGitScope,
} from './workspace-git.ts'
import { scopedPath, within, withScopedDirectory, withScopedFile } from './scoped-files.ts'
import { isPrivateWorkspacePath, privateWorkspacePaths } from './workspace-private-paths.ts'
import { resolveAuthorizedWorkspaceScope } from './workspace-scope.ts'

const SKIP_DIR_SET = new Set<string>(WORKSPACE_TREE_SKIP_DIRS)

function deniedResult<T>(reason: string): SurfaceResult<T> {
  return { status: 'denied', dataSource: 'live', reason }
}

function okResult<T>(value: T): SurfaceResult<T> {
  return { status: 'ok', dataSource: 'live', value }
}

function gitScope(host: ExodusHost, resolvedRoot: string): WorkspaceGitScope {
  return { resolvedRoot, privatePaths: privateWorkspacePaths(host.store, resolvedRoot) }
}

function classifyNodeKind(filename: string): WorkspaceNodeKind {
  const ext = extname(filename).toLowerCase()
  if (ext === '.md' || ext === '.mdx' || ext === '.markdown') return 'markdown'
  if (ext === '.json' || ext === '.jsonc') return 'json'
  if (
    ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx'
    || ext === '.mjs' || ext === '.cjs' || ext === '.css' || ext === '.scss'
    || ext === '.html' || ext === '.py' || ext === '.rs' || ext === '.go'
    || ext === '.sh' || ext === '.sql' || ext === '.yml' || ext === '.yaml'
    || ext === '.toml' || ext === '.xml' || ext === '.svg'
  ) {
    return 'code'
  }
  return 'text'
}

function detectLanguage(filename: string): string {
  const ext = extname(filename).toLowerCase().replace(/^\./, '')
  if (ext === 'md' || ext === 'mdx' || ext === 'markdown') return 'markdown'
  if (ext === 'json' || ext === 'jsonc') return 'json'
  if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return ext
  if (ext === 'css' || ext === 'scss' || ext === 'html' || ext === 'sql' || ext === 'sh' || ext === 'py' || ext === 'rs' || ext === 'go') return ext
  if (ext === 'yml' || ext === 'yaml') return 'yaml'
  return 'text'
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export function readWorkspaceTree(host: ExodusHost, request: WorkspaceScopeRequest): SurfaceResult<WorkspaceTreeView> {
  const scope = resolveAuthorizedWorkspaceScope(host, request)
  if (!scope.ok) return deniedResult(scope.reason)

  const { resolvedRoot, rootLabel } = scope
  const git = gitScope(host, resolvedRoot)
  const gitStatus = readGitStatusMap(git)
  const branch = readGitBranchName(git)
  const files: WorkspaceFileEntry[] = []
  let entryCount = 0
  let truncated = false

  function walkDir(dirAbs: string, relPrefix: string, depth: number): WorkspaceTreeNode[] {
    let entries
    try {
      entries = withScopedDirectory(dirAbs, (_fd, anchored) => readdirSync(anchored, { withFileTypes: true }))
        .filter(entry => !git.privatePaths.some(path => within(path, join(dirAbs, entry.name))))
    } catch {
      return []
    }
    const dirs = entries
      .filter(entry => !entry.isSymbolicLink() && entry.isDirectory() && !SKIP_DIR_SET.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    const regularFiles = entries
      .filter(entry => !entry.isSymbolicLink() && entry.isFile())
      .sort((a, b) => a.name.localeCompare(b.name))

    const nodes: WorkspaceTreeNode[] = []
    for (const dirEntry of dirs) {
      if (entryCount >= WORKSPACE_SURFACE_LIMITS.maxTreeEntries) {
        truncated = true
        break
      }
      const childAbs = join(dirAbs, dirEntry.name)
      entryCount += 1
      const childRel = relPrefix ? `${relPrefix}/${dirEntry.name}` : dirEntry.name
      const children = walkDir(childAbs, childRel, depth + 1)
      nodes.push({
        path: childRel,
        name: dirEntry.name,
        kind: 'dir',
        defaultOpen: depth === 0,
        ...(children.length > 0 ? { meta: `${children.length} 项` } : {}),
        children,
      })
    }

    for (const fileEntry of regularFiles) {
      if (entryCount >= WORKSPACE_SURFACE_LIMITS.maxTreeEntries) {
        truncated = true
        break
      }
      const childAbs = join(dirAbs, fileEntry.name)
      let meta: string | undefined
      try {
        const st = withScopedFile(childAbs, anchored => lstatSync(anchored))
        if (!st.isFile() || st.nlink !== 1) continue
        meta = formatByteSize(st.size)
      } catch {
        continue
      }
      entryCount += 1
      const childRel = relPrefix ? `${relPrefix}/${fileEntry.name}` : fileEntry.name
      const git: WorkspaceDiffStatus | undefined = gitStatus.get(childRel)
      nodes.push({
        path: childRel,
        name: fileEntry.name,
        kind: classifyNodeKind(fileEntry.name),
        ...(meta ? { meta } : {}),
        ...(git ? { git } : {}),
      })
      files.push({ path: childRel, name: fileEntry.name, dir: relPrefix })
    }
    return nodes
  }

  const nodes = walkDir(resolvedRoot, '', 0)
  return okResult({
    rootLabel,
    resolvedRoot,
    branch,
    truncated,
    nodes,
    files,
  })
}

export function readWorkspaceFile(host: ExodusHost, request: WorkspaceReadFileRequest): SurfaceResult<WorkspaceFileDocument> {
  const scope = resolveAuthorizedWorkspaceScope(host, request)
  if (!scope.ok) return deniedResult(scope.reason)

  let candidateAbs: string
  try { candidateAbs = scopedPath(scope.resolvedRoot, request.path.trim()) }
  catch { return deniedResult('path_outside_workspace') }
  if (candidateAbs === scope.resolvedRoot) return deniedResult('path_outside_workspace')
  if (isPrivateWorkspacePath(host.store, scope.resolvedRoot, candidateAbs)) return deniedResult('host_state_private')
  try {
    return withScopedFile(candidateAbs, path => readWorkspaceDocument(path, relative(scope.resolvedRoot, candidateAbs)))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || (error instanceof HostError && code === 'denied')) return deniedResult('symlink_denied')
    if (code === 'ENOENT') return deniedResult('file_not_found')
    return deniedResult('path_outside_workspace')
  }
}

function readWorkspaceDocument(path: string, relNative: string): SurfaceResult<WorkspaceFileDocument> {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) return deniedResult('not_a_regular_file')
    const maxBytes = WORKSPACE_SURFACE_LIMITS.maxFileBytes
    const probeLen = Math.min(stat.size, maxBytes + 1)
    const buffer = Buffer.allocUnsafe(probeLen)
    let offset = 0
    while (offset < probeLen) {
      const read = readSync(fd, buffer, offset, probeLen - offset, null)
      if (read <= 0) break
      offset += read
    }
    const actual = buffer.subarray(0, offset)
    const truncated = stat.size > maxBytes || actual.byteLength > maxBytes
    const contentBytes = truncated ? actual.subarray(0, maxBytes) : actual
    if (contentBytes.includes(0)) return deniedResult('binary_not_supported')

    const content = new TextDecoder('utf-8', { fatal: false }).decode(contentBytes)
    const version = createHash('sha256').update(contentBytes).digest('hex')
    const relNormalized = relNative.replaceAll('\\', '/')
    const filename = basename(relNormalized)
    const lineCount = content.length === 0 ? 0 : content.split(/\r\n?|\n/).length

    return okResult({
      path: relNormalized,
      filename,
      language: detectLanguage(filename),
      content,
      lineCount,
      byteLength: stat.size,
      version,
      truncated,
    })
  } finally {
    closeSync(fd)
  }
}

export function readWorkspaceGitDiffView(host: ExodusHost, request: WorkspaceScopeRequest): SurfaceResult<WorkspaceGitDiffView> {
  const scope = resolveAuthorizedWorkspaceScope(host, request)
  if (!scope.ok) return deniedResult(scope.reason)
  return okResult(readWorkspaceGitDiff(gitScope(host, scope.resolvedRoot)))
}

function summarizeToolCommand(name: string, data: Record<string, unknown>): string {
  const args = (typeof data.arguments === 'object' && data.arguments !== null
    ? data.arguments
    : typeof data.args === 'object' && data.args !== null
      ? data.args
      : null) as Record<string, unknown> | null
  if (args) {
    if (typeof args.command === 'string' && args.command.trim()) return args.command.trim()
    if (typeof args.cmd === 'string' && args.cmd.trim()) return args.cmd.trim()
    if (typeof args.path === 'string' && args.path.trim()) return `${name} ${args.path.trim()}`
    const compact = JSON.stringify(args)
    if (compact && compact !== '{}') return `${name} ${compact.slice(0, 160)}`
  }
  return name
}

function extractToolOutputText(data: Record<string, unknown>): { readonly text: string | null, readonly isError: boolean } {
  const message = data.message as { content?: unknown, isError?: unknown } | undefined
  const isError = data.isError === true || message?.isError === true
  const rawContent = message?.content ?? data.output ?? data.result
  if (typeof rawContent === 'string') {
    return { text: rawContent.slice(0, WORKSPACE_SURFACE_LIMITS.maxTerminalOutputChars), isError }
  }
  if (Array.isArray(rawContent)) {
    const joined = rawContent
      .map(part => (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .filter(Boolean)
      .join('\n')
    return { text: joined ? joined.slice(0, WORKSPACE_SURFACE_LIMITS.maxTerminalOutputChars) : null, isError }
  }
  return { text: null, isError }
}

function extractSessionTerminalLogs(events: readonly NativeSessionEvent[]): WorkspaceTerminalEntry[] {
  const entries: WorkspaceTerminalEntry[] = []
  const byCallId = new Map<string, number>()

  for (const event of events) {
    if (event.type === 'tool/call') {
      const callId = typeof event.data.callId === 'string' ? event.data.callId : `seq-${event.seq}`
      const toolName = typeof event.data.name === 'string' && event.data.name.trim() ? event.data.name.trim() : 'tool'
      const entry: WorkspaceTerminalEntry = {
        id: callId,
        seq: event.seq,
        toolName,
        command: summarizeToolCommand(toolName, event.data),
        status: 'running',
        output: null,
        timestamp: typeof event.time === 'number' && Number.isSafeInteger(event.time) && event.time >= 0 ? event.time : null,
      }
      byCallId.set(callId, entries.length)
      entries.push(entry)
    } else if (event.type === 'tool/result') {
      const msg = event.data.message as { toolCallId?: unknown } | undefined
      const callId = typeof event.data.callId === 'string'
        ? event.data.callId
        : typeof msg?.toolCallId === 'string'
          ? msg.toolCallId
          : null
      if (callId === null) continue
      const idx = byCallId.get(callId)
      if (idx === undefined) continue
      const existing = entries[idx]!
      const { text, isError } = extractToolOutputText(event.data)
      entries[idx] = {
        ...existing,
        status: isError ? 'failed' : 'completed',
        output: text,
      }
    }
  }
  return entries.slice(-WORKSPACE_SURFACE_LIMITS.maxTerminalEntries)
}

function formatSandboxMode(presetRef: string): string {
  if (presetRef === 'workspace_write_ask' || presetRef === 'workspace-write-ask') return 'Workspace Write · ask'
  return presetRef || 'Workspace Write · ask'
}

export async function readWorkspaceIdeContext(
  host: ExodusHost,
  request: WorkspaceScopeRequest,
): Promise<SurfaceResult<WorkspaceIdeContextView>> {
  const scope = resolveAuthorizedWorkspaceScope(host, request)
  if (!scope.ok) return deniedResult(scope.reason)

  let terminalLogs: WorkspaceTerminalEntry[] = []
  if (scope.dshSessionId !== null) {
    try {
      const events = await host.native.readSessionEvents(scope.dshSessionId)
      terminalLogs = extractSessionTerminalLogs(events)
    } catch {
      terminalLogs = []
    }
  }
  const settings = host.settings()
  const git = readWorkspaceGitSummary(gitScope(host, scope.resolvedRoot))

  return okResult({
    cwdLabel: scope.rootLabel,
    resolvedRoot: scope.resolvedRoot,
    sandboxMode: formatSandboxMode(settings.permissionPresetRef),
    terminalLogs,
    git,
  })
}
