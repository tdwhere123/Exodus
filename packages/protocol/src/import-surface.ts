import type { BotId, ImportBatchId, ImportScanId, ImportSessionKey, RequestId, SourceRef } from './ids.ts'
import { parseMemoryProcessingState, type MemoryProcessingState } from './memory-processing.ts'
import type { DataSource } from './data-source.ts'
import type { SurfacePage, SurfaceReceipt, SurfaceResult } from './surface-result.ts'
import {
  list,
  literal,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  oneOf,
  shape,
  textString,
  typedParser,
} from './validation.ts'

export const IMPORT_TOOL_KINDS = ['codex_cli', 'claude_code'] as const
export type ImportToolKind = (typeof IMPORT_TOOL_KINDS)[number]
export const parseImportToolKind = oneOf(IMPORT_TOOL_KINDS, 'import tool')

export const SENSITIVE_CATEGORIES = [
  'api_key',
  'token',
  'password',
  'env_credential',
  'terminal_secret',
  'other',
] as const
export type SensitiveCategory = (typeof SENSITIVE_CATEGORIES)[number]
export const parseSensitiveCategory = oneOf(SENSITIVE_CATEGORIES, 'sensitive category')

export type RedactedSpan =
  | { readonly kind: 'text', readonly text: string }
  | { readonly kind: 'redacted', readonly category: SensitiveCategory }
  | { readonly kind: 'gap', readonly reason: 'excluded' | 'truncated' }
export type RedactedText = readonly RedactedSpan[]

export const IMPORT_TOOL_AUTHORIZATIONS = ['not_requested', 'granted', 'denied', 'revoked'] as const
export type ImportToolAuthorization = (typeof IMPORT_TOOL_AUTHORIZATIONS)[number]
export const parseImportToolAuthorization = oneOf(IMPORT_TOOL_AUTHORIZATIONS, 'import tool authorization')

export type ImportToolEntry = {
  readonly tool: ImportToolKind
  readonly authorization: ImportToolAuthorization
  readonly rootPath: string | null
}

export const IMPORT_SCAN_STATES = ['permission_needed', 'scanning', 'completed', 'no_records', 'failed'] as const
export type ImportScanState = (typeof IMPORT_SCAN_STATES)[number]
export const parseImportScanState = oneOf(IMPORT_SCAN_STATES, 'import scan state')

export type ImportScanView = {
  readonly scanId: ImportScanId
  readonly tool: ImportToolKind
  readonly state: ImportScanState
  readonly rootPath: string | null
  readonly reason: string | null
  readonly startedAt: number
  readonly updatedAt: number
}

export const IMPORT_CANDIDATE_STATUSES = [
  'new',
  'changed',
  'imported_unchanged',
  'needs_confirmation',
  'withdrawn',
  'unparseable',
] as const
export type ImportCandidateStatus = (typeof IMPORT_CANDIDATE_STATUSES)[number]
export const parseImportCandidateStatus = oneOf(IMPORT_CANDIDATE_STATUSES, 'import candidate status')

export type ImportSessionCandidate = {
  readonly sessionKey: ImportSessionKey
  readonly tool: ImportToolKind
  readonly projectLabel: string
  readonly title: string
  readonly preview: RedactedText
  readonly status: ImportCandidateStatus
  readonly messageCount: number | null
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly sourcePath: string | null
}

export type ImportSelection = {
  readonly selectedSessionKeys: readonly ImportSessionKey[]
  readonly excludedSessionKeys: readonly ImportSessionKey[]
}

export const REDACTION_DETECTOR_STATES = ['completed', 'partial', 'failed'] as const
export type RedactionDetectorState = (typeof REDACTION_DETECTOR_STATES)[number]
export const parseRedactionDetectorState = oneOf(REDACTION_DETECTOR_STATES, 'redaction detector state')

export type RedactionReview = {
  readonly detectorState: RedactionDetectorState
  readonly affectedSessionCount: number | null
  readonly flaggedSpanCount: number | null
  readonly reason: string | null
}

export const IMPORT_ITEM_STATES = [
  'pending',
  'submitted',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'unknown_pending_reconcile',
] as const
export type ImportItemState = (typeof IMPORT_ITEM_STATES)[number]
export const parseImportItemState = oneOf(IMPORT_ITEM_STATES, 'import item state')

export type ImportBatchCounts = {
  readonly parsedSessions: number | null
  readonly submittedSources: number | null
  readonly formedMemories: number | null
}

export type ImportBatchView = {
  readonly batchId: ImportBatchId
  readonly scanId: ImportScanId
  readonly authorizedBotId: BotId
  readonly counts: ImportBatchCounts
  readonly processing: MemoryProcessingState
  readonly createdAt: number
  readonly updatedAt: number
}

export type ImportBatchItemView = {
  readonly batchId: ImportBatchId
  readonly sessionKey: ImportSessionKey
  readonly state: ImportItemState
  readonly processing: MemoryProcessingState
  readonly sourceRef: SourceRef | null
  readonly reason: string | null
}

export type ImportBatchSummary = {
  readonly batchId: ImportBatchId
  readonly authorizedBotId: BotId
  readonly counts: ImportBatchCounts
  readonly processing: MemoryProcessingState
  readonly updatedAt: number
}

