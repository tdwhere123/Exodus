import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import {
  RICH_UI_LIMITS,
  type HostCommandRequests,
  type RichUiColumnSpec,
  type RichUiDatasetPage,
  type RichUiDegradeReason,
  type RichUiFieldMap,
  type RichUiScalar,
  type RichUiSourceInput,
  type WorkAudienceScope,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { getBot } from './identity.ts'
import { readRichUiWorkspaceFile, readStoredRichUiWorkspaceFile } from './rich-ui-workspace-file.ts'
import type { HostStore } from './store.ts'

export type ResolvedRichUiDataset = {
  readonly sourceKind: 'inline' | 'workspace_file'
  readonly containedPath: string | null
  readonly inlineJson: string | null
  readonly format: 'csv' | 'json' | 'jsonl' | 'text'
  readonly displayName: string
  readonly sourceVersion: string
  readonly byteSize: number
  readonly columns: readonly RichUiColumnSpec[]
  readonly rowCount: number
}

export type DatasetResolveResult =
  | { readonly status: 'ready', readonly dataset: ResolvedRichUiDataset }
  | { readonly status: 'degraded', readonly reason: RichUiDegradeReason }

type ViewAccessRow = {
  view_id: string
  binding_id: string
  route_binding_id: string
  author_bot_id: string | null
  audience_json: string
}

type DatasetRow = {
  dataset_id: string
  view_id: string
  item_id: string
  source_kind: 'inline' | 'workspace_file'
  contained_path: string | null
  inline_json: string | null
  format: string | null
  source_version: string
  byte_size: number
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

export function computeSourceVersion(bytes: Buffer | string): string {
  return `v1:${createHash('sha256').update(bytes).digest('hex')}`
}

export function resolveRichUiSource(
  workspaceRoot: string | undefined,
  cwd: string | null,
  source: RichUiSourceInput,
  fields?: RichUiFieldMap,
): DatasetResolveResult {
  if (source.kind === 'inline') {
    const inlineJson = JSON.stringify({ columns: source.columns, rows: source.rows })
    const byteSize = Buffer.byteLength(inlineJson, 'utf8')
    if (source.rows.length > RICH_UI_LIMITS.maxInlineRows || byteSize > RICH_UI_LIMITS.maxInlineBytes) {
      return { status: 'degraded', reason: 'source_too_large' }
    }
    if (!fieldsMatchColumns(fields, source.columns)) return { status: 'degraded', reason: 'invalid_params' }
    return {
      status: 'ready',
      dataset: {
        sourceKind: 'inline',
        containedPath: null,
        inlineJson,
        format: 'json',
        displayName: 'inline-data',
        sourceVersion: computeSourceVersion(inlineJson),
        byteSize,
        columns: source.columns,
        rowCount: source.rows.length,
      },
    }
  }
  const file = readRichUiWorkspaceFile(workspaceRoot, cwd, source.path)
  if (!file.ok) return { status: 'degraded', reason: file.reason }
  const parsed = parseTabularBytes(file.bytes, source.format)
  if (!parsed.ok) return { status: 'degraded', reason: parsed.reason }
  if (!fieldsMatchColumns(fields, parsed.columns)) return { status: 'degraded', reason: 'invalid_params' }
  return {
    status: 'ready',
    dataset: {
      sourceKind: 'workspace_file',
      containedPath: file.containedPath,
      inlineJson: null,
      format: source.format,
      displayName: basename(file.containedPath),
      sourceVersion: computeSourceVersion(file.bytes),
      byteSize: file.bytes.byteLength,
      columns: parsed.columns,
      rowCount: parsed.rows.length,
    },
  }
}

export function resolveDocumentPreviewSource(
  workspaceRoot: string | undefined,
  cwd: string | null,
  filePath: string,
): DatasetResolveResult {
  const file = readRichUiWorkspaceFile(workspaceRoot, cwd, filePath)
  if (!file.ok) return { status: 'degraded', reason: file.reason }
  const lines = file.bytes.toString('utf8').split(/\r?\n/)
  const columns: readonly RichUiColumnSpec[] = [
    { name: 'line', kind: 'number' },
    { name: 'text', kind: 'text' },
  ]
  return {
    status: 'ready',
    dataset: {
      sourceKind: 'workspace_file',
      containedPath: file.containedPath,
      inlineJson: null,
      format: 'text',
      displayName: basename(file.containedPath),
      sourceVersion: computeSourceVersion(file.bytes),
      byteSize: file.bytes.byteLength,
      columns,
      rowCount: lines.length,
    },
  }
}

export function readRichUiDataset(
  store: HostStore,
  input: HostCommandRequests['richUiDataset'],
  workspaceRootOverride?: string | undefined,
): RichUiDatasetPage {
  const view = store.db.prepare(
    'SELECT view_id, binding_id, route_binding_id, author_bot_id, audience_json FROM rich_ui_views WHERE view_id = ?',
  ).get(input.viewId) as ViewAccessRow | undefined
  if (view === undefined || !hasLiveViewReadAccess(store, view)) {
    return { status: 'denied', reason: 'access_revoked' }
  }
  const dataset = store.db.prepare(
    'SELECT * FROM rich_ui_datasets WHERE view_id = ? AND item_id = ?',
  ).get(input.viewId, input.itemId) as DatasetRow | undefined
  if (dataset === undefined) return { status: 'denied', reason: 'access_revoked' }

  const loaded = loadDatasetRows(store, dataset, input.expectedSourceVersion, workspaceRootOverride)
  if (loaded.status !== 'ok') return loaded
  return paginateRows(loaded.rows, loaded.sourceVersion, input.offset, input.limit)
}

export function checkItemSourceVersion(
  store: HostStore,
  viewId: string,
  itemId: string,
  expectedSourceVersion: string | null,
  workspaceRootOverride?: string | undefined,
): { readonly ok: true } | { readonly ok: false, readonly reason: 'source_version_drift' | 'access_revoked' } {
  const dataset = store.db.prepare(
    'SELECT * FROM rich_ui_datasets WHERE view_id = ? AND item_id = ?',
  ).get(viewId, itemId) as DatasetRow | undefined
  if (dataset === undefined) {
    return expectedSourceVersion === null ? { ok: true } : { ok: false, reason: 'source_version_drift' }
  }
  if (expectedSourceVersion === null) return { ok: false, reason: 'source_version_drift' }
  if (dataset.source_kind === 'inline') {
    return dataset.source_version === expectedSourceVersion ? { ok: true } : { ok: false, reason: 'source_version_drift' }
  }
  if (dataset.contained_path === null) return { ok: false, reason: 'access_revoked' }
  const file = readStoredRichUiWorkspaceFile(store, viewId, dataset.contained_path, workspaceRootOverride)
  if (!file.ok) {
    return { ok: false, reason: file.reason === 'path_denied' || file.reason === 'access_revoked' ? 'access_revoked' : 'source_version_drift' }
  }
  return computeSourceVersion(file.bytes) === expectedSourceVersion ? { ok: true } : { ok: false, reason: 'source_version_drift' }
}

export function hasLiveViewReadAccess(store: HostStore, view: ViewAccessRow): boolean {
  let routeBinding
  try { routeBinding = getBinding(store, view.route_binding_id) } catch { return false }
  if (routeBinding.status !== 'active') return false
  if (view.author_bot_id !== null) {
    try {
      if (getBot(store, view.author_bot_id).lifecycleState !== 'active') return false
    } catch {
      return false
    }
  }
  const audience = JSON.parse(view.audience_json) as WorkAudienceScope
  const roomId = routeBinding.roomId ?? (audience.kind === 'room_shared' ? audience.roomId : null)
  if (roomId !== null) {
    const room = store.db.prepare('SELECT lifecycle_state FROM rooms WHERE room_id = ?').get(roomId) as { lifecycle_state: string } | undefined
    if (room?.lifecycle_state !== 'active') return false
    if (view.author_bot_id !== null) {
      const member = store.db.prepare(
        'SELECT status FROM room_members WHERE room_id = ? AND bot_id = ?',
      ).get(roomId, view.author_bot_id) as { status: string } | undefined
      if (member?.status !== 'active') return false
    }
  }
  return true
}

function loadDatasetRows(
  store: HostStore,
  dataset: DatasetRow,
  expectedSourceVersion: string,
  workspaceRootOverride?: string | undefined,
):
  | { readonly status: 'ok', readonly sourceVersion: string, readonly rows: readonly (readonly RichUiScalar[])[] }
  | { readonly status: 'stale', readonly currentSourceVersion: string | null }
  | { readonly status: 'denied', readonly reason: RichUiDegradeReason } {
  if (dataset.source_kind === 'inline') {
    if (dataset.source_version !== expectedSourceVersion) {
      return { status: 'stale', currentSourceVersion: dataset.source_version }
    }
    if (dataset.inline_json === null) return { status: 'denied', reason: 'parse_failed' }
    const parsed = JSON.parse(dataset.inline_json) as { rows: readonly (readonly RichUiScalar[])[] }
    return { status: 'ok', sourceVersion: dataset.source_version, rows: parsed.rows }
  }
  if (dataset.contained_path === null) return { status: 'denied', reason: 'path_denied' }
  const file = readStoredRichUiWorkspaceFile(store, dataset.view_id, dataset.contained_path, workspaceRootOverride)
  if (!file.ok) return { status: 'denied', reason: file.reason }
  const currentVersion = computeSourceVersion(file.bytes)
  if (currentVersion !== expectedSourceVersion) {
    return { status: 'stale', currentSourceVersion: currentVersion }
  }
  if (dataset.format === 'text') {
    const lines = file.bytes.toString('utf8').split(/\r?\n/)
    return { status: 'ok', sourceVersion: currentVersion, rows: lines.map((line, idx) => [idx + 1, line]) }
  }
  if (dataset.format !== 'csv' && dataset.format !== 'json' && dataset.format !== 'jsonl') {
    return { status: 'denied', reason: 'parse_failed' }
  }
  const parsed = parseTabularBytes(file.bytes, dataset.format)
  if (!parsed.ok) return { status: 'denied', reason: parsed.reason }
  return { status: 'ok', sourceVersion: currentVersion, rows: parsed.rows }
}

function paginateRows(
  allRows: readonly (readonly RichUiScalar[])[],
  sourceVersion: string,
  offset: number,
  limit: number,
): RichUiDatasetPage {
  const clampedLimit = Math.min(limit, RICH_UI_LIMITS.maxPageRows)
  const slice = allRows.slice(offset, offset + clampedLimit)
  const total = allRows.length
  const pageRows: (readonly RichUiScalar[])[] = []
  let nextOffset: number | null = offset + slice.length < total ? offset + slice.length : null
  const envelopeBase = Buffer.byteLength(JSON.stringify({
    status: 'ok', sourceVersion, rows: [], offset, total, nextOffset: total,
  }), 'utf8')
  let usedBytes = envelopeBase
  for (const row of slice) {
    const rowBytes = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    if (usedBytes + rowBytes > RICH_UI_LIMITS.maxPageBytes) {
      if (pageRows.length === 0) return { status: 'denied', reason: 'source_too_large' }
      nextOffset = offset + pageRows.length
      break
    }
    pageRows.push(row)
    usedBytes += rowBytes
  }
  if (pageRows.length === slice.length) {
    nextOffset = offset + pageRows.length < total ? offset + pageRows.length : null
  }
  return { status: 'ok', sourceVersion, rows: pageRows, offset, total, nextOffset }
}

export function parseTabularBytes(
  bytes: Buffer,
  format: 'csv' | 'json' | 'jsonl',
): { readonly ok: true, readonly columns: readonly RichUiColumnSpec[], readonly rows: readonly (readonly RichUiScalar[])[] }
  | { readonly ok: false, readonly reason: 'parse_failed' } {
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
  try {
    if (format === 'csv') return parseCsvText(text)
    if (format === 'json') return parseJsonTable(JSON.parse(text))
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0)
    if (lines.length === 0) return { ok: false, reason: 'parse_failed' }
    const records = lines.map(line => JSON.parse(line) as unknown)
    return recordsToTable(records)
  } catch {
    return { ok: false, reason: 'parse_failed' }
  }
}

function parseJsonTable(parsed: unknown):
  | { readonly ok: true, readonly columns: readonly RichUiColumnSpec[], readonly rows: readonly (readonly RichUiScalar[])[] }
  | { readonly ok: false, readonly reason: 'parse_failed' } {
  if (Array.isArray(parsed)) return recordsToTable(parsed)
  if (parsed !== null && typeof parsed === 'object' && 'columns' in parsed && 'rows' in parsed) {
    const obj = parsed as { columns: unknown, rows: unknown }
    if (!Array.isArray(obj.columns) || !Array.isArray(obj.rows) || obj.columns.length === 0 || obj.columns.length > RICH_UI_LIMITS.maxColumns) {
      return { ok: false, reason: 'parse_failed' }
    }
    const cols: RichUiColumnSpec[] = []
    const names = new Set<string>()
    for (const col of obj.columns) {
      if (col === null || typeof col !== 'object' || typeof (col as { name?: unknown }).name !== 'string') return { ok: false, reason: 'parse_failed' }
      const name = (col as { name: string }).name.trim()
      const kind = (col as { kind?: unknown }).kind
      if (!name || name.length > RICH_UI_LIMITS.maxLabelChars || names.has(name)) return { ok: false, reason: 'parse_failed' }
      if (kind !== 'text' && kind !== 'number' && kind !== 'date' && kind !== 'bool') return { ok: false, reason: 'parse_failed' }
      names.add(name)
      cols.push({ name, kind })
    }
    const rows: RichUiScalar[][] = []
    for (const row of obj.rows) {
      if (!Array.isArray(row) || row.length !== cols.length) return { ok: false, reason: 'parse_failed' }
      rows.push(row.map(toScalarCell))
    }
    return { ok: true, columns: cols, rows }
  }
  return { ok: false, reason: 'parse_failed' }
}

function recordsToTable(records: readonly unknown[]):
  | { readonly ok: true, readonly columns: readonly RichUiColumnSpec[], readonly rows: readonly (readonly RichUiScalar[])[] }
  | { readonly ok: false, readonly reason: 'parse_failed' } {
  if (records.length === 0) return { ok: false, reason: 'parse_failed' }
  const names: string[] = []
  const seen = new Set<string>()
  for (const rec of records) {
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, reason: 'parse_failed' }
    for (const k of Object.keys(rec as Record<string, unknown>)) {
      if (!seen.has(k)) {
        if (!k || k.length > RICH_UI_LIMITS.maxLabelChars) return { ok: false, reason: 'parse_failed' }
        seen.add(k)
        names.push(k)
        if (names.length > RICH_UI_LIMITS.maxColumns) return { ok: false, reason: 'parse_failed' }
      }
    }
  }
  if (names.length === 0) return { ok: false, reason: 'parse_failed' }
  const rawRows = records.map(rec => names.map(name => toScalarCell((rec as Record<string, unknown>)[name])))
  const columns = names.map((name, idx) => ({ name, kind: inferColumnKind(rawRows.map(r => r[idx]!)) }))
  return { ok: true, columns, rows: rawRows }
}

