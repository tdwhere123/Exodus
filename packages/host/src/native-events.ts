import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { NativeInboxRequest, NativeRequestLookup } from './native-runtime.ts'

/** Read without resuming a cold Agent or waking its pending inbox. */
async function nativeSnapshot(ctx: Context, id: string) {
  const live = ctx.agents.get(brandString<SessionId>(id))
  if (live !== undefined) {
    // flush captures a write target; a tail appended while it awaits is not its receipt.
    const events = live.session.snapshotEvents()
    const seq = live.session.seq
    await ctx.sessionPersistence.flush()
    const uncertifiedTail = live.session.seq === seq ? [] : live.session.snapshotEvents().slice(events.length)
    return { events, inheritedEventCount: live.session.inheritedEventCount, uncertifiedTail }
  }
  const handle = await ctx.sessionPersistence.open(brandString<SessionId>(id), 'read')
  try { return { events: (await handle.read()).events, inheritedEventCount: handle.inheritedEventCount, uncertifiedTail: [] } } finally { await handle.close() }
}

export async function nativeEvents(ctx: Context, id: string): Promise<readonly SessionEvent[]> {
  return (await nativeSnapshot(ctx, id)).events
}

export async function lookupRpc(ctx: Context, id: string, rpcId: string): Promise<NativeRequestLookup> {
  try {
    const snapshot = await nativeSnapshot(ctx, id)
    const receiptRef = receiptIn(snapshot.events, snapshot.inheritedEventCount, id, rpcId)
    if (receiptRef !== undefined) return { kind: 'accepted', receiptRef }
    // Only this request in the uncertified tail makes its outcome unknown.
    // Unrelated Turn progress must not strand a never-submitted FIFO request.
    if (receiptIn(snapshot.uncertifiedTail, snapshot.inheritedEventCount, id, rpcId) !== undefined) return { kind: 'unknown' }
    return { kind: 'absent', evidence: `complete native log for ${id} contains no request ${rpcId}` }
  } catch {
    // Missing/corrupt/inaccessible storage never proves non-execution.
    return { kind: 'unknown' }
  }
}

export async function lookupInboxRpc(ctx: Context, id: string, rpcId: string): Promise<NativeInboxRequest> {
  try {
    const { events, inheritedEventCount, uncertifiedTail } = await nativeSnapshot(ctx, id)
    const queues = { 'next-turn': [] as string[], 'next-step': [] as string[] }
    const request: { state: NativeInboxRequest } = { state: { kind: 'absent' } }
    for (const event of [...events, ...uncertifiedTail]) {
      if (event.seq < inheritedEventCount) continue
      const prior = request.state
      if (event.type === 'agent/inbox/spliced') {
        const { target, start, removedCount, inserted, outcome } = event.data
        const removed = queues[target].splice(start, removedCount ?? 0, ...inserted.map(message => message.id))
        const match = inserted.find(message => 'rpcId' in message.source && message.source.rpcId === rpcId)
        if (match !== undefined) {
          const receiptRef = 'receiptRef' in prior ? prior.receiptRef : `session:${id}:seq:${event.seq}:message:${match.id}`
          request.state = { kind: 'queued', itemId: match.id, version: event.seq, receiptRef }
        } else if (prior.kind === 'queued' && removed.includes(prior.itemId)) {
          request.state = { kind: outcome === 'canceled' ? 'removed' : 'claimed', receiptRef: prior.receiptRef }
        }
      } else if (event.type === 'user/message' && 'rpcId' in event.data.source && event.data.source.rpcId === rpcId) {
        request.state = { kind: 'claimed', receiptRef: 'receiptRef' in prior ? prior.receiptRef : `session:${id}:seq:${event.seq}:message:${event.data.id}` }
      }
      if (request.state !== prior && uncertifiedTail[0] !== undefined && event.seq >= uncertifiedTail[0].seq) return { kind: 'unknown' }
    }
    return request.state
  } catch {
    return { kind: 'unknown' }
  }
}

function receiptIn(events: readonly SessionEvent[], inheritedEventCount: number, id: string, rpcId: string): string | undefined {
  for (const event of events) {
    if (event.seq < inheritedEventCount) continue
    const messages = event.type === 'agent/inbox/spliced'
      ? event.data.inserted : event.type === 'user/message' ? [event.data] : []
    for (const message of messages) {
      if ('rpcId' in message.source && message.source.rpcId === rpcId) {
        return `session:${id}:seq:${event.seq}:message:${message.id}`
      }
    }
  }
  return undefined
}

export function extractMessage(event: { type: string, seq: number, data: unknown }) {
  if (event.type !== 'user/message' && event.type !== 'assistant/message') return undefined
  const data = event.data as { source?: { kind: string }, id?: string, content?: { type: string, text?: string }[], message?: { id: string, content: { type: string, text?: string }[] } }
  if (event.type === 'user/message' && data.source?.kind !== 'user') return undefined
  const message = data.message ?? data
  if (typeof message.id !== 'string' || !Array.isArray(message.content)) return undefined
  const text = message.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('')
  return { messageId: message.id, text, contentVersion: event.seq, role: event.type === 'assistant/message' ? 'assistant' : 'user' }
}
