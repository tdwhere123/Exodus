import { parseMemoryScope, type MemoryScope } from '@exodus/protocol'
import { createAlayaContextAuthorization, readContextDelivery, recordDeliverySnapshot } from './alaya-context-auth.ts'
import { isRetiredMemory } from './alaya-engine-schema.ts'
import { createAlayaWorkDelegation } from './alaya-work-delegation.ts'
import { applyAlayaBotLifecycle, recoverAlayaLifecycleBarriers, registerAlayaPrivatePurge, type PurgeAlayaPrivate } from './alaya-lifecycle.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaAclKernel, type AlayaSourceAdmissionRecord } from './alaya-ports.ts'
import {
  activeAlayaRoom, activeAlayaRoomMember, advanceAlayaGrantVersion, alayaGrant, alayaScopeMatches, alayaSource,
  botLifecycle, canonicalRoomSourceRef, canReadAlayaSource, currentAlayaGrantVersion, importSourceAuthorized, projectAlayaSource,
  workspaceForScope, writeAlayaGrant, type AlayaCaller, type AlayaSourceRow,
} from './alaya-source-access.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import type { HostStore } from './store.ts'

type GrantTarget = Pick<Parameters<AlayaAclKernel['revokeSourceGrant']>[0], 'sourceRef' | 'granteeKind' | 'granteeId'>
type SourceVersion = { ref: string, version: number }
type MemoryIndexRow = { scope_kind: 'bot' | 'room_shared', scope_id: string, source_versions_json: string }

export function createAlayaAclKernel(store: HostStore, options: { readonly purgePrivate?: PurgeAlayaPrivate } = {}) {
  recoverAlayaLifecycleBarriers(store)
  if (options.purgePrivate !== undefined) registerAlayaPrivatePurge(store, options.purgePrivate)
  const canCallerReadSource: AlayaAclKernel['canCallerReadSource'] = (caller, ref) => {
    const source = alayaSource(store, ref)
    return source !== undefined && canReadAlayaSource(store, caller, source)
  }
  const resolveSourceViews: AlayaAclKernel['resolveSourceViews'] = (caller, refs) => [...new Set(refs)].flatMap(ref => {
    const source = alayaSource(store, ref)
    if (source === undefined || !canReadAlayaSource(store, caller, source)) return []
    const view = projectAlayaSource(store, source)
    return view === null ? [] : [view]
  })
  const work = createAlayaWorkDelegation(store)
  return {
    contextAuthorizationPort: createAlayaContextAuthorization(store),
    canCallerReadSource,
    resolveSourceViews,
    ...work,
    admitSource: record => store.transact(() => admitSource(store, record)),
    indexMemoryObject: input => store.transact(() => indexMemory(store, input)),
    filterAuthorizedMemories: (caller, candidates) => ({
      allowed: candidates.filter(candidate => canReadIndexedMemory(store, caller, candidate)),
      grantVersion: currentAlayaGrantVersion(store),
    }),
    readAuthorizedExternalSource(scope, ref) {
      const [view] = resolveSourceViews({ kind: 'owner_admin', scope }, [ref])
      return view?.kind === 'external' ? view : null
    },
    grantSourceAccess: input => store.transact(() => grantSourceAccess(store, input)),
    revokeSourceGrant: input => store.transact(() => revokeSourceGrant(store, input)),
    recordDeliverySnapshot: evidence => recordDeliverySnapshot(store, evidence),
    readContextDelivery: view => readContextDelivery(store, view),
    applyLifecycle: (id, kind, purge) => applyAlayaBotLifecycle(store, id, kind, purge ?? options.purgePrivate),
  } satisfies AlayaAclKernel & typeof work & { grantSourceAccess(input: GrantTarget): number }
}

