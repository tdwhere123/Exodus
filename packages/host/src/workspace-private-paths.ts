import { dirname, join, resolve } from 'node:path'
import { denied, invalid } from './errors.ts'
import { resolveSendCwd, type WorkspaceRootsInput } from './path.ts'
import { readScopedBytes, within } from './scoped-files.ts'
import type { HostStore } from './store.ts'

/** Keep Host state out of workspaces even when the workspace encloses the data home. */
export function privateWorkspacePaths(store: HostStore, cwd: string): readonly string[] {
  if (store.databasePath === ':memory:') return []
  const database = resolve(store.databasePath)
  const home = dirname(database)
  if (cwd !== home && within(cwd, home)) return [home]
  return [
    ...['charters', 'sessions', 'storage', '.dsh', '.agents', 'attachments'].map(name => join(home, name)),
    ...[database, join(home, 'session-query.sqlite')].flatMap(path => ['', '-wal', '-shm', '-journal'].map(suffix => path + suffix)),
  ]
}

export function isPrivateWorkspacePath(store: HostStore, cwd: string, path: string): boolean {
  return privateWorkspacePaths(store, cwd).some(root => within(root, path))
}

export function assertPublicWorkspacePath(store: HostStore, cwd: string, path: string): void {
  if (isPrivateWorkspacePath(store, cwd, path)) throw denied('Exodus Host state is private')
}

export function resolvePublicWorkspaceCwd(store: HostStore, roots: WorkspaceRootsInput, input: string | null): string | null {
  const cwd = resolveSendCwd(roots, input)
  if (cwd !== null) assertPublicWorkspacePath(store, cwd, cwd)
  return cwd
}

export function readWorkspaceResource(store: HostStore, cwd: string | null, path: string): Buffer {
  assertPublicWorkspacePath(store, cwd ?? path, path)
  try { return readScopedBytes(path) }
  catch { throw invalid(`file reference "${path}" is not readable`) }
}
