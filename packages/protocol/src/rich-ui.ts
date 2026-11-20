import type { ActionId, BotId, RoomId, RoomMessageId, WorkItemId } from './ids.ts'
import { parseRoomRecipientUsageValue, type RoomRecipientUsageValue } from './room.ts'
import {
  booleanCheck, finiteNumber, list, literal, nonEmptyString, nonNegInt, nullable, object,
  oneOf, posFinite, posInt, shape, stringMap, textString, typedParser, variant, type Check,
} from './validation.ts'
import { parseWorkAudienceScope, type WorkAudienceScope } from './work-item.ts'

export const RICH_UI_TOOL_NAME = 'exodus_ui'
export const RICH_UI_COMPONENT_VERSION = 1
export const RICH_UI_ACTION_SCHEMA_VERSION = 1
export const RICH_UI_COMPONENT_TYPES = [
  'table', 'chart', 'metric', 'compare', 'excerpt', 'choice',
  'form', 'range', 'checklist', 'tabs', 'document_preview',
] as const
export const RICH_UI_CHART_KINDS = ['line', 'bar', 'area', 'pie', 'scatter'] as const
export const RICH_UI_LIMITS = {
  maxItems: 8, keyPattern: /^[a-z][a-z0-9_-]{0,31}$/,
  maxInlineRows: 200, maxInlineBytes: 32_768, maxColumns: 24, maxPageRows: 200, maxPageBytes: 262_144,
  maxFileBytes: 8_388_608, maxLabelChars: 120, maxOptions: 24, maxFormFields: 12,
  maxTabs: 6, maxStateDeltaBytes: 4_096, maxQuoteRefs: 8, maxQuoteChars: 2_000,
} as const

export type RichUiComponentType = typeof RICH_UI_COMPONENT_TYPES[number]
export type RichUiChartKind = typeof RICH_UI_CHART_KINDS[number]
export type RichUiScalar = string | number | boolean | null
type JsonValue = RichUiScalar | JsonObject | readonly JsonValue[]
type JsonObject = { readonly [key: string]: JsonValue }
export type RichUiColumnSpec = { readonly name: string, readonly kind: 'text' | 'number' | 'date' | 'bool' }
export type RichUiSourceInput =
  | { kind: 'inline', columns: readonly RichUiColumnSpec[], rows: readonly (readonly RichUiScalar[])[] }
  | { kind: 'workspace_file', path: string, format: 'csv' | 'json' | 'jsonl' }
export type RichUiFieldMap = { x?: string, y?: readonly string[], series?: string, label?: string, value?: string }
type Option = { label: string, value: string }
type FormField = { key: string, label: string } & (
  | { kind: 'text' | 'number' | 'toggle' }
  | { kind: 'select', options: readonly Option[] }
)
type ParamsByComponent = {
  table: Record<string, never>
  chart: { kind: RichUiChartKind }
  metric: Record<string, never>
  compare: Record<string, never>
  excerpt: { text: string }
  choice: { options: readonly Option[] }
  form: { fields: readonly FormField[] }
  range: { min: number, max: number, step?: number }
  checklist: { options: readonly Option[] }
  tabs: { panels: readonly { label: string, itemKeys: readonly string[] }[] }
  document_preview: { path: string, range?: { startLine: number, endLine: number } }
}
export type RichUiParams = ParamsByComponent[RichUiComponentType]
export type RichUiItemInput = {
  key: string, componentVersion: number, title?: string, source?: RichUiSourceInput, fields?: RichUiFieldMap
} & { [T in RichUiComponentType]: { type: T, params: ParamsByComponent[T] } }[RichUiComponentType]
export type RichUiToolArgs = { items: readonly RichUiItemInput[] }