function admitSource(store: HostStore, record: AlayaSourceAdmissionRecord) {
  const existing = alayaSource(store, record.sourceRef, record.sourceVersion)
  if (existing !== undefined && existing.content_digest !== record.contentDigest) throw payloadConflict(record.sourceRef)
  const latest = alayaSource(store, record.sourceRef)
  const authorId = record.author.kind === 'user' ? null
    : record.author.kind === 'bot' ? record.author.botId : record.author.publisherBotId
  if (latest !== undefined) assertSourceLineage(latest, record, authorId)
  if (existing !== undefined && existing.excerpt_text !== record.excerptText) throw payloadConflict(record.sourceRef)

  if (existing === undefined) {
    const conflictingRef = store.db.prepare('SELECT 1 FROM alaya_sources WHERE channel = ? AND container_id = ? AND message_id = ? AND source_ref <> ?')
      .get(record.channel, record.containerId, record.messageId, record.sourceRef)
    if (conflictingRef !== undefined) throw payloadConflict(record.sourceRef)
    validateAdmission(store, record, authorId)
    store.db.prepare(`INSERT INTO alaya_sources (source_ref, source_version, content_digest, channel, container_id, message_id,
      author_json, author_bot_id, audience_scope, owner_bot_id, room_id, workspace_id, alaya_source_id, alaya_root_id, occurrence_id, excerpt_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      record.sourceRef, record.sourceVersion, record.contentDigest, record.channel, record.containerId, record.messageId,
      JSON.stringify(record.author), authorId, record.audienceScope, record.ownerBotId, record.roomId,
      record.alayaWorkspaceId, record.alayaSourceId, record.alayaRootId, record.occurrenceId, record.excerptText,
    )
  }

  // A capture can add observations but cannot undo a suspension or revocation.
  const live = alayaSource(store, record.sourceRef)!
  const observers = [...new Set(record.observerBotIds)].filter(id => record.roomId === null
    ? botLifecycle(store, id) === 'active' : activeAlayaRoomMember(store, record.roomId, id))
  const additions = observers.filter(id => store.db.prepare(`SELECT 1 FROM alaya_source_observers
    WHERE source_ref = ? AND source_version = ? AND bot_id = ?`).get(record.sourceRef, record.sourceVersion, id) === undefined)
  const version = existing === undefined || additions.length > 0 ? advanceAlayaGrantVersion(store) : currentAlayaGrantVersion(store)
  for (const id of additions) {
    store.db.prepare('INSERT INTO alaya_source_observers VALUES (?, ?, ?)').run(record.sourceRef, record.sourceVersion, id)
    if (record.channel === 'room' && live.source_version === record.sourceVersion) {
      addInitialGrant(store, record.sourceRef, 'bot', id, version)
    }
  }
  if (existing === undefined) {
    if (record.roomId !== null) addInitialGrant(store, record.sourceRef, 'room', record.roomId, version)
    if (record.ownerBotId !== null) addInitialGrant(store, record.sourceRef, 'bot', record.ownerBotId, version)
    if (record.roomId !== null && authorId !== null) addInitialGrant(store, record.sourceRef, 'bot', authorId, version)
  }
  return { grantVersion: version, idempotentReplay: existing !== undefined }
}

function assertSourceLineage(previous: AlayaSourceRow, record: AlayaSourceAdmissionRecord, authorId: string | null): void {
  const author = JSON.parse(previous.author_json) as AlayaSourceAdmissionRecord['author']
  if (previous.channel !== record.channel || previous.container_id !== record.containerId
    || previous.message_id !== record.messageId || previous.author_bot_id !== authorId || author.kind !== record.author.kind
    || (author.kind === 'worker' && record.author.kind === 'worker' && author.workItemId !== record.author.workItemId)
    || previous.audience_scope !== record.audienceScope || previous.owner_bot_id !== record.ownerBotId
    || previous.room_id !== record.roomId || previous.workspace_id !== record.alayaWorkspaceId) throw payloadConflict(record.sourceRef)
}

function validateAdmission(store: HostStore, r: AlayaSourceAdmissionRecord, authorId: string | null): void {
  if (![r.sourceRef, r.contentDigest, r.containerId, r.messageId, r.occurrenceId, r.excerptText].every(value => value.trim().length > 0)
    || !Number.isSafeInteger(r.sourceVersion) || r.sourceVersion < 0) throw invalid('source identity, revision, and stable content are required')
  if (r.channel === 'room') {
    if (r.roomId === null || r.containerId !== r.roomId || r.audienceScope !== 'room_shared' || r.ownerBotId !== null
      || r.alayaWorkspaceId !== roomAlayaWorkspaceId(r.roomId) || !activeAlayaRoom(store, r.roomId)) {
      throw denied('Room capture requires the active Room workspace')
    }
    if (r.sourceRef.startsWith('room:') && r.sourceRef !== canonicalRoomSourceRef(r.roomId, r.messageId)) {
      throw denied('Room source reference does not match its committed message')
    }
    const message = store.db.prepare(`SELECT author_kind, author_id, body FROM room_messages
      WHERE room_id = ? AND room_message_id = ? AND content_version = ?
        AND finality_state IN ('committed_complete', 'committed_interrupted')`)
      .get(r.roomId, r.messageId, r.sourceVersion) as { author_kind: string, author_id: string, body: string } | undefined
    if (message === undefined || !message.body.includes(r.excerptText)
      || (authorId === null ? message.author_kind !== 'user'
        : message.author_kind !== 'bot' || message.author_id !== authorId || !activeAlayaRoomMember(store, r.roomId, authorId))) {
      throw denied('Room source does not match committed message and author')
    }
    if (r.author.kind === 'worker' && store.db.prepare('SELECT 1 FROM work_items WHERE work_item_id = ? AND owner_bot_id = ?')
      .get(r.author.workItemId, r.author.publisherBotId) === undefined) throw denied('Room Worker source lineage is unavailable')
    return
  }
  if (r.roomId !== null || r.ownerBotId === null || r.alayaWorkspaceId !== botAlayaWorkspaceId(r.ownerBotId)
    || botLifecycle(store, r.ownerBotId) !== 'active') throw denied('private capture requires the active target Bot workspace')
  if (r.channel === 'import') {
    const capture = store.db.prepare(`SELECT 1 FROM import_batch_items i JOIN import_batches b USING (batch_id)
      JOIN import_scan_candidates c ON c.scan_id = b.scan_id AND c.session_key = i.session_key
      JOIN import_tool_grants g ON g.tool = c.tool LEFT JOIN import_ledger_sources l ON l.session_key = i.session_key
      WHERE (i.source_ref = ? OR i.source_ref = ? OR i.session_key = ?) AND b.authorized_bot_id = ?
        AND i.state = 'processing' AND g.authorization = 'granted' AND g.root_path IS NOT NULL AND l.withdrawn_at IS NULL`)
      .get(r.sourceRef, r.containerId, r.containerId, r.ownerBotId)
    if (r.audienceScope !== 'user_imported' || (!importSourceAuthorized(store, r.sourceRef, r.containerId) && capture === undefined)) {
      throw denied('import source authorization unavailable')
    }
  } else if (r.audienceScope !== 'agent_private' || (authorId !== null && authorId !== r.ownerBotId)) {
    throw denied('private source must belong to its attributed workspace')
  }
}

function addInitialGrant(store: HostStore, ref: string, kind: 'bot' | 'room', id: string, version: number): void {
  if (alayaGrant(store, ref, kind, id) !== undefined) return
  writeAlayaGrant(store, ref, kind, id, version, 'active', null)
}

function grantSourceAccess(store: HostStore, input: GrantTarget): number {
  const { sourceRef, granteeKind, granteeId } = input
  const row = alayaSource(store, sourceRef)
  if (row === undefined || row.privacy_state !== 'active'
    || (row.channel === 'import' && !importSourceAuthorized(store, sourceRef, row.container_id))) {
    throw denied('source is unavailable for sharing')
  }
  if (granteeKind === 'room' ? !activeAlayaRoom(store, granteeId) : botLifecycle(store, granteeId) !== 'active') {
    throw denied('grant requires an active recipient')
  }
  if (alayaGrant(store, sourceRef, granteeKind, granteeId) === 'active') return currentAlayaGrantVersion(store)
  const version = advanceAlayaGrantVersion(store)
  writeAlayaGrant(store, sourceRef, granteeKind, granteeId, version, 'active', null)
  return version
}

function revokeSourceGrant(store: HostStore, input: Parameters<AlayaAclKernel['revokeSourceGrant']>[0]): number {
  const { sourceRef, granteeKind, granteeId, reason } = input
  if (reason.trim().length === 0) throw invalid('revocation reason is required')
  if (alayaGrant(store, sourceRef, granteeKind, granteeId) === 'revoked') return currentAlayaGrantVersion(store)
  const version = advanceAlayaGrantVersion(store)
  writeAlayaGrant(store, sourceRef, granteeKind, granteeId, version, 'revoked', reason)
  store.db.prepare('INSERT INTO alaya_grant_revocations VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version')
    .run(sourceRef, granteeKind, granteeId, version)
  store.db.prepare(`UPDATE alaya_work_delegations SET retired = 1, excerpt_text = '' WHERE source_ref = ?
    AND ((? = 'bot' AND (caller_bot_id = ? OR room_id IS NOT NULL))
      OR (? = 'room' AND (room_id = ? OR EXISTS (SELECT 1 FROM alaya_sources s WHERE s.source_ref = ? AND s.room_id = ?))))`)
    .run(sourceRef, granteeKind, granteeId, granteeKind, granteeId, sourceRef, granteeId)
  return version
}

function indexMemory(store: HostStore, input: Parameters<AlayaAclKernel['indexMemoryObject']>[0]): void {
  const scope = parseMemoryScope(input.scope)
  if (scope.kind === 'user_admin' || input.workspaceId !== workspaceForScope(scope)) throw denied('memory scope does not match workspace')
  const id = scope.kind === 'bot' ? scope.botId : scope.roomId
  if (scope.kind === 'bot' ? botLifecycle(store, id) !== 'active' : !activeAlayaRoom(store, id)) {
    throw denied('memory workspace is inactive')
  }
  const sources: SourceVersion[] = [...new Set(input.sourceRefs)].sort().map(ref => {
    const row = alayaSource(store, ref)
    if (row === undefined || row.privacy_state !== 'active') throw denied('memory source lineage is unavailable')
    return { ref, version: row.source_version }
  })
  if (sources.length === 0) throw denied('memory requires source lineage')
  const sourceVersions = JSON.stringify(sources)
  const existing = memoryIndex(store, input)
  if (existing?.source_versions_json !== undefined) {
    // A different source set requires a new upstream memory identity.
    if (existing.source_versions_json !== sourceVersions) throw payloadConflict(input.memoryRef)
    return
  }
  const caller: AlayaCaller = scope.kind === 'bot'
    ? { kind: 'bot_execution', botId: scope.botId, roomId: null } : { kind: 'owner_admin', scope }
  if (!sources.every(({ ref, version }) => canReadAlayaSource(store, caller, alayaSource(store, ref, version)!))) {
    throw denied('memory source lineage is outside its scope')
  }
  store.db.prepare('INSERT INTO alaya_memory_index VALUES (?, ?, ?, ?, ?)')
    .run(input.workspaceId, input.memoryRef, scope.kind, id, sourceVersions)
}

function memoryIndex(store: HostStore, candidate: { workspaceId: string, memoryRef: string }): MemoryIndexRow | undefined {
  return store.db.prepare('SELECT * FROM alaya_memory_index WHERE workspace_id = ? AND memory_ref = ?')
    .get(candidate.workspaceId, candidate.memoryRef) as MemoryIndexRow | undefined
}

function canReadIndexedMemory(
  store: HostStore, caller: AlayaCaller,
  candidate: { workspaceId: string, memoryRef: string, sourceRefs: readonly string[] },
): boolean {
  const row = memoryIndex(store, candidate)
  if (row === undefined || isRetiredMemory(store, candidate.memoryRef)) return false
  if (caller.kind === 'owner_admin') {
    if (!alayaScopeMatches(caller.scope, row.scope_kind, row.scope_id)) return false
    if (row.scope_kind === 'bot' && botLifecycle(store, row.scope_id) === 'deleted_tombstone') return false
  } else {
    if (row.scope_kind === 'bot' && row.scope_id !== caller.botId) return false
    if (row.scope_kind === 'room_shared' && !activeAlayaRoomMember(store, row.scope_id, caller.botId)) return false
  }
  const evidence = JSON.parse(row.source_versions_json) as SourceVersion[]
  const refs = new Set(candidate.sourceRefs)
  if (refs.size !== evidence.length || evidence.length === 0) return false
  return evidence.every(({ ref, version }) => {
    const source = alayaSource(store, ref)
    return refs.has(ref) && source?.source_version === version && canReadAlayaSource(store, caller, source)
  })
}
