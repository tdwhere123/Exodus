import { botId, roomId, sourceRef, type MemoryScope, type SourceView } from '@exodus/protocol'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaAclKernel, type AlayaCapturedAuthor } from './alaya-ports.ts'
import { readAuthorizedImportSource } from './import-source-access.ts'
import { containPath } from './path.ts'
import type { HostStore } from './store.ts'

export type AlayaCaller = Parameters<AlayaAclKernel['canCallerReadSource']>[0]
export type AlayaSourceRow = {
  source_ref: string, source_version: number, content_digest: string,
  channel: 'main' | 'room' | 'fork' | 'import', container_id: string, message_id: string,
  author_json: string, author_bot_id: string | null, audience_scope: 'agent_private' | 'room_shared' | 'user_imported',
  owner_bot_id: string | null, room_id: string | null, workspace_id: string, occurrence_id: string,
  privacy_state: 'active' | 'archived' | 'erased', excerpt_text: string,
}

export function currentAlayaGrantVersion(store: HostStore): number {
  return (store.db.prepare('SELECT grant_version FROM alaya_authority WHERE id = 1').get() as { grant_version: number }).grant_version
}

export function advanceAlayaGrantVersion(store: HostStore): number {
  return (store.db.prepare('UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1 RETURNING grant_version').get() as { grant_version: number }).grant_version
}

export function alayaSource(store: HostStore, ref: string, version?: number): AlayaSourceRow | undefined {
  const condition = version === undefined ? '' : 'AND source_version = ?'
  return store.db.prepare(`SELECT * FROM alaya_sources WHERE source_ref = ? ${condition} ORDER BY source_version DESC LIMIT 1`)
    .get(...(version === undefined ? [ref] : [ref, version])) as AlayaSourceRow | undefined
}

export function botLifecycle(store: HostStore, id: string): string | undefined {
  return (store.db.prepare('SELECT lifecycle_state FROM bots WHERE bot_id = ?').get(id) as { lifecycle_state: string } | undefined)?.lifecycle_state
}

export function activeAlayaRoom(store: HostStore, room: string): boolean {
  return store.db.prepare("SELECT 1 FROM rooms WHERE room_id = ? AND lifecycle_state = 'active'").get(room) !== undefined
}

export function activeAlayaRoomMember(store: HostStore, room: string, bot: string): boolean {
  return store.db.prepare(`SELECT 1 FROM room_members m JOIN rooms r ON r.room_id = m.room_id JOIN bots b ON b.bot_id = m.bot_id
    WHERE m.room_id = ? AND m.bot_id = ? AND m.status = 'active' AND r.lifecycle_state = 'active' AND b.lifecycle_state = 'active'`)
    .get(room, bot) !== undefined
}

export function alayaGrant(store: HostStore, ref: string, kind: 'bot' | 'room', grantee: string): string | undefined {
  return (store.db.prepare('SELECT state FROM alaya_source_grants WHERE source_ref = ? AND grantee_kind = ? AND grantee_id = ?')
    .get(ref, kind, grantee) as { state: string } | undefined)?.state
}

export function canonicalRoomSourceRef(room: string, messageId: string): string {
  return `room:${room}:msg:${messageId}`
}

export function writeAlayaGrant(
  store: HostStore, ref: string, kind: 'bot' | 'room', grantee: string,
  version: number, state: 'active' | 'suspended' | 'revoked', reason: string | null,
): void {
  store.db.prepare(`INSERT INTO alaya_source_grants VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_ref, grantee_kind, grantee_id) DO UPDATE SET
    state = excluded.state, grant_version = excluded.grant_version, reason = excluded.reason`)
    .run(ref, kind, grantee, state, version, reason)
}

function importLedgerRef(store: HostStore, ref: string, container: string): string | undefined {
  const row = store.db.prepare(`SELECT l.source_ref, l.source_path, g.root_path FROM import_ledger_sources l JOIN import_tool_grants g ON g.tool = l.tool
    WHERE (l.source_ref IN (?, ?) OR l.session_key = ?) AND l.withdrawn_at IS NULL
      AND g.authorization = 'granted' AND g.root_path IS NOT NULL
    ORDER BY l.source_ref = ? DESC LIMIT 1`).get(ref, container, container, ref) as
    { source_ref: string, source_path: string | null, root_path: string } | undefined
  if (row?.source_path == null) return
  try { return containPath(row.root_path, row.source_path) === row.source_path ? row.source_ref : undefined }
  catch { return undefined }
}

