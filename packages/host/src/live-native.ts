import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-projection'
import { runTrustedNative } from './native-runtime.ts'
import { extractMessage, lookupRpc, nativeEvents } from './native-events.ts'
import type {
  NativeQueueItem,
  NativeRuntime,
  NativeSearchHit,
} from './native-runtime.ts'

type TextPart = { type?: unknown, text?: unknown }

async function durableQueueMutation(ctx: Context): Promise<void> {
  try { await ctx.sessionPersistence.flush() }
  catch (cause) {
    // The splice already happened: a flush failure is not proof of non-mutation.
    throw new Error('queue mutation durability is unknown; reconcile native Inbox before retry', { cause })
  }
}

export function createLiveNative(ctx: Context): NativeRuntime {
  return {
    async createSession(cwd, id) {
      const created = await runTrustedNative(`create:${id ?? 'native'}`, () => ctx.sessionController.create({
        ...(cwd === null ? {} : { cwd }),
        ...(id === undefined ? {} : { sessionId: sessionId(id) }),
      })) as { sessionId: string }
      if (id !== undefined && created.sessionId !== id) throw new Error('native Session creation identity conflict')
      await ctx.sessionPersistence.flush()
      return created.sessionId
    },

    async prompt(input) {
      await ctx.sessionController.prompt({
        requestId: input.requestId as never,
        sessionId: sessionId(input.sessionId),
        mode: input.mode,
        content: [{ type: 'text', text: input.text }],
      }, AbortSignal.timeout(60_000))
      const looked = await lookupRpc(ctx, input.sessionId, input.requestId)
      if (looked.kind === 'accepted') return { accepted: true as const, receiptRef: looked.receiptRef }
      throw new Error('native acceptance has no durable receipt')
    },

    async resumePendingSession(id) {
      await ctx.sessionController.resumePending(sessionId(id))
    },

    lookupRequest(sessionIdValue, nativeRequestId) {
      return lookupRpc(ctx, sessionIdValue, nativeRequestId)
    },

    async cancelTurn(sessionIdValue, turn) {
      const id = sessionId(sessionIdValue)
      const agent = ctx.agents.get(id)
      if (agent === undefined || agent.status !== 'running') return 'idle'
      const current = currentTurnOf(agent.session.snapshotEvents())
      if (current !== turn) return 'mismatch'
      ctx.sessionController.cancel({ sessionId: id, turn } as never)
      return 'cancellation_requested'
    },

    listQueue(sessionIdValue) {
      const agent = ctx.agents.get(sessionId(sessionIdValue))
      if (agent === undefined) throw new Error('native Inbox is cold; resolve its Session before queue control')
      const versions = queueVersions(agent.session.snapshotEvents())
      return [
        ...agent.inbox.nextTurn.map(message => item(message, 'next-turn', versions.get(message.id) ?? 0)),
        ...agent.inbox.nextStep.map(message => item(message, 'next-step', versions.get(message.id) ?? 0)),
      ]
    },

    async editQueueItem(sessionIdValue, itemId, expectedVersion, text) {
      const id = sessionId(sessionIdValue)
      const current = queueItemVersion(ctx, sessionIdValue, itemId)
      if (current !== expectedVersion) throw new Error('queue item version conflict')
      await ctx.sessionController.updateQueue({
        sessionId: id,
        itemId: itemId as never,
        ifVersion: expectedVersion,
        action: { kind: 'edit', content: [{ type: 'text', text }] },
      } as never)
      await durableQueueMutation(ctx)
      return queueItemVersion(ctx, sessionIdValue, itemId)
    },

    async removeQueueItem(sessionIdValue, itemId, expectedVersion) {
      const current = queueItemVersion(ctx, sessionIdValue, itemId)
      if (current !== expectedVersion) throw new Error('queue item version conflict')
      await ctx.sessionController.updateQueue({
        sessionId: sessionId(sessionIdValue),
        itemId: itemId as never,
        ifVersion: expectedVersion,
        action: { kind: 'remove' },
      } as never)
      await durableQueueMutation(ctx)
    },

    async search(query, sessionIds = []) {
      const hits: NativeSearchHit[] = []
      for (const id of sessionIds) {
        for (const event of await nativeEvents(ctx, id)) {
          const extracted = extractMessage(event)
          if (extracted === undefined || !extracted.text.includes(query)) continue
          hits.push({
            sessionId: id,
            messageId: extracted.messageId,
            excerpt: extracted.text.slice(0, 240),
          })
        }
      }
      return hits
    },

    async stopSession(sessionIdValue) {
      const agent = ctx.agents.get(sessionId(sessionIdValue))
      if (agent !== undefined) {
        agent.cancel({ kind: 'user' }, { keepInbox: false })
        await agent.whenIdle()
      }
      await ctx.sessionPersistence.flush()
      return { kind: 'accepted', receiptRef: `stopped:${sessionIdValue}` }
    },

    async deletePrivateAttachments(sessionIdValue, deletingSessionIds = [sessionIdValue]) {
      const deleting = new Set(deletingSessionIds)
      const ids = new Set((await ctx.sessionPersistence.list()).map(entry => String(entry.header.id)))
      for (const agent of ctx.agents.list()) ids.add(String(agent.id))
      const retained = new Set<string>()
      for (const id of ids) {
        if (deleting.has(id)) continue
        collectAttachmentIds(await nativeEvents(ctx, id), retained)
      }
      const attachments = ctx.attachments as unknown as { purgeSession(id: string, retained: readonly string[]): Promise<boolean> }
      if (!await attachments.purgeSession(sessionIdValue, [...retained])) return { kind: 'unknown' }
      return { kind: 'accepted', receiptRef: `attachments-cleaned:${sessionIdValue}` }
    },

    async deletePrivateSession(sessionIdValue) {
      const id = sessionId(sessionIdValue)
      const agent = ctx.agents.get(id)
      if (agent !== undefined) {
        agent.cancel({ kind: 'user' }, { keepInbox: false })
        await agent.whenIdle()
      }
      const persistence = ctx.sessionPersistence as { delete?(sessionId: SessionId): Promise<void> }
      if (typeof persistence.delete !== 'function') {
        return { kind: 'unknown' }
      }
      try {
        const controller = ctx.sessionController as typeof ctx.sessionController & { disposeSession(id: SessionId): Promise<void> }
        await controller.disposeSession(id)
        if (ctx.agents.get(id) !== undefined || ctx.sessions.get(id) !== undefined) return { kind: 'unknown' }
        await persistence.delete(id)
        return { kind: 'accepted', receiptRef: `deleted:${sessionIdValue}` }
      } catch {
        return { kind: 'unknown' }
      }
    },

    listRunningSessions() {
      return ctx.agents.list().filter(agent => agent.status === 'running').map(agent => String(agent.session.id))
    },

    agentStatus(sessionIdValue) {
      const agent = ctx.agents.get(sessionId(sessionIdValue))
      if (agent === undefined) return 'missing'
      return agent.status === 'running' ? 'running' : 'idle'
    },

    currentTurn(sessionIdValue) {
      const agent = ctx.agents.get(sessionId(sessionIdValue))
      if (agent === undefined) return null
      return currentTurnOf(agent.session.snapshotEvents())
    },
  }
}

