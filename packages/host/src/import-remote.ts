import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {
  botId,
  importBatchId,
  importScanId,
  parseImportBatchItemView,
  parseImportBatchSummary,
  parseImportBatchView,
  parseImportScanView,
  parseImportSelection,
  parseImportSessionCandidate,
  parseImportToolEntry,
  parseImportToolKind,
  parseRedactionReview,
  parseSurfacePage,
  parseSurfaceReceipt,
  parseSurfaceResult,
  requestId,
  type ImportBatchId,
  type ImportScanId,
  type ImportSelection,
  type ImportSurfacePort,
  type ImportToolKind,
} from '@exodus/protocol'
import { createImportService, type ImportCaptureSink } from './import-service.ts'
import type { ExodusHost } from './plugin.ts'

export type { ImportCaptureSink }

export const IMPORT_RPC_METHODS = [
  'listTools',
  'startScan',
  'getScan',
  'listCandidates',
  'getRedactionReview',
  'submitBatch',
  'getBatch',
  'listBatchItems',
  'listBatches',
  'cancelBatch',
] as const

export type ImportRpcMethod = (typeof IMPORT_RPC_METHODS)[number]

type ImportRpcRequests = {
  listTools: Record<string, never>
  startScan: { readonly requestId: ReturnType<typeof requestId>, readonly tool: ImportToolKind, readonly rootPath?: string | null }
  getScan: { readonly scanId: ImportScanId }
  listCandidates: { readonly scanId: ImportScanId, readonly continuation: string | null }
  getRedactionReview: { readonly scanId: ImportScanId, readonly selection: ImportSelection }
  submitBatch: {
    readonly requestId: ReturnType<typeof requestId>
    readonly scanId: ImportScanId
    readonly authorizedBotId: ReturnType<typeof botId>
    readonly selection: ImportSelection
  }
  getBatch: { readonly batchId: ImportBatchId }
  listBatchItems: { readonly batchId: ImportBatchId, readonly continuation: string | null }
  listBatches: Record<string, never>
  cancelBatch: { readonly requestId: ReturnType<typeof requestId>, readonly batchId: ImportBatchId }
}

function asPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new Error(`${label} must be a plain object`)
  return value as Record<string, unknown>
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed)
  for (const key of Object.keys(obj)) {
    if (!set.has(key)) throw new Error(`undeclared field ${key}`)
  }
}