export function importSourceAuthorized(store: HostStore, ref: string, container: string): boolean {
  return importLedgerRef(store, ref, container) !== undefined
}

export function alayaScopeMatches(scope: MemoryScope, kind: 'bot' | 'room_shared', id: string): boolean {
  const lens = scope.kind === 'user_admin' ? scope.lens : scope
  return lens.kind === 'all' || (lens.kind === 'bot' && kind === 'bot' && lens.botId === id)
    || (lens.kind === 'room_shared' && kind === 'room_shared' && lens.roomId === id)
}

export function workspaceForScope(scope: Exclude<MemoryScope, { kind: 'user_admin' }>): string {
  return scope.kind === 'bot' ? botAlayaWorkspaceId(scope.botId) : roomAlayaWorkspaceId(scope.roomId)
}

export function canReadAlayaSource(store: HostStore, caller: AlayaCaller, row: AlayaSourceRow): boolean {
  if (row.privacy_state === 'erased') return false
  const ref = row.source_ref
  if (row.channel === 'import' && !importSourceAuthorized(store, ref, row.container_id)) return false
  if (caller.kind === 'owner_admin') {
    const lens = caller.scope.kind === 'user_admin' ? caller.scope.lens : caller.scope
    if (lens.kind === 'all') return true
    if (lens.kind === 'room_shared') return (row.room_id === lens.roomId || activeAlayaRoom(store, lens.roomId))
      && alayaGrant(store, ref, 'room', lens.roomId) === 'active'
    return botLifecycle(store, lens.botId) !== 'deleted_tombstone' && (row.owner_bot_id === lens.botId
      || alayaGrant(store, ref, 'bot', lens.botId) === 'active')
  }
  const bot = caller.botId, targetRoom = caller.roomId
  if (row.privacy_state !== 'active' || botLifecycle(store, bot) !== 'active') return false
  if (row.room_id !== null) {
    const canonical = canonicalRoomSourceRef(row.room_id, row.message_id)
    if (!activeAlayaRoomMember(store, row.room_id, bot) || alayaGrant(store, ref, 'room', row.room_id) !== 'active'
      || alayaGrant(store, canonical, 'room', row.room_id) === 'revoked'
      || alayaGrant(store, canonical, 'bot', bot) === 'revoked'
      || (targetRoom !== null && alayaGrant(store, canonical, 'room', targetRoom) === 'revoked')) return false
  }
  if (targetRoom !== null && (!activeAlayaRoomMember(store, targetRoom, bot)
    || alayaGrant(store, ref, 'room', targetRoom) !== 'active')) return false
  return alayaGrant(store, ref, 'bot', bot) === 'active'
}

export function projectAlayaSource(store: HostStore, row: AlayaSourceRow): SourceView | null {
  const ref = sourceRef(row.source_ref)
  if (row.channel === 'import') {
    const ledgerRef = importLedgerRef(store, ref, row.container_id)
    if (ledgerRef === undefined) return null
    const read = readAuthorizedImportSource(store, sourceRef(ledgerRef))
    return read.status === 'ok' ? { ...read.source, sourceRef: ref, excerpt: row.excerpt_text } : null
  }
  const author = JSON.parse(row.author_json) as AlayaCapturedAuthor
  const tombstoned = row.author_bot_id !== null && botLifecycle(store, row.author_bot_id) === 'deleted_tombstone'
  return {
    kind: 'exodus_message', sourceRef: ref, messageId: row.message_id,
    location: row.room_id === null ? { kind: 'bot', botId: botId(row.owner_bot_id!) } : { kind: 'room', roomId: roomId(row.room_id) },
    excerpt: row.excerpt_text,
    author: tombstoned ? { kind: 'deleted_bot_tombstone', name: 'Deleted' } : author,
  }
}
