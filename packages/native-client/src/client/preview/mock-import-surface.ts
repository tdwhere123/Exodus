import {
  importBatchId,
  type ImportBatchSummary,
  type ImportBatchView,
  type ImportSurfacePort,
} from '@exodus/protocol'
import {
  MOCK_BATCH_ITEMS,
  MOCK_IMPORT_BATCHES,
  MOCK_IMPORT_CANDIDATES,
  MOCK_IMPORT_SCAN,
  MOCK_IMPORT_TOOLS,
  MOCK_REDACTION_REVIEW,
} from './fixtures/scenarios.ts'

export function createMockImportSurface(): ImportSurfacePort {
  let batches: ImportBatchView[] = [...MOCK_IMPORT_BATCHES]

  return {
    dataSource: 'mock_unwired',
    async listTools() {
      return { status: 'ok', dataSource: 'mock_unwired', value: MOCK_IMPORT_TOOLS }
    },
    async startScan(request) {
      return {
        status: 'accepted',
        dataSource: 'mock_unwired',
        requestId: request.requestId,
        ref: MOCK_IMPORT_SCAN.scanId,
      }
    },
    async getScan() {
      return { status: 'ok', dataSource: 'mock_unwired', value: MOCK_IMPORT_SCAN }
    },
    async listCandidates() {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { items: MOCK_IMPORT_CANDIDATES, continuation: null, completeness: 'complete' },
      }
    },
    async getRedactionReview(_scanId, selection) {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          ...MOCK_REDACTION_REVIEW,
          affectedSessionCount: selection.selectedSessionKeys.length > 0 ? 1 : 0,
        },
      }
    },
    async submitBatch(request) {
      const now = Date.now()
      const newId = importBatchId(`batch-mock-${now}`)
      const created: ImportBatchView = {
        batchId: newId,
        scanId: request.scanId,
        authorizedBotId: request.authorizedBotId,
        counts: {
          parsedSessions: MOCK_IMPORT_CANDIDATES.length,
          submittedSources: request.selection.selectedSessionKeys.length,
          formedMemories: 0,
        },
        processing: { state: 'completed', formation: { kind: 'zero_memory_formed' } },
        createdAt: now,
        updatedAt: now,
      }
      batches = [created, ...batches]
      return { status: 'accepted', dataSource: 'mock_unwired', requestId: request.requestId, ref: newId }
    },
    async getBatch(batchId) {
      const found = batches.find(b => b.batchId === batchId) ?? batches[0]
      if (!found) return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'service_unavailable' }
      return { status: 'ok', dataSource: 'mock_unwired', value: found }
    },
    async listBatchItems() {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { items: MOCK_BATCH_ITEMS, continuation: null, completeness: 'complete' },
      }
    },
    async listBatches() {
      const summaries: ImportBatchSummary[] = batches.map(b => ({
        batchId: b.batchId,
        authorizedBotId: b.authorizedBotId,
        counts: b.counts,
        processing: b.processing,
        updatedAt: b.updatedAt,
      }))
      return { status: 'ok', dataSource: 'mock_unwired', value: summaries }
    },
    async cancelBatch(request) {
      return { status: 'accepted', dataSource: 'mock_unwired', requestId: request.requestId, ref: request.batchId }
    },
  }
}