export type ImportSurfacePort = {
  readonly dataSource: DataSource
  listTools(): Promise<SurfaceResult<readonly ImportToolEntry[]>>
  startScan(request: {
    readonly requestId: RequestId
    readonly tool: ImportToolKind
    readonly rootPath?: string | null
  }): Promise<SurfaceReceipt<ImportScanId>>
  getScan(scanId: ImportScanId): Promise<SurfaceResult<ImportScanView>>
  listCandidates(scanId: ImportScanId, continuation: string | null): Promise<SurfaceResult<SurfacePage<ImportSessionCandidate>>>
  getRedactionReview(scanId: ImportScanId, selection: ImportSelection): Promise<SurfaceResult<RedactionReview>>
  submitBatch(request: {
    readonly requestId: RequestId
    readonly scanId: ImportScanId
    readonly authorizedBotId: BotId
    readonly selection: ImportSelection
  }): Promise<SurfaceReceipt<ImportBatchId>>
  getBatch(batchId: ImportBatchId): Promise<SurfaceResult<ImportBatchView>>
  listBatchItems(batchId: ImportBatchId, continuation: string | null): Promise<SurfaceResult<SurfacePage<ImportBatchItemView>>>
  listBatches(): Promise<SurfaceResult<readonly ImportBatchSummary[]>>
  cancelBatch(request: {
    readonly requestId: RequestId
    readonly batchId: ImportBatchId
  }): Promise<SurfaceReceipt<ImportBatchId>>
}

export function parseRedactedSpan(value: unknown): RedactedSpan {
  const item = object(value)
  if (item.kind === 'text') {
    shape({ kind: literal('text'), text: textString })(value)
    return value as RedactedSpan
  }
  if (item.kind === 'redacted') {
    shape({ kind: literal('redacted'), category: parseSensitiveCategory })(value)
    return value as RedactedSpan
  }
  if (item.kind === 'gap') {
    shape({ kind: literal('gap'), reason: oneOf(['excluded', 'truncated'] as const, 'gap reason') })(value)
    return value as RedactedSpan
  }
  throw new Error('invalid redacted span')
}

export const parseRedactedText = typedParser<RedactedText>(list(parseRedactedSpan))
export const parseImportToolEntry = typedParser<ImportToolEntry>(shape({
  tool: parseImportToolKind,
  authorization: parseImportToolAuthorization,
  rootPath: nullable(nonEmptyString),
}))
export const parseImportScanView = typedParser<ImportScanView>(shape({
  scanId: nonEmptyString,
  tool: parseImportToolKind,
  state: parseImportScanState,
  rootPath: nullable(nonEmptyString),
  reason: nullable(nonEmptyString),
  startedAt: nonNegInt,
  updatedAt: nonNegInt,
}))
export const parseImportSessionCandidate = typedParser<ImportSessionCandidate>(shape({
  sessionKey: nonEmptyString,
  tool: parseImportToolKind,
  projectLabel: textString,
  title: textString,
  preview: parseRedactedText,
  status: parseImportCandidateStatus,
  messageCount: nullable(nonNegInt),
  startedAt: nullable(nonNegInt),
  endedAt: nullable(nonNegInt),
  sourcePath: nullable(nonEmptyString),
}))
export const parseImportSelection = typedParser<ImportSelection>(shape({
  selectedSessionKeys: list(nonEmptyString),
  excludedSessionKeys: list(nonEmptyString),
}), selection => {
  const selected = new Set(selection.selectedSessionKeys)
  for (const key of selection.excludedSessionKeys) {
    if (selected.has(key)) throw new Error('session cannot be both selected and excluded')
  }
})
export const parseRedactionReview = typedParser<RedactionReview>(shape({
  detectorState: parseRedactionDetectorState,
  affectedSessionCount: nullable(nonNegInt),
  flaggedSpanCount: nullable(nonNegInt),
  reason: nullable(nonEmptyString),
}))
export const parseImportBatchCounts = typedParser<ImportBatchCounts>(shape({
  parsedSessions: nullable(nonNegInt),
  submittedSources: nullable(nonNegInt),
  formedMemories: nullable(nonNegInt),
}))
export const parseImportBatchView = typedParser<ImportBatchView>(shape({
  batchId: nonEmptyString,
  scanId: nonEmptyString,
  authorizedBotId: nonEmptyString,
  counts: parseImportBatchCounts,
  processing: parseMemoryProcessingState,
  createdAt: nonNegInt,
  updatedAt: nonNegInt,
}))
export const parseImportBatchItemView = typedParser<ImportBatchItemView>(shape({
  batchId: nonEmptyString,
  sessionKey: nonEmptyString,
  state: parseImportItemState,
  processing: parseMemoryProcessingState,
  sourceRef: nullable(nonEmptyString),
  reason: nullable(nonEmptyString),
}))
export const parseImportBatchSummary = typedParser<ImportBatchSummary>(shape({
  batchId: nonEmptyString,
  authorizedBotId: nonEmptyString,
  counts: parseImportBatchCounts,
  processing: parseMemoryProcessingState,
  updatedAt: nonNegInt,
}))
