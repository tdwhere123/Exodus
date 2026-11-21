import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import {
  EMPTY_ALERT_COUNTS, refuseUnconnectedMemory,
  type AlertCounts, type HostEventCursor, type EventPage, type HostEvent, type MainSearchHit, type MessageReadState, type MessageVersionProjection,
  type SessionBinding,
} from '@exodus/protocol'
import { applyUpsertActionRequired, listActionRequired, refreshActionAlertCount, settleNativeQuestion } from './action-required.ts'
import { getBinding, listBindings, managedBindingBySession } from './bindings.ts'
import { getBot, listBots, readSettings } from './identity.ts'
import { invalid } from './errors.ts'
import { listLatestPreviews, readRoomAlerts, searchRoom } from './room-projection.ts'
import { parseForkCutPoint } from './fork-session.ts'
import { extractMessage, nativeEvents } from './native-events.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { listRoomProjectionSnapshot } from './rooms.ts'
import { canPublishRoomBinding, projectRoomSessionEvent, roomTurnWasRevoked } from './room-stream-projection.ts'
import { listRoutines } from './routines.ts'
import type { HostStore } from './store.ts'
import { commitAttemptOutcome, findAttemptForSession, listAttempts, listResultAnchors, listWorkItems } from './work-items.ts'
import type { AttemptAuthority, WorkTurns } from './work-item-queries.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'
import { workTurnStatus } from './work-recovery.ts'
import { releaseWriteLease, roomTurnLeaseOwner } from './workspace-write-gate.ts'

