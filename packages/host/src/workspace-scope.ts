import { isAbsolute, resolve } from 'node:path'
import type { WorkspaceScopeRequest } from '@exodus/protocol'
import { HostError } from './errors.ts'
import { requireRealWorkspaceDirectory } from './path.ts'
import type { ExodusHost } from './plugin.ts'
import { within } from './scoped-files.ts'
import { isPrivateWorkspacePath } from './workspace-private-paths.ts'
import { effectiveWorkspaceRoots } from './workspace-roots-schema.ts'

export type AuthorizedWorkspaceScope =
  | {
    readonly ok: true
    readonly resolvedRoot: string
    readonly rootLabel: string
    readonly dshSessionId: string | null
  }
  | { readonly ok: false, readonly reason: string }

export function formatWorkspaceRootLabel(absPath: string): string {
  const normalized = absPath.replaceAll('\\', '/')
  const home = process.env.HOME?.replaceAll('\\', '/')
  if (home && (normalized === home || normalized.startsWith(`${home}/`))) {
    return `~${normalized.slice(home.length)}`
  }
  return normalized
}

function resolveBindingScope(host: ExodusHost, bindingId: string): {
  readonly ok: true
  readonly cwd: string | null
  readonly dshSessionId: string
} | { readonly ok: false, readonly reason: string } {
  const row = host.store.db.prepare(`
    SELECT binding_id, bot_id, room_id, dsh_session_id, cwd, status
    FROM session_bindings WHERE binding_id = ?
  `).get(bindingId) as {
    binding_id: string
    bot_id: string | null
    room_id: string | null
    dsh_session_id: string
    cwd: string | null
    status: string
  } | undefined
  if (row === undefined) return { ok: false, reason: 'binding_not_found' }
  if (row.bot_id !== null) {
    const bot = host.store.db.prepare(
      'SELECT lifecycle_state FROM bots WHERE bot_id = ?',
    ).get(row.bot_id) as { lifecycle_state: string } | undefined
    if (bot === undefined || bot.lifecycle_state === 'deleted_tombstone') {
      return { ok: false, reason: 'binding_revoked' }
    }
  }
  if (row.room_id !== null) {
    const room = host.store.db.prepare(
      'SELECT room_id FROM rooms WHERE room_id = ?',
    ).get(row.room_id) as { room_id: string } | undefined
    if (room === undefined) return { ok: false, reason: 'room_not_found' }
  }
  let effectiveCwd = row.cwd
  if (effectiveCwd === null) {
    const latestTurn = host.store.db.prepare(`
      SELECT json_extract(snapshot_json, '$.cwd') AS cwd
      FROM turn_bindings WHERE dsh_session_id = ? ORDER BY turn DESC LIMIT 1
    `).get(row.dsh_session_id) as { cwd: string | null } | undefined
    effectiveCwd = latestTurn?.cwd ?? null
  }
  return { ok: true, cwd: effectiveCwd, dshSessionId: row.dsh_session_id }
}

function resolveRoomScope(host: ExodusHost, roomId: string): {
  readonly ok: true
  readonly cwd: string | null
  readonly dshSessionId: string | null
} | { readonly ok: false, readonly reason: string } {
  const room = host.store.db.prepare(
    'SELECT room_id, coordinator_bot_id FROM rooms WHERE room_id = ?',
  ).get(roomId) as { room_id: string, coordinator_bot_id: string } | undefined
  if (room === undefined) return { ok: false, reason: 'room_not_found' }
  const memberBinding = host.store.db.prepare(`
    SELECT dsh_session_id, cwd FROM session_bindings
    WHERE room_id = ? AND kind = 'room_member' AND status = 'active'
    ORDER BY CASE WHEN bot_id = ? THEN 0 ELSE 1 END, binding_id ASC LIMIT 1
  `).get(roomId, room.coordinator_bot_id) as { dsh_session_id: string, cwd: string | null } | undefined
  return {
    ok: true,
    cwd: memberBinding?.cwd ?? null,
    dshSessionId: memberBinding?.dsh_session_id ?? null,
  }
}

export function resolveAuthorizedWorkspaceScope(
  host: ExodusHost,
  request: WorkspaceScopeRequest,
): AuthorizedWorkspaceScope {
  const allowedRoots = effectiveWorkspaceRoots(host.store, host.config.workspaceRoot).map(root => resolve(root))
  const baseRoot = allowedRoots[0]
  if (baseRoot === undefined) return { ok: false, reason: 'workspace_not_configured' }

  let bindingCwd: string | null = null
  let dshSessionId: string | null = null
  if (request.bindingId) {
    const resolved = resolveBindingScope(host, request.bindingId)
    if (!resolved.ok) return resolved
    bindingCwd = resolved.cwd
    dshSessionId = resolved.dshSessionId
  } else if (request.roomId) {
    const resolved = resolveRoomScope(host, request.roomId)
    if (!resolved.ok) return resolved
    bindingCwd = resolved.cwd
    dshSessionId = resolved.dshSessionId
  }

  const rawRequestedCwd = request.cwd?.trim() ? request.cwd.trim() : null
  const candidateRaw = rawRequestedCwd ?? bindingCwd ?? baseRoot
  const candidateAbs = isAbsolute(candidateRaw) ? resolve(candidateRaw) : resolve(baseRoot, candidateRaw)

  if (!allowedRoots.some(root => within(root, candidateAbs))) {
    return { ok: false, reason: 'path_outside_workspace' }
  }
  try {
    const realDir = requireRealWorkspaceDirectory(candidateAbs)
    if (isPrivateWorkspacePath(host.store, realDir, realDir)) return { ok: false, reason: 'host_state_private' }
    return {
      ok: true,
      resolvedRoot: realDir,
      rootLabel: formatWorkspaceRootLabel(realDir),
      dshSessionId,
    }
  } catch (error) {
    return { ok: false, reason: error instanceof HostError && error.code === 'denied' ? 'symlink_denied' : 'workspace_root_missing' }
  }
}