function requireNonEmptyStr(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

function parseNullableStr(value: unknown, label: string): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be null or non-empty string`)
  return value
}

function parseImportRpcRequest<M extends ImportRpcMethod>(method: M, value: unknown): ImportRpcRequests[M] {
  const obj = asPlainObject(value, `exodus-import/${method} request`)
  switch (method) {
    case 'listTools':
    case 'listBatches':
      assertOnlyKeys(obj, [])
      return {} as ImportRpcRequests[M]
    case 'startScan': {
      assertOnlyKeys(obj, ['requestId', 'tool', 'rootPath'])
      const rootPath = obj.rootPath === undefined ? undefined : parseNullableStr(obj.rootPath, 'rootPath')
      return {
        requestId: requestId(requireNonEmptyStr(obj.requestId, 'requestId')),
        tool: parseImportToolKind(obj.tool),
        ...(rootPath !== undefined ? { rootPath } : {}),
      } as ImportRpcRequests[M]
    }
    case 'getScan':
      assertOnlyKeys(obj, ['scanId'])
      return { scanId: importScanId(requireNonEmptyStr(obj.scanId, 'scanId')) } as ImportRpcRequests[M]
    case 'listCandidates':
      assertOnlyKeys(obj, ['scanId', 'continuation'])
      return {
        scanId: importScanId(requireNonEmptyStr(obj.scanId, 'scanId')),
        continuation: parseNullableStr(obj.continuation, 'continuation'),
      } as ImportRpcRequests[M]
    case 'getRedactionReview':
      assertOnlyKeys(obj, ['scanId', 'selection'])
      return {
        scanId: importScanId(requireNonEmptyStr(obj.scanId, 'scanId')),
        selection: parseImportSelection(obj.selection),
      } as ImportRpcRequests[M]
    case 'submitBatch':
      assertOnlyKeys(obj, ['requestId', 'scanId', 'authorizedBotId', 'selection'])
      return {
        requestId: requestId(requireNonEmptyStr(obj.requestId, 'requestId')),
        scanId: importScanId(requireNonEmptyStr(obj.scanId, 'scanId')),
        authorizedBotId: botId(requireNonEmptyStr(obj.authorizedBotId, 'authorizedBotId')),
        selection: parseImportSelection(obj.selection),
      } as ImportRpcRequests[M]
    case 'getBatch':
      assertOnlyKeys(obj, ['batchId'])
      return { batchId: importBatchId(requireNonEmptyStr(obj.batchId, 'batchId')) } as ImportRpcRequests[M]
    case 'listBatchItems':
      assertOnlyKeys(obj, ['batchId', 'continuation'])
      return {
        batchId: importBatchId(requireNonEmptyStr(obj.batchId, 'batchId')),
        continuation: parseNullableStr(obj.continuation, 'continuation'),
      } as ImportRpcRequests[M]
    case 'cancelBatch':
      assertOnlyKeys(obj, ['requestId', 'batchId'])
      return {
        requestId: requestId(requireNonEmptyStr(obj.requestId, 'requestId')),
        batchId: importBatchId(requireNonEmptyStr(obj.batchId, 'batchId')),
      } as ImportRpcRequests[M]
  }
}

const parseListToolsResult = parseSurfaceResult(value => {
  if (!Array.isArray(value)) throw new Error('expected tool list')
  return value.map(parseImportToolEntry)
})
const parseListBatchesResult = parseSurfaceResult(value => {
  if (!Array.isArray(value)) throw new Error('expected batch summary list')
  return value.map(parseImportBatchSummary)
})
const parseStartScanResult = parseSurfaceReceipt(value => importScanId(requireNonEmptyStr(value, 'scanId')))
const parseGetScanResult = parseSurfaceResult(parseImportScanView)
const parseListCandidatesResult = parseSurfaceResult(parseSurfacePage(parseImportSessionCandidate))
const parseRedactionReviewResult = parseSurfaceResult(parseRedactionReview)
const parseSubmitBatchResult = parseSurfaceReceipt(value => importBatchId(requireNonEmptyStr(value, 'batchId')))
const parseGetBatchResult = parseSurfaceResult(parseImportBatchView)
const parseListBatchItemsResult = parseSurfaceResult(parseSurfacePage(parseImportBatchItemView))
const parseCancelBatchResult = parseSurfaceReceipt(value => importBatchId(requireNonEmptyStr(value, 'batchId')))

function parseImportRpcResult(method: ImportRpcMethod, value: unknown): unknown {
  switch (method) {
    case 'listTools': return parseListToolsResult(value)
    case 'startScan': return parseStartScanResult(value)
    case 'getScan': return parseGetScanResult(value)
    case 'listCandidates': return parseListCandidatesResult(value)
    case 'getRedactionReview': return parseRedactionReviewResult(value)
    case 'submitBatch': return parseSubmitBatchResult(value)
    case 'getBatch': return parseGetBatchResult(value)
    case 'listBatchItems': return parseListBatchItemsResult(value)
    case 'listBatches': return parseListBatchesResult(value)
    case 'cancelBatch': return parseCancelBatchResult(value)
  }
}

function dispatchImportRpc(service: ImportSurfacePort, method: ImportRpcMethod, value: unknown): Promise<unknown> {
  const req = parseImportRpcRequest(method, value)
  switch (method) {
    case 'listTools': return service.listTools()
    case 'startScan': return service.startScan(req as ImportRpcRequests['startScan'])
    case 'getScan': return service.getScan((req as ImportRpcRequests['getScan']).scanId)
    case 'listCandidates': {
      const r = req as ImportRpcRequests['listCandidates']
      return service.listCandidates(r.scanId, r.continuation)
    }
    case 'getRedactionReview': {
      const r = req as ImportRpcRequests['getRedactionReview']
      return service.getRedactionReview(r.scanId, r.selection)
    }
    case 'submitBatch': return service.submitBatch(req as ImportRpcRequests['submitBatch'])
    case 'getBatch': return service.getBatch((req as ImportRpcRequests['getBatch']).batchId)
    case 'listBatchItems': {
      const r = req as ImportRpcRequests['listBatchItems']
      return service.listBatchItems(r.batchId, r.continuation)
    }
    case 'listBatches': return service.listBatches()
    case 'cancelBatch': return service.cancelBatch(req as ImportRpcRequests['cancelBatch'])
  }
}

function importInvocation(method: ImportRpcMethod): InvocationDescriptor {
  return {
    id: `@exodus/host-import#${method}`,
    service: 'exodusImportRemote',
    namespace: 'exodus-import',
    method,
    implementation: 'invokeImport',
    invocation: { kind: 'direct' },
    parameters: [{
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: {
        mode: 'strict',
        typeSymbol: `ImportRpcRequests[${method}]`,
        create: () => ({ parse: value => parseImportRpcRequest(method, value) }),
      },
    }],
    result: {
      mode: 'strict',
      typeSymbol: `ImportRpcResults[${method}]`,
      create: () => ({ parse: value => parseImportRpcResult(method, value) }),
    },
  }
}

class ExodusImportRemote extends TypertRemoteService {
  private readonly service: ImportSurfacePort

  constructor(ctx: Context, private readonly host: ExodusHost) {
    super(ctx, 'exodusImportRemote', { namespace: 'exodus-import' })
    this.service = createImportService(host.store, () => host.config.importCaptureSink)
  }

  async invokeImport(request: unknown): Promise<unknown> {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'trusted owner principal required', {})
    }
    const method = invocation.request.method as ImportRpcMethod
    await this.host.ready
    return dispatchImportRpc(this.service, method, request)
  }
}

/** Dedicated Typert remote namespace `exodus-import/*` for user-owned external import pipeline. */
export function mountImportRemote(ctx: Context, host: ExodusHost) {
  return ctx.plugin({
    name: 'exodus-import-remote',
    inject: ['typert'],
    apply(child: Context) {
      new ExodusImportRemote(child, host)
      child.typert.register({
        package: '@exodus/host-import',
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations: IMPORT_RPC_METHODS.map(importInvocation),
      })
    },
  })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    exodusImportRemote: ExodusImportRemote
  }
}
