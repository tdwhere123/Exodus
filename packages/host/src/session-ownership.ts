import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { listBindings, managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import { trustedRequestId } from './native-runtime.ts'
import type { HostStore } from './store.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'

/** Composition-owned fence. Business-plugin unload detaches its DB, not this fence. */
export class SessionOwnership {
  private store: HostStore | undefined
  private readonly sessions = new Set<string>()
  private readonly requests = new Set<string>()
  private readonly forkSeedGates = new Map<string, () => void>()
  attach(store: HostStore): void {
    if (this.store !== undefined && this.store !== store) throw denied('another managed Session owner is active')
    this.store = store
    this.snapshot(store)
  }
  detach(store: HostStore): void {
    this.snapshot(store)
    if (this.store === store) this.store = undefined
  }
  private snapshot(store: HostStore): void {
    for (const binding of listBindings(store)) this.sessions.add(binding.dshSessionId)
    const planned = store.db.prepare(`
      SELECT dsh_session_id FROM bot_creations WHERE dsh_session_id IS NOT NULL
      UNION SELECT session_id AS dsh_session_id FROM lifecycle_targets
      UNION SELECT session_id FROM room_session_intents
      UNION SELECT planned_session_id AS dsh_session_id FROM work_attempts WHERE planned_session_id IS NOT NULL
      UNION SELECT dsh_session_id FROM work_attempts WHERE dsh_session_id IS NOT NULL
    `).all() as { dsh_session_id: string }[]
    for (const row of planned) this.sessions.add(row.dsh_session_id)
    const rows = store.db.prepare('SELECT native_request_id FROM accepted_requests').all() as { native_request_id: string }[]
    for (const row of rows) this.requests.add(row.native_request_id)
  }
  remember(request: string): void { this.requests.add(request) }
  forkSeedGate(id: string, admit: () => void): () => void {
    this.forkSeedGates.set(id, admit)
    return () => { this.forkSeedGates.delete(id) }
  }
  fenceForkSeedWrites(persistence: Context['sessionPersistence']): void {
    const create = persistence.create.bind(persistence)
    persistence.create = async (header, options) => {
      const admit = this.forkSeedGates.get(header.id)
      const handle = await create(header, options)
      if (admit !== undefined) {
        // Native creation awaits the persistence handle before appending inherited events.
        const append = handle.append.bind(handle)
        handle.append = (events, options) => {
          admit()
          handle.append = append
          return append(events, options)
        }
      }
      return handle
    }
  }
  managed(id: string): boolean {
    if (this.store !== undefined && (managedBindingBySession(this.store, id) !== undefined
      || this.store.db.prepare(`SELECT 1 FROM bot_creations WHERE dsh_session_id=?
          UNION SELECT 1 FROM lifecycle_targets WHERE session_id=?
          UNION SELECT 1 FROM room_session_intents WHERE session_id=?
          UNION SELECT 1 FROM work_attempts WHERE planned_session_id=? OR dsh_session_id=?`).get(id, id, id, id, id) !== undefined)) this.sessions.add(id)
    return this.sessions.has(id)
  }
  assertNoCopiedHistory(session: Session): void {
    if (this.managed(session.id)) return
    for (const event of session.snapshotEvents()) {
      const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : event.type === 'user/message' ? [event.data] : []
      if (messages.some(message => 'rpcId' in message.source && this.requests.has(message.source.rpcId))) throw denied('managed history requires an owned binding')
    }
  }
  gate(id: string, action: string, turn?: number): void {
    if (!this.managed(id)) return
    const validCreation = action === 'create' && this.store !== undefined && admittedCreate(this.store, id)
    if (action === 'fork' || trustedRequestId() === undefined || (action === 'create' && !validCreation)
      || (action === 'cancel' && turn === undefined)) throw new RemoteError(
      'session/agent-busy', 'managed Session mutation requires its trusted Host owner',
      { reason: 'MANAGED_SESSION_REQUIRES_EXODUS_HOST' },
    )
    // The current native Inbox/Step callbacks perform live lifecycle checks.
  }
}

function admittedCreate(store: HostStore, sessionId: string): boolean {
  const room = store.db.prepare(`SELECT 1 FROM room_session_intents i
    JOIN rooms r ON r.room_id = i.room_id AND r.version = i.room_version AND r.lifecycle_state = 'active'
    JOIN room_members m ON m.room_id = i.room_id AND m.bot_id = i.bot_id
      AND m.role_version = i.member_role_version AND m.status = 'active'
    JOIN bots b ON b.bot_id = i.bot_id AND b.lifecycle_state = 'active'
    WHERE i.session_id = ?`).get(sessionId)
  if (room !== undefined) return true
  const creation = store.db.prepare(`SELECT c.bot_id, b.lifecycle_state FROM bot_creations c
      LEFT JOIN bots b ON b.bot_id=c.bot_id WHERE c.dsh_session_id=?`).get(sessionId) as { bot_id: string | null, lifecycle_state: string | null } | undefined
  if (creation !== undefined && (creation.bot_id === null || creation.lifecycle_state === 'active')) return true
  const work = store.db.prepare(`
    SELECT w.work_item_id
    FROM work_attempts a JOIN work_items w ON w.work_item_id = a.work_item_id
    JOIN bots b ON b.bot_id = w.owner_bot_id
    JOIN session_bindings target ON target.dsh_session_id = a.planned_session_id AND target.work_item_id = w.work_item_id
    JOIN bots executor ON executor.bot_id = COALESCE(target.bot_id, target.caller_bot_id)
    LEFT JOIN session_bindings source ON source.binding_id = target.parent_binding_id
    WHERE a.planned_session_id = ? AND a.status = 'planned' AND a.dsh_session_id IS NULL
      AND w.active_attempt_id = a.attempt_id AND w.status = 'running' AND w.cancel_requested = 0
      AND b.lifecycle_state = 'active' AND executor.lifecycle_state = 'active' AND target.status = 'active'
      AND (target.kind != 'bot_fork' OR source.status = 'active')
  `).get(sessionId) as { work_item_id: string } | undefined
  return work !== undefined && !hasDeletedWorkAttribution(store, work.work_item_id)
}

export function sessionOwnership(ctx: Context): SessionOwnership {
  const old = ctx.get('exodusSessionOwnership')
  if (old !== undefined) return old
  const owner = new SessionOwnership()
  ctx.provide('exodusSessionOwnership', owner)
  owner.fenceForkSeedWrites(ctx.sessionPersistence)
  const controller = ctx.sessionController
  const create = controller.create.bind(controller)
  controller.create = (async request => {
    if (request.sessionId !== undefined) owner.gate(request.sessionId, 'create')
    return create(request)
  }) as typeof controller.create
  const prompt = controller.prompt.bind(controller)
  const queue = controller.updateQueue.bind(controller)
  const fork = controller.fork.bind(controller)
  const cancel = controller.cancel.bind(controller)
  controller.prompt = (async (request, signal) => { owner.gate(request.sessionId, 'prompt'); return prompt(request, signal) }) as typeof controller.prompt
  controller.updateQueue = (async request => { owner.gate(request.sessionId, 'queue'); return queue(request) }) as typeof controller.updateQueue
  controller.fork = (async request => { owner.gate(request.sessionId, 'fork'); return fork(request) }) as typeof controller.fork
  controller.cancel = request => { owner.gate(request.sessionId, 'cancel', request.turn); return cancel(request) }
  ctx.on('agent/created', ({ agent }) => { owner.assertNoCopiedHistory(agent.session); return undefined })
  return owner
}
declare module '@deepseek-ai/cordis' { interface Context { exodusSessionOwnership?: SessionOwnership } }
