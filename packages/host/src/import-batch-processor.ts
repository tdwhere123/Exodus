import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  botId,
  importBatchId,
  importScanId,
  importSessionKey,
  parseMemoryProcessingState,
  parseRedactedText,
  sourceRef,
  type BotId,
  type ImportBatchItemView,
  type ImportBatchView,
  type ImportCandidateStatus,
  type ImportItemState,
  type ImportScanId,
  type ImportScanState,
  type ImportScanView,
  type ImportSessionCandidate,
  type ImportSessionKey,
  type ImportToolKind,
  type MemoryProcessingState,
  type SourceRef,
} from '@exodus/protocol'
import {
  readRedactedOccurrences,
  verifyFilePrefix,
  type RedactedImportOccurrence,
} from './import-scanner.ts'
import {
  readLedgerByKey,
  readToolGrant,
  setImportToolGrant,
} from './import-source-access.ts'
import type { HostStore } from './store.ts'

export type ImportCapturePayload = {
  readonly batchId: ReturnType<typeof importBatchId>
  readonly scanId: ImportScanId
  readonly authorizedBotId: BotId
  readonly sessionKey: ImportSessionKey
  readonly tool: ImportToolKind
  readonly sourceRef: SourceRef
  readonly sourcePath: string
  readonly incrementalFromLine: number
  readonly lineCount: number
  readonly recordDigest: string
  readonly occurrences: readonly RedactedImportOccurrence[]
}

export type ImportCaptureOutcome =
  | { readonly kind: 'completed', readonly formedMemoryCount: number }
  | { readonly kind: 'submitted', readonly reason?: string }
  | { readonly kind: 'status_unavailable', readonly reason?: string }
  | { readonly kind: 'unknown_pending_reconcile', readonly reason?: string }
  | { readonly kind: 'failed', readonly reason: string }

export type ImportCaptureSink = {
  capture(payload: ImportCapturePayload): Promise<ImportCaptureOutcome>
}

