import type { HostStore } from './store.ts'

export const WORKSPACE_ROOTS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS authorized_workspace_roots (
  root_path TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);
`

export function listAuthorizedWorkspaceRoots(store: HostStore): string[] {
  const rows = store.db.prepare(
    'SELECT root_path FROM authorized_workspace_roots ORDER BY added_at ASC, root_path ASC',
  ).all() as { root_path: string }[]
  return rows.map(row => row.root_path)
}

export function addAuthorizedWorkspaceRoot(store: HostStore, rootPath: string): void {
  store.db.prepare(
    'INSERT OR IGNORE INTO authorized_workspace_roots (root_path, added_at) VALUES (?, ?)',
  ).run(rootPath, Date.now())
}

export function effectiveWorkspaceRoots(store: HostStore, baseRoot: string | undefined): string[] {
  const extra = listAuthorizedWorkspaceRoots(store)
  return baseRoot === undefined ? extra : [baseRoot, ...extra]
}