function collectAttachmentIds(value: unknown, result: Set<string>): void {
  if (typeof value !== 'object' || value === null) return
  if (Array.isArray(value)) { for (const item of value) collectAttachmentIds(item, result); return }
  const object = value as Record<string, unknown>
  if (typeof object.attachmentId === 'string' && /^sha256:[a-f0-9]{64}$/.test(object.attachmentId)) {
    result.add(object.attachmentId)
    if (typeof object.name === 'string') result.add(`file:${object.attachmentId}:${object.name}`)
  }
  for (const item of Object.values(object)) collectAttachmentIds(item, result)
}

function sessionId(value: string): SessionId {
  return brandString<SessionId>(value)
}

function item(
  message: { id: string, content: readonly TextPart[] },
  target: NativeQueueItem['target'],
  version: number,
): NativeQueueItem {
  return { itemId: message.id, target, text: textOf(message.content), version }
}

function textOf(content: readonly TextPart[]): string {
  return content
    .filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text as string)
    .join('')
}

function queueVersions(events: readonly { type: string, seq: number, data: unknown }[]): Map<string, number> {
  const versions = new Map<string, number>()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const inserted = (event.data as { inserted?: { id?: string }[] }).inserted ?? []
    for (const message of inserted) {
      if (typeof message.id === 'string') versions.set(message.id, event.seq)
    }
  }
  return versions
}

function queueItemVersion(ctx: Context, sessionIdValue: string, itemId: string): number {
  const agent = ctx.agents.get(sessionId(sessionIdValue))
  if (agent === undefined) return -1
  return queueVersions(agent.session.snapshotEvents()).get(itemId) ?? -1
}

function currentTurnOf(events: readonly { type: string, data: unknown }[]): number | null {
  let turn: number | null = null
  for (const event of events) {
    if (event.type === 'turn/start' && typeof (event.data as { turn?: unknown }).turn === 'number') {
      turn = (event.data as { turn: number }).turn
    }
    if (event.type === 'turn/end') turn = null
  }
  return turn
}