const degradeReasons = [
  'path_denied', 'source_missing', 'source_too_large', 'parse_failed', 'unknown_component',
  'version_unsupported', 'source_stale', 'access_revoked', 'invalid_params',
] as const
export type RichUiDegradeReason = typeof degradeReasons[number]
export type RichUiDatasetMeta = {
  datasetId: string, sourceKind: 'inline' | 'workspace_file', displayName: string,
  sourceVersion: string, columns: readonly RichUiColumnSpec[], rowCount: number | null
}
export type RichUiItemView = {
  itemId: string, key: string, ord: number, type: string, componentVersion: number,
  title: string | null, status: 'ready' | 'degraded', degradedReason: RichUiDegradeReason | null,
  params: JsonObject, fields: RichUiFieldMap | null, dataset: RichUiDatasetMeta | null, interactive: boolean
}
export type RichUiView = {
  viewId: string, callId: string, dshSessionId: string, bindingId: string, turn: number | null,
  authorBotId: BotId | null, workItemId: WorkItemId | null, audience: WorkAudienceScope,
  actionSchemaVersion: number, createdAt: number,
  anchorScope: { messageIds: readonly string[], roomMessageId: RoomMessageId | null },
  items: readonly RichUiItemView[]
}
export type RichUiScopeRef = { kind: 'binding', bindingId: string } | { kind: 'room', roomId: RoomId }
export type RichUiDatasetPage =
  | { status: 'ok', sourceVersion: string, rows: readonly (readonly RichUiScalar[])[],
      offset: number, total: number | null, nextOffset: number | null }
  | { status: 'stale', currentSourceVersion: string | null }
  | { status: 'denied', reason: RichUiDegradeReason }

const actionRejectReasons = [
  'author_archived', 'author_deleted', 'origin_binding_inactive', 'work_item_closed',
  'source_version_drift', 'access_revoked', 'room_member_removed', 'action_schema_unsupported',
  'payload_conflict', 'view_not_interactive', 'state_delta_invalid',
] as const
export type RichUiActionRejectReason = typeof actionRejectReasons[number]
export type RichUiActionReceipt =
  | { status: 'accepted', actionId: ActionId, requestId: string, routedBindingId: string, receiptRef: string | null }
  | { status: 'rejected', actionId: ActionId, reason: RichUiActionRejectReason }
  | { status: 'unknown_pending_reconcile', actionId: ActionId, requestId: string }
export type RichUiStateDelta = Readonly<Record<string, RichUiScalar | readonly RichUiScalar[]>>
export type QuoteRef =
  | { kind: 'message', messageId: string, sessionOrRoom: RichUiScopeRef, snippet: string }
  | { kind: 'rich_ui', viewId: string, itemId: string, sourceVersion: string | null, snippet: string }

export type ContextSegments = { system: number | null, tools: number | null, messages: number | null, unclassified: number | null }
export type BindingContextUsage = {
  bindingId: string, botId: BotId, sessionKind: 'main' | 'fork', lastActual: RoomRecipientUsageValue,
  nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' }
    | { kind: 'estimated', projectedTokens: number, segments: ContextSegments | null },
  contextWindow: number | null
}

const {
  maxItems, keyPattern, maxInlineRows, maxInlineBytes, maxColumns, maxPageRows, maxPageBytes,
  maxLabelChars, maxOptions, maxFormFields, maxTabs, maxStateDeltaBytes, maxQuoteChars,
} = RICH_UI_LIMITS

function boundedList(check: Check, max: number, min = 0): Check {
  return value => {
    if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error('invalid list length')
    for (const entry of value) check(entry)
  }
}

function shortText(max: number): Check {
  return value => {
    nonEmptyString(value)
    if ((value as string).length > max) throw new Error('text exceeds length limit')
  }
}

function assertUnique(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) throw new Error(`duplicate ${label}`)
}

function checkBytes(value: unknown, max: number): void {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > max) throw new Error('JSON exceeds byte limit')
}

const label = shortText(maxLabelChars)
const key: Check = value => {
  if (typeof value !== 'string' || !keyPattern.test(value)) throw new Error('invalid rich UI key')
}
const scalar: Check = value => {
  if (value !== null && typeof value !== 'boolean' && typeof value !== 'string') finiteNumber(value)
}
const columns = typedParser<readonly RichUiColumnSpec[]>(boundedList(shape({
  name: label, kind: oneOf(['text', 'number', 'date', 'bool'], 'column kind'),
}), maxColumns, 1), value => assertUnique(value.map(column => column.name), 'column name'))
const row = boundedList(scalar, maxColumns)
const fileFormat = oneOf(['csv', 'json', 'jsonl'], 'file format')
const source = variant('kind', {
  inline: typedParser<Extract<RichUiSourceInput, { kind: 'inline' }>>(shape({
    kind: literal('inline'), columns, rows: boundedList(row, maxInlineRows),
  }), value => {
    checkBytes(value, maxInlineBytes)
    if (value.rows.some(cells => cells.length !== value.columns.length)) throw new Error('row does not match columns')
  }),
  workspace_file: shape({ kind: literal('workspace_file'), path: nonEmptyString, format: fileFormat }),
}, 'rich UI source')
const fields = shape({}, { x: label, y: boundedList(label, maxColumns, 1), series: label, label, value: label })
const options = typedParser<readonly Option[]>(boundedList(shape({ label, value: label }), maxOptions, 1),
  value => assertUnique(value.map(option => option.value), 'option value'))
