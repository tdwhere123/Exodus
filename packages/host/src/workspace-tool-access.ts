import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionBinding } from '@exodus/protocol'
import { managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import { resolveSendCwd } from './path.ts'
import type { ExodusHost } from './plugin.ts'
import { roomTurnWasRevoked } from './room-stream-projection.ts'
import { requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import { scopedPath, within, withScopedDirectory } from './scoped-files.ts'
import { recheckClaim } from './send.ts'
import { turnSnapshot } from './turn-bindings.ts'
import { roomTurnLeaseOwner } from './workspace-write-gate.ts'
import { effectiveWorkspaceRoots } from './workspace-roots-schema.ts'

export function bindingWorkspace(host: ExodusHost, binding: SessionBinding) {
  const turn = host.native.currentTurn(binding.dshSessionId)
  const snapshot = turn === null ? undefined : turnSnapshot(host.store, binding.dshSessionId, turn)
  return { cwd: snapshot === undefined ? binding.cwd : snapshot.cwd, turn, snapshot }
}

export function hasWorkspace(host: ExodusHost, sessionId: string): boolean {
  const binding = managedBindingBySession(host.store, sessionId)
  return binding?.status === 'active' && bindingWorkspace(host, binding).cwd !== null
}

/** Prevent a workspace attachment from exposing Exodus' own private state. */
export function privateWorkspacePaths(host: ExodusHost, cwd: string): readonly string[] {
  if (host.store.databasePath === ':memory:') return []
  const database = resolve(host.store.databasePath)
  const home = dirname(database)
  if (cwd !== home && within(cwd, home)) return [home]
  return [
    ...['charters', 'sessions', 'storage', '.dsh', '.agents', 'attachments']
      .map(name => join(home, name)),
    ...[database, join(home, 'session-query.sqlite')].flatMap(path => ['', '-wal', '-shm', '-journal'].map(suffix => path + suffix)),
  ]
}

export function workspacePath(host: ExodusHost, cwd: string, input: string): string {
  const path = scopedPath(cwd, input)
  if (privateWorkspacePaths(host, cwd).some(root => within(root, path))) {
    throw denied('Exodus Host state is private')
  }
  return path
}

export function requireToolWorkspace(ctx: Context, host: ExodusHost, session: Session | undefined, writing = false) {
  const binding = session === undefined ? undefined : managedBindingBySession(host.store, session.id)
  if (session === undefined || binding?.status !== 'active') throw denied('workspace tools require an active Exodus binding')
  const { cwd, turn, snapshot } = bindingWorkspace(host, binding)
  if (cwd === null) throw denied('no workspace directory is attached')
  const botId = binding.botId ?? binding.callerBotId
  if (botId === null || readSettings(host.store).globalEmergencyStop) throw denied('workspace tool authority is unavailable')
  requireActiveBot(host.store, botId)
  if (snapshot !== undefined) recheckClaim(host.store, snapshot, botId)
  else if (resolveSendCwd(effectiveWorkspaceRoots(host.store, host.config.workspaceRoot), cwd) !== cwd) throw denied('workspace directory changed')
  if (binding.roomId !== null) {
    requireActiveRoom(host.store, binding.roomId)
    requireActiveRoomMember(host.store, binding.roomId, botId)
    if (turn !== null && roomTurnWasRevoked(host.store, binding.bindingId, turn)) throw denied('Room Turn authority was revoked')
    if (writing && (turn === null || host.store.db.prepare(`SELECT 1 FROM workspace_write_leases
      WHERE owner_kind = 'room_member' AND owner_id = ? AND lease_epoch = 1 AND normalized_scope = ?`)
      .get(roomTurnLeaseOwner(binding.dshSessionId, turn), cwd) === undefined)) {
      throw denied('Room workspace write lease is unavailable')
    }
  }
  workspacePath(host, cwd, cwd)
  withScopedDirectory(cwd, () => undefined)
  if (writing) {
    const policy = ctx.get('sandboxPolicy')?.resolve({ session })
    if (policy === undefined || policy.mode === 'read-only') throw denied('DSH sandbox does not permit workspace writes')
  }
  return { cwd, turn }
}
