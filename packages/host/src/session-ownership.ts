import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { listBindings, managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import { trustedRequestId } from './native-runtime.ts'
import type { HostStore } from './store.ts'

/** Composition-owned fence. Business-plugin unload detaches its DB, not this fence. */
export class SessionOwnership {
  private store: HostStore | undefined
  private readonly sessions = new Set<string>()
  private readonly requests = new Set<string>()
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
    const planned = store.db.prepare('SELECT dsh_session_id FROM bot_creations WHERE dsh_session_id IS NOT NULL UNION SELECT session_id AS dsh_session_id FROM lifecycle_targets').all() as { dsh_session_id: string }[]
    for (const row of planned) this.sessions.add(row.dsh_session_id)
    const rows = store.db.prepare('SELECT native_request_id FROM accepted_requests').all() as { native_request_id: string }[]
    for (const row of rows) this.requests.add(row.native_request_id)
  }
  remember(request: string): void { this.requests.add(request) }
  managed(id: string): boolean {
    if (this.store !== undefined && (managedBindingBySession(this.store, id) !== undefined
      || this.store.db.prepare('SELECT 1 FROM bot_creations WHERE dsh_session_id=? UNION SELECT 1 FROM lifecycle_targets WHERE session_id=?').get(id, id) !== undefined)) this.sessions.add(id)
    return this.sessions.has(id)
  }
  assertNoCopiedHistory(session: Session): void {
    if (this.managed(session.id)) return
    for (const event of session.snapshotEvents()) {
      const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : event.type === 'user/message' ? [event.data] : []
      if (messages.some(message => 'rpcId' in message.source && this.requests.has(message.source.rpcId))) throw denied('managed history requires an owned binding')
    }
  }
  gate(id: string, action: string): void {
    if (!this.managed(id)) return
    const creation = action === 'create' && this.store !== undefined
      ? this.store.db.prepare(`SELECT c.bot_id, b.lifecycle_state FROM bot_creations c
          LEFT JOIN bots b ON b.bot_id=c.bot_id WHERE c.dsh_session_id=?`).get(id) as { bot_id: string | null, lifecycle_state: string | null } | undefined
      : undefined
    const validCreation = creation !== undefined && (creation.bot_id === null || creation.lifecycle_state === 'active')
    if (action === 'fork' || trustedRequestId() === undefined || (action === 'create' && !validCreation)) throw new RemoteError(
      'session/agent-busy', 'managed Session mutation requires its trusted Host owner',
      { reason: 'MANAGED_SESSION_REQUIRES_EXODUS_HOST' },
    )
    // The current native Inbox/Step callbacks perform live lifecycle checks.
  }
}
export function sessionOwnership(ctx: Context): SessionOwnership {
  const old = ctx.get('exodusSessionOwnership')
  if (old !== undefined) return old
  const owner = new SessionOwnership()
  ctx.provide('exodusSessionOwnership', owner)
  const controller = ctx.sessionController
  const create = controller.create.bind(controller)
  controller.create = (async request => {
    if (request.sessionId !== undefined) owner.gate(request.sessionId, 'create')
    return create(request)
  }) as typeof controller.create
  const prompt = controller.prompt.bind(controller)
  const queue = controller.updateQueue.bind(controller)
  const fork = controller.fork.bind(controller)
  controller.prompt = (async (request, signal) => { owner.gate(request.sessionId, 'prompt'); return prompt(request, signal) }) as typeof controller.prompt
  controller.updateQueue = (async request => { owner.gate(request.sessionId, 'queue'); return queue(request) }) as typeof controller.updateQueue
  controller.fork = (async request => { owner.gate(request.sessionId, 'fork'); return fork(request) }) as typeof controller.fork
  ctx.on('agent/created', ({ agent }) => { owner.assertNoCopiedHistory(agent.session); return undefined })
  return owner
}
declare module '@deepseek-ai/cordis' { interface Context { exodusSessionOwnership?: SessionOwnership } }