function parseCsvText(text: string):
  | { readonly ok: true, readonly columns: readonly RichUiColumnSpec[], readonly rows: readonly (readonly RichUiScalar[])[] }
  | { readonly ok: false, readonly reason: 'parse_failed' } {
  const grid = splitCsv(text)
  if (grid.length === 0) return { ok: false, reason: 'parse_failed' }
  const header = grid[0]!.map(h => h.trim())
  if (header.length === 0 || header.length > RICH_UI_LIMITS.maxColumns) return { ok: false, reason: 'parse_failed' }
  const seen = new Set<string>()
  for (const name of header) {
    if (!name || name.length > RICH_UI_LIMITS.maxLabelChars || seen.has(name)) return { ok: false, reason: 'parse_failed' }
    seen.add(name)
  }
  const dataLines = grid.slice(1)
  const rawCols: string[][] = header.map(() => [])
  for (const cells of dataLines) {
    if (cells.length !== header.length) return { ok: false, reason: 'parse_failed' }
    for (let i = 0; i < header.length; i += 1) rawCols[i]!.push(cells[i]!.trim())
  }
  const columns: RichUiColumnSpec[] = header.map((name, idx) => ({ name, kind: inferCsvColumnKind(rawCols[idx]!) }))
  const rows: RichUiScalar[][] = dataLines.map(cells => cells.map((cell, idx) => coerceCsvCell(cell.trim(), columns[idx]!.kind)))
  return { ok: true, columns, rows }
}

function splitCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1 }
      else if (ch === '"') inQuotes = false
      else field += ch
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field); field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      row.push(field); field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (inQuotes) throw new Error('unterminated CSV quote')
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.length > 1 || row[0] !== '') rows.push(row)
  }
  return rows
}

function inferCsvColumnKind(values: readonly string[]): RichUiColumnSpec['kind'] {
  const nonEmpty = values.filter(v => v.length > 0)
  if (nonEmpty.length === 0) return 'text'
  if (nonEmpty.every(v => v === 'true' || v === 'false')) return 'bool'
  if (nonEmpty.every(v => Number.isFinite(Number(v)))) return 'number'
  if (nonEmpty.every(v => ISO_DATE_RE.test(v))) return 'date'
  return 'text'
}

function coerceCsvCell(value: string, kind: RichUiColumnSpec['kind']): RichUiScalar {
  if (value.length === 0) return null
  if (kind === 'bool') return value === 'true'
  if (kind === 'number') { const n = Number(value); return Number.isFinite(n) ? n : value }
  return value
}

function inferColumnKind(values: readonly RichUiScalar[]): RichUiColumnSpec['kind'] {
  const nonNull = values.filter(v => v !== null)
  if (nonNull.length === 0) return 'text'
  if (nonNull.every(v => typeof v === 'boolean')) return 'bool'
  if (nonNull.every(v => typeof v === 'number')) return 'number'
  if (nonNull.every(v => typeof v === 'string' && ISO_DATE_RE.test(v))) return 'date'
  return 'text'
}

function toScalarCell(value: unknown): RichUiScalar {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return JSON.stringify(value)
}

function fieldsMatchColumns(fields: RichUiFieldMap | undefined, columns: readonly RichUiColumnSpec[]): boolean {
  if (fields === undefined) return true
  const names = new Set(columns.map(c => c.name))
  const refs = [fields.x, ...(fields.y ?? []), fields.series, fields.label, fields.value]
  return refs.every(ref => ref === undefined || names.has(ref))
}
