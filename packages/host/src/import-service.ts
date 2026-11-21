import { randomUUID } from 'node:crypto'
import {
  botId,
  IMPORT_TOOL_KINDS,
  importBatchId,
  importScanId,
  parseImportSelection,
  parseMemoryProcessingState,
  type ImportBatchSummary,
  type ImportScanState,
  type ImportSurfacePort,
  type ImportToolAuthorization,
  type ImportToolEntry,
  type ImportToolKind,
  type RedactionReview,
} from '@exodus/protocol'
import { digestStableJson } from './digest.ts'
import {
  parseOffset,
  persistBatchAggregate,
  processBatchItem,
  resolveScanAuthorization,
  rowToBatchItem,
  rowToBatchView,
  rowToCandidate,
  rowToScanView,
  type BatchItemRow,
  type BatchRow,
  type CandidateRow,
  type ImportCaptureSink,
  type ScanRow,
} from './import-batch-processor.ts'
import { scanImportRoot } from './import-scanner.ts'
import {
  readLedgerByKey,
  readToolGrant,
  type ToolGrantRow,
} from './import-source-access.ts'
import type { HostStore } from './store.ts'

export {
  readAuthorizedImportSource,
  setImportToolGrant,
  withdrawImportSource,
  type AuthorizedImportSourceResult,
} from './import-source-access.ts'
export type {
  ImportCaptureOutcome,
  ImportCapturePayload,
  ImportCaptureSink,
} from './import-batch-processor.ts'

const PAGE_SIZE = 50

