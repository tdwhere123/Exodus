import {
  parseContextAuthorizationInput, parseContextDeliveryEvidence, parseContextDeliveryView, parseConversationViewRef,
  type ContextAuthorizationDecision, type ContextAuthorizationInput, type ContextAuthorizationPort,
  type ContextDeliveryEvidence, type ContextDeliveryView, type ConversationViewRef, type RoomContextCandidate,
} from '@exodus/protocol'
import type { AlayaAclKernel } from './alaya-ports.ts'
import { isRetiredMemory } from './alaya-engine-schema.ts'
import {
  activeAlayaRoomMember, alayaGrant, alayaSource, botLifecycle, canonicalRoomSourceRef, canReadAlayaSource, currentAlayaGrantVersion,
  type AlayaCaller, type AlayaSourceRow,
} from './alaya-source-access.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import { applyRoomConsumption, collectRoomHistoryDependencies } from './room-context-sync.ts'
import type { HostStore } from './store.ts'

type BotCaller = Extract<AlayaCaller, { kind: 'bot_execution' }>
type ContextRef = { sourceRef: string, contentVersion: number }
type ReplayRef = ContextRef & { grantVersion: number }
type CommittedSource = {
  body: string, seq: number, author_kind: string, author_id: string, covered: readonly ContextRef[],
}
type SnapshotRow = { evidence_json: string, entries_json: string }

export function createAlayaContextAuthorization(store: HostStore): ContextAuthorizationPort {
  return {
    authorize: async input => authorizeContext(store, parseContextAuthorizationInput(input)),
    isCurrent: version => version === currentAlayaGrantVersion(store),
    recordDeliveryEvidence: evidence => recordDeliverySnapshot(store, { ...evidence, entries: [] }),
  }
}

function authorizeContext(store: HostStore, input: ContextAuthorizationInput): ContextAuthorizationDecision {
  const authorityVersion = currentAlayaGrantVersion(store)
  const caller: BotCaller = { kind: 'bot_execution', botId: input.principalBotId, roomId: input.roomId }
  const binding = store.db.prepare(`SELECT kind, status FROM session_bindings
    WHERE binding_id = ? AND dsh_session_id = ? AND (bot_id = ? OR (bot_id IS NULL AND caller_bot_id = ?))
      AND room_id IS ?`).get(input.bindingId, input.dshSessionId, caller.botId, caller.botId, caller.roomId) as {
    kind: string, status: string,
  } | undefined
  if (binding === undefined) return { kind: 'denied', authorityVersion, reason: 'context binding mismatch', deniedSourceRefs: [] }
  const live = binding.status === 'active' && botLifecycle(store, caller.botId) === 'active'
    && (caller.roomId === null || activeAlayaRoomMember(store, caller.roomId, caller.botId))
  const history = replayRefs(store, input)
  const invalidatedSourceRefs = [...new Set(history.filter(dep => !live || !canReadContextRef(store, caller, dep, dep.grantVersion))
    .map(dep => dep.sourceRef))]
  if (invalidatedSourceRefs.length > 0) {
    if (binding.kind === 'room_member') {
      store.db.prepare('INSERT OR IGNORE INTO alaya_room_clean_sessions VALUES (?)').run(input.bindingId)
    }
    return { kind: 'requires_clean_session', authorityVersion, reason: 'prior Session context authorization changed', invalidatedSourceRefs }
  }
  if (!live || binding.kind === 'ephemeral_worker') {
    return { kind: 'denied', authorityVersion, reason: 'context requires an active authorized Bot binding', deniedSourceRefs: [] }
  }
  return {
    kind: 'authorized', authorityVersion,
    orderedFragments: input.candidates.filter(candidate => authorizeCandidate(store, caller, candidate)).map(candidate => ({
      sourceRef: candidate.sourceRef, contentVersion: candidate.contentVersion,
      fragmentRef: candidate.fragmentRef, sourceRange: candidate.sourceRange,
      grantRef: JSON.stringify([caller.botId, caller.roomId, candidate.sourceRef, candidate.contentVersion]),
      grantVersion: authorityVersion,
    })),
  }
}

