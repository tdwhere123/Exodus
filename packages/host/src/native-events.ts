import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { NativeRequestLookup } from './native-runtime.ts'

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
