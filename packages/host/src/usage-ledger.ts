import {
  botId, roomId, workItemId,
  type SessionBinding, type UsageLedgerQuery, type UsageLedgerResult, type UsageLedgerRow,
} from '@exodus/protocol'
import { listBindings } from './bindings.ts'
import { invalid } from './errors.ts'
import { parseForkCutPoint } from './fork-session.ts'
import type { NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import type { HostStore } from './store.ts'
import { turnSnapshot } from './turn-bindings.ts'
import { isNonNegInt, readRequestUsage, usageFields, type UsageField } from './usage-normalize.ts'
import { findAttemptForSession } from './work-item-queries.ts'

const DAY_MS = 86_400_000
const ACTIVITY_DAYS = 53 * 7
const fields = Object.keys(usageFields) as UsageField[]
const kinds = {
  bot_main: 'main', room_member: 'room', bot_fork: 'fork', ephemeral_worker: 'worker',
} as const satisfies Record<SessionBinding['kind'], UsageLedgerRow['sessionKind']>

type Counts = { requestCount: number } & Record<UsageField, { sum: number, reportedRequests: number }>
type Dimensions = Omit<UsageLedgerRow, keyof Counts>
type Request = {
  time: number | undefined, turn: number | null, success: boolean, usage: ReturnType<typeof readRequestUsage>
}
type SessionFold = { lastSeq: number, inheritedThrough: number, requests: Request[] }
type ReadSession = { binding: SessionBinding } & (
  { requests: readonly Request[], reason?: never } | { requests?: never, reason: string }
)

const caches = new WeakMap<HostStore, Map<string, SessionFold>>()
const pendingReads = new WeakMap<HostStore, Promise<ReadSession[]>>()

export async function readUsageLedger(store: HostStore, native: NativeRuntime, query: UsageLedgerQuery): Promise<UsageLedgerResult> {
  const accumulator = new LedgerAccumulator(query)
  let pending = pendingReads.get(store)
  if (pending === undefined) {
    pending = readSessions(store, native).finally(() => pendingReads.delete(store))
    pendingReads.set(store, pending)
  }
  const reads = await pending
  // Deletion can commit while the native log is being read. Exclude it from this response as well as the cache.
  const deleted = deletedSessionIds(store)
  if (deleted.size > 0) accumulator.reasons.add('deleted_sessions_purged')
  for (const id of deleted) caches.get(store)?.delete(id)
  for (const { binding, requests, reason } of reads) {
    if (deleted.has(binding.dshSessionId)) continue
    if (requests === undefined) {
      accumulator.unreadableSessionCount += 1
      accumulator.reasons.add(reason)
      continue
    }
    accumulator.addSession(store, binding, requests)
  }
  return accumulator.result()
}

async function readSessions(store: HostStore, native: NativeRuntime): Promise<ReadSession[]> {
  const bindings = new Map<string, SessionBinding>()
  for (const binding of listBindings(store)) {
    if (!bindings.has(binding.dshSessionId) || binding.status === 'active') bindings.set(binding.dshSessionId, binding)
  }
  const deletedBeforeRead = deletedSessionIds(store)
  const cache = caches.get(store) ?? new Map<string, SessionFold>()
  caches.set(store, cache)
  const reads: ReadSession[] = []
  for (const binding of bindings.values()) {
    if (deletedBeforeRead.has(binding.dshSessionId)) continue
    const forkCut = binding.kind === 'bot_fork' ? parseForkCutPoint(binding.cutPointRef) : undefined
    if (binding.kind === 'bot_fork' && forkCut === undefined) {
      reads.push({ binding, reason: 'invalid_fork_cut' })
      continue
    }
    try {
      const events = await native.readSessionEvents(binding.dshSessionId)
      reads.push({ binding, requests: foldSession(cache, binding.dshSessionId, events, forkCut?.cutSeq ?? -1) })
    } catch {
      reads.push({ binding, reason: 'unreadable_sessions' })
    }
  }
  return reads
}

function deletedSessionIds(store: HostStore): Set<string> {
  const rows = store.db.prepare(`
    SELECT b.dsh_session_id AS id FROM session_bindings b JOIN bots p ON p.bot_id = COALESCE(b.bot_id, b.caller_bot_id)
    WHERE p.lifecycle_state = 'deleted_tombstone'
    UNION
    SELECT t.session_id AS id FROM lifecycle_targets t JOIN lifecycle_ops o ON t.op_id = o.op_id
    WHERE o.kind = 'permanent_delete' AND t.kind = 'session'
  `).all() as { id: string }[]
  return new Set(rows.map(row => row.id))
}

function foldSession(
  cache: Map<string, SessionFold>, sessionId: string, events: readonly NativeSessionEvent[], inheritedThrough: number,
): readonly Request[] {
  const lastSeq = events.at(-1)?.seq ?? -1
  const previous = cache.get(sessionId)
  if (previous?.lastSeq === lastSeq && previous.inheritedThrough === inheritedThrough) return previous.requests
  const extend = previous !== undefined && previous.lastSeq < lastSeq && previous.inheritedThrough === inheritedThrough
  const requests = extend ? [...previous.requests] : []
  const afterSeq = Math.max(inheritedThrough, extend ? previous.lastSeq : -1)
  for (let index = afterSeq + 1; index < events.length; index += 1) {
    const event = events[index]!
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    requests.push({
      time: event.time, turn: isNonNegInt(event.data.turn) ? event.data.turn : null,
      success: event.type === 'assistant/message' && event.data.interrupted !== true,
      usage: readRequestUsage(event.data),
    })
  }
  cache.set(sessionId, { lastSeq, inheritedThrough, requests })
  return requests
}

function counts(): Counts {
  return {
    requestCount: 0, input: { sum: 0, reportedRequests: 0 }, output: { sum: 0, reportedRequests: 0 },
    cacheRead: { sum: 0, reportedRequests: 0 }, cacheWrite: { sum: 0, reportedRequests: 0 },
    total: { sum: 0, reportedRequests: 0 },
  }
}

function addUsage(target: Counts, usage: Request['usage']): void {
  target.requestCount += 1
  for (const field of fields) {
    const value = usage[usageFields[field]]
    if (value === undefined) continue
    target[field].sum += value
    target[field].reportedRequests += 1
  }
}

class LedgerAccumulator {
  readonly reasons = new Set<string>()
  unreadableSessionCount = 0
  private readableSessionCount = 0
  private readonly rows = new Map<string, Dimensions & Counts>()
  private readonly totals = counts()
  private readonly successes = new Map<string, number>()
  private readonly activity: { day: string, requestCount: number }[] | null
  private readonly firstActivityDay: number

  constructor(private readonly query: UsageLedgerQuery) {
    const lastDay = this.localDay(query.untilMs)
    this.firstActivityDay = lastDay - ACTIVITY_DAYS + 1
    this.activity = query.includeActivity ? Array.from({ length: ACTIVITY_DAYS }, (_, index) => {
      const date = new Date((this.firstActivityDay + index) * DAY_MS)
      if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) throw invalid('usage activity date is out of range')
      return { day: date.toISOString().slice(0, 10), requestCount: 0 }
    }) : null
  }

  addSession(store: HostStore, binding: SessionBinding, requests: readonly Request[]): void {
    this.readableSessionCount += 1
    if (requests.length === 0) return
    const sessionKind = kinds[binding.kind]
    const fallback = sessionKind === 'fork' || sessionKind === 'worker'
      ? findAttemptForSession(store, binding.dshSessionId)?.frozenConfig : undefined
    const snapshots = new Map<number | null, ReturnType<typeof turnSnapshot>>()
    const owner = binding.botId ?? binding.callerBotId
    const { roomId: room, workItemId: work } = binding
    for (const request of requests) {
      if (!isNonNegInt(request.time)) {
        this.reasons.add('invalid_request_time')
        continue
      }
      if (request.time > this.query.untilMs) continue
      if (!snapshots.has(request.turn)) {
        snapshots.set(request.turn, request.turn === null ? fallback : turnSnapshot(store, binding.dshSessionId, request.turn) ?? fallback)
      }
      const snapshot = snapshots.get(request.turn)
      this.addRequest({ ...request, time: request.time }, {
        sessionKind, botId: owner === null ? null : botId(owner),
        roomId: room === null ? null : roomId(room), workItemId: work === null ? null : workItemId(work),
        providerId: snapshot?.providerId ?? null, modelId: snapshot?.modelId ?? null,
      })
    }
  }

  private addRequest(request: Request & { time: number }, dimensions: Dimensions): void {
    const { providerId } = dimensions
    if (request.success && providerId !== null && (this.successes.get(providerId) ?? -1) < request.time) {
      this.successes.set(providerId, request.time)
    }
    if (Object.entries(this.query.filters).some(([key, value]) => dimensions[key as keyof Dimensions] !== value)) return
    const day = this.activity?.[this.localDay(request.time) - this.firstActivityDay]
    if (day !== undefined) day.requestCount += 1
    if (this.query.sinceMs !== null && request.time < this.query.sinceMs) return
    const key = JSON.stringify(dimensions)
    let row = this.rows.get(key)
    if (row === undefined) {
      row = { ...dimensions, ...counts() }
      this.rows.set(key, row)
    }
    addUsage(row, request.usage)
    addUsage(this.totals, request.usage)
  }

  private localDay(time: number): number {
    return Math.floor((time - this.query.tzOffsetMinutes * 60_000) / DAY_MS)
  }

  result(): UsageLedgerResult {
    if (fields.some(field => this.totals[field].reportedRequests < this.totals.requestCount)) {
      this.reasons.add('usage_not_reported')
    }
    return {
      rows: [...this.rows.values()], totals: this.totals, activity: this.activity,
      completeness: this.reasons.size === 0 ? 'complete' : this.readableSessionCount > 0 ? 'partial' : 'unavailable',
      incompleteReasons: [...this.reasons], unreadableSessionCount: this.unreadableSessionCount,
      lastKnownSuccessByProvider: Object.fromEntries(this.successes),
    }
  }
}