export function eventsSince(store: HostStore, cursor: HostEventCursor): EventPage {
  const bounds = store.db.prepare('SELECT COALESCE(MAX(seq), 0) AS last, COALESCE(MIN(seq), 1) AS first FROM event_log').get() as { last: number, first: number }
  if (cursor.kind === 'resync' || !Number.isSafeInteger(cursor.seq) || cursor.seq < bounds.first - 1 || cursor.seq > bounds.last
    || (cursor.instanceId !== undefined && cursor.instanceId !== store.ownerToken) || (cursor.seq > 0 && cursor.instanceId === undefined)) {
    return { kind: 'resync', snapshot: {
      instanceId: store.ownerToken, nextSeq: bounds.last, bots: listBots(store), settings: readSettings(store),
      bindings: listBindings(store), alerts: readAllAlerts(store), deliveries: deliveryViews(store), messages: messageViews(store),
      workItems: listWorkItems(store),
      attempts: listWorkItems(store).flatMap(item => listAttempts(store, item.workItemId)),
      workResultAnchors: listResultAnchors(store),
      actionRequired: listActionRequired(store, { includeResolved: true }),
      routines: listRoutines(store),
      ...listRoomProjectionSnapshot(store),
      latestPreviews: listLatestPreviews(store),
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

export function mountNativeProjection(ctx: Context, store: HostStore, turns: WorkTurns): () => Promise<void> {
  const pending = new Set<Promise<void>>()
  const roomWrites = new Map<string, { events: SessionEvent[], scheduled: boolean }>()
  const unmount = ctx.on('session/event', (session, event) => {
    const queued = roomWrites.get(session.id)
    if (queued !== undefined || ((event.type === 'assistant/message' || event.type === 'assistant/attempt' || event.type === 'turn/end')
      && managedBindingBySession(store, session.id)?.kind === 'room_member')) {
      const queue = queued ?? { events: [], scheduled: false }
      roomWrites.set(session.id, queue)
      queue.events.push(event)
      if (!queue.scheduled) flushRoomEvents(session, queue)
      return
    }
    projectNativeEvent(store, session, event)
    const replies = questionReplies(event)
    if (replies.length > 0) {
      pending.add(settleDurably(() => { for (const callId of replies) settleNativeQuestion(store, session.id, callId) }))
      return
    }
    if (event.type !== 'turn/end') return
    const execution = turns.get(session.id)
    if (execution?.turn !== event.data.turn) return
    turns.delete(session.id)
    const task = settleDurably(() => projectWorkTurn(store, session, event, execution.authority))
    pending.add(task)
  })
  function flushRoomEvents(session: Session, queue: { events: SessionEvent[], scheduled: boolean }): void {
    queue.scheduled = true
    let count = 0
    let flushed = false
    const task = Promise.resolve().then(() => {
      // Capture the batch only after native persistence observes the append.
      count = queue.events.length
      return ctx.sessionPersistence.flush()
    }).then(() => {
      for (const event of queue.events.slice(0, count)) {
        if (event.type === 'turn/end') releaseWriteLease(store, roomTurnLeaseOwner(session.id, event.data.turn), 1)
        projectNativeEvent(store, session, event)
        projectRoomSessionEvent(store, session.id, {
          seq: Number(event.seq), type: event.type, data: event.data as Record<string, unknown>,
        })
        for (const callId of questionReplies(event)) settleNativeQuestion(store, session.id, callId)
      }
      queue.events.splice(0, count)
      flushed = true
    }).catch(error => ctx.logger.warn('Host durable Room projection could not settle: %o', error))
      .finally(() => {
        pending.delete(task)
        queue.scheduled = false
        if (queue.events.length === 0) roomWrites.delete(session.id)
        else if (flushed || queue.events.length > count) flushRoomEvents(session, queue)
      })
    pending.add(task)
  }
  function settleDurably(settle: () => void): Promise<void> {
    // The persistence listener must observe the append before capturing its flush target.
    const task = Promise.resolve().then(() => ctx.sessionPersistence.flush()).then(settle)
      .catch(error => ctx.logger.warn('Host durable projection could not settle: %o', error))
      .finally(() => { pending.delete(task) })
    return task
  }
  return async () => {
    unmount()
    while (pending.size > 0) await Promise.all(pending)
  }
}

export async function recoverNativeProjection(ctx: Context, store: HostStore): Promise<void> {
  for (const binding of listBindings(store)) {
    const ownerId = binding.botId ?? binding.callerBotId
    if (ownerId === null || getBot(store, ownerId).lifecycleState === 'deleted_tombstone') continue
    let events: readonly SessionEvent[]
    try {
      const stored = await ctx.sessionPersistence.stat(brandString<SessionId>(binding.dshSessionId))
      if (stored === undefined) continue
      events = await nativeEvents(ctx, binding.dshSessionId)
    } catch (error) {
      if (binding.kind !== 'room_member') throw error
      ctx.logger.warn('Cannot recover Room Session %s: %o', binding.dshSessionId, error)
      continue
    }
    for (const event of events) {
      projectNativeEvent(store, { id: binding.dshSessionId, snapshotEvents: () => events }, event)
      if (event.seq > (parseForkCutPoint(binding.cutPointRef)?.cutSeq ?? -1)) {
        for (const callId of questionReplies(event)) settleNativeQuestion(store, binding.dshSessionId, callId)
      }
    }
  }
}

function projectNativeEvent(store: HostStore, session: Pick<Session, 'id' | 'snapshotEvents'> | { id: string, snapshotEvents(): readonly SessionEvent[] }, event: SessionEvent): void {
  const binding = managedBindingBySession(store, session.id)
  const ownerId = binding?.botId ?? binding?.callerBotId
  if (binding === undefined || ownerId == null || getBot(store, ownerId).lifecycleState === 'deleted_tombstone') return
  if (binding.kind === 'room_member' && (!canPublishRoomBinding(store, binding)
    || (typeof event.data === 'object' && event.data !== null && 'turn' in event.data && typeof event.data.turn === 'number'
      && roomTurnWasRevoked(store, binding.bindingId, event.data.turn)))) return
  if (binding.workItemId !== null && hasDeletedWorkAttribution(store, binding.workItemId)) return
  store.transact(() => {
    const followUp = collectProjection(store, binding, session, event)
    if (followUp === undefined) return
    const approval = followUp.approval
    if (approval !== undefined) {
      const { id, reason, toolName, callId } = approval
      projectNativeCard(store, binding, session.id, id, 'native_approval', reason || 'Native approval requested',
        { toolName, ...(callId === undefined ? {} : { callId }) })
    }
    if (followUp.questionId !== undefined) {
      projectNativeCard(store, binding, session.id, followUp.questionId, 'native_user_question', 'Native user question requested')
    }
    if (followUp.decidedId !== undefined) {
      resolveNativeApproval(store, binding.bindingId, followUp.decidedId)
      refreshActionAlertCount(store, binding.bindingId)
    }
  })
}

type ProjectionFollowUp = {
  approval?: Extract<SessionEvent, { type: 'approval/asked' }>['data']
  decidedId?: string
  questionId?: string
}

function collectProjection(
  store: HostStore, binding: SessionBinding,
  session: Pick<Session, 'id' | 'snapshotEvents'> | { id: string, snapshotEvents(): readonly SessionEvent[] },
  event: SessionEvent,
): ProjectionFollowUp | undefined {
  const cursor = store.db.prepare('SELECT seq FROM native_projection_cursors WHERE session_id = ?').get(session.id) as { seq: number } | undefined
  if ((cursor?.seq ?? -1) >= event.seq) return undefined
  const cut = parseForkCutPoint(binding.cutPointRef)?.cutSeq ?? Number.NaN
  const inherited = binding.kind === 'bot_fork' && Number.isSafeInteger(cut) && event.seq <= cut
  const followUp: ProjectionFollowUp = {}
  if (!inherited) {
    const message = extractMessage(event)
    if (message?.role === 'assistant' && message.text.length > 0) recordVersion(store, binding.bindingId, session.id, message.messageId, event.seq)
    if (event.type === 'turn/end') {
      const last = session.snapshotEvents().filter(candidate => candidate.seq <= event.seq).reverse().find(candidate => candidate.type === 'assistant/message' && candidate.data.turn === event.data.turn)
      const final = last === undefined ? undefined : extractMessage(last)
      if (final !== undefined && final.text.length > 0) recordVersion(store, binding.bindingId, session.id, final.messageId, event.seq)
      const reason = String(event.data.reason.kind)
      if (reason === 'error') action(store, binding.bindingId, `turn:${event.data.turn}`, true)
    }
    const type = String(event.type)
    const data = event.data as { id?: string, callId?: string, name?: string }
    if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      action(store, binding.bindingId, event.data.id, event.type === 'approval/asked')
      if (event.type === 'approval/asked') followUp.approval = event.data
      else followUp.decidedId = event.data.id
    }
    if (type === 'tool/call' && (data.name === 'ask_user_question' || data.name === 'ask_user') && data.callId !== undefined) {
      followUp.questionId = data.callId
    }
  }
  store.db.prepare('INSERT OR REPLACE INTO native_projection_cursors VALUES (?, ?)').run(session.id, event.seq)
  refreshAlerts(store, binding.bindingId)
  return followUp
}

function projectWorkTurn(
  store: HostStore, session: Session, event: Extract<SessionEvent, { type: 'turn/end' }>, authority: AttemptAuthority,
): void {
  const binding = managedBindingBySession(store, session.id)
  if (binding === undefined) return
  const events = session.snapshotEvents()
  const reason = event.data.reason.kind
  const status = workTurnStatus(binding.kind, reason)
  if (status === undefined) return
  if (status === 'waiting_user' && events.some(candidate => candidate.type === 'turn/start' && candidate.seq > event.seq)) return
  const last = events.findLast(candidate => candidate.type === 'assistant/message' && candidate.data.turn === event.data.turn)
  commitAttemptOutcome(store, {
    authority, status,
    usage: { kind: 'unknown', reason: `native turn ${reason}` },
    deliverableRefs: [], resultSummary: last === undefined ? null : extractMessage(last)?.text ?? null,
    error: reason === 'completed' ? null : {
      code: 'TURN_ENDED', message: `native turn ${reason}`, transient: reason !== 'error',
    }, deliveryMode: 'ui_only',
  })
}

function questionReplies(event: SessionEvent): string[] {
  const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : event.type === 'user/message' ? [event.data] : []
  return messages.flatMap(message => {
    const source = message.source as { kind: string, callId?: string }
    return source.kind === 'user-question-reply' && source.callId !== undefined ? [source.callId] : []
  })
}

function projectNativeCard(
  store: HostStore, binding: SessionBinding, sessionId: string, nativeId: string,
  kind: 'native_approval' | 'native_user_question', summary: string,
  metadata: Readonly<Record<string, unknown>> = {},
): void {
  const attempt = findAttemptForSession(store, sessionId)
  applyUpsertActionRequired(store, {
    bindingId: binding.bindingId, dshSessionId: sessionId, workItemId: binding.workItemId,
    attemptId: attempt?.attemptId ?? null, attemptEpoch: attempt?.leaseEpoch ?? null,
    kind, nativeRef: nativeId, summary, payload: { nativeId, ...metadata },
  })
}

function resolveNativeApproval(store: HostStore, bindingId: string, nativeId: string): void {
  const now = Date.now()
  store.db.prepare(`UPDATE action_required_items SET status = 'resolved', version = version + 1,
      resolution_json = ?, updated_at = ? WHERE binding_id = ? AND kind = 'native_approval' AND native_ref = ? AND status = 'pending'`)
    .run(JSON.stringify({ outcome: 'decided', detail: null, resolvedAt: now }), now, bindingId, nativeId)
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
  const old = readAlerts(store, 'binding', bindingId)
  setAlerts(store, 'binding', bindingId, { ...old, unreadMessageState: unread.n })
  refreshActionAlertCount(store, bindingId)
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
export { searchRoom, readRoomAlerts } from './room-projection.ts'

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
  const rows = store.db.prepare(
    "SELECT scope_kind, scope_id FROM alert_state WHERE scope_kind = 'binding'",
  ).all() as { scope_kind: 'binding', scope_id: string }[]
  const alerts = Object.fromEntries(rows.map(row => [`binding:${row.scope_id}`, readAlerts(store, 'binding', row.scope_id)]))
  const rooms = store.db.prepare('SELECT room_id FROM rooms').all() as { room_id: string }[]
  for (const room of rooms) alerts[`room:${room.room_id}`] = readRoomAlerts(store, room.room_id)
  return alerts
}
