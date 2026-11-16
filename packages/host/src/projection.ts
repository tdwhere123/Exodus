import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  EMPTY_ALERT_COUNTS, refuseUnconnectedMemory,
  type AlertCounts, type HostEventCursor, type EventPage, type HostEvent, type MainSearchHit, type MessageReadState, type MessageVersionProjection,
} from '@exodus/protocol'
import { getBinding, listBindings, managedBindingBySession } from './bindings.ts'
import { getBot, listBots, readSettings } from './identity.ts'
import { denied, invalid } from './errors.ts'
import { extractMessage, nativeEvents } from './native-events.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export function eventsSince(store: HostStore, cursor: HostEventCursor): EventPage {
  const bounds = store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS last, COALESCE(MIN(seq), 1) AS first FROM event_log').get() as { last: number, first: number }
  if (cursor.kind === 'resync' || !Number.isSafeInteger(cursor.seq) || cursor.seq < bounds.first - 1 || cursor.seq > bounds.last
    || (cursor.instanceId !== undefined && cursor.instanceId !== store.ownerToken) || (cursor.seq > 0 && cursor.instanceId === undefined)) {
    return { kind: 'resync', snapshot: {
      instanceId: store.ownerToken, nextSeq: bounds.last, bots: listBots(store), settings: readSettings(store),
      bindings: listBindings(store), alerts: readAllAlerts(store), deliveries: deliveryViews(store), messages: messageViews(store),
    } }
  }
  const rows = store.db.prepare('SELECT seq, type, payload_json, created_at FROM event_log WHERE seq > ? ORDER BY seq').all(cursor.seq) as { seq: number, type: string, payload_json: string, created_at: number }[]
  const events: HostEvent[] = rows.map(row => ({ seq: row.seq, type: row.type, createdAt: row.created_at, payload: JSON.parse(row.payload_json) as Record<string, unknown> }))
  return { kind: 'seq', instanceId: store.ownerToken, events, nextSeq: events.at(-1)?.seq ?? cursor.seq }
}

export function markRead(store: HostStore, bindingId: string, state: MessageReadState): void {
  getBinding(store, bindingId)
  if (!Number.isSafeInteger(state.contentVersion) || state.contentVersion < 0) throw invalid('invalid content version')
  store.transact(() => {
    const actual = store.db.prepare('SELECT content_version FROM message_versions WHERE binding_id = ? AND message_id = ?').get(bindingId, state.messageId) as { content_version: number } | undefined
    if (actual === undefined || state.contentVersion > actual.content_version) throw invalid('read version has no native message evidence')
    const result = store.db.prepare(`
      INSERT INTO message_read_state VALUES (?, ?, ?)
      ON CONFLICT(binding_id, message_id) DO UPDATE SET content_version = excluded.content_version
      WHERE message_read_state.content_version < excluded.content_version
    `).run(bindingId, state.messageId, state.contentVersion)
    if (result.changes === 0) return
    refreshAlerts(store, bindingId)
    store.appendEvent('message/read', { bindingId, messageId: state.messageId, contentVersion: state.contentVersion })
  })
}

export function mountNativeProjection(ctx: Context, store: HostStore): () => void {
  return ctx.on('session/event', (session, event) => { projectNativeEvent(store, session, event) })
}

export async function recoverNativeProjection(ctx: Context, store: HostStore): Promise<void> {
  for (const binding of listBindings(store)) {
    if (binding.botId === null || getBot(store, binding.botId).lifecycleState === 'deleted_tombstone') continue
    const events = await nativeEvents(ctx, binding.dshSessionId)
    for (const event of events) projectNativeEvent(store, { id: binding.dshSessionId, snapshotEvents: () => events }, event)
  }
}

function projectNativeEvent(store: HostStore, session: Pick<Session, 'id' | 'snapshotEvents'> | { id: string, snapshotEvents(): readonly SessionEvent[] }, event: SessionEvent): void {
  const binding = managedBindingBySession(store, session.id)
  if (binding?.botId === null || binding?.botId === undefined || getBot(store, binding.botId).lifecycleState === 'deleted_tombstone') return
  store.transact(() => {
    const cursor = store.db.prepare('SELECT seq FROM native_projection_cursors WHERE session_id = ?').get(session.id) as { seq: number } | undefined
    if ((cursor?.seq ?? -1) >= event.seq) return
    const message = extractMessage(event)
    if (message?.role === 'assistant' && message.text.length > 0) recordVersion(store, binding.bindingId, session.id, message.messageId, event.seq)
    if (event.type === 'turn/end') {
      const last = session.snapshotEvents().filter(candidate => candidate.seq <= event.seq).reverse().find(candidate => candidate.type === 'assistant/message' && candidate.data.turn === event.data.turn)
      const final = last === undefined ? undefined : extractMessage(last)
      if (final !== undefined && final.text.length > 0) recordVersion(store, binding.bindingId, session.id, final.messageId, event.seq)
      if (event.data.reason.kind === 'error') action(store, binding.bindingId, `turn:${event.data.turn}`, true)
    }
    const type = String(event.type)
    const data = event.data as unknown as { id?: string }
    if (data.id !== undefined && (type === 'approval/asked' || type === 'approval/decided')) action(store, binding.bindingId, data.id, type === 'approval/asked')
    store.db.prepare('INSERT OR REPLACE INTO native_projection_cursors VALUES (?, ?)').run(session.id, event.seq)
    refreshAlerts(store, binding.bindingId)
  })
}

