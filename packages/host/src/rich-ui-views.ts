import {
  RICH_UI_LIMITS,
  parseQuoteRef,
  parseRichUiView,
  type HostCommandRequests,
  type QuoteRef,
  type RichUiColumnSpec,
  type RichUiDatasetMeta,
  type RichUiFieldMap,
  type RichUiItemView,
  type RichUiView,
  type WorkAudienceScope,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied } from './errors.ts'
import { getBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { hasLiveViewReadAccess } from './rich-ui-datasets.ts'
import { getRichUiRuntime } from './rich-ui-schema.ts'
import type { HostStore } from './store.ts'

const INTERACTIVE_TYPES = new Set(['choice', 'form', 'range', 'checklist', 'table', 'chart', 'compare'])

type ViewRow = {
  view_id: string
  dsh_session_id: string
  binding_id: string
  call_id: string
  turn: number | null
  author_bot_id: string | null
  work_item_id: string | null
  route_binding_id: string
  audience_json: string
  action_schema_version: number
  anchor_json: string
  created_at: number
}

type ItemRow = {
  view_id: string
  item_id: string
  ord: number
  key: string
  type: string
  component_version: number
  title: string | null
  status: 'ready' | 'degraded'
  degraded_reason: string | null
  params_json: string
  fields_json: string | null
}

type DatasetMetaRow = {
  dataset_id: string
  view_id: string
  item_id: string
  source_kind: 'inline' | 'workspace_file'
  inline_json: string | null
  source_version: string
}

type StoredAnchor = {
  messageIds?: readonly string[]
  roomMessageId?: string | null
  callSeq?: number | null
}

export function isRichUiItemInteractive(type: string, status: string): boolean {
  return status === 'ready' && INTERACTIVE_TYPES.has(type)
}

export async function listRichUiViews(
  store: HostStore,
  input: HostCommandRequests['richUiViews'],
  nativeOverride?: NativeRuntime,
): Promise<readonly RichUiView[]> {
  const after = input.afterCreatedAt
  const rows = input.scope.kind === 'binding'
    ? (after === undefined
      ? store.db.prepare('SELECT * FROM rich_ui_views WHERE binding_id = ? ORDER BY created_at ASC, view_id ASC').all(input.scope.bindingId)
      : store.db.prepare('SELECT * FROM rich_ui_views WHERE binding_id = ? AND created_at > ? ORDER BY created_at ASC, view_id ASC').all(input.scope.bindingId, after)) as ViewRow[]
    : (after === undefined
      ? store.db.prepare(`SELECT v.* FROM rich_ui_views v JOIN session_bindings b ON b.binding_id = v.binding_id
          WHERE b.room_id = ? ORDER BY v.created_at ASC, v.view_id ASC`).all(input.scope.roomId)
      : store.db.prepare(`SELECT v.* FROM rich_ui_views v JOIN session_bindings b ON b.binding_id = v.binding_id
          WHERE b.room_id = ? AND v.created_at > ? ORDER BY v.created_at ASC, v.view_id ASC`).all(input.scope.roomId, after)) as ViewRow[]

  if (rows.length === 0) return []
  const native = nativeOverride ?? getRichUiRuntime(store)?.native
  const sessionEventsCache = new Map<string, readonly { seq: number, type: string, data: Record<string, unknown> }[]>()

  const views: RichUiView[] = []
  for (const row of rows) {
    const audience = JSON.parse(row.audience_json) as WorkAudienceScope
    if (input.scope.kind === 'room' && (audience.kind !== 'room_shared' || audience.roomId !== input.scope.roomId)) continue
    const anchorScope = await resolveAnchorScope(store, native, row, sessionEventsCache)
    const readable = hasLiveViewReadAccess(store, row)
    const itemRows = store.db.prepare(
      'SELECT * FROM rich_ui_items WHERE view_id = ? ORDER BY ord ASC',
    ).all(row.view_id) as ItemRow[]
    const datasetRows = readable ? store.db.prepare(
      'SELECT dataset_id, view_id, item_id, source_kind, inline_json, source_version FROM rich_ui_datasets WHERE view_id = ?',
    ).all(row.view_id) as DatasetMetaRow[] : []
    const datasetByItem = new Map(datasetRows.map(ds => [ds.item_id, toDatasetMeta(ds)]))
    const items: RichUiItemView[] = itemRows.map(item => ({
      itemId: item.item_id,
      key: item.key,
      ord: item.ord,
      type: item.type,
      componentVersion: item.component_version,
      title: readable ? item.title : null,
      status: readable ? item.status : 'degraded',
      degradedReason: readable ? item.degraded_reason as RichUiItemView['degradedReason'] : 'access_revoked',
      params: readable ? sanitizePersistedParams(JSON.parse(item.params_json) as Record<string, unknown>) : {},
      fields: readable && item.fields_json !== null ? JSON.parse(item.fields_json) as RichUiFieldMap : null,
      dataset: datasetByItem.get(item.item_id) ?? null,
      interactive: readable && isRichUiItemInteractive(item.type, item.status),
    }))
    views.push(parseRichUiView({
      viewId: row.view_id,
      callId: row.call_id,
      dshSessionId: row.dsh_session_id,
      bindingId: row.binding_id,
      turn: row.turn,
      authorBotId: row.author_bot_id,
      workItemId: row.work_item_id,
      audience,
      actionSchemaVersion: row.action_schema_version,
      createdAt: row.created_at,
      anchorScope,
      items,
    }))
  }
  return views
}

export async function verifyQuoteMessageRefs(
  store: HostStore,
  native: NativeRuntime,
  quoteRefs: readonly QuoteRef[] | undefined,
): Promise<ReadonlySet<string>> {
  const verified = new Set<string>()
  if (!quoteRefs || quoteRefs.length === 0) return verified
  if (quoteRefs.length > RICH_UI_LIMITS.maxQuoteRefs) throw denied('quote_audience_denied')
  for (const ref of quoteRefs) {
    try { parseQuoteRef(ref) } catch { throw denied('quote_audience_denied') }
    if (ref.kind !== 'message' || ref.sessionOrRoom.kind !== 'binding') continue
    const key = `${ref.sessionOrRoom.bindingId}:${ref.messageId}`
    if (bindingMessageExistsInStore(store, ref.sessionOrRoom.bindingId, ref.messageId)) {
      verified.add(key)
      continue
    }
    let binding
    try { binding = getBinding(store, ref.sessionOrRoom.bindingId) } catch { throw denied('quote_audience_denied') }
    if (binding.botId !== null) {
      try { if (getBot(store, binding.botId).lifecycleState === 'deleted_tombstone') throw denied('quote_audience_denied') }
      catch { throw denied('quote_audience_denied') }
    }
    let events
    try { events = await native.readSessionEvents(binding.dshSessionId) } catch { throw denied('quote_audience_denied') }
    const found = events.some(event => {
      if (event.type === 'user/message') return event.data.id === ref.messageId
      if (event.type === 'assistant/message') {
        const msg = event.data.message as { id?: unknown } | undefined
        return msg?.id === ref.messageId
      }
      return false
    })
    if (!found) throw denied('quote_audience_denied')
    verified.add(key)
  }
  return verified
}

export function assertQuoteAudience(quoteRefs: readonly QuoteRef[] | undefined): void
export function assertQuoteAudience(
  store: HostStore,
  quoteRefs: readonly QuoteRef[] | undefined,
  recipients: readonly string[],
  targetRoomId?: string,
  verifiedBindingMessageIds?: ReadonlySet<string>,
): void
export function assertQuoteAudience(
  storeOrQuotes: HostStore | readonly QuoteRef[] | undefined,
  quoteRefs?: readonly QuoteRef[],
  recipients?: readonly string[],
  targetRoomId?: string,
  verifiedBindingMessageIds?: ReadonlySet<string>,
): void {
  // Single-argument pre-check at plugin boundary: validate syntax only; send.ts / room-send.ts enforce DB audience.
  if (storeOrQuotes === undefined || Array.isArray(storeOrQuotes)) {
    const list = storeOrQuotes as readonly QuoteRef[] | undefined
    if (!list || list.length === 0) return
    if (list.length > RICH_UI_LIMITS.maxQuoteRefs) throw denied('quote_audience_denied')
    for (const ref of list) {
      try { parseQuoteRef(ref) } catch { throw denied('quote_audience_denied') }
    }
    return
  }
  const store = storeOrQuotes as HostStore
  if (!quoteRefs || quoteRefs.length === 0) return
  if (quoteRefs.length > RICH_UI_LIMITS.maxQuoteRefs || !recipients || recipients.length === 0) {
    throw denied('quote_audience_denied')
  }
  for (const ref of quoteRefs) {
    try { parseQuoteRef(ref) } catch { throw denied('quote_audience_denied') }
    if (ref.kind === 'rich_ui') {
      assertRichUiQuoteAudience(store, ref, recipients, targetRoomId)
    } else {
      assertMessageQuoteAccess(store, ref, verifiedBindingMessageIds)
    }
  }
}

function assertRichUiQuoteAudience(
  store: HostStore,
  ref: Extract<QuoteRef, { kind: 'rich_ui' }>,
  recipients: readonly string[],
  targetRoomId?: string,
): void {
  const row = store.db.prepare(`
    SELECT v.audience_json FROM rich_ui_views v
    JOIN rich_ui_items i ON i.view_id = v.view_id
    WHERE v.view_id = ? AND i.item_id = ?
  `).get(ref.viewId, ref.itemId) as { audience_json: string } | undefined
  if (row === undefined) throw denied('quote_audience_denied')
  const audience = JSON.parse(row.audience_json) as WorkAudienceScope
  const allowed = new Set(audience.allowedBotIds)
  if (!recipients.every(botId => allowed.has(botId))) throw denied('quote_audience_denied')
  if (audience.kind === 'room_shared' && targetRoomId !== undefined && audience.roomId !== null && audience.roomId !== targetRoomId) {
    throw denied('quote_audience_denied')
  }
}

function assertMessageQuoteAccess(
  store: HostStore,
  ref: Extract<QuoteRef, { kind: 'message' }>,
  verifiedBindingMessageIds?: ReadonlySet<string>,
): void {
  if (ref.sessionOrRoom.kind === 'room') {
    const found = store.db.prepare(
      'SELECT 1 FROM room_messages WHERE room_id = ? AND room_message_id = ?',
    ).get(ref.sessionOrRoom.roomId, ref.messageId)
    if (found === undefined) throw denied('quote_audience_denied')
    return
  }
  let binding
  try { binding = getBinding(store, ref.sessionOrRoom.bindingId) } catch { throw denied('quote_audience_denied') }
  if (binding.botId !== null) {
    try { if (getBot(store, binding.botId).lifecycleState === 'deleted_tombstone') throw denied('quote_audience_denied') }
    catch { throw denied('quote_audience_denied') }
  }
  const key = `${ref.sessionOrRoom.bindingId}:${ref.messageId}`
  if (verifiedBindingMessageIds?.has(key)) return
  if (!bindingMessageExistsInStore(store, ref.sessionOrRoom.bindingId, ref.messageId)) {
    throw denied('quote_audience_denied')
  }
}

function bindingMessageExistsInStore(store: HostStore, bindingId: string, messageId: string): boolean {
  const req = store.db.prepare(
    'SELECT 1 FROM accepted_requests WHERE binding_id = ? AND (request_id = ? OR native_request_id = ?)',
  ).get(bindingId, messageId, messageId)
  if (req !== undefined) return true
  const read = store.db.prepare(
    'SELECT 1 FROM message_read_state WHERE binding_id = ? AND message_id = ?',
  ).get(bindingId, messageId)
  return read !== undefined
}

async function resolveAnchorScope(
  store: HostStore,
  native: NativeRuntime | undefined,
  row: ViewRow,
  cache: Map<string, readonly { seq: number, type: string, data: Record<string, unknown> }[]>,
): Promise<{ readonly messageIds: readonly string[], readonly roomMessageId: string | null }> {
  const stored = JSON.parse(row.anchor_json) as StoredAnchor
  const ids = new Set<string>(stored.messageIds ?? [])
  if (native !== undefined) {
    let events = cache.get(row.dsh_session_id)
    if (events === undefined) {
      try { events = await native.readSessionEvents(row.dsh_session_id) } catch { events = [] }
      cache.set(row.dsh_session_id, events)
    }
    let callSeq = stored.callSeq ?? null
    if (callSeq === null) {
      const callEv = events.find(ev => ev.type === 'tool/call' && ev.data.callId === row.call_id)
      callSeq = callEv?.seq ?? -1
    }
    for (const ev of events) {
      if (ev.seq <= callSeq || ev.type !== 'assistant/message') continue
      if (row.turn !== null && typeof ev.data.turn === 'number' && ev.data.turn !== row.turn) continue
      const msg = ev.data.message as { id?: unknown } | undefined
      if (typeof msg?.id === 'string' && msg.id.length > 0) ids.add(msg.id)
    }
  }
  let roomMessageId = stored.roomMessageId ?? null
  if (roomMessageId === null && row.turn !== null) {
    const roomMsg = store.db.prepare(`
      SELECT room_message_id FROM room_messages
      WHERE binding_id = ? AND native_turn = ? ORDER BY native_step DESC, seq DESC LIMIT 1
    `).get(row.binding_id, row.turn) as { room_message_id: string } | undefined
    if (roomMsg !== undefined) roomMessageId = roomMsg.room_message_id
  }
  return { messageIds: [...ids], roomMessageId }
}

function toDatasetMeta(row: DatasetMetaRow): RichUiDatasetMeta | null {
  if (row.inline_json === null) return null
  try {
    const meta = JSON.parse(row.inline_json) as {
      displayName?: string
      columns?: readonly RichUiColumnSpec[]
      rows?: readonly unknown[]
      rowCount?: number | null
    }
    if (!Array.isArray(meta.columns) || meta.columns.length === 0) return null
    const rowCount = typeof meta.rowCount === 'number' ? meta.rowCount : Array.isArray(meta.rows) ? meta.rows.length : null
    return {
      datasetId: row.dataset_id,
      sourceKind: row.source_kind,
      displayName: row.source_kind === 'inline' ? 'inline-data' : (meta.displayName ?? 'data'),
      sourceVersion: row.source_version,
      columns: meta.columns,
      rowCount,
    }
  } catch {
    return null
  }
}

function sanitizePersistedParams(raw: Record<string, unknown>): RichUiItemView['params'] {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'path') continue
    out[k] = v
  }
  return out as RichUiItemView['params']
}