function replayRefs(store: HostStore, input: ContextAuthorizationInput): ReplayRef[] {
  const stored = store.db.prepare(`SELECT source_ref, content_version, grant_version FROM room_replay_dependencies
    WHERE binding_id = ?`).all(input.bindingId) as { source_ref: string, content_version: number, grant_version: number }[]
  const recorded: ReplayRef[] = stored.map(row => ({
    sourceRef: row.source_ref, contentVersion: row.content_version, grantVersion: row.grant_version,
  }))
  for (const row of snapshotsForSession(store, input.bindingId, input.dshSessionId)) {
    for (const fragment of (JSON.parse(row.evidence_json) as ContextDeliveryEvidence).fragments) {
      if (fragment.trimOutcome !== 'dropped') recorded.push(fragment)
    }
  }
  const refs = new Map<string, ReplayRef>()
  const key = (ref: ContextRef) => JSON.stringify([ref.sourceRef, ref.contentVersion])
  for (const item of recorded) {
    const prior = refs.get(key(item))
    if (prior === undefined || prior.grantVersion > item.grantVersion) refs.set(key(item), item)
  }
  // Legacy replay witnesses predate authority versions. A native request can also
  // replay its direct Room input even when no injected context was prepared.
  const direct = store.db.prepare(`SELECT 'room:' || d.room_id || ':msg:' || d.room_message_id AS sourceRef,
      m.content_version AS contentVersion
    FROM turn_bindings t JOIN room_deliveries d ON d.request_id = t.request_id AND d.dsh_session_id = t.dsh_session_id
    JOIN room_messages m ON m.room_message_id = d.room_message_id
    WHERE t.dsh_session_id = ? AND d.binding_id = ? AND t.turn <= ?`)
    .all(input.dshSessionId, input.bindingId, input.turn) as ContextRef[]
  const legacy = [...collectRoomHistoryDependencies(store, input.bindingId), ...input.historyDependencies, ...direct]
  for (const item of legacy) if (!refs.has(key(item))) refs.set(key(item), { ...item, grantVersion: 0 })
  return [...refs.values()]
}

function authorizeCandidate(store: HostStore, caller: BotCaller, candidate: RoomContextCandidate): boolean {
  if (caller.roomId === null || candidate.roomId !== caller.roomId || candidate.sourceRange.unit !== 'char') return false
  const { start, end, totalLength } = candidate.sourceRange
  const expectedRef = candidate.candidateKind === 'room_message'
    ? canonicalRoomSourceRef(caller.roomId, candidate.roomMessageId!) : `room:${caller.roomId}:summary:${candidate.summaryId}`
  if (candidate.sourceRef !== expectedRef
    || candidate.fragmentRef !== `${expectedRef}:v${candidate.contentVersion}:char:${start}-${end}`) return false
  const source = committedSource(store, caller.roomId, candidate)
  return source !== undefined && candidate.text === source.body.slice(start, end) && end <= source.body.length
    && totalLength === source.body.length && candidate.seq === source.seq && candidate.authorKind === source.author_kind
    && candidate.authorId === source.author_id && canReadContextRef(store, caller, candidate)
}

function canReadContextRef(store: HostStore, caller: BotCaller, ref: ContextRef, replayVersion?: number): boolean {
  if (isRetiredMemory(store, ref.sourceRef)) return false
  const room = caller.roomId
  const prefix = `room:${room}:msg:`
  const captured = alayaSource(store, ref.sourceRef) ?? (room !== null && ref.sourceRef.startsWith(prefix)
    ? store.db.prepare('SELECT * FROM alaya_sources WHERE room_id = ? AND message_id = ? ORDER BY source_version DESC LIMIT 1')
        .get(room, ref.sourceRef.slice(prefix.length)) as AlayaSourceRow | undefined : undefined)
  const committed = room === null ? undefined : committedSource(store, room, ref)
  if (captured === undefined && committed === undefined) return false
  if (captured !== undefined && (captured.source_version !== ref.contentVersion || !canReadAlayaSource(store, caller, captured))) return false
  if (alayaGrant(store, ref.sourceRef, 'bot', caller.botId) === 'revoked'
    || (room !== null && alayaGrant(store, ref.sourceRef, 'room', room) === 'revoked')) return false
  const origin = captured?.room_id ?? null
  const canonical = captured?.room_id == null ? ref.sourceRef : canonicalRoomSourceRef(captured.room_id, captured.message_id)
  if (replayVersion !== undefined && [...new Set([ref.sourceRef, captured?.source_ref ?? ref.sourceRef, canonical])]
    .some(source => revokedSince(store, caller, source, replayVersion, origin))) return false
  if (replayVersion !== undefined && store.db.prepare(`SELECT 1 FROM alaya_room_replay_fences
    WHERE room_id = ? AND source_ref = ? AND grant_version > ?`).get(origin ?? room, canonical, replayVersion)) return false
  return committed?.covered.every(source => canReadContextRef(store, caller, source, replayVersion)) ?? true
}

