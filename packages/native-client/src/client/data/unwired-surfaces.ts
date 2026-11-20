import {
  MemoryUnavailableError,
  type ImportSurfacePort,
  type MemoryPage,
  type MemorySurfacePort,
  type SurfaceResult,
} from '@exodus/protocol'

function unwiredResult<T>(): Promise<SurfaceResult<T>> {
  return Promise.resolve({
    status: 'unavailable',
    dataSource: 'live',
    reason: 'alaya_not_connected',
  })
}

function rejectUnwired(action: string): Promise<never> {
  return Promise.reject(new MemoryUnavailableError(`Alaya is not connected (${action})`))
}

export const unwiredImportSurface: ImportSurfacePort = {
  dataSource: 'live',
  listTools: () => unwiredResult(),
  startScan: () => rejectUnwired('startScan'),
  getScan: () => unwiredResult(),
  listCandidates: () => unwiredResult(),
  getRedactionReview: () => unwiredResult(),
  submitBatch: () => rejectUnwired('submitBatch'),
  getBatch: () => unwiredResult(),
  listBatchItems: () => unwiredResult(),
  listBatches: () => unwiredResult(),
  cancelBatch: () => rejectUnwired('cancelBatch'),
}

export const unwiredMemorySurface: MemorySurfacePort = {
  dataSource: 'live',
  listRecent: () => unwiredResult<MemoryPage>(),
  search: () => unwiredResult<MemoryPage>(),
  getDetail: () => unwiredResult(),
  getGraph: () => unwiredResult(),
  getSource: () => unwiredResult(),
  getContextDelivery: () => unwiredResult(),
  submitGovernance: () => rejectUnwired('submitGovernance'),
}