export function createImportService(
  store: HostStore,
  getCaptureSink: () => ImportCaptureSink | undefined = () => undefined,
): ImportSurfacePort {
  return {
    dataSource: 'live',

    async listTools() {
      const rows = store.db.prepare('SELECT tool, authorization, root_path FROM import_tool_grants').all() as ToolGrantRow[]
      const byTool = new Map(rows.map(row => [row.tool, row]))
      const entries: ImportToolEntry[] = IMPORT_TOOL_KINDS.map(tool => {
        const row = byTool.get(tool)
        if (row === undefined) return { tool, authorization: 'not_requested', rootPath: null }
        return { tool, authorization: row.authorization as ImportToolAuthorization, rootPath: row.root_path }
      })
      return { status: 'ok', dataSource: 'live', value: entries }
    },

    async startScan(request) {
      const rootInput = request.rootPath ?? null
      const digest = digestStableJson({ tool: request.tool, rootPath: rootInput })
      const existing = store.db.prepare('SELECT scan_id, payload_digest FROM import_scans WHERE request_id = ?')
        .get(request.requestId) as { scan_id: string, payload_digest: string } | undefined
      if (existing !== undefined) {
        if (existing.payload_digest !== digest) {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'payload_conflict' }
        }
        return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: importScanId(existing.scan_id) }
      }

      const id = importScanId(`scan-${randomUUID()}`)
      const now = Date.now()
      const auth = resolveScanAuthorization(store, request.tool, rootInput)
      if (!auth.ok) {
        store.transact(() => {
          store.db.prepare(
            'INSERT INTO import_scans (scan_id, request_id, payload_digest, tool, state, root_path, reason, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ).run(id, request.requestId, digest, request.tool, auth.state, auth.rootPath, auth.reason, now, now)
        })
        return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: id }
      }

      const scanned = scanImportRoot(request.tool, auth.realRoot, key => readLedgerByKey(store, key))
      const finishedAt = Date.now()
      const state: ImportScanState = scanned.length > 0 ? 'completed' : 'no_records'
      store.transact(() => {
        store.db.prepare(
          'INSERT INTO import_scans (scan_id, request_id, payload_digest, tool, state, root_path, reason, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
        ).run(id, request.requestId, digest, request.tool, state, auth.realRoot, now, finishedAt)
        const insertCandidate = store.db.prepare(`
          INSERT INTO import_scan_candidates (
            scan_id, ord, session_key, tool, project_label, title, preview_json, status,
            message_count, started_at, ended_at, source_path, file_inode, file_size,
            prefix_sha256, line_count, redaction_count, redaction_version, record_digest
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        scanned.forEach((candidate, ord) => {
          insertCandidate.run(
            id, ord, candidate.sessionKey, candidate.tool, candidate.projectLabel, candidate.title,
            JSON.stringify(candidate.preview), candidate.status, candidate.messageCount,
            candidate.startedAt, candidate.endedAt, candidate.sourcePath, candidate.fileInode,
            candidate.fileSize, candidate.prefixSha256, candidate.lineCount,
            candidate.redactionCount, candidate.redactionVersion, candidate.recordDigest,
          )
        })
      })
      return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: id }
    },

    async getScan(scanId) {
      const row = store.db.prepare('SELECT * FROM import_scans WHERE scan_id = ?').get(scanId) as ScanRow | undefined
      if (row === undefined) return { status: 'denied', dataSource: 'live', reason: 'scan_not_found' }
      return { status: 'ok', dataSource: 'live', value: rowToScanView(row) }
    },

    async listCandidates(scanId, continuation) {
      if (store.db.prepare('SELECT scan_id FROM import_scans WHERE scan_id = ?').get(scanId) === undefined) {
        return { status: 'denied', dataSource: 'live', reason: 'scan_not_found' }
      }
      const offset = parseOffset(continuation)
      if (offset === null) return { status: 'denied', dataSource: 'live', reason: 'invalid_continuation' }
      const rows = store.db.prepare(
        'SELECT * FROM import_scan_candidates WHERE scan_id = ? ORDER BY ord ASC LIMIT ? OFFSET ?',
      ).all(scanId, PAGE_SIZE + 1, offset) as CandidateRow[]
      const hasMore = rows.length > PAGE_SIZE
      const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows
      return {
        status: 'ok',
        dataSource: 'live',
        value: {
          items: pageRows.map(rowToCandidate),
          continuation: hasMore ? String(offset + PAGE_SIZE) : null,
          completeness: 'complete',
        },
      }
    },

    async getRedactionReview(scanId, selection) {
      const validSelection = parseImportSelection(selection)
      if (store.db.prepare('SELECT scan_id FROM import_scans WHERE scan_id = ?').get(scanId) === undefined) {
        return { status: 'denied', dataSource: 'live', reason: 'scan_not_found' }
      }
      const rows = store.db.prepare('SELECT * FROM import_scan_candidates WHERE scan_id = ?').all(scanId) as CandidateRow[]
      const byKey = new Map(rows.map(row => [row.session_key, row]))
      let affected = 0
      let flagged = 0
      let hasUnparseable = false
      let hasNeedsConfirmation = false
      for (const key of validSelection.selectedSessionKeys) {
        const candidate = byKey.get(key)
        if (candidate === undefined) {
          const review: RedactionReview = {
            detectorState: 'failed', affectedSessionCount: null, flaggedSpanCount: null, reason: 'unknown_session_key',
          }
          return { status: 'ok', dataSource: 'live', value: review }
        }
        if (candidate.redaction_count > 0) { affected += 1; flagged += candidate.redaction_count }
        if (candidate.status === 'unparseable') hasUnparseable = true
        if (candidate.status === 'needs_confirmation') hasNeedsConfirmation = true
      }
      const review: RedactionReview = hasUnparseable
        ? { detectorState: 'partial', affectedSessionCount: affected, flaggedSpanCount: flagged, reason: 'unparseable_sessions_selected' }
        : hasNeedsConfirmation
          ? { detectorState: 'partial', affectedSessionCount: affected, flaggedSpanCount: flagged, reason: 'rewritten_history_needs_confirmation' }
          : { detectorState: 'completed', affectedSessionCount: affected, flaggedSpanCount: flagged, reason: null }
      return { status: 'ok', dataSource: 'live', value: review }
    },

    async submitBatch(request) {
      const selection = parseImportSelection(request.selection)
      const digest = digestStableJson({ scanId: request.scanId, authorizedBotId: request.authorizedBotId, selection })
      const existing = store.db.prepare('SELECT batch_id, payload_digest FROM import_batches WHERE request_id = ?')
        .get(request.requestId) as { batch_id: string, payload_digest: string } | undefined
      if (existing !== undefined) {
        if (existing.payload_digest !== digest) {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'payload_conflict' }
        }
        return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: importBatchId(existing.batch_id) }
      }

      const scan = store.db.prepare('SELECT * FROM import_scans WHERE scan_id = ?').get(request.scanId) as ScanRow | undefined
      if (scan === undefined || scan.state !== 'completed') {
        return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'scan_not_ready' }
      }
      if (selection.selectedSessionKeys.length === 0) {
        return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'empty_selection' }
      }
      const botRow = store.db.prepare('SELECT lifecycle_state FROM bots WHERE bot_id = ?')
        .get(request.authorizedBotId) as { lifecycle_state: string } | undefined
      if (botRow === undefined || botRow.lifecycle_state !== 'active') {
        return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'authorized_bot_unavailable' }
      }
      const grant = readToolGrant(store, scan.tool as ImportToolKind)
      if (grant === undefined || grant.authorization !== 'granted') {
        return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'tool_authorization_revoked' }
      }

      const allCandidates = store.db.prepare('SELECT * FROM import_scan_candidates WHERE scan_id = ? ORDER BY ord ASC')
        .all(request.scanId) as CandidateRow[]
      const byKey = new Map(allCandidates.map(row => [row.session_key, row]))
      const selectedRows: CandidateRow[] = []
      for (const key of selection.selectedSessionKeys) {
        const candidate = byKey.get(key)
        if (candidate === undefined) {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'unknown_session_key' }
        }
        if (candidate.status === 'unparseable') {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'unparseable_session_cannot_import' }
        }
        if (candidate.status === 'withdrawn' || readLedgerByKey(store, key)?.withdrawnAt != null) {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'withdrawn_session_cannot_import' }
        }
        selectedRows.push(candidate)
      }

      const batchId = importBatchId(`batch-${randomUUID()}`)
      const parsedSessions = allCandidates.filter(row => row.status !== 'unparseable').length
      const now = Date.now()
      store.transact(() => {
        store.db.prepare(`
          INSERT INTO import_batches (
            batch_id, request_id, payload_digest, scan_id, authorized_bot_id,
            parsed_sessions, submitted_sources, formed_memories, processing_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)
        `).run(batchId, request.requestId, digest, request.scanId, request.authorizedBotId, parsedSessions, JSON.stringify({ state: 'not_submitted' }), now, now)
        const insertItem = store.db.prepare(`
          INSERT INTO import_batch_items (batch_id, ord, session_key, state, processing_json, source_ref, reason, updated_at)
          VALUES (?, ?, ?, 'pending', ?, NULL, NULL, ?)
        `)
        selectedRows.forEach((candidate, ord) => {
          insertItem.run(batchId, ord, candidate.session_key, JSON.stringify({ state: 'not_submitted' }), now)
        })
      })

      const sink = getCaptureSink()
      for (const candidate of selectedRows) {
        await processBatchItem(store, batchId, scan, request.authorizedBotId, candidate, sink)
      }
      return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: batchId }
    },

    async getBatch(batchId) {
      const row = store.db.prepare('SELECT * FROM import_batches WHERE batch_id = ?').get(batchId) as BatchRow | undefined
      if (row === undefined) return { status: 'denied', dataSource: 'live', reason: 'batch_not_found' }
      return { status: 'ok', dataSource: 'live', value: rowToBatchView(row) }
    },

    async listBatchItems(batchId, continuation) {
      if (store.db.prepare('SELECT batch_id FROM import_batches WHERE batch_id = ?').get(batchId) === undefined) {
        return { status: 'denied', dataSource: 'live', reason: 'batch_not_found' }
      }
      const offset = parseOffset(continuation)
      if (offset === null) return { status: 'denied', dataSource: 'live', reason: 'invalid_continuation' }
      const rows = store.db.prepare(
        'SELECT * FROM import_batch_items WHERE batch_id = ? ORDER BY ord ASC LIMIT ? OFFSET ?',
      ).all(batchId, PAGE_SIZE + 1, offset) as BatchItemRow[]
      const hasMore = rows.length > PAGE_SIZE
      const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows
      return {
        status: 'ok',
        dataSource: 'live',
        value: {
          items: pageRows.map(rowToBatchItem),
          continuation: hasMore ? String(offset + PAGE_SIZE) : null,
          completeness: 'complete',
        },
      }
    },

    async listBatches() {
      const rows = store.db.prepare('SELECT * FROM import_batches ORDER BY updated_at DESC, created_at DESC').all() as BatchRow[]
      const summaries: ImportBatchSummary[] = rows.map(row => ({
        batchId: importBatchId(row.batch_id),
        authorizedBotId: botId(row.authorized_bot_id),
        counts: { parsedSessions: row.parsed_sessions, submittedSources: row.submitted_sources, formedMemories: row.formed_memories },
        processing: parseMemoryProcessingState(JSON.parse(row.processing_json)),
        updatedAt: row.updated_at,
      }))
      return { status: 'ok', dataSource: 'live', value: summaries }
    },

    async cancelBatch(request) {
      const existing = store.db.prepare('SELECT batch_id FROM import_cancel_requests WHERE request_id = ?')
        .get(request.requestId) as { batch_id: string } | undefined
      if (existing !== undefined) {
        if (existing.batch_id !== request.batchId) {
          return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'payload_conflict' }
        }
        return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: request.batchId }
      }
      if (store.db.prepare('SELECT batch_id FROM import_batches WHERE batch_id = ?').get(request.batchId) === undefined) {
        return { status: 'rejected', dataSource: 'live', requestId: request.requestId, reason: 'batch_not_found' }
      }
      const now = Date.now()
      store.transact(() => {
        store.db.prepare('INSERT INTO import_cancel_requests (request_id, batch_id, created_at) VALUES (?, ?, ?)')
          .run(request.requestId, request.batchId, now)
        store.db.prepare(`
          UPDATE import_batch_items
          SET state = 'cancelled', processing_json = ?, reason = 'cancelled_before_submit', updated_at = ?
          WHERE batch_id = ? AND state = 'pending'
        `).run(JSON.stringify({ state: 'not_submitted' }), now, request.batchId)
        persistBatchAggregate(store, request.batchId, now)
      })
      return { status: 'accepted', dataSource: 'live', requestId: request.requestId, ref: request.batchId }
    },
  }
}
