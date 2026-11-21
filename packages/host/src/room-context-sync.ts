import { randomUUID } from 'node:crypto'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  botId, bindingId, contextSnapshotId,
  parseContextAuthorizationDecision, parseContextDeliveryEvidence, parseRoomBoundedSummary,
  parseRoomConsumptionRecord, parseRoomContextCandidate, parseRoomContextCandidateQuery,
  parseRoomContextSourceRange, requestId, roomId, roomMessageId, roomSummaryId,
  type ContextAuthorizationPort,
  type ContextDeliveredFragment, type ContextDeliveryEvidence, type ContextHistoryDependency, type HostCommandRequests,
  type RoomBoundedSummary, type RoomConsumptionProjection, type RoomConsumptionRecord,
  type RoomContextCandidate, type RoomContextCandidatePort, type RoomContextCandidateQuery,
  type RoomContextSourceRange, type SessionBinding,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied, invalid, notFound, versionConflict } from './errors.ts'
import { getBot } from './identity.ts'
import { listRoomMembers, requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import type { HostStore } from './store.ts'

export type CreateRoomSummaryInput = HostCommandRequests['createRoomSummary']

export type PreparedRoomContext = {
  readonly authorityVersion: number
  readonly dependencies: readonly ContextHistoryDependency[]
  readonly fragments: readonly ContextDeliveredFragment[]
  readonly renderedText: string
}

type MessageRow = { room_message_id: string, room_id: string, seq: number, author_kind: string, author_id: string, body: string, content_version: number, created_at: number }
type SummaryRow = { summary_id: string, room_id: string, to_seq: number, source_message_ids_json: string, authority_version: number, generator_bot_id: string, summary_text: string, created_at: number }
type LedgerRow = {
  context_snapshot_id: string, room_id: string, bot_id: string, binding_id: string, native_request_id: string
  turn: number, step: number, room_message_id: string, source_ref: string, content_version: number
  fragment_ref: string, source_range_json: string, seq: number, evidence_status: string, created_at: number
}

export function createRoomSummary(store: HostStore, input: CreateRoomSummaryInput): RoomBoundedSummary {
  const summaryText = input.summaryText.trim()
  if (summaryText.length === 0) throw invalid('summaryText is required')
  if (input.toSeq < input.fromSeq) throw invalid('summary toSeq must be >= fromSeq')
  for (const id of input.sourceMessageIds) if (!Object.hasOwn(input.sourceVersions, id)) throw invalid('summary sourceVersions must cover every sourceMessageId')
  return store.transact(() => {
    requireActiveRoom(store, input.roomId)
    requireActiveRoomMember(store, input.roomId, input.generatorBotId)
    for (const id of input.sourceMessageIds) {
      const msg = store.db.prepare('SELECT seq, content_version, finality_state FROM room_messages WHERE room_id = ? AND room_message_id = ?')
        .get(input.roomId, id) as { seq: number, content_version: number, finality_state: string } | undefined
      if (msg === undefined) throw notFound('room_message', id)
      if (msg.finality_state !== 'committed_complete' && msg.finality_state !== 'committed_interrupted') throw denied('summary source message must be committed')
      if (msg.seq < input.fromSeq || msg.seq > input.toSeq) throw invalid('summary source message seq outside [fromSeq, toSeq]')
      const expected = input.sourceVersions[id]!
      if (msg.content_version !== expected) throw versionConflict('room_message', expected, msg.content_version)
      if (store.db.prepare('SELECT 1 FROM room_messages WHERE room_id = ? AND reply_to_message_id = ?').get(input.roomId, id)) {
        throw denied('summary source already has a correction')
      }
    }
    const corrections = [...(input.correctionMessageIds ?? [])]
    for (const id of corrections) {
      if (store.db.prepare('SELECT 1 FROM room_messages WHERE room_id = ? AND room_message_id = ?').get(input.roomId, id) === undefined) throw notFound('room_message', id)
    }
    const summaryId = randomUUID(), now = Date.now()
    store.db.prepare(`INSERT INTO room_bounded_summaries (
      summary_id, room_id, from_seq, to_seq, source_message_ids_json, source_versions_json, correction_message_ids_json,
      authority_version, generator_bot_id, model_contract_json, summary_text, invalidated, invalidation_reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`).run(
      summaryId, input.roomId, input.fromSeq, input.toSeq, JSON.stringify(input.sourceMessageIds),
      JSON.stringify(input.sourceVersions), JSON.stringify(corrections), input.authorityVersion,
      input.generatorBotId, JSON.stringify(input.modelContract), summaryText, now,
    )
    store.appendEvent('room/summary_updated', { roomId: input.roomId, summaryId, invalidated: false })
    return parseRoomBoundedSummary({
      summaryId, roomId: input.roomId, fromSeq: input.fromSeq, toSeq: input.toSeq,
      sourceMessageIds: input.sourceMessageIds, sourceVersions: input.sourceVersions,
      correctionMessageIds: corrections, authorityVersion: input.authorityVersion,
      generatorBotId: input.generatorBotId, modelContract: input.modelContract,
      summaryText, invalidated: false, invalidationReason: null, createdAt: now,
    })
  })
}

export function createRoomContextCandidatePort(store: HostStore): RoomContextCandidatePort {
  return { list: query => listRoomContextCandidates(store, query) }
}

export async function listRoomContextCandidates(store: HostStore, query: RoomContextCandidateQuery): Promise<readonly RoomContextCandidate[]> {
  const parsed = parseRoomContextCandidateQuery(query)
  requireActiveRoom(store, parsed.roomId)
  requireActiveRoomMember(store, parsed.roomId, parsed.botId)
  const binding = getBinding(store, parsed.bindingId)
  if (binding.kind !== 'room_member' || binding.roomId !== parsed.roomId || binding.botId !== parsed.botId || binding.status !== 'active') {
    throw denied('binding is not an active room member binding')
  }
  const afterSeq = parsed.afterSeq ?? -1
  const messages = store.db.prepare(`SELECT room_message_id, room_id, seq, author_kind, author_id, body, content_version, created_at
    FROM room_messages WHERE room_id = ? AND seq > ? AND finality_state IN ('committed_complete', 'committed_interrupted') ORDER BY seq ASC`).all(parsed.roomId, afterSeq) as MessageRow[]
  const summaries = store.db.prepare(`SELECT summary_id, room_id, to_seq, source_message_ids_json,
    authority_version, generator_bot_id, summary_text, created_at
    FROM room_bounded_summaries WHERE room_id = ? AND invalidated = 0 AND to_seq > ? ORDER BY to_seq ASC, created_at ASC`).all(parsed.roomId, afterSeq) as SummaryRow[]

  const out: RoomContextCandidate[] = []
  for (const r of messages) if (r.body.length > 0) pushUncovered(store, out, parsed, 'room_message', r.room_id, r.room_message_id, null, `room:${r.room_id}:msg:${r.room_message_id}`, r.content_version, r.seq, r.author_kind, r.author_id, r.body, null, [roomMessageId(r.room_message_id)], r.created_at)
  for (const r of summaries) {
    if (r.summary_text.length === 0) continue
    const sourceRef = `room:${r.room_id}:summary:${r.summary_id}`
    const del = isDeletedBot(store, r.generator_bot_id)
    pushUncovered(store, out, parsed, 'bounded_summary', r.room_id, null, r.summary_id, sourceRef, r.authority_version, r.to_seq, del ? 'deleted_bot_tombstone' : 'bot', del ? 'deleted' : r.generator_bot_id, r.summary_text, sourceRef, (JSON.parse(r.source_message_ids_json) as string[]).map(roomMessageId), r.created_at)
  }
  out.sort((a, b) => a.seq - b.seq || (a.candidateKind === b.candidateKind ? 0 : a.candidateKind === 'bounded_summary' ? -1 : 1) || a.sourceRange.start - b.sourceRange.start)
  return boundCandidates(out, parsed.maxCandidates, parsed.maxBytes)
}

export function createRoomConsumptionProjection(store: HostStore): RoomConsumptionProjection {
  return { apply: async evidence => applyRoomConsumption(store, evidence) }
}

export function applyRoomConsumption(store: HostStore, evidence: ContextDeliveryEvidence): readonly RoomConsumptionRecord[] {
  const parsed = parseContextDeliveryEvidence(evidence)
  const apply = () => {
    const binding = getBinding(store, parsed.bindingId)
    if (binding.kind !== 'room_member' || binding.roomId !== parsed.roomId || binding.botId !== parsed.botId
      || binding.dshSessionId !== parsed.dshSessionId) throw denied('Room delivery evidence binding mismatch')
    if (getBot(store, parsed.botId).lifecycleState === 'deleted_tombstone') throw denied('Room delivery evidence Bot was deleted')
    const records: RoomConsumptionRecord[] = []
    for (const frag of parsed.fragments) {
      if (frag.trimOutcome === 'dropped') continue
      const state = frag.trimOutcome === 'unmappable' ? 'unverifiable_pending_reconcile' : 'verified_consumed'
      const range = frag.deliveredRange
      const rangeJson = range !== null
        ? JSON.stringify({ unit: range.unit, start: range.start, end: range.end, totalLength: range.totalLength }) : 'null'
      const targetMsgId = frag.roomMessageId ?? frag.summaryId ?? frag.sourceRef
      store.db.prepare(`INSERT OR IGNORE INTO room_consumption_ledger (
        consumption_id, room_id, bot_id, binding_id, context_snapshot_id, native_request_id,
        turn, step, room_message_id, source_ref, content_version, fragment_ref, source_range_json, seq, evidence_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        randomUUID(), parsed.roomId, parsed.botId, parsed.bindingId, parsed.contextSnapshotId,
        parsed.nativeRequestId, parsed.nativeTurn, parsed.nativeStep, targetMsgId, frag.sourceRef,
        frag.contentVersion, frag.fragmentRef, rangeJson, frag.seq, state, parsed.committedAt,
      )
      const row = store.db.prepare(`SELECT * FROM room_consumption_ledger
        WHERE binding_id = ? AND context_snapshot_id = ? AND native_request_id = ? AND step = ?
          AND source_ref = ? AND content_version = ? AND fragment_ref = ? AND source_range_json = ?`).get(
        parsed.bindingId, parsed.contextSnapshotId, parsed.nativeRequestId, parsed.nativeStep,
        frag.sourceRef, frag.contentVersion, frag.fragmentRef, rangeJson,
      ) as LedgerRow
      records.push(toConsumptionRecord(row, parsed.requestId))
    }
    return records
  }
  return store.db.isTransaction ? apply() : store.transact(apply)
}

export async function prepareAuthorizedRoomContext(
  store: HostStore,
  input: {
    readonly binding: SessionBinding, readonly dshSessionId: string, readonly reqId: string
    readonly turn: number, readonly step: number
    readonly contextAuthorization: ContextAuthorizationPort | undefined
    readonly historyDependencies?: readonly ContextHistoryDependency[]
  },
): Promise<PreparedRoomContext> {
  if (input.contextAuthorization === undefined) throw denied('ContextAuthorizationPort is not installed; Room context injection unavailable')
  if (input.binding.kind !== 'room_member' || input.binding.roomId === null || input.binding.botId === null) {
    throw denied('room context sync requires an active room_member binding')
  }
  const candidates = await createRoomContextCandidatePort(store).list({
    roomId: roomId(input.binding.roomId), botId: botId(input.binding.botId),
    bindingId: bindingId(input.binding.bindingId), requestId: requestId(input.reqId),
    afterSeq: null, maxCandidates: 50, maxBytes: 32768,
  })
  const audienceBotIds = listRoomMembers(store, input.binding.roomId).filter(m => m.status === 'active').map(m => m.botId)
  const historyDependencies = input.historyDependencies ?? collectRoomHistoryDependencies(store, input.binding.bindingId)
  const decision = parseContextAuthorizationDecision(await input.contextAuthorization.authorize({
    principalBotId: botId(input.binding.botId), roomId: roomId(input.binding.roomId),
    bindingId: bindingId(input.binding.bindingId), dshSessionId: input.dshSessionId,
    requestId: requestId(input.reqId), turn: input.turn, step: input.step,
    audienceBotIds, candidates, historyDependencies,
  }))
  if (decision.kind === 'denied') throw denied(decision.reason, { deniedSourceRefs: decision.deniedSourceRefs })
  if (decision.kind === 'requires_clean_session') {
    throw denied(decision.reason, { kind: 'requires_clean_session', invalidatedSourceRefs: decision.invalidatedSourceRefs })
  }
  const dependencies: ContextHistoryDependency[] = []
  const fragments: ContextDeliveredFragment[] = []
  const sections: string[] = []
  for (const grant of decision.orderedFragments) {
    const candidate = candidates.find(c => c.sourceRef === grant.sourceRef && c.contentVersion === grant.contentVersion && c.fragmentRef === grant.fragmentRef)
    if (candidate === undefined) throw denied(`authorized fragment "${grant.fragmentRef}" does not match any candidate`)
    const offset = grant.sourceRange.start - candidate.sourceRange.start, len = grant.sourceRange.end - grant.sourceRange.start
    const full = candidate.text ?? ''
    if (offset < 0 || offset + len > full.length) throw denied('authorized range exceeds candidate bounds')
    dependencies.push({ sourceRef: grant.sourceRef, contentVersion: grant.contentVersion, fragmentRef: grant.fragmentRef })
    const deliveredText = full.slice(offset, offset + len)
    fragments.push({
      sourceRef: grant.sourceRef, contentVersion: grant.contentVersion, grantVersion: grant.grantVersion,
      grantRef: grant.grantRef, fragmentRef: grant.fragmentRef, deliveredRange: grant.sourceRange,
      trimOutcome: grant.sourceRange.start === 0 && grant.sourceRange.end === grant.sourceRange.totalLength ? 'full' : 'partial',
      deliveredText, contentRef: null, alayaDeliveryRef: null, seq: candidate.seq, orderIndex: fragments.length,
      roomMessageId: candidate.roomMessageId, summaryId: candidate.summaryId,
    })
    sections.push(`[Room seq=${candidate.seq} ${candidate.authorKind}:${candidate.authorId} ref=${candidate.sourceRef} v${candidate.contentVersion}]\n${deliveredText}`)
  }
  return { authorityVersion: decision.authorityVersion, dependencies, fragments, renderedText: sections.join('\n\n') }
}

function pushUncovered(
  store: HostStore, out: RoomContextCandidate[], query: RoomContextCandidateQuery,
  candidateKind: 'room_message' | 'bounded_summary', rId: string, msgId: string | null, sumId: string | null,
  sourceRef: string, version: number, seq: number, authorKind: string, authorId: string, fullText: string,
  summaryRef: string | null, coveredSourceMessageIds: ReturnType<typeof roomMessageId>[], createdAt: number,
): void {
  const rows = store.db.prepare(`SELECT source_range_json FROM room_consumption_ledger
    WHERE room_id = ? AND bot_id = ? AND binding_id = ? AND source_ref = ? AND content_version = ? AND evidence_status = 'verified_consumed'`)
    .all(query.roomId, query.botId, query.bindingId, sourceRef, version) as { source_range_json: string }[]
  const covered = rows.flatMap(r => {
    const p = JSON.parse(r.source_range_json) as RoomContextSourceRange | null
    return p !== null && p.unit === 'char' ? [{ start: p.start, end: p.end }] : []
  }).sort((a, b) => a.start - b.start || a.end - b.end)
  let cursor = 0
  const total = fullText.length
  const pushGap = (start: number, end: number) => {
    out.push(parseRoomContextCandidate({
      candidateKind, roomId: roomId(rId), roomMessageId: msgId === null ? null : roomMessageId(msgId),
      summaryId: sumId === null ? null : roomSummaryId(sumId), sourceRef, contentVersion: version, seq,
      authorKind, authorId, fragmentRef: `${sourceRef}:v${version}:char:${start}-${end}`,
      sourceRange: { unit: 'char', start, end, totalLength: total }, text: fullText.slice(start, end),
      summaryRef, coveredSourceMessageIds, createdAt,
    }))
  }
  for (const span of covered) {
    if (span.start > cursor) pushGap(cursor, Math.min(span.start, total))
    cursor = Math.max(cursor, span.end)
    if (cursor >= total) break
  }
  if (cursor < total) pushGap(cursor, total)
}

export function collectRoomHistoryDependencies(
  store: HostStore, bindingIdValue: string, events: readonly SessionEvent[] = [],
): ContextHistoryDependency[] {
  const recorded = (store.db.prepare(`SELECT source_ref, content_version, fragment_ref FROM room_replay_dependencies WHERE binding_id = ?
    UNION SELECT source_ref, content_version, fragment_ref FROM room_consumption_ledger WHERE binding_id = ?`)
    .all(bindingIdValue, bindingIdValue) as {
    source_ref: string, content_version: number, fragment_ref: string
  }[]).map(row => ({ sourceRef: row.source_ref, contentVersion: row.content_version, fragmentRef: row.fragment_ref }))
  const legacy = new Map<string, ContextHistoryDependency>()
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const source = event.data.source as { kind: string, form?: string, sections?: readonly { name: string, text: string }[] }
    if (source.kind !== 'runtime-context' || source.form !== 'snapshot') continue
    for (const section of source.sections ?? []) {
      if (section.name !== 'exodus:frozen-resources') continue
      // Legacy native history can survive even when no delivery evidence was recorded.
      for (const [header, ref, version] of section.text.matchAll(/(?:^|\n\n)\[Room seq=\d+ [^\n]+? ref=(room:[^\s\]]+) v(\d+)\]\n/g)) {
        legacy.set(header, { sourceRef: ref!, contentVersion: Number(version), fragmentRef: null })
      }
    }
  }
  return [...recorded, ...legacy.values()]
}

function boundCandidates(candidates: readonly RoomContextCandidate[], maxCandidates: number, maxBytes: number | null): RoomContextCandidate[] {
  const out: RoomContextCandidate[] = []
  let usedBytes = 0
  for (const c of candidates) {
    if (out.length >= maxCandidates) break
    const bytes = Buffer.byteLength(c.text ?? '', 'utf8')
    if (maxBytes !== null && usedBytes + bytes > maxBytes) continue
    out.push(c)
    usedBytes += bytes
  }
  return out
}

function isDeletedBot(store: HostStore, botIdValue: string): boolean {
  try { return getBot(store, botIdValue).lifecycleState === 'deleted_tombstone' } catch { return true }
}

function toConsumptionRecord(row: LedgerRow, reqId: string): RoomConsumptionRecord {
  const parsedRange = JSON.parse(row.source_range_json) as RoomContextSourceRange | null
  const isSummary = row.source_ref.includes(':summary:')
  const isRawRef = row.room_message_id.startsWith('room:')
  return parseRoomConsumptionRecord({
    contextSnapshotId: contextSnapshotId(row.context_snapshot_id), roomId: roomId(row.room_id),
    botId: botId(row.bot_id), bindingId: bindingId(row.binding_id), requestId: requestId(reqId),
    nativeTurn: row.turn, nativeStep: row.step, sourceRef: row.source_ref,
    roomMessageId: isRawRef || isSummary ? null : roomMessageId(row.room_message_id),
    summaryId: isRawRef || !isSummary ? null : roomSummaryId(row.room_message_id),
    contentVersion: row.content_version, seq: row.seq, fragmentRef: row.fragment_ref,
    coveredRange: parsedRange === null ? null : parseRoomContextSourceRange(parsedRange),
    state: row.evidence_status, recordedAt: row.created_at,
  })
}