const field = variant('kind', {
  text: shape({ kind: literal('text'), key, label }),
  number: shape({ kind: literal('number'), key, label }),
  toggle: shape({ kind: literal('toggle'), key, label }),
  select: shape({ kind: literal('select'), key, label, options }),
}, 'form field')

const params: Record<RichUiComponentType, Check> = {
  table: shape({}),
  chart: shape({ kind: oneOf(RICH_UI_CHART_KINDS, 'chart kind') }),
  metric: shape({}),
  compare: shape({}),
  excerpt: shape({ text: textString }),
  choice: shape({ options }),
  checklist: shape({ options }),
  form: shape({ fields: typedParser<readonly FormField[]>(boundedList(field, maxFormFields, 1),
    value => assertUnique(value.map(entry => entry.key), 'form field key')) }),
  range: typedParser<ParamsByComponent['range']>(shape({ min: finiteNumber, max: finiteNumber }, { step: posFinite }),
    value => { if (value.max < value.min) throw new Error('invalid range bounds') }),
  tabs: shape({ panels: boundedList(shape({ label, itemKeys: boundedList(key, maxItems, 1) }), maxTabs, 1) }),
  document_preview: shape({ path: nonEmptyString }, {
    range: typedParser<NonNullable<ParamsByComponent['document_preview']['range']>>(
      shape({ startLine: posInt, endLine: posInt }),
      value => { if (value.endLine < value.startLine) throw new Error('invalid document line range') },
    ),
  }),
}

const componentType = oneOf(RICH_UI_COMPONENT_TYPES, 'component type')
const item = shape({
  key, type: componentType, componentVersion: posInt, params: object,
}, { title: label, source, fields })

export const parseRichUiToolArgs = typedParser<RichUiToolArgs>(shape({ items: boundedList(item, maxItems, 1) }), args => {
  assertUnique(args.items.map(entry => entry.key), 'item key')
  const nonTabKeys = new Set(args.items.filter(entry => entry.type !== 'tabs').map(entry => entry.key))
  for (const entry of args.items) {
    params[entry.type](entry.params)
    if (entry.type === 'tabs') {
      for (const panel of entry.params.panels) {
        assertUnique(panel.itemKeys, 'tab panel item key')
        if (!panel.itemKeys.every(ref => nonTabKeys.has(ref))) throw new Error('tabs require non-tab sibling keys')
      }
    }
    if (entry.source?.kind === 'inline' && entry.fields !== undefined) {
      const columnNames = new Set(entry.source.columns.map(column => column.name))
      const { x, y, series, label: labelField, value } = entry.fields
      if ([x, ...(y ?? []), series, labelField, value].some(name => name !== undefined && !columnNames.has(name))) {
        throw new Error('field does not name a source column')
      }
    }
  }
})

const degradeReason = oneOf(degradeReasons, 'rich UI degradation reason')
const datasetMeta = shape({
  datasetId: nonEmptyString, sourceKind: oneOf(['inline', 'workspace_file'], 'dataset source kind'),
  displayName: value => {
    nonEmptyString(value)
    const name = value as string
    if (/[/\\\u0000]/.test(name) || name === '.' || name === '..' || /^[a-z]:/i.test(name)) {
      throw new Error('dataset displayName must be a basename')
    }
  },
  sourceVersion: nonEmptyString, columns, rowCount: nullable(nonNegInt),
})

function jsonValue(value: unknown): void {
  if (Array.isArray(value)) {
    for (const entry of value) jsonValue(entry)
  } else if (value !== null && typeof value === 'object') {
    jsonObject(value)
  } else {
    scalar(value)
  }
}

const jsonObject = stringMap(jsonValue)
const itemView = typedParser<RichUiItemView>(shape({
  itemId: nonEmptyString, key, ord: nonNegInt, type: nonEmptyString, componentVersion: posInt,
  title: nullable(label), status: oneOf(['ready', 'degraded'], 'item status'),
  degradedReason: nullable(degradeReason), params: jsonObject,
  fields: nullable(fields), dataset: nullable(datasetMeta), interactive: booleanCheck,
}), value => {
  if ((value.status === 'degraded') !== (value.degradedReason !== null)) {
    throw new Error('item status and degradation reason disagree')
  }
  if (value.status === 'degraded' && value.interactive) throw new Error('degraded item cannot be interactive')
  if (Object.hasOwn(value.params, 'path')) throw new Error('rich UI view cannot expose a source path')
})