function recordVersion(store: HostStore, bindingId: string, sessionId: string, messageId: string, version: number): void {
  store.db.prepare(`INSERT INTO message_versions VALUES (?, ?, ?)
    ON CONFLICT(binding_id, message_id) DO UPDATE SET content_version = MAX(content_version, excluded.content_version)`).run(bindingId, messageId, version)
  store.appendEvent('native/message', { bindingId, sessionId, messageId, contentVersion: version, nativeEventSeq: version })
}
function action(store: HostStore, bindingId: string, id: string, pending: boolean): void {
  store.db.prepare('INSERT OR REPLACE INTO native_actions VALUES (?, ?, ?)').run(bindingId, id, pending ? 1 : 0)
  store.appendEvent('native/action', { bindingId, actionId: id, pending })
}
function refreshAlerts(store: HostStore, bindingId: string): void {
  const unread = store.db.prepare(`SELECT COUNT(*) AS n FROM message_versions m LEFT JOIN message_read_state r
    ON m.binding_id = r.binding_id AND m.message_id = r.message_id
    WHERE m.binding_id = ? AND (r.content_version IS NULL OR r.content_version < m.content_version)`).get(bindingId) as { n: number }
  const actions = store.db.prepare('SELECT COUNT(*) AS n FROM native_actions WHERE binding_id = ? AND pending = 1').get(bindingId) as { n: number }
  const old = readAlerts(store, 'binding', bindingId)
  setAlerts(store, 'binding', bindingId, { unreadMessageState: unread.n, workPendingReview: old.workPendingReview, actionRequiredCount: actions.n })
}

export function readAlerts(store: HostStore, scopeKind: 'binding' | 'room', scopeId: string): AlertCounts {
  const row = store.db.prepare('SELECT unread_message_state, work_pending_review, action_required_count FROM alert_state WHERE scope_kind = ? AND scope_id = ?').get(scopeKind, scopeId) as { unread_message_state: number, work_pending_review: number, action_required_count: number } | undefined
  return row === undefined ? EMPTY_ALERT_COUNTS : { unreadMessageState: row.unread_message_state, workPendingReview: row.work_pending_review, actionRequiredCount: row.action_required_count }
}
export function setAlerts(store: HostStore, scopeKind: 'binding' | 'room', scopeId: string, counts: AlertCounts): void {
  store.db.prepare(`INSERT INTO alert_state VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(scope_kind, scope_id) DO UPDATE SET unread_message_state = excluded.unread_message_state,
    work_pending_review = excluded.work_pending_review, action_required_count = excluded.action_required_count`)
    .run(scopeKind, scopeId, counts.unreadMessageState, counts.workPendingReview, counts.actionRequiredCount)
}
export async function searchMain(store: HostStore, native: NativeRuntime, query: string, authorizedBotIds: readonly string[]): Promise<readonly MainSearchHit[]> {
  const trimmed = query.trim()
  if (!trimmed) throw invalid('search query must not be empty')
  const allowed = new Set(authorizedBotIds)
  const bindings = listBindings(store).filter(binding => binding.kind === 'bot_main' && binding.botId !== null
    && allowed.has(binding.botId) && getBot(store, binding.botId).lifecycleState !== 'deleted_tombstone')
  const bySession = new Map(bindings.map(binding => [binding.dshSessionId, binding]))
  return (await native.search(trimmed, [...bySession.keys()])).flatMap(hit => {
    const candidate = bySession.get(hit.sessionId)
    // Native reads yield; publication must not use pre-delete ownership evidence.
    const binding = managedBindingBySession(store, hit.sessionId)
    if (binding?.botId === undefined || binding.botId === null || binding.bindingId !== candidate?.bindingId
      || !allowed.has(binding.botId) || getBot(store, binding.botId).lifecycleState === 'deleted_tombstone') return []
    return [{
      botId: binding.botId, bindingId: binding.bindingId, dshSessionId: hit.sessionId, messageId: hit.messageId, excerpt: hit.excerpt,
    }]
  })
}
export function refuseRoomSearch(): never { throw denied('Room search is a future consumer and is not implemented', { kind: 'room_search_unavailable' }) }
export function refuseMemorySearch(): never { refuseUnconnectedMemory('search memory') }
function deliveryViews(store: HostStore) {
  const rows = store.db.prepare('SELECT request_id,binding_id,delivery_state,native_receipt_ref FROM accepted_requests').all() as { request_id: string, binding_id: string, delivery_state: import('@exodus/protocol').DeliveryState, native_receipt_ref: string | null }[]
  return rows.map(row => ({ requestId: row.request_id, bindingId: row.binding_id, deliveryState: row.delivery_state, receiptRef: row.native_receipt_ref }))
}
function messageViews(store: HostStore): readonly MessageVersionProjection[] {
  return store.db.prepare(`SELECT m.binding_id AS bindingId, m.message_id AS messageId,
    m.content_version AS contentVersion, r.content_version AS readContentVersion
    FROM message_versions m LEFT JOIN message_read_state r
    ON m.binding_id = r.binding_id AND m.message_id = r.message_id
    ORDER BY m.binding_id, m.content_version, m.message_id`).all() as MessageVersionProjection[]
}
function readAllAlerts(store: HostStore): Record<string, AlertCounts> {
  const rows = store.db.prepare('SELECT scope_kind, scope_id FROM alert_state').all() as { scope_kind: 'binding' | 'room', scope_id: string }[]
  return Object.fromEntries(rows.map(row => [`${row.scope_kind}:${row.scope_id}`, readAlerts(store, row.scope_kind, row.scope_id)]))
}