function revokedSince(store: HostStore, caller: BotCaller, ref: string, version: number, originRoom: string | null): boolean {
  return store.db.prepare(`SELECT 1 FROM alaya_grant_revocations WHERE source_ref = ? AND grant_version > ?
    AND ((grantee_kind = 'bot' AND grantee_id = ?) OR (grantee_kind = 'room' AND grantee_id IN (?, ?)))`)
    .get(ref, version, caller.botId, caller.roomId, originRoom) !== undefined
}

function committedSource(store: HostStore, room: string, ref: ContextRef): CommittedSource | undefined {
  const messagePrefix = `room:${room}:msg:`, summaryPrefix = `room:${room}:summary:`
  if (ref.sourceRef.startsWith(messagePrefix)) {
    const row = store.db.prepare(`SELECT body, seq, author_kind, author_id FROM room_messages
      WHERE room_id = ? AND room_message_id = ? AND content_version = ?
        AND finality_state IN ('committed_complete', 'committed_interrupted')`)
      .get(room, ref.sourceRef.slice(messagePrefix.length), ref.contentVersion) as Omit<CommittedSource, 'covered'> | undefined
    return row === undefined ? undefined : { ...row, covered: [] }
  }
  if (!ref.sourceRef.startsWith(summaryPrefix)) return undefined
  const summary = store.db.prepare(`SELECT summary_text, to_seq, generator_bot_id, source_message_ids_json, source_versions_json, correction_message_ids_json
    FROM room_bounded_summaries WHERE room_id = ? AND summary_id = ? AND authority_version = ? AND invalidated = 0`)
    .get(room, ref.sourceRef.slice(summaryPrefix.length), ref.contentVersion) as {
    summary_text: string, to_seq: number, generator_bot_id: string, source_message_ids_json: string,
    source_versions_json: string, correction_message_ids_json: string,
  } | undefined
  if (summary === undefined || !activeAlayaRoomMember(store, room, summary.generator_bot_id)) return undefined
  const versions = JSON.parse(summary.source_versions_json) as Record<string, number>
  const correctionIds = JSON.parse(summary.correction_message_ids_json) as string[]
  const messageIds = new Set([...(JSON.parse(summary.source_message_ids_json) as string[]), ...correctionIds])
  // A correction without a frozen version cannot prove the summary's current lineage.
  if ([...messageIds].some(id => !Object.hasOwn(versions, id))) return undefined
  return {
    body: summary.summary_text, seq: summary.to_seq, author_kind: 'bot', author_id: summary.generator_bot_id,
    covered: [...messageIds].map(id => ({
      sourceRef: messagePrefix + id, contentVersion: versions[id]!,
    })),
  }
}

function snapshotsForSession(store: HostStore, binding: string, session: string): SnapshotRow[] {
  return store.db.prepare('SELECT evidence_json, entries_json FROM alaya_context_snapshots WHERE binding_id = ? AND dsh_session_id = ?')
    .all(binding, session) as SnapshotRow[]
}

export function recordDeliverySnapshot(store: HostStore, input: Parameters<AlayaAclKernel['recordDeliverySnapshot']>[0]): void {
  const { entries, ...rawEvidence } = input
  const evidence = parseContextDeliveryEvidence(rawEvidence)
  deliveryView(evidence, entries)
  for (const entry of entries) {
    if (entry.sourceRef === null || !evidence.fragments.some(fragment => fragment.sourceRef === entry.sourceRef
      && fragment.alayaDeliveryRef === entry.deliveryRef && fragment.deliveredText?.includes(entry.excerpt)
      && (fragment.trimOutcome === 'full' || (fragment.trimOutcome === 'partial' && entry.coverage.kind === 'partial')))) {
      throw invalid('memory entry is not backed by the delivered source fragment')
    }
  }
  store.transact(() => {
    const previous = store.db.prepare(`SELECT evidence_json, entries_json FROM alaya_context_snapshots
      WHERE snapshot_id = ? OR (dsh_session_id = ? AND native_request_id = ? AND turn = ? AND step = ?)`)
      .get(evidence.contextSnapshotId, evidence.dshSessionId, evidence.nativeRequestId, evidence.nativeTurn, evidence.nativeStep) as SnapshotRow | undefined
    const erased = new Set(evidence.fragments.filter(fragment => alayaSource(store, fragment.sourceRef)?.privacy_state === 'erased')
      .map(fragment => fragment.sourceRef))
    const persisted: ContextDeliveryEvidence = { ...evidence, fragments: evidence.fragments.map(fragment => {
      if (!erased.has(fragment.sourceRef) || fragment.trimOutcome === 'dropped') return fragment
      return { ...fragment, trimOutcome: 'unmappable', deliveredText: null, contentRef: null, deliveredRange: null }
    }) }
    const evidenceJson = JSON.stringify(persisted)
    const entriesJson = JSON.stringify(entries.filter(entry => entry.sourceRef === null || !erased.has(entry.sourceRef)))
    if (previous !== undefined) {
      if (previous.evidence_json !== evidenceJson || previous.entries_json !== entriesJson) throw payloadConflict(evidence.contextSnapshotId)
      return
    }
    const turn = store.db.prepare('SELECT request_id FROM turn_bindings WHERE dsh_session_id = ? AND turn = ?')
      .get(evidence.dshSessionId, evidence.nativeTurn) as { request_id: string } | undefined
    if (turn?.request_id !== evidence.requestId) throw denied('delivery evidence does not match an admitted native Turn')
    applyRoomConsumption(store, persisted)
    store.db.prepare('INSERT INTO alaya_context_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(evidence.contextSnapshotId, evidence.bindingId, evidence.dshSessionId, evidence.requestId, evidence.nativeRequestId,
        evidence.nativeTurn, evidence.nativeStep, evidence.committedAt, evidenceJson, entriesJson)
  })
}

