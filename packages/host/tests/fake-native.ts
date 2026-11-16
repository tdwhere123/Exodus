import { randomUUID } from 'node:crypto'
import type {
  NativeQueueItem,
  NativeRequestLookup,
  NativeRuntime,
  NativeSearchHit,
} from '../src/native-runtime.ts'

export class FakeNative implements NativeRuntime {
  readonly sessions = new Map<string, {
    queue: NativeQueueItem[]
    status: 'idle' | 'running'
    turn: number
    prompts: string[]
    messages: { messageId: string, text: string }[]
    cwd: string | null
    seq: number
  }>()

  readonly promptLog: { requestId: string, sessionId: string, text: string, mode: string }[] = []
  readonly cancelled: { sessionId: string, turn: number }[] = []
  failNextPrompt = false
  unknownLookup = false
  unknownDispose = false

  async resumePendingSession(_sessionId: string): Promise<void> {}

  async createSession(cwd: string | null, requestedId?: string) {
    const id = requestedId ?? randomUUID()
    if (this.sessions.has(id)) return id
    this.sessions.set(id, {
      queue: [], status: 'idle', turn: 0, prompts: [], messages: [], cwd, seq: 0,
    })
    return id
  }

  async prompt(input: { sessionId: string, requestId: string, text: string, mode: 'queue' | 'steer' }) {
    if (this.failNextPrompt) {
      this.failNextPrompt = false
      throw new Error('native dispatch failed')
    }
    const session = this.require(input.sessionId)
    if (!session.prompts.includes(input.requestId)) {
      session.prompts.push(input.requestId)
      this.promptLog.push({ ...input })
      session.seq += 1
      session.messages.push({ messageId: input.requestId, text: input.text })
      if (input.mode === 'steer' || session.status === 'idle') {
        session.status = 'running'
        if (input.mode !== 'steer') session.turn += 1
      } else {
        session.queue.push({
          itemId: input.requestId, target: 'next-turn', text: input.text, version: session.seq,
        })
      }
    }
    return { accepted: true as const, receiptRef: `native:${input.sessionId}:${input.requestId}` }
  }

  async lookupRequest(sessionId: string, nativeRequestId: string): Promise<NativeRequestLookup> {
    if (this.unknownLookup) return { kind: 'unknown' }
    const session = this.sessions.get(sessionId)
    if (session === undefined) return { kind: 'unknown' }
    if (session.prompts.includes(nativeRequestId)) {
      return { kind: 'accepted', receiptRef: `native:${sessionId}:${nativeRequestId}` }
    }
    return { kind: 'absent', evidence: `session log has no rpcId ${nativeRequestId}` }
  }

  async cancelTurn(sessionId: string, turn: number) {
    const session = this.sessions.get(sessionId)
    if (session === undefined || session.status !== 'running') return 'idle' as const
    if (session.turn !== turn) return 'mismatch' as const
    session.status = 'idle'
    this.cancelled.push({ sessionId, turn })
    return 'cancellation_requested' as const
  }

  listQueue(sessionId: string) {
    return [...this.require(sessionId).queue]
  }

  async editQueueItem(sessionId: string, itemId: string, expectedVersion: number, text: string) {
    const session = this.require(sessionId)
    const item = session.queue.find(entry => entry.itemId === itemId)
    if (item === undefined) throw new Error('queued item is no longer pending')
    if (item.version !== expectedVersion) throw new Error('queue item version conflict')
    session.seq += 1
    session.queue = session.queue.map(entry => (
      entry.itemId === itemId ? { ...entry, text, version: session.seq } : entry
    ))
    return session.seq
  }

  async removeQueueItem(sessionId: string, itemId: string, expectedVersion: number) {
    const session = this.require(sessionId)
    const item = session.queue.find(entry => entry.itemId === itemId)
    if (item === undefined) throw new Error('queued item is no longer pending')
    if (item.version !== expectedVersion) throw new Error('queue item version conflict')
    session.queue = session.queue.filter(entry => entry.itemId !== itemId)
  }

  async search(query: string) {
    const hits: NativeSearchHit[] = []
    for (const [sessionId, session] of this.sessions) {
      for (const message of session.messages) {
        if (message.text.includes(query)) {
          hits.push({ sessionId, messageId: message.messageId, excerpt: message.text })
        }
      }
    }
    return hits
  }

  async stopSession(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (session !== undefined) { session.status = 'idle'; session.queue = [] }
    return { kind: 'accepted' as const, receiptRef: `stopped:${sessionId}` }
  }

  async deletePrivateAttachments(sessionId: string) {
    return { kind: 'accepted' as const, receiptRef: `attachments:${sessionId}` }
  }

  async deletePrivateSession(sessionId: string) {
    this.sessions.delete(sessionId)
    if (this.unknownDispose) return { kind: 'unknown' as const }
    return { kind: 'accepted' as const, receiptRef: `deleted:${sessionId}` }
  }

  listRunningSessions() {
    return [...this.sessions].filter(([, session]) => session.status === 'running').map(([id]) => id)
  }

  agentStatus(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return 'missing' as const
    return session.status
  }

  currentTurn(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (session === undefined || session.status !== 'running') return null
    return session.turn
  }

  claim(sessionId: string, itemId: string) {
    const session = this.require(sessionId)
    session.queue = session.queue.filter(entry => entry.itemId !== itemId)
  }

  private require(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw new Error(`session ${sessionId} missing`)
    return session
  }
}
