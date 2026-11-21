import {
  RICH_UI_CHART_KINDS,
  RICH_UI_COMPONENT_VERSION,
  RICH_UI_LIMITS,
  type RichUiChartKind,
  type RichUiColumnSpec,
  type RichUiComponentType,
  type RichUiDatasetMeta,
  type RichUiFieldMap,
  type RichUiItemView,
} from '@exodus/protocol'

export interface A2uiComponentDescriptor {
  readonly id: string
  readonly component: string
  readonly title?: string | undefined
  readonly props?: Readonly<Record<string, unknown>> | undefined
  readonly bindings?: Readonly<Record<string, string>> | undefined
  readonly interactive?: boolean | undefined
}

export type A2uiSurfaceMessage =
  | { readonly createSurface: { readonly surfaceId: string, readonly catalogId?: string, readonly title?: string, readonly rootId?: string } }
  | { readonly updateComponents: { readonly surfaceId: string, readonly components: readonly A2uiComponentDescriptor[] } }
  | { readonly updateDataModel: { readonly surfaceId: string, readonly path?: string, readonly value: unknown } }
  | { readonly deleteSurface: { readonly surfaceId: string } }

export interface A2uiSurfaceState {
  readonly surfaceId: string
  readonly catalogId: string | null
  readonly title: string | null
  readonly rootId: string | null
  readonly components: ReadonlyMap<string, A2uiComponentDescriptor>
  readonly componentOrder: readonly string[]
  readonly dataModel: Readonly<Record<string, unknown>>
}

export type A2uiCatalogStore = ReadonlyMap<string, A2uiSurfaceState>

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_CHART_KINDS = new Set<string>(RICH_UI_CHART_KINDS)

const A2UI_TYPE_MAP: Readonly<Record<string, { readonly type: RichUiComponentType, readonly chartKind?: RichUiChartKind }>> = {
  table: { type: 'table' },
  datatable: { type: 'table' },
  chart: { type: 'chart' },
  linechart: { type: 'chart', chartKind: 'line' },
  barchart: { type: 'chart', chartKind: 'bar' },
  areachart: { type: 'chart', chartKind: 'area' },
  piechart: { type: 'chart', chartKind: 'pie' },
  scatterchart: { type: 'chart', chartKind: 'scatter' },
  metric: { type: 'metric' },
  statcard: { type: 'metric' },
  kpi: { type: 'metric' },
  compare: { type: 'compare' },
  comparisontable: { type: 'compare' },
  excerpt: { type: 'excerpt' },
  quote: { type: 'excerpt' },
  textblock: { type: 'excerpt' },
  choice: { type: 'choice' },
  radiogroup: { type: 'choice' },
  singleselect: { type: 'choice' },
  checklist: { type: 'checklist' },
  checkboxgroup: { type: 'checklist' },
  multiselect: { type: 'checklist' },
  range: { type: 'range' },
  slider: { type: 'range' },
  form: { type: 'form' },
  tabs: { type: 'tabs' },
  documentpreview: { type: 'document_preview' },
  document_preview: { type: 'document_preview' },
  codesnippet: { type: 'document_preview' },
}

export function createA2uiCatalogStore(): A2uiCatalogStore {
  return new Map()
}

export function sanitizeA2uiText(raw: unknown, maxLength: number = RICH_UI_LIMITS.maxQuoteChars): string {
  if (typeof raw !== 'string') return ''
  const stripped = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\b(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi, '')
    .replace(/\u0000/g, '')
    .trim()
  return stripped.length > maxLength ? stripped.slice(0, maxLength) : stripped
}

function normalizeKey(rawId: string, ord: number): string {
  const cleaned = rawId.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+/, '')
  const candidate = (cleaned || `item_${ord + 1}`).slice(0, 32)
  return RICH_UI_LIMITS.keyPattern.test(candidate) ? candidate : `item_${ord + 1}`
}

function parsePointer(path: string | undefined): readonly string[] | null {
  if (!path || path === '/') return []
  const raw = path.startsWith('/') ? path.slice(1).split('/') : path.split('/')
  const segments = raw.map(seg => seg.replace(/~1/g, '/').replace(/~0/g, '~'))
  if (segments.some(seg => seg.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(seg))) return null
  return segments
}