export type ScanRow = {
  scan_id: string, request_id: string, payload_digest: string, tool: string, state: string,
  root_path: string | null, reason: string | null, started_at: number, updated_at: number,
}
export type CandidateRow = {
  scan_id: string, ord: number, session_key: string, tool: string, project_label: string, title: string,
  preview_json: string, status: string, message_count: number | null, started_at: number | null,
  ended_at: number | null, source_path: string | null, file_inode: string | null, file_size: number | null,
  prefix_sha256: string | null, line_count: number | null, redaction_count: number, redaction_version: number,
  record_digest: string | null,
}
export type BatchRow = {
  batch_id: string, request_id: string, payload_digest: string, scan_id: string, authorized_bot_id: string,
  parsed_sessions: number | null, submitted_sources: number | null, formed_memories: number | null,
  processing_json: string, created_at: number, updated_at: number,
}
export type BatchItemRow = {
  batch_id: string, ord: number, session_key: string, state: string,
  processing_json: string, source_ref: string | null, reason: string | null, updated_at: number,
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function parseOffset(continuation: string | null): number | null {
  if (continuation === null) return 0
  if (!/^\d+$/.test(continuation)) return null
  const value = Number(continuation)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function rowToScanView(row: ScanRow): ImportScanView {
  return {
    scanId: importScanId(row.scan_id),
    tool: row.tool as ImportToolKind,
    state: row.state as ImportScanState,
    rootPath: row.root_path,
    reason: row.reason,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  }
}

export function rowToCandidate(row: CandidateRow): ImportSessionCandidate {
  return {
    sessionKey: importSessionKey(row.session_key),
    tool: row.tool as ImportToolKind,
    projectLabel: row.project_label,
    title: row.title,
    preview: parseRedactedText(JSON.parse(row.preview_json)),
    status: row.status as ImportCandidateStatus,
    messageCount: row.message_count,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    sourcePath: row.source_path,
  }
}

export function rowToBatchView(row: BatchRow): ImportBatchView {
  return {
    batchId: importBatchId(row.batch_id),
    scanId: importScanId(row.scan_id),
    authorizedBotId: botId(row.authorized_bot_id),
    counts: {
      parsedSessions: row.parsed_sessions,
      submittedSources: row.submitted_sources,
      formedMemories: row.formed_memories,
    },
    processing: parseMemoryProcessingState(JSON.parse(row.processing_json)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function rowToBatchItem(row: BatchItemRow): ImportBatchItemView {
  return {
    batchId: importBatchId(row.batch_id),
    sessionKey: importSessionKey(row.session_key),
    state: row.state as ImportItemState,
    processing: parseMemoryProcessingState(JSON.parse(row.processing_json)),
    sourceRef: row.source_ref === null ? null : sourceRef(row.source_ref),
    reason: row.reason,
  }
}

function sumFormedMemories(items: readonly ImportBatchItemView[]): number {
  let total = 0
  for (const item of items) {
    if (item.processing.state === 'completed' && item.processing.formation.kind === 'formed') {
      total += item.processing.formation.memoryCount
    }
  }
  return total
}

function computeBatchAggregate(items: readonly ImportBatchItemView[]): {
  readonly submittedSources: number
  readonly formedMemories: number | null
  readonly processing: MemoryProcessingState
} {
  const submittedStates = new Set<ImportItemState>(['submitted', 'processing', 'completed', 'unknown_pending_reconcile'])
  const submittedSources = items.filter(item => submittedStates.has(item.state)).length

  if (items.some(item => item.state === 'unknown_pending_reconcile')) {
    return { submittedSources, formedMemories: null, processing: { state: 'unknown_pending_reconcile' } }
  }
  if (items.some(item => item.state === 'processing')) {
    return { submittedSources, formedMemories: null, processing: { state: 'processing' } }
  }
  const submitted = items.filter(item => item.state === 'submitted')
  if (submitted.length > 0) {
    const anyActive = submitted.some(item => item.processing.state !== 'status_unavailable')
    return {
      submittedSources,
      formedMemories: null,
      processing: anyActive ? { state: 'submitted' } : { state: 'status_unavailable' },
    }
  }
  if (items.some(item => item.state === 'pending')) {
    return { submittedSources, formedMemories: null, processing: { state: 'not_submitted' } }
  }
  const completed = items.filter(item => item.state === 'completed')
  const failed = items.find(item => item.state === 'failed')
  if (failed !== undefined) {
    return {
      submittedSources,
      formedMemories: completed.length > 0 ? sumFormedMemories(completed) : null,
      processing: { state: 'failed', reason: failed.reason ?? 'import_item_failed' },
    }
  }
  if (completed.length > 0) {
    const total = sumFormedMemories(completed)
    return {
      submittedSources,
      formedMemories: total,
      processing: total === 0
        ? { state: 'completed', formation: { kind: 'zero_memory_formed' } }
        : { state: 'completed', formation: { kind: 'formed', memoryCount: total } },
    }
  }
  return { submittedSources, formedMemories: null, processing: { state: 'not_submitted' } }
}

export function persistBatchAggregate(store: HostStore, batchId: string, now: number): void {
  const rows = store.db.prepare(
    'SELECT batch_id, ord, session_key, state, processing_json, source_ref, reason, updated_at FROM import_batch_items WHERE batch_id = ? ORDER BY ord ASC',
  ).all(batchId) as BatchItemRow[]
  const agg = computeBatchAggregate(rows.map(rowToBatchItem))
  store.db.prepare(
    'UPDATE import_batches SET submitted_sources = ?, formed_memories = ?, processing_json = ?, updated_at = ? WHERE batch_id = ?',
  ).run(agg.submittedSources, agg.formedMemories, JSON.stringify(agg.processing), now, batchId)
}

function upsertLedgerCursor(store: HostStore, candidate: CandidateRow, ref: SourceRef, now: number): void {
  store.db.prepare(`
    INSERT INTO import_ledger_sources (
      session_key, tool, source_ref, source_path, file_inode,
      last_byte_offset, last_prefix_sha256, last_line_count, last_record_digest,
      redaction_version, withdrawn_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT(session_key) DO UPDATE SET
      source_path = excluded.source_path,
      file_inode = excluded.file_inode,
      last_byte_offset = excluded.last_byte_offset,
      last_prefix_sha256 = excluded.last_prefix_sha256,
      last_line_count = excluded.last_line_count,
      last_record_digest = excluded.last_record_digest,
      redaction_version = excluded.redaction_version,
      updated_at = excluded.updated_at
    WHERE import_ledger_sources.withdrawn_at IS NULL
  `).run(
    candidate.session_key, candidate.tool, ref, candidate.source_path, candidate.file_inode,
    candidate.file_size ?? 0, candidate.prefix_sha256, candidate.line_count ?? 0,
    candidate.record_digest ?? '', candidate.redaction_version, now, now,
  )
}

function updateBatchItem(
  store: HostStore, batchId: string, sessionKey: string, state: ImportItemState,
  processing: MemoryProcessingState, ref: SourceRef | null, reason: string | null, now: number,
): void {
  store.db.prepare(`
    UPDATE import_batch_items
    SET state = ?, processing_json = ?, source_ref = ?, reason = ?, updated_at = ?
    WHERE batch_id = ? AND session_key = ?
  `).run(state, JSON.stringify(processing), ref, reason, now, batchId, sessionKey)
}

export function resolveScanAuthorization(
  store: HostStore,
  tool: ImportToolKind,
  requestedRoot: string | null,
): { readonly ok: true, readonly realRoot: string } | { readonly ok: false, readonly state: 'permission_needed' | 'failed', readonly rootPath: string | null, readonly reason: string } {
  if (requestedRoot !== null && requestedRoot.trim().length > 0) {
    const normalized = resolve(requestedRoot.trim())
    try {
      const real = realpathSync(normalized)
      const stat = lstatSync(real)
      if (!stat.isDirectory() && !stat.isFile()) {
        return { ok: false, state: 'failed', rootPath: normalized, reason: 'root_path_unavailable' }
      }
      setImportToolGrant(store, tool, 'granted', real)
      return { ok: true, realRoot: real }
    } catch {
      return { ok: false, state: 'failed', rootPath: normalized, reason: 'root_path_unavailable' }
    }
  }
  const grant = readToolGrant(store, tool)
  if (grant === undefined || grant.authorization !== 'granted' || grant.root_path === null) {
    return {
      ok: false,
      state: 'permission_needed',
      rootPath: grant?.root_path ?? null,
      reason: 'root_authorization_required',
    }
  }
  try {
    const real = realpathSync(grant.root_path)
    const stat = lstatSync(real)
    if (!stat.isDirectory() && !stat.isFile()) {
      return { ok: false, state: 'failed', rootPath: grant.root_path, reason: 'root_path_unavailable' }
    }
    return { ok: true, realRoot: real }
  } catch {
    return { ok: false, state: 'failed', rootPath: grant.root_path, reason: 'root_path_unavailable' }
  }
}

export async function processBatchItem(
  store: HostStore,
  batchId: ReturnType<typeof importBatchId>,
  scan: ScanRow,
  authorizedBot: BotId,
  candidate: CandidateRow,
  captureSink: ImportCaptureSink | undefined,
): Promise<void> {
  const liveItem = store.db.prepare(
    'SELECT state FROM import_batch_items WHERE batch_id = ? AND session_key = ?',
  ).get(batchId, candidate.session_key) as { state: string } | undefined
  if (liveItem === undefined || liveItem.state !== 'pending') return

  const now = Date.now()
  const tool = candidate.tool as ImportToolKind
  const grant = readToolGrant(store, tool)
  if (grant === undefined || grant.authorization !== 'granted') {
    store.transact(() => {
      updateBatchItem(store, batchId, candidate.session_key, 'failed', { state: 'failed', reason: 'tool_authorization_revoked' }, null, 'tool_authorization_revoked', now)
      persistBatchAggregate(store, batchId, now)
    })
    return
  }

  const key = importSessionKey(candidate.session_key)
  const existingLedger = readLedgerByKey(store, key)
  if (existingLedger?.withdrawnAt != null) {
    store.transact(() => {
      updateBatchItem(store, batchId, candidate.session_key, 'failed', { state: 'failed', reason: 'source_withdrawn' }, existingLedger.sourceRef, 'source_withdrawn', now)
      persistBatchAggregate(store, batchId, now)
    })
    return
  }

  // Preview-to-submit mutation guard: verify exact reviewed byte prefix and inode before reading.
  const verification = candidate.source_path !== null && candidate.file_size !== null && candidate.prefix_sha256 !== null
    ? verifyFilePrefix(candidate.source_path, candidate.file_size)
    : null
  const prefixMatches = verification !== null
    && verification.ok
    && verification.sha256 === candidate.prefix_sha256
    && (candidate.file_inode === null || verification.inode === candidate.file_inode)
  if (!prefixMatches || candidate.source_path === null || candidate.file_size === null) {
    store.transact(() => {
      updateBatchItem(store, batchId, candidate.session_key, 'failed', { state: 'failed', reason: 'source_mutated_requires_rescan' }, existingLedger?.sourceRef ?? null, 'source_mutated_requires_rescan', now)
      persistBatchAggregate(store, batchId, now)
    })
    return
  }

  const ref = existingLedger?.sourceRef ?? sourceRef(`ext:${tool}:${sha256Hex(candidate.session_key).slice(0, 24)}`)
  const incrementalFromLine = existingLedger !== undefined && candidate.status === 'changed'
    ? existingLedger.lastLineCount
    : 0
  const occurrences = readRedactedOccurrences(candidate.source_path, tool, candidate.file_size, incrementalFromLine)

  if (captureSink === undefined) {
    store.transact(() => {
      upsertLedgerCursor(store, candidate, ref, now)
      updateBatchItem(store, batchId, candidate.session_key, 'submitted', { state: 'submitted' }, ref, 'alaya_capture_pending', now)
      persistBatchAggregate(store, batchId, now)
    })
    return
  }

  store.transact(() => {
    updateBatchItem(store, batchId, candidate.session_key, 'processing', { state: 'processing' }, ref, null, now)
    persistBatchAggregate(store, batchId, now)
  })

  let outcome: ImportCaptureOutcome
  try {
    outcome = await captureSink.capture({
      batchId,
      scanId: importScanId(scan.scan_id),
      authorizedBotId: authorizedBot,
      sessionKey: key,
      tool,
      sourceRef: ref,
      sourcePath: candidate.source_path,
      incrementalFromLine,
      lineCount: candidate.line_count ?? 0,
      recordDigest: candidate.record_digest ?? '',
      occurrences,
    })
  } catch (error) {
    outcome = { kind: 'failed', reason: error instanceof Error && error.message.trim() ? error.message : 'capture_sink_error' }
  }

  const doneAt = Date.now()
  store.transact(() => {
    if (outcome.kind === 'completed') {
      const count = Number.isSafeInteger(outcome.formedMemoryCount) && outcome.formedMemoryCount >= 0 ? outcome.formedMemoryCount : 0
      const processing: MemoryProcessingState = count === 0
        ? { state: 'completed', formation: { kind: 'zero_memory_formed' } }
        : { state: 'completed', formation: { kind: 'formed', memoryCount: count } }
      upsertLedgerCursor(store, candidate, ref, doneAt)
      updateBatchItem(store, batchId, candidate.session_key, 'completed', processing, ref, null, doneAt)
    } else if (outcome.kind === 'submitted') {
      upsertLedgerCursor(store, candidate, ref, doneAt)
      updateBatchItem(store, batchId, candidate.session_key, 'submitted', { state: 'submitted' }, ref, outcome.reason ?? 'alaya_capture_pending', doneAt)
    } else if (outcome.kind === 'status_unavailable') {
      upsertLedgerCursor(store, candidate, ref, doneAt)
      updateBatchItem(store, batchId, candidate.session_key, 'submitted', { state: 'status_unavailable' }, ref, outcome.reason ?? 'alaya_status_unavailable', doneAt)
    } else if (outcome.kind === 'unknown_pending_reconcile') {
      updateBatchItem(store, batchId, candidate.session_key, 'unknown_pending_reconcile', { state: 'unknown_pending_reconcile' }, ref, outcome.reason ?? 'capture_receipt_unknown', doneAt)
    } else {
      updateBatchItem(store, batchId, candidate.session_key, 'failed', { state: 'failed', reason: outcome.reason }, ref, outcome.reason, doneAt)
    }
    persistBatchAggregate(store, batchId, doneAt)
  })
}
