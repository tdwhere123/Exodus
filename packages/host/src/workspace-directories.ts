import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type {
  SessionBinding,
  SurfaceResult,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListView,
  WorkspaceListDirectoriesRequest,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied, HostError, versionConflict } from './errors.ts'
import { requireRealWorkspaceDirectory } from './path.ts'
import type { ExodusHost } from './plugin.ts'
import { withScopedDirectory } from './scoped-files.ts'
import { addAuthorizedWorkspaceRoot } from './workspace-roots-schema.ts'
import { assertPublicWorkspacePath } from './workspace-private-paths.ts'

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

export function listDirectories(
  host: ExodusHost,
  request: WorkspaceListDirectoriesRequest,
): SurfaceResult<WorkspaceDirectoryListView> {
  const defaultRoot = host.config.workspaceRoot ? resolve(host.config.workspaceRoot) : null
  const requested = request.path?.trim() ? request.path.trim() : defaultBrowseRoot(host)
  if (!isAbsolute(requested) || requested.includes('\0')) {
    return { status: 'denied', dataSource: 'live', reason: 'path_not_absolute' }
  }
  let realPath: string
  try {
    realPath = requireRealWorkspaceDirectory(requested)
  } catch (error) {
    const reason = error instanceof HostError && error.code === 'denied' ? 'symlink_denied' : 'workspace_root_missing'
    return { status: 'denied', dataSource: 'live', reason }
  }

  let dirEntries
  try {
    dirEntries = withScopedDirectory(realPath, (_fd, anchored) => readdirSync(anchored, { withFileTypes: true }))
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
  return host.store.transact(() => {
    const binding = getBinding(host.store, input.bindingId)
    if (binding.status !== 'active') throw denied(`binding "${input.bindingId}" is not active`)
    if (binding.kind !== 'bot_main' && binding.kind !== 'room_member') {
      throw denied(`binding "${input.bindingId}" does not allow direct cwd updates`)
    }
    if (input.expectedVersion !== undefined && binding.version !== input.expectedVersion) {
      throw versionConflict('session_binding', input.expectedVersion, binding.version)
    }
    const nextCwd = input.cwd === null ? null : requireRealWorkspaceDirectory(input.cwd)
    if (nextCwd !== null) {
      assertPublicWorkspacePath(host.store, nextCwd, nextCwd)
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
