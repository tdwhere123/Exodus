import {
  importBatchId,
  importScanId,
  parseImportBatchItemView,
  parseImportBatchSummary,
  parseImportBatchView,
  parseImportScanView,
  parseImportSessionCandidate,
  parseImportToolEntry,
  parseRedactionReview,
  parseSurfacePage,
  parseSurfaceReceipt,
  parseSurfaceResult,
  type ImportBatchId,
  type ImportScanId,
  type ImportSurfacePort,
  type RequestId,
  type SurfaceReceipt,
  type SurfaceResult,
} from '@exodus/protocol'
import type { NativeRpcCaller } from './host-rpc.ts'

const parseToolsResult = parseSurfaceResult(value => {
  if (!Array.isArray(value)) throw new Error('expected import tool list')
  return value.map(parseImportToolEntry)
})

const parseBatchesResult = parseSurfaceResult(value => {
  if (!Array.isArray(value)) throw new Error('expected import batch summary list')
  return value.map(parseImportBatchSummary)
})

const parseScanResult = parseSurfaceResult(parseImportScanView)
const parseCandidatesResult = parseSurfaceResult(parseSurfacePage(parseImportSessionCandidate))
const parseRedactionResult = parseSurfaceResult(parseRedactionReview)
const parseBatchResult = parseSurfaceResult(parseImportBatchView)
const parseBatchItemsResult = parseSurfaceResult(parseSurfacePage(parseImportBatchItemView))

const parseScanReceipt = parseSurfaceReceipt<ImportScanId>(value => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('expected scanId')
  return importScanId(value)
})

const parseBatchReceipt = parseSurfaceReceipt<ImportBatchId>(value => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('expected batchId')
  return importBatchId(value)
})

async function callImportResult<T>(
  rpc: NativeRpcCaller,
  method: string,
  request: unknown,
  parse: (value: unknown) => SurfaceResult<T>,
): Promise<SurfaceResult<T>> {
  let result
  try {
    result = await rpc.call('/api', `exodus-import/${method}`, { args: { request } })
  } catch {
    return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' }
  }
  if (!result.ok) {
    if (result.error?.code === 'remote-access/denied') {
      return { status: 'denied', dataSource: 'live', reason: result.error.message ?? 'denied' }
    }
    return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' }
  }
  return parse(result.value)
}

async function callImportReceipt<TRef>(
  rpc: NativeRpcCaller,
  method: string,
  requestId: RequestId,
  request: unknown,
  parse: (value: unknown) => SurfaceReceipt<TRef>,
): Promise<SurfaceReceipt<TRef>> {
  let result
  try {
    result = await rpc.call('/api', `exodus-import/${method}`, { args: { request } })
  } catch {
    return { status: 'unknown_pending_reconcile', dataSource: 'live', requestId }
  }
  if (!result.ok) {
    const code = result.error?.code
    if (code === 'gateway/input-invalid' || code === 'gateway/bad-request' || code === 'remote-access/denied') {
      return { status: 'rejected', dataSource: 'live', requestId, reason: result.error?.message ?? code }
    }
    return { status: 'unknown_pending_reconcile', dataSource: 'live', requestId }
  }
  return parse(result.value)
}

export function createLiveImportSurface(rpc: NativeRpcCaller): ImportSurfacePort {
  return {
    dataSource: 'live',
    listTools() {
      return callImportResult(rpc, 'listTools', {}, parseToolsResult)
    },
    startScan(request) {
      return callImportReceipt(rpc, 'startScan', request.requestId, request, parseScanReceipt)
    },
    getScan(scanId) {
      return callImportResult(rpc, 'getScan', { scanId }, parseScanResult)
    },
    listCandidates(scanId, continuation) {
      return callImportResult(rpc, 'listCandidates', { scanId, continuation }, parseCandidatesResult)
    },
    getRedactionReview(scanId, selection) {
      return callImportResult(rpc, 'getRedactionReview', { scanId, selection }, parseRedactionResult)
    },
    submitBatch(request) {
      return callImportReceipt(rpc, 'submitBatch', request.requestId, request, parseBatchReceipt)
    },
    getBatch(batchId) {
      return callImportResult(rpc, 'getBatch', { batchId }, parseBatchResult)
    },
    listBatchItems(batchId, continuation) {
      return callImportResult(rpc, 'listBatchItems', { batchId, continuation }, parseBatchItemsResult)
    },
    listBatches() {
      return callImportResult(rpc, 'listBatches', {}, parseBatchesResult)
    },
    cancelBatch(request) {
      return callImportReceipt(rpc, 'cancelBatch', request.requestId, request, parseBatchReceipt)
    },
  }
}
