import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  SessionBinding,
  SurfaceResult,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListView,
  WorkspaceListDirectoriesRequest,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied, invalid, versionConflict } from './errors.ts'
import type { ExodusHost } from './plugin.ts'
import { addAuthorizedWorkspaceRoot } from './workspace-roots-schema.ts'

const MAX_DIRECTORY_ENTRIES = 200

function buildAncestors(absPath: string): WorkspaceDirectoryEntry[] {
  const chain: WorkspaceDirectoryEntry[] = []
  let current = absPath
  while (true) {
    const parent = dirname(current)
    chain.push({
      name: current === parent ? current : basename(current),
      path: current,
    })
    if (parent === current) break
    current = parent
  }
  chain.reverse()
  return chain
}

function defaultBrowseRoot(host: ExodusHost): string {
  const candidates = [host.config.workspaceRoot, process.env.HOME, homedir(), process.cwd()]
  for (const raw of candidates) {
    if (!raw || raw.trim().length === 0) continue
    try {
      const resolved = realpathSync(resolve(raw))
      if (lstatSync(resolved).isDirectory()) return resolved
    } catch {
      continue
    }
  }
  return '/'
}

function verifyExactRealDirectory(rawPath: string): string {
  if (!isAbsolute(rawPath) || rawPath.includes('\0')) {
    throw invalid('cwd must be an absolute directory path')
  }
  const normalized = resolve(rawPath)
  const root = dirname(normalized) === normalized ? normalized : resolve('/')
  const relParts = normalized.slice(root.length).split(sep).filter(Boolean)
  let cursor = root
  for (const segment of relParts) {
    cursor = join(cursor, segment)
    let st
    try {
      st = lstatSync(cursor)
    } catch {
      throw invalid(`workspace directory "${rawPath}" does not exist`)
    }
    if (st.isSymbolicLink()) {
      throw denied(`workspace directory "${rawPath}" cannot traverse symbolic links`)
    }
  }
  let finalStat
  let real
  try {
    finalStat = lstatSync(normalized)
    real = realpathSync(normalized)
  } catch {
    throw invalid(`workspace directory "${rawPath}" is not readable`)
  }
  if (!finalStat.isDirectory() || real !== normalized) {
    throw invalid(`workspace directory "${rawPath}" must be a real non-symlink directory`)
  }
  return real
}

export function listDirectories(
  host: ExodusHost,
  request: WorkspaceListDirectoriesRequest,
): SurfaceResult<WorkspaceDirectoryListView> {
  const defaultRoot = host.config.workspaceRoot ? resolve(host.config.workspaceRoot) : null
  const requested = request.path?.trim() ? request.path.trim() : defaultBrowseRoot(host)
  if (!isAbsolute(requested) || requested.includes('\0')) {
    return { status: 'denied', dataSource: 'live', reason: 'path_not_absolute' }
  }
  const normalized = resolve(requested)
  let targetStat
  let realPath: string
  try {
    targetStat = lstatSync(normalized)
    if (targetStat.isSymbolicLink()) {
      return { status: 'denied', dataSource: 'live', reason: 'symlink_denied' }
    }
    realPath = realpathSync(normalized)
    if (!lstatSync(realPath).isDirectory()) {
      return { status: 'denied', dataSource: 'live', reason: 'workspace_root_missing' }
    }
  } catch {
    return { status: 'denied', dataSource: 'live', reason: 'workspace_root_missing' }
  }

  let dirEntries
  try {
    dirEntries = readdirSync(realPath, { withFileTypes: true })
  } catch {
    return { status: 'denied', dataSource: 'live', reason: 'directory_unreadable' }
  }

  const dirs = dirEntries
    .filter(entry => !entry.isSymbolicLink() && entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
  const truncated = dirs.length > MAX_DIRECTORY_ENTRIES
  const entries: WorkspaceDirectoryEntry[] = dirs.slice(0, MAX_DIRECTORY_ENTRIES).map(entry => ({
    name: entry.name,
    path: join(realPath, entry.name),
  }))
  const parent = dirname(realPath)
  return {
    status: 'ok',
    dataSource: 'live',
    value: {
      defaultRoot,
      currentPath: realPath,
      parentPath: parent === realPath ? null : parent,
      ancestors: buildAncestors(realPath),
      entries,
      truncated,
    },
  }
}

export function setBindingCwd(
  host: ExodusHost,
  input: { readonly bindingId: string, readonly cwd: string | null, readonly expectedVersion?: number },
): SessionBinding {
  const binding = getBinding(host.store, input.bindingId)
  if (binding.status !== 'active') {
    throw denied(`binding "${input.bindingId}" is not active`)
  }
  if (binding.kind !== 'bot_main' && binding.kind !== 'room_member') {
    throw denied(`binding "${input.bindingId}" does not allow direct cwd updates`)
  }
  if (input.expectedVersion !== undefined && binding.version !== input.expectedVersion) {
    throw versionConflict('session_binding', input.expectedVersion, binding.version)
  }

  const nextCwd = input.cwd === null ? null : verifyExactRealDirectory(input.cwd)
  return host.store.transact(() => {
    if (nextCwd !== null) {
      addAuthorizedWorkspaceRoot(host.store, nextCwd)
    }
    host.store.db.prepare(
      'UPDATE session_bindings SET cwd = ?, version = version + 1 WHERE binding_id = ?',
    ).run(nextCwd, input.bindingId)
    const updated = getBinding(host.store, input.bindingId)
    host.store.appendEvent('binding/updated', {
      bindingId: updated.bindingId,
      cwd: updated.cwd,
      version: updated.version,
    })
    return updated
  })
}
