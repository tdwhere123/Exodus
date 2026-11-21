import {
  memoryRef as toMemoryRef,
  parseContextDeliveryView,
  parseExternalSourceView,
  parseGraphSlice,
  parseMemoryDetailView,
  parseMemoryEngineStatusView,
  parseMemoryPage,
  parseSurfaceReceipt,
  parseSurfaceResult,
  type MemoryEngineStatusView,
  type MemoryRef,
  type MemoryRpcMethod,
  type MemorySurfacePort,
  type RequestId,
  type SaveMemoryEngineConfigRequest,
  type SurfaceReceipt,
  type SurfaceResult,
} from '@exodus/protocol'
import type { NativeRpcCaller } from './host-rpc.ts'

const parseEngineStatusResult = parseSurfaceResult(parseMemoryEngineStatusView)
const parseMemoryPageResult = parseSurfaceResult(parseMemoryPage)
const parseMemoryDetailResult = parseSurfaceResult(parseMemoryDetailView)
const parseGraphResult = parseSurfaceResult(parseGraphSlice)
const parseSourceResult = parseSurfaceResult(parseExternalSourceView)
const parseContextDeliveryResult = parseSurfaceResult(parseContextDeliveryView)

const parseMemoryRefReceipt = parseSurfaceReceipt<MemoryRef>(value => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('expected memoryRef')
  return toMemoryRef(value)
})

const NOT_FOUND_AS_UNCONFIGURED: ReadonlySet<MemoryRpcMethod> = new Set([
  'getEngineStatus',
  'listRecent',
  'search',
  'getDetail',
  'getGraph',
  'getSource',
  'getContextDelivery',
])

async function callMemoryResult<T>(
  rpc: NativeRpcCaller,
  method: MemoryRpcMethod,
  request: unknown,
  parse: (value: unknown) => SurfaceResult<T>,
): Promise<SurfaceResult<T>> {
  let result
  try {
    result = await rpc.call('/api', `exodus-memory/${method}`, { args: { request } })
  } catch {
    return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' }
  }
  if (!result.ok) {
    const code = result.error?.code
    if (code === 'remote-access/denied') {
      return { status: 'denied', dataSource: 'live', reason: result.error?.message ?? 'denied' }
    }
    if (code === 'gateway/not-found') {
      return {
        status: 'unavailable',
        dataSource: 'live',
        reason: NOT_FOUND_AS_UNCONFIGURED.has(method) ? 'alaya_not_configured' : 'service_unavailable',
      }
    }
    if (code === 'gateway/unavailable') {
      return { status: 'unavailable', dataSource: 'live', reason: 'service_unavailable' }
    }
    return { status: 'unavailable', dataSource: 'live', reason: 'transport_error' }
  }
  return parse(result.value)
}

async function callMemoryReceipt(
  rpc: NativeRpcCaller,
  requestId: RequestId,
  request: unknown,
): Promise<SurfaceReceipt<MemoryRef>> {
  let result
  try {
    result = await rpc.call('/api', 'exodus-memory/submitGovernance', { args: { request } })
  } catch {
    return { status: 'unknown_pending_reconcile', dataSource: 'live', requestId }
  }
  if (!result.ok) {
    const code = result.error?.code
    if (
      code === 'gateway/input-invalid'
      || code === 'gateway/bad-request'
      || code === 'remote-access/denied'
      || code === 'gateway/not-found'
    ) {
      return { status: 'rejected', dataSource: 'live', requestId, reason: result.error?.message ?? code }
    }
    return { status: 'unknown_pending_reconcile', dataSource: 'live', requestId }
  }
  return parseMemoryRefReceipt(result.value)
}

export function createLiveMemorySurface(rpc: NativeRpcCaller): MemorySurfacePort {
  return {
    dataSource: 'live',
    getEngineStatus(): Promise<SurfaceResult<MemoryEngineStatusView>> {
      return callMemoryResult(rpc, 'getEngineStatus', {}, parseEngineStatusResult)
    },
    detectEngine(): Promise<SurfaceResult<MemoryEngineStatusView>> {
      return callMemoryResult(rpc, 'detectEngine', {}, parseEngineStatusResult)
    },
    saveEngineConfig(request: SaveMemoryEngineConfigRequest): Promise<SurfaceResult<MemoryEngineStatusView>> {
      return callMemoryResult(rpc, 'saveEngineConfig', request, parseEngineStatusResult)
    },
    listRecent(scope, limit) {
      return callMemoryResult(rpc, 'listRecent', { scope, limit }, parseMemoryPageResult)
    },
    search(scope, query, continuation) {
      return callMemoryResult(rpc, 'search', { scope, query, continuation }, parseMemoryPageResult)
    },
    getDetail(memoryRef) {
      return callMemoryResult(rpc, 'getDetail', { memoryRef }, parseMemoryDetailResult)
    },
    getGraph(scope, focus) {
      return callMemoryResult(rpc, 'getGraph', { scope, focus }, parseGraphResult)
    },
    getSource(scope, sourceRef) {
      return callMemoryResult(rpc, 'getSource', { scope, sourceRef }, parseSourceResult)
    },
    getContextDelivery(view) {
      return callMemoryResult(rpc, 'getContextDelivery', { view }, parseContextDeliveryResult)
    },
    submitGovernance(request) {
      return callMemoryReceipt(rpc, request.requestId, request)
    },
  }
}
