import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { WorkspaceScopeRequest } from '@exodus/protocol'
import type { ExodusHost } from './plugin.ts'
import { listAuthorizedWorkspaceRoots } from './workspace-roots-schema.ts'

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

export function isContainedLexical(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function verifyNoSymlinkSegments(
  baseRoot: string,
  target: string,
): { readonly ok: true } | { readonly ok: false, readonly reason: string } {
  const rel = relative(baseRoot, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, reason: 'path_outside_workspace' }
  }
  if (rel === '') return { ok: true }
  let current = baseRoot
  for (const segment of rel.split(sep)) {
    if (!segment || segment === '.') continue
    current = join(current, segment)
    try {
      const st = lstatSync(current)
      if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_denied' }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return { ok: false, reason: code === 'ENOENT' ? 'file_not_found' : 'path_outside_workspace' }
    }
  }
  try {
    const realTarget = realpathSync(target)
    if (!isContainedLexical(baseRoot, realTarget)) return { ok: false, reason: 'symlink_denied' }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'ENOENT' ? 'file_not_found' : 'path_outside_workspace' }
  }
  return { ok: true }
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
  const configuredRoot = host.config.workspaceRoot
  if (!configuredRoot) return { ok: false, reason: 'workspace_not_configured' }
  let baseRoot: string
  try {
    baseRoot = realpathSync(resolve(configuredRoot))
    if (!lstatSync(baseRoot).isDirectory()) return { ok: false, reason: 'workspace_root_missing' }
  } catch {
    return { ok: false, reason: 'workspace_root_missing' }
  }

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

  const allowedRoots = [baseRoot]
  for (const extra of listAuthorizedWorkspaceRoots(host.store)) {
    try {
      const realExtra = realpathSync(resolve(extra))
      if (lstatSync(realExtra).isDirectory() && !allowedRoots.includes(realExtra)) {
        allowedRoots.push(realExtra)
      }
    } catch {
      continue
    }
  }
  const containingRoot = allowedRoots
    .filter(root => isContainedLexical(root, candidateAbs))
    .sort((a, b) => b.length - a.length)[0]
  if (containingRoot === undefined) {
    return { ok: false, reason: 'path_outside_workspace' }
  }
  const segCheck = verifyNoSymlinkSegments(containingRoot, candidateAbs)
  if (!segCheck.ok) {
    return { ok: false, reason: segCheck.reason === 'file_not_found' ? 'workspace_root_missing' : segCheck.reason }
  }
  try {
    const realDir = realpathSync(candidateAbs)
    if (!isContainedLexical(containingRoot, realDir)) return { ok: false, reason: 'symlink_denied' }
    if (!lstatSync(realDir).isDirectory()) return { ok: false, reason: 'workspace_root_missing' }
    return {
      ok: true,
      resolvedRoot: realDir,
      rootLabel: formatWorkspaceRootLabel(realDir),
      dshSessionId,
    }
  } catch {
    return { ok: false, reason: 'workspace_root_missing' }
  }
}