type DeliveredEntries = Extract<ContextDeliveryView, { status: 'delivered' }>['entries']

function deliveryView(evidence: ContextDeliveryEvidence, entries: DeliveredEntries): ContextDeliveryView {
  return parseContextDeliveryView({
    status: 'delivered', requestId: evidence.requestId, nativeRequestId: evidence.nativeRequestId,
    snapshotId: evidence.contextSnapshotId, turn: evidence.nativeTurn, entries,
  })
}

export function readContextDelivery(store: HostStore, view: ConversationViewRef): ContextDeliveryView {
  const bindings = contextViewBindings(store, parseConversationViewRef(view))
  if (bindings.length === 0) return { status: 'no_request_yet' }
  const inScope = JSON.stringify(bindings)
  const latest = store.db.prepare(`SELECT t.request_id, t.dsh_session_id, t.turn, b.binding_id FROM turn_bindings t
    JOIN session_bindings b ON b.dsh_session_id = t.dsh_session_id
    WHERE b.binding_id IN (SELECT value FROM json_each(?)) ORDER BY t.rowid DESC LIMIT 1`)
    .get(inScope) as { request_id: string, dsh_session_id: string, turn: number, binding_id: string } | undefined
  if (latest === undefined) {
    const accepted = store.db.prepare(`SELECT 1 FROM accepted_requests WHERE binding_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT 1 FROM room_deliveries WHERE binding_id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(inScope, inScope)
    return accepted === undefined ? { status: 'no_request_yet' } : { status: 'evidence_unavailable', reason: 'request_not_sent' }
  }
  const row = store.db.prepare(`SELECT evidence_json, entries_json FROM alaya_context_snapshots
    WHERE binding_id = ? AND dsh_session_id = ? AND request_id = ? AND turn = ? ORDER BY step DESC LIMIT 1`)
    .get(latest.binding_id, latest.dsh_session_id, latest.request_id, latest.turn) as SnapshotRow | undefined
  if (row === undefined) return { status: 'evidence_unavailable', reason: 'snapshot_not_persisted' }
  const evidence = JSON.parse(row.evidence_json) as ContextDeliveryEvidence
  const caller: BotCaller = { kind: 'bot_execution', botId: evidence.botId, roomId: evidence.roomId }
  const entries = (JSON.parse(row.entries_json) as DeliveredEntries).filter(entry => !isRetiredMemory(store, entry.memoryRef)
    && entry.sourceRef !== null
    && evidence.fragments.some(fragment => fragment.sourceRef === entry.sourceRef
      && canReadContextRef(store, caller, fragment, fragment.grantVersion)))
  return deliveryView(evidence, entries)
}

function contextViewBindings(store: HostStore, view: ConversationViewRef): string[] {
  const kind = { main: 'bot_main', fork: 'bot_fork', room: 'room_member', room_member: 'room_member', worker: 'ephemeral_worker' }[view.kind]
  const constraints = ['kind = ?', "status = 'active'"]
  const params: string[] = [kind]
  if ('botId' in view) { constraints.push('bot_id = ?'); params.push(view.botId) }
  if ('roomId' in view) { constraints.push('room_id = ?'); params.push(view.roomId) }
  if ('workItemId' in view) { constraints.push('work_item_id = ?'); params.push(view.workItemId) }
  return (store.db.prepare(`SELECT binding_id FROM session_bindings WHERE ${constraints.join(' AND ')}`).all(...params) as {
    binding_id: string,
  }[]).map(row => row.binding_id)
}