function resolvePointer(model: Readonly<Record<string, unknown>>, path: string): unknown {
  const segments = parsePointer(path)
  if (segments === null) return undefined
  let cursor: unknown = model
  for (const seg of segments) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    if (Array.isArray(cursor)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) return undefined
      cursor = cursor[idx]
    } else if (Object.hasOwn(cursor, seg)) {
      cursor = (cursor as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return cursor
}

function setPointer(model: Readonly<Record<string, unknown>>, path: string | undefined, value: unknown): Readonly<Record<string, unknown>> {
  const segments = parsePointer(path)
  if (segments === null) return model
  if (segments.length === 0) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {}
  }
  const write = (current: unknown, depth: number): Record<string, unknown> => {
    const base = current !== null && typeof current === 'object' && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : {}
    const key = segments[depth]!
    base[key] = depth === segments.length - 1 ? value : write(base[key], depth + 1)
    return base
  }
  return write(model, 0)
}

function resolvePropValue(raw: unknown, dataModel: Readonly<Record<string, unknown>>): unknown {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    if (typeof rec.path === 'string' && Object.keys(rec).length === 1) {
      return resolvePointer(dataModel, rec.path)
    }
  }
  return raw
}

function resolveComponentProps(
  descriptor: A2uiComponentDescriptor,
  dataModel: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  if (descriptor.props) {
    for (const [k, v] of Object.entries(descriptor.props)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(k)) continue
      resolved[k] = resolvePropValue(v, dataModel)
    }
  }
  if (descriptor.bindings) {
    for (const [k, pointer] of Object.entries(descriptor.bindings)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(k) || typeof pointer !== 'string') continue
      resolved[k] = resolvePointer(dataModel, pointer)
    }
  }
  return resolved
}