export const parseRichUiView = typedParser<RichUiView>(shape({
  viewId: nonEmptyString, callId: nonEmptyString, dshSessionId: nonEmptyString, bindingId: nonEmptyString,
  turn: nullable(nonNegInt), authorBotId: nullable(nonEmptyString), workItemId: nullable(nonEmptyString),
  audience: parseWorkAudienceScope, actionSchemaVersion: posInt, createdAt: nonNegInt,
  anchorScope: shape({ messageIds: list(nonEmptyString), roomMessageId: nullable(nonEmptyString) }),
  items: boundedList(itemView, maxItems, 1),
}), value => {
  assertUnique(value.items.map(entry => entry.key), 'item key')
  assertUnique(value.items.map(entry => entry.itemId), 'item id')
})

export const parseRichUiScopeRef = typedParser<RichUiScopeRef>(variant('kind', {
  binding: shape({ kind: literal('binding'), bindingId: nonEmptyString }),
  room: shape({ kind: literal('room'), roomId: nonEmptyString }),
}, 'rich UI scope'))

export const parseRichUiDatasetPage = typedParser<RichUiDatasetPage>(variant('status', {
  ok: shape({
    status: literal('ok'), sourceVersion: nonEmptyString, rows: boundedList(row, maxPageRows),
    offset: nonNegInt, total: nullable(nonNegInt), nextOffset: nullable(nonNegInt),
  }),
  stale: shape({ status: literal('stale'), currentSourceVersion: nullable(nonEmptyString) }),
  denied: shape({ status: literal('denied'), reason: degradeReason }),
}, 'dataset page status'), value => {
  if (value.status !== 'ok') return
  checkBytes(value, maxPageBytes)
  if (value.nextOffset !== null && value.nextOffset <= value.offset) throw new Error('dataset pagination must advance')
})

export const parseRichUiActionReceipt = typedParser<RichUiActionReceipt>(variant('status', {
  accepted: shape({
    status: literal('accepted'), actionId: nonEmptyString, requestId: nonEmptyString,
    routedBindingId: nonEmptyString, receiptRef: nullable(nonEmptyString),
  }),
  rejected: shape({
    status: literal('rejected'), actionId: nonEmptyString, reason: oneOf(actionRejectReasons, 'action reject reason'),
  }),
  unknown_pending_reconcile: shape({
    status: literal('unknown_pending_reconcile'), actionId: nonEmptyString, requestId: nonEmptyString,
  }),
}, 'rich UI action status'))

export const parseRichUiStateDelta = typedParser<RichUiStateDelta>(
  stringMap(value => { if (Array.isArray(value)) boundedList(scalar, maxStateDeltaBytes)(value); else scalar(value) }),
  value => checkBytes(value, maxStateDeltaBytes),
)

const snippet = shortText(maxQuoteChars)
export const parseQuoteRef = typedParser<QuoteRef>(variant('kind', {
  message: shape({ kind: literal('message'), messageId: nonEmptyString, sessionOrRoom: parseRichUiScopeRef, snippet }),
  rich_ui: shape({
    kind: literal('rich_ui'), viewId: nonEmptyString, itemId: nonEmptyString,
    sourceVersion: nullable(nonEmptyString), snippet,
  }),
}, 'quote kind'))

const tokenCount = nullable(nonNegInt)
const contextSegments = shape({ system: tokenCount, tools: tokenCount, messages: tokenCount, unclassified: tokenCount })
export const parseBindingContextUsage = typedParser<BindingContextUsage>(shape({
  bindingId: nonEmptyString, botId: nonEmptyString, sessionKind: oneOf(['main', 'fork'], 'session kind'),
  lastActual: parseRoomRecipientUsageValue, contextWindow: nullable(posInt),
  nextEstimate: variant('kind', {
    unknown: shape({ kind: literal('unknown'), reason: literal('estimate_not_exposed') }),
    estimated: shape({ kind: literal('estimated'), projectedTokens: nonNegInt, segments: nullable(contextSegments) }),
  }, 'context estimate'),
}))
