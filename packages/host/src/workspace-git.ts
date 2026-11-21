import { execFileSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  WORKSPACE_SURFACE_LIMITS,
  WORKSPACE_TREE_SKIP_DIRS,
  type WorkspaceDiffFile,
  type WorkspaceDiffHunk,
  type WorkspaceDiffLine,
  type WorkspaceDiffStatus,
  type WorkspaceGitDiffView,
  type WorkspaceGitSummary,
} from '@exodus/protocol'

const GIT_TIMEOUT_MS = 3000
const GIT_MAX_BUFFER = 4 * 1024 * 1024
const SKIP_DIR_SET = new Set<string>(WORKSPACE_TREE_SKIP_DIRS)

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  }
}

function runGit(cwd: string, args: readonly string[]): { readonly ok: true, readonly stdout: string } | { readonly ok: false } {
  try {
    const stdout = execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      encoding: 'utf8',
      env: gitEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, stdout }
  } catch {
    return { ok: false }
  }
}

export function isInsideGitRepo(cwd: string): boolean {
  const res = runGit(cwd, ['rev-parse', '--is-inside-work-tree'])
  return res.ok && res.stdout.trim() === 'true'
}

export function readGitBranchName(cwd: string): string | null {
  if (!isInsideGitRepo(cwd)) return null
  const sym = runGit(cwd, ['symbolic-ref', '--short', 'HEAD'])
  if (sym.ok && sym.stdout.trim().length > 0) return sym.stdout.trim()
  const rev = runGit(cwd, ['rev-parse', '--short', 'HEAD'])
  if (rev.ok && rev.stdout.trim().length > 0) return `HEAD@${rev.stdout.trim()}`
  return null
}

function sanitizeRemoteUrl(raw: string): string {
  const trimmed = raw.trim()
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed)
      parsed.username = ''
      parsed.password = ''
      return parsed.toString().replace(/\/$/, '')
    }
  } catch {
    // Fall through to raw sanitized form below.
  }
  return trimmed.replace(/\/\/[^/@]+@/, '//')
}