function readSafeOptions(raw: unknown): readonly { readonly label: string, readonly value: string }[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: { readonly label: string, readonly value: string }[] = []
  for (const entry of raw) {
    if (out.length >= RICH_UI_LIMITS.maxOptions || entry === null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const label = sanitizeA2uiText(rec.label, RICH_UI_LIMITS.maxLabelChars)
    const value = sanitizeA2uiText(rec.value ?? rec.label, RICH_UI_LIMITS.maxLabelChars)
    if (!label || !value || seen.has(value)) continue
    seen.add(value)
    out.push({ label, value })
  }
  return out
}

function readSafeColumns(raw: unknown): readonly RichUiColumnSpec[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: RichUiColumnSpec[] = []
  for (const entry of raw) {
    if (out.length >= RICH_UI_LIMITS.maxColumns || entry === null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const name = sanitizeA2uiText(rec.name ?? rec.label, RICH_UI_LIMITS.maxLabelChars)
    const kind = rec.kind === 'number' || rec.kind === 'date' || rec.kind === 'bool' ? rec.kind : 'text'
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push({ name, kind })
  }
  return out
}

function readDatasetMeta(
  id: string,
  props: Record<string, unknown>,
  fallbackName: string,
): RichUiDatasetMeta | null {
  const columns = readSafeColumns(props.columns)
  if (columns.length === 0) return null
  const rawName = sanitizeA2uiText(props.displayName ?? props.datasetName ?? fallbackName, RICH_UI_LIMITS.maxLabelChars)
  const basename = rawName.split(/[/\\]/).filter(Boolean).at(-1) ?? 'dataset'
  const rowCount = Array.isArray(props.rows) ? props.rows.length : (typeof props.rowCount === 'number' && props.rowCount >= 0 ? Math.floor(props.rowCount) : null)
  return {
    datasetId: `a2ui-ds-${id}`,
    sourceKind: 'inline',
    displayName: basename,
    sourceVersion: sanitizeA2uiText(props.sourceVersion, 64) || 'a2ui-v1',
    columns,
    rowCount,
  }
}

function readSafeFields(raw: unknown): RichUiFieldMap | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const out: RichUiFieldMap = {}
  const x = sanitizeA2uiText(rec.x, RICH_UI_LIMITS.maxLabelChars)
  const series = sanitizeA2uiText(rec.series, RICH_UI_LIMITS.maxLabelChars)
  const label = sanitizeA2uiText(rec.label, RICH_UI_LIMITS.maxLabelChars)
  const value = sanitizeA2uiText(rec.value, RICH_UI_LIMITS.maxLabelChars)
  if (x) out.x = x
  if (series) out.series = series
  if (label) out.label = label
  if (value) out.value = value
  if (Array.isArray(rec.y)) {
    const y = rec.y.map(item => sanitizeA2uiText(item, RICH_UI_LIMITS.maxLabelChars)).filter(Boolean).slice(0, RICH_UI_LIMITS.maxColumns)
    if (y.length > 0) out.y = y
  }
  return Object.keys(out).length > 0 ? out : null
}

function degradedItem(
  itemId: string,
  key: string,
  ord: number,
  type: string,
  title: string | null,
  reason: 'unknown_component' | 'invalid_params',
): RichUiItemView {
  return {
    itemId, key, ord, type, componentVersion: RICH_UI_COMPONENT_VERSION,
    title, status: 'degraded', degradedReason: reason,
    params: {}, fields: null, dataset: null, interactive: false,
  }
}

function buildMappedParams(
  type: RichUiComponentType,
  props: Record<string, unknown>,
  inferredChartKind?: RichUiChartKind,
): RichUiItemView['params'] | null {
  if (type === 'table' || type === 'metric' || type === 'compare') return {}
  if (type === 'chart') {
    const rawKind = typeof props.kind === 'string' ? props.kind.toLowerCase() : inferredChartKind ?? 'line'
    return VALID_CHART_KINDS.has(rawKind) ? { kind: rawKind } : null
  }
  if (type === 'excerpt') {
    return { text: sanitizeA2uiText(props.text ?? props.content ?? '') }
  }
  if (type === 'choice' || type === 'checklist') {
    const options = readSafeOptions(props.options)
    return options.length > 0 ? { options } : null
  }
  if (type === 'range') {
    const min = typeof props.min === 'number' && Number.isFinite(props.min) ? props.min : 0
    const max = typeof props.max === 'number' && Number.isFinite(props.max) ? props.max : 100
    if (max < min) return null
    const step = typeof props.step === 'number' && Number.isFinite(props.step) && props.step > 0 ? props.step : undefined
    return step !== undefined ? { min, max, step } : { min, max }
  }
  if (type === 'form') {
    if (!Array.isArray(props.fields)) return null
    const seen = new Set<string>()
    const fields: Record<string, unknown>[] = []
    for (let i = 0; i < props.fields.length && fields.length < RICH_UI_LIMITS.maxFormFields; i += 1) {
      const entry = props.fields[i]
      if (entry === null || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const key = normalizeKey(String(rec.key ?? `field_${i + 1}`), i)
      const label = sanitizeA2uiText(rec.label, RICH_UI_LIMITS.maxLabelChars)
      const kind = rec.kind === 'number' || rec.kind === 'toggle' || rec.kind === 'select' ? rec.kind : 'text'
      if (!label || seen.has(key)) continue
      seen.add(key)
      if (kind === 'select') {
        const options = readSafeOptions(rec.options)
        if (options.length === 0) continue
        fields.push({ key, label, kind, options })
      } else {
        fields.push({ key, label, kind })
      }
    }
    return fields.length > 0 ? { fields } as RichUiItemView['params'] : null
  }
  if (type === 'tabs') {
    if (!Array.isArray(props.panels)) return null
    const panels = props.panels.slice(0, RICH_UI_LIMITS.maxTabs).flatMap(entry => {
      if (entry === null || typeof entry !== 'object') return []
      const rec = entry as Record<string, unknown>
      const label = sanitizeA2uiText(rec.label, RICH_UI_LIMITS.maxLabelChars)
      const itemKeys = Array.isArray(rec.itemKeys)
        ? rec.itemKeys.map((k, idx) => normalizeKey(String(k), idx)).slice(0, RICH_UI_LIMITS.maxItems)
        : []
      return label && itemKeys.length > 0 ? [{ label, itemKeys }] : []
    })
    return panels.length > 0 ? { panels } : null
  }
  // document_preview never exposes raw workspace paths in params.
  const rawDisplay = sanitizeA2uiText(props.displayName ?? props.title ?? '文档', RICH_UI_LIMITS.maxLabelChars)
  const displayName = rawDisplay.split(/[/\\]/).filter(Boolean).at(-1) ?? '文档'
  const rawRange = props.range !== null && typeof props.range === 'object' ? props.range as Record<string, unknown> : null
  const startLine = typeof rawRange?.startLine === 'number' && Number.isInteger(rawRange.startLine) && rawRange.startLine > 0 ? rawRange.startLine : null
  const endLine = typeof rawRange?.endLine === 'number' && Number.isInteger(rawRange.endLine) && rawRange.endLine >= (startLine ?? 1) ? rawRange.endLine : null
  return startLine !== null && endLine !== null ? { displayName, range: { startLine, endLine } } : { displayName }
}

export function mapA2uiComponentToRichUiItem(
  descriptor: A2uiComponentDescriptor,
  dataModel: Readonly<Record<string, unknown>>,
  ord: number,
  surfaceId = 'surface',
): RichUiItemView {
  const safeId = sanitizeA2uiText(descriptor.id, 64) || `item-${ord + 1}`
  const itemId = `${surfaceId}:${safeId}`
  const key = normalizeKey(safeId, ord)
  const props = resolveComponentProps(descriptor, dataModel)
  const titleText = sanitizeA2uiText(descriptor.title ?? props.title, RICH_UI_LIMITS.maxLabelChars)
  const title = titleText.length > 0 ? titleText : null
  const normalizedComponent = sanitizeA2uiText(descriptor.component, 64).toLowerCase()
  const mapped = A2UI_TYPE_MAP[normalizedComponent]

  if (!mapped) {
    return degradedItem(itemId, key, ord, normalizedComponent || 'unknown', title, 'unknown_component')
  }
  const params = buildMappedParams(mapped.type, props, mapped.chartKind)
  if (params === null) {
    return degradedItem(itemId, key, ord, mapped.type, title, 'invalid_params')
  }
  return {
    itemId, key, ord, type: mapped.type, componentVersion: RICH_UI_COMPONENT_VERSION,
    title, status: 'ready', degradedReason: null, params,
    fields: readSafeFields(props.fields),
    dataset: readDatasetMeta(key, props, title ?? mapped.type),
    interactive: Boolean(descriptor.interactive),
  }
}

export function applyA2uiMessage(store: A2uiCatalogStore, message: A2uiSurfaceMessage): A2uiCatalogStore {
  const next = new Map(store)
  if ('createSurface' in message) {
    const { surfaceId, catalogId, title, rootId } = message.createSurface
    const safeId = sanitizeA2uiText(surfaceId, 64)
    if (!safeId) return store
    next.set(safeId, {
      surfaceId: safeId,
      catalogId: catalogId ? sanitizeA2uiText(catalogId, 64) || null : null,
      title: title ? sanitizeA2uiText(title, RICH_UI_LIMITS.maxLabelChars) || null : null,
      rootId: rootId ? sanitizeA2uiText(rootId, 64) || null : null,
      components: new Map(),
      componentOrder: [],
      dataModel: {},
    })
    return next
  }
  if ('deleteSurface' in message) {
    const safeId = sanitizeA2uiText(message.deleteSurface.surfaceId, 64)
    if (!next.has(safeId)) return store
    next.delete(safeId)
    return next
  }
  if ('updateComponents' in message) {
    const safeId = sanitizeA2uiText(message.updateComponents.surfaceId, 64)
    const surface = next.get(safeId)
    if (!surface) return store
    const components = new Map(surface.components)
    const order = [...surface.componentOrder]
    for (const comp of message.updateComponents.components) {
      if (!comp.id) continue
      if (!components.has(comp.id)) order.push(comp.id)
      components.set(comp.id, comp)
    }
    next.set(safeId, { ...surface, components, componentOrder: order })
    return next
  }
  if ('updateDataModel' in message) {
    const safeId = sanitizeA2uiText(message.updateDataModel.surfaceId, 64)
    const surface = next.get(safeId)
    if (!surface) return store
    next.set(safeId, {
      ...surface,
      dataModel: setPointer(surface.dataModel, message.updateDataModel.path, message.updateDataModel.value),
    })
    return next
  }
  return store
}

export function applyA2uiMessages(
  store: A2uiCatalogStore,
  messages: readonly A2uiSurfaceMessage[],
): A2uiCatalogStore {
  return messages.reduce(applyA2uiMessage, store)
}

export function resolveA2uiSurfaceItems(
  store: A2uiCatalogStore,
  surfaceId: string,
): readonly RichUiItemView[] {
  const surface = store.get(sanitizeA2uiText(surfaceId, 64))
  if (!surface) return []
  const items: RichUiItemView[] = []
  for (const id of surface.componentOrder.slice(0, RICH_UI_LIMITS.maxItems)) {
    const descriptor = surface.components.get(id)
    if (!descriptor) continue
    items.push(mapA2uiComponentToRichUiItem(descriptor, surface.dataModel, items.length, surface.surfaceId))
  }
  return items
}
