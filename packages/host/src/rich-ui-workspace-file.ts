import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { RICH_UI_LIMITS, type RichUiDegradeReason } from '@exodus/protocol'
import { containPath } from './path.ts'
import { getRichUiRuntime } from './rich-ui-schema.ts'
import type { HostStore } from './store.ts'

type WorkspaceFileResult =
  | { readonly ok: true, readonly containedPath: string, readonly bytes: Buffer }
  | { readonly ok: false, readonly reason: RichUiDegradeReason }

export function readStoredRichUiWorkspaceFile(
  store: HostStore, viewId: string, path: string, workspaceRootOverride?: string,
): WorkspaceFileResult {
  const view = store.db.prepare(`
    SELECT CASE WHEN t.turn IS NOT NULL THEN json_extract(t.snapshot_json, '$.cwd') ELSE b.cwd END AS cwd
    FROM rich_ui_views v JOIN session_bindings b ON b.binding_id = v.binding_id
    LEFT JOIN turn_bindings t ON t.dsh_session_id = v.dsh_session_id AND t.turn = v.turn
    WHERE v.view_id = ?
  `).get(viewId) as { cwd: string | null } | undefined
  if (view === undefined) return { ok: false, reason: 'access_revoked' }
  const root = workspaceRootOverride ?? getRichUiRuntime(store)?.workspaceRoot()
  return readRichUiWorkspaceFile(root, view.cwd, path)
}

export function readRichUiWorkspaceFile(
  workspaceRoot: string | undefined, cwd: string | null, path: string,
): WorkspaceFileResult {
  if (workspaceRoot === undefined) return { ok: false, reason: 'path_denied' }
  let contained: string
  try {
    const root = containPath(workspaceRoot, cwd ?? workspaceRoot)
    const candidate = resolve(root, path)
    containPath(root, dirname(candidate))
    try {
      // A dangling last-component link still has an authorization boundary.
      if (lstatSync(candidate).isSymbolicLink()) {
        containPath(root, resolve(dirname(candidate), readlinkSync(candidate)))
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    contained = containPath(root, candidate)
  } catch {
    return { ok: false, reason: 'path_denied' }
  }

  let fd: number
  try {
    fd = openSync(contained, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'source_missing' : 'path_denied' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { ok: false, reason: 'path_denied' }
    if (stat.size > RICH_UI_LIMITS.maxFileBytes) return { ok: false, reason: 'source_too_large' }
    const bytes = readFileSync(fd)
    if (bytes.byteLength > RICH_UI_LIMITS.maxFileBytes) return { ok: false, reason: 'source_too_large' }
    return { ok: true, containedPath: contained, bytes }
  } finally {
    closeSync(fd)
  }
}