export function readGitStatusMap(cwd: string): ReadonlyMap<string, WorkspaceDiffStatus> {
  const map = new Map<string, WorkspaceDiffStatus>()
  if (!isInsideGitRepo(cwd)) return map
  const res = runGit(cwd, ['status', '--porcelain=v1', '-uall'])
  if (!res.ok) return map
  for (const rawLine of res.stdout.split('\n')) {
    if (rawLine.length < 4) continue
    const code = rawLine.slice(0, 2)
    let pathPart = unquoteGitPath(rawLine.slice(3))
    const arrowIdx = pathPart.indexOf(' -> ')
    if (arrowIdx >= 0) pathPart = unquoteGitPath(pathPart.slice(arrowIdx + 4))
    const normalized = pathPart.replaceAll('\\', '/').replace(/^\.\//, '')
    if (!normalized) continue
    map.set(normalized, mapPorcelainCode(code))
  }
  return map
}

function mapPorcelainCode(code: string): WorkspaceDiffStatus {
  if (code === '??') return 'U'
  const x = code[0] ?? ' '
  const y = code[1] ?? ' '
  if (x === 'R' || y === 'R') return 'R'
  if (x === 'D' || y === 'D') return 'D'
  if (x === 'A' || y === 'A') return 'A'
  return 'M'
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return trimmed
}

function splitPathParts(relPath: string): { readonly filename: string, readonly dir: string } {
  const normalized = relPath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return { filename: normalized, dir: '' }
  return { filename: normalized.slice(idx + 1), dir: normalized.slice(0, idx + 1) }
}

function isSkippedRelativePath(relPath: string): boolean {
  return relPath.split('/').some(seg => SKIP_DIR_SET.has(seg))
}

function parseUnifiedDiff(diffText: string): WorkspaceDiffFile[] {
  const files: WorkspaceDiffFile[] = []
  if (!diffText.trim()) return files
  const lines = diffText.split('\n')
  let idx = 0

  while (idx < lines.length && files.length < WORKSPACE_SURFACE_LIMITS.maxDiffFiles) {
    const line = lines[idx]!
    if (!line.startsWith('diff --git ')) {
      idx += 1
      continue
    }
    const headerMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
    let filePath = headerMatch ? unquoteGitPath(headerMatch[2]!) : ''
    let status: WorkspaceDiffStatus = 'M'
    const hunks: WorkspaceDiffHunk[] = []
    let added = 0
    let deleted = 0
    let totalEmittedLines = 0
    idx += 1

    while (idx < lines.length && !lines[idx]!.startsWith('diff --git ')) {
      const cur = lines[idx]!
      if (cur.startsWith('new file mode ')) { status = 'A'; idx += 1; continue }
      if (cur.startsWith('deleted file mode ')) { status = 'D'; idx += 1; continue }
      if (cur.startsWith('rename to ')) { status = 'R'; filePath = unquoteGitPath(cur.slice('rename to '.length)); idx += 1; continue }
      if (cur.startsWith('+++ b/')) { filePath = unquoteGitPath(cur.slice('+++ b/'.length)); idx += 1; continue }
      if (cur.startsWith('--- a/') && status === 'D' && !filePath) { filePath = unquoteGitPath(cur.slice('--- a/'.length)); idx += 1; continue }
      if (cur.startsWith('@@ ')) {
        const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(cur)
        let oldLine = hunkMatch ? Number(hunkMatch[1]) : 1
        let newLine = hunkMatch ? Number(hunkMatch[2]) : 1
        const hunkLines: WorkspaceDiffLine[] = []
        idx += 1
        while (idx < lines.length) {
          const hLine = lines[idx]!
          if (hLine.startsWith('diff --git ') || hLine.startsWith('@@ ')) break
          if (hLine.startsWith('\\ No newline at end of file')) { idx += 1; continue }
          const prefix = hLine[0]
          if (prefix === '+' || prefix === '-' || prefix === ' ') {
            if (prefix === '+') added += 1
            else if (prefix === '-') deleted += 1
            if (totalEmittedLines < WORKSPACE_SURFACE_LIMITS.maxDiffLinesPerFile) {
              if (prefix === '+') {
                hunkLines.push({ oldLn: '', newLn: String(newLine), type: 'add', code: hLine.slice(1) })
                newLine += 1
              } else if (prefix === '-') {
                hunkLines.push({ oldLn: String(oldLine), newLn: '', type: 'del', code: hLine.slice(1) })
                oldLine += 1
              } else {
                hunkLines.push({ oldLn: String(oldLine), newLn: String(newLine), type: 'ctx', code: hLine.slice(1) })
                oldLine += 1
                newLine += 1
              }
              totalEmittedLines += 1
            } else {
              if (prefix === '+') newLine += 1
              else if (prefix === '-') oldLine += 1
              else { oldLine += 1; newLine += 1 }
            }
          }
          idx += 1
        }
        hunks.push({ header: cur, lines: hunkLines })
        continue
      }
      idx += 1
    }

    if (filePath && !isSkippedRelativePath(filePath)) {
      const { filename, dir } = splitPathParts(filePath)
      files.push({ path: filePath, filename, dir, status, added, deleted, hunks })
    }
  }
  return files
}

function buildUntrackedDiffFile(resolvedRoot: string, relPath: string): WorkspaceDiffFile | null {
  if (isSkippedRelativePath(relPath)) return null
  const candidate = resolve(resolvedRoot, relPath)
  const rel = relative(resolvedRoot, candidate)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  try {
    if (lstatSync(candidate).isSymbolicLink()) return null
    const real = realpathSync(candidate)
    const realRel = relative(resolvedRoot, real)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) return null
  } catch {
    return null
  }

  let fd: number
  try {
    fd = openSync(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return null
    const readCap = Math.min(stat.size, 64 * 1024)
    const buf = Buffer.allocUnsafe(readCap)
    let offset = 0
    while (offset < readCap) {
      const bytes = readSync(fd, buf, offset, readCap - offset, null)
      if (bytes <= 0) break
      offset += bytes
    }
    const slice = buf.subarray(0, offset)
    if (slice.includes(0)) return null
    const text = new TextDecoder('utf-8', { fatal: false }).decode(slice)
    const rawLines = text.length === 0 ? [] : text.split(/\r\n?|\n/)
    if (rawLines.length > 0 && rawLines.at(-1) === '') rawLines.pop()
    const cappedLines = rawLines.slice(0, WORKSPACE_SURFACE_LIMITS.maxDiffLinesPerFile)
    const hunkLines: WorkspaceDiffLine[] = cappedLines.map((code, i) => ({
      oldLn: '',
      newLn: String(i + 1),
      type: 'add',
      code,
    }))
    const { filename, dir } = splitPathParts(relPath)
    return {
      path: relPath,
      filename,
      dir,
      status: 'A',
      added: rawLines.length,
      deleted: 0,
      hunks: hunkLines.length > 0
        ? [{ header: `@@ -0,0 +1,${rawLines.length} @@ 新建未追踪文件`, lines: hunkLines }]
        : [],
    }
  } finally {
    closeSync(fd)
  }
}

export function readWorkspaceGitDiff(resolvedRoot: string): WorkspaceGitDiffView {
  if (!isInsideGitRepo(resolvedRoot)) {
    return {
      isGitRepo: false,
      branch: null,
      compareRef: null,
      totalAdded: 0,
      totalDeleted: 0,
      files: [],
    }
  }
  const branch = readGitBranchName(resolvedRoot)
  const upstreamRes = runGit(resolvedRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  const upstream = upstreamRes.ok && upstreamRes.stdout.trim().length > 0 ? upstreamRes.stdout.trim() : null
  const hasHead = runGit(resolvedRoot, ['rev-parse', '--verify', 'HEAD']).ok
  const diffRes = hasHead
    ? runGit(resolvedRoot, ['diff', 'HEAD', '--unified=3', '--no-color', '--no-ext-diff'])
    : runGit(resolvedRoot, ['diff', '--cached', '--unified=3', '--no-color', '--no-ext-diff'])
  const files = diffRes.ok ? parseUnifiedDiff(diffRes.stdout) : []
  const seenPaths = new Set(files.map(file => file.path))

  const statusMap = readGitStatusMap(resolvedRoot)
  for (const [relPath, status] of statusMap) {
    if (files.length >= WORKSPACE_SURFACE_LIMITS.maxDiffFiles) break
    if (status !== 'U' || seenPaths.has(relPath)) continue
    const synth = buildUntrackedDiffFile(resolvedRoot, relPath)
    if (synth !== null) {
      files.push(synth)
      seenPaths.add(relPath)
    }
  }

  const totalAdded = files.reduce((sum, f) => sum + f.added, 0)
  const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0)
  return {
    isGitRepo: true,
    branch,
    compareRef: upstream ?? (hasHead ? 'HEAD' : null),
    totalAdded,
    totalDeleted,
    files,
  }
}

export function readWorkspaceGitSummary(resolvedRoot: string): WorkspaceGitSummary {
  const diff = readWorkspaceGitDiff(resolvedRoot)
  if (!diff.isGitRepo) {
    return {
      isGitRepo: false,
      branch: null,
      upstream: null,
      remoteUrl: null,
      ahead: null,
      behind: null,
      changedFiles: 0,
      totalAdded: 0,
      totalDeleted: 0,
      hasPullRequest: false,
    }
  }
  const upstreamRes = runGit(resolvedRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  const upstream = upstreamRes.ok && upstreamRes.stdout.trim().length > 0 ? upstreamRes.stdout.trim() : null
  const remoteRes = runGit(resolvedRoot, ['config', '--get', 'remote.origin.url'])
  const remoteUrl = remoteRes.ok && remoteRes.stdout.trim().length > 0 ? sanitizeRemoteUrl(remoteRes.stdout) : null

  let ahead: number | null = null
  let behind: number | null = null
  if (upstream !== null) {
    const counts = runGit(resolvedRoot, ['rev-list', '--left-right', '--count', `HEAD...${upstream}`])
    if (counts.ok) {
      const parts = counts.stdout.trim().split(/\s+/)
      const a = Number(parts[0])
      const b = Number(parts[1])
      if (Number.isSafeInteger(a) && a >= 0 && Number.isSafeInteger(b) && b >= 0) {
        ahead = a
        behind = b
      }
    }
  }

  return {
    isGitRepo: true,
    branch: diff.branch,
    upstream,
    remoteUrl,
    ahead,
    behind,
    changedFiles: diff.files.length,
    totalAdded: diff.totalAdded,
    totalDeleted: diff.totalDeleted,
    hasPullRequest: false,
  }
}
