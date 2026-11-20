import { randomUUID } from 'node:crypto'
import type {
  NativeAssistantStreamFrame,
  NativeForkCreated,
  NativeInboxRequest,
  NativeQueueItem,
  NativeRequestLookup,
  NativeRuntime,
  NativeSearchHit,
  NativeSessionEvent,
  NativeWorkerCreated,
} from '../src/native-runtime.ts'

type FakeSession = {
  queue: NativeQueueItem[]
  status: 'idle' | 'running'
  turn: number
  prompts: string[]
  messages: { messageId: string, text: string }[]
  cwd: string | null
  seq: number
  presetId: string | null
  permissionMode: string
  writableRoots: string[]
  events: NativeSessionEvent[]
}

export class FakeNative implements NativeRuntime {
  readonly sessions = new Map<string, FakeSession>()
  readonly promptLog: { requestId: string, sessionId: string, text: string, mode: string }[] = []
  readonly cancelled: { sessionId: string, turn: number }[] = []
  readonly liveApprovals = new Map<string, { readonly sessionId: string }>()
  readonly approvalDecisions: { sessionId: string, approvalId: string, decision: 'allow' | 'deny' }[] = []
  readonly answeredQuestions: { sessionId: string, callId: string, answers: Record<string, unknown> }[] = []
  readonly modelContextWindows = new Map<string, number | null>([['exodus-fake/fake-model', 1024], ['exodus-fake/fake-model-alt', 1024]])
  providers: ReturnType<NativeRuntime['listProviders']> = []
  configurableProviders: ReturnType<NativeRuntime['listConfigurableProviders']> = []
  skillsByCwd = new Map<string | null, Awaited<ReturnType<NativeRuntime['listSkills']>>>()
  private readonly streamListeners = new Set<(sessionId: string, frame: NativeAssistantStreamFrame) => void>()
  private readonly removedQueueItems = new Set<string>()
  failNextPrompt = false
  failNextWorkerCreate = false
  failNextForkCreate = false
  unknownLookup = false
  unknownDispose = false
  unknownStop = false

  ensureSession(sessionId: string, cwd: string | null = null): void {
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, freshSession(cwd, null, cwd === null ? 'read-only' : 'workspace-write+ask', []))
    }
  }

  async resumePendingSession(_sessionId: string): Promise<void> {}

  async createSession(cwd: string | null, requestedId?: string) {
    const id = requestedId ?? randomUUID()
    if (this.sessions.has(id)) return id
    this.sessions.set(id, freshSession(cwd, null, 'workspace-write+ask', []))
    return id
  }

  async createWorkerSession(input: {
    readonly sessionId: string
    readonly cwd: string | null
    readonly presetId: string
    readonly writableRoots: readonly string[]
  }): Promise<NativeWorkerCreated> {
    if (this.failNextWorkerCreate) {
      this.failNextWorkerCreate = false
      throw new Error('native worker creation failed')
    }
    const permissionMode = input.cwd === null ? 'read-only' : 'workspace-write+ask'
    this.sessions.set(input.sessionId, freshSession(input.cwd, input.presetId, permissionMode, input.cwd === null ? [] : [...input.writableRoots]))
    return { sessionId: input.sessionId, presetId: input.presetId, permissionMode }
  }

  async createForkSession(input: {
    readonly sourceSessionId: string
    readonly childSessionId: string
    readonly cutSeq: number
    readonly cwd: string | null
    readonly writableRoots: readonly string[]
    readonly admit: Parameters<NativeRuntime['createForkSession']>[0]['admit']
  }): Promise<NativeForkCreated> {
    if (this.failNextForkCreate) {
      this.failNextForkCreate = false
      throw new Error('native fork creation failed')
    }
    const source = this.require(input.sourceSessionId)
    input.admit(source.events)
    const prefix = source.events.slice(0, input.cutSeq + 1).map(event => structuredClone(event))
    const marker: NativeSessionEvent = { seq: prefix.length, time: Date.now(), type: 'session/end-seed', data: { inherited: true } }
    const child = freshSession(input.cwd, source.presetId, source.permissionMode, [...input.writableRoots])
    child.events.push(...prefix, marker)
    child.seq = child.events.length
    child.messages = [...source.messages]
    this.sessions.set(input.childSessionId, child)
    return { sessionId: input.childSessionId, inheritedEventCount: input.cutSeq + 1 }
  }

  async readSessionEvents(sessionId: string): Promise<readonly NativeSessionEvent[]> {
    return [...this.require(sessionId).events]
  }

  async listModelCatalog() { return [] }

  listProviders() { return this.providers }

  listConfigurableProviders() { return this.configurableProviders }

  async listSkills(cwd: string | null) { return this.skillsByCwd.get(cwd) ?? [] }

  async isSkillLoadable(cwd: string | null, name: string) {
    return (await this.listSkills(cwd)).some(skill => skill.name === name)
  }

  async resolveModelContextWindow(providerId: string, modelId: string): Promise<number | null> {
    const key = `${providerId}/${modelId}`
    if (this.modelContextWindows.has(key)) return this.modelContextWindows.get(key) ?? null
    return null
  }

  onAssistantStream(listener: (sessionId: string, frame: NativeAssistantStreamFrame) => void): () => void {
    this.streamListeners.add(listener)
    return () => { this.streamListeners.delete(listener) }
  }

  emitAssistantStream(sessionId: string, frame: NativeAssistantStreamFrame): void {
    for (const listener of this.streamListeners) listener(sessionId, frame)
  }

  pushSessionEvent(sessionId: string, type: string, data: Record<string, unknown>, time = Date.now()): NativeSessionEvent {
    const session = this.require(sessionId)
    pushEvent(session, type, data, time)
    return session.events.at(-1)!
  }

  async answerUserQuestion(input: { readonly sessionId: string, readonly callId: string, readonly answers: Record<string, unknown> }): Promise<void> {
    this.require(input.sessionId)
    this.answeredQuestions.push({ sessionId: input.sessionId, callId: input.callId, answers: { ...input.answers } })
  }

  async answerLiveApproval(input: { readonly sessionId: string, readonly approvalId: string, readonly decision: 'allow' | 'deny' }): Promise<'resolved' | 'not_live'> {
    const entry = this.liveApprovals.get(input.approvalId)
    if (entry === undefined || entry.sessionId !== input.sessionId) return 'not_live'
    this.liveApprovals.delete(input.approvalId)
    this.approvalDecisions.push({ sessionId: input.sessionId, approvalId: input.approvalId, decision: input.decision })
    return 'resolved'
  }

  listLiveApprovalIds(sessionId?: string): readonly string[] {
    return [...this.liveApprovals.entries()]
      .filter(([, entry]) => sessionId === undefined || entry.sessionId === sessionId)
      .map(([id]) => id)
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
        if (input.mode !== 'steer') {
          session.turn += 1
          pushEvent(session, 'turn/start', { turn: session.turn })
        }
        pushEvent(session, 'user/message', { id: input.requestId, role: 'user', source: { kind: 'user', rpcId: input.requestId }, content: [{ type: 'text', text: input.text }] })
      } else {
        session.queue.push({ itemId: input.requestId, target: 'next-turn', text: input.text, version: session.seq })
        pushEvent(session, 'agent/inbox/spliced', { target: 'next-turn', start: session.queue.length - 1, removedCount: 0, inserted: [{ id: input.requestId }] })
      }
    }
    return { accepted: true as const, receiptRef: `native:${input.sessionId}:${input.requestId}` }
  }

  async lookupRequest(sessionId: string, nativeRequestId: string): Promise<NativeRequestLookup> {
    if (this.unknownLookup) return { kind: 'unknown' }
    const session = this.sessions.get(sessionId)
    if (session === undefined) return { kind: 'unknown' }
    if (session.prompts.includes(nativeRequestId)) return { kind: 'accepted', receiptRef: `native:${sessionId}:${nativeRequestId}` }
    return { kind: 'absent', evidence: `session log has no rpcId ${nativeRequestId}` }
  }

  async lookupInboxRequest(sessionId: string, nativeRequestId: string): Promise<NativeInboxRequest> {
    const receipt = await this.lookupRequest(sessionId, nativeRequestId)
    if (receipt.kind !== 'accepted') return { kind: receipt.kind }
    const item = this.listQueue(sessionId).find(entry => entry.itemId === nativeRequestId)
    if (item !== undefined) return { kind: 'queued', itemId: item.itemId, version: item.version, receiptRef: receipt.receiptRef }
    return { kind: this.removedQueueItems.has(nativeRequestId) ? 'removed' : 'claimed', receiptRef: receipt.receiptRef }
  }

  async cancelTurn(sessionId: string, turn: number) {
    const session = this.sessions.get(sessionId)
    if (session === undefined || session.status !== 'running') return 'idle' as const
    if (session.turn !== turn) return 'mismatch' as const
    session.status = 'idle'
    pushEvent(session, 'turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    this.cancelled.push({ sessionId, turn })
    return 'cancellation_requested' as const
  }

  listQueue(sessionId: string) { return [...this.require(sessionId).queue] }

  async editQueueItem(sessionId: string, itemId: string, expectedVersion: number, text: string) {
    const session = this.require(sessionId)
    const item = session.queue.find(entry => entry.itemId === itemId)
    if (item === undefined) throw new Error('queued item is no longer pending')
    if (item.version !== expectedVersion) throw new Error('queue item version conflict')
    session.seq += 1
    session.queue = session.queue.map(entry => (entry.itemId === itemId ? { ...entry, text, version: session.seq } : entry))
    return session.seq
  }

  async removeQueueItem(sessionId: string, itemId: string, expectedVersion: number) {
    const session = this.require(sessionId)
    const item = session.queue.find(entry => entry.itemId === itemId)
    if (item === undefined) throw new Error('queued item is no longer pending')
    if (item.version !== expectedVersion) throw new Error('queue item version conflict')
    session.queue = session.queue.filter(entry => entry.itemId !== itemId)
    this.removedQueueItems.add(itemId)
    pushEvent(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  }

  async search(query: string) {
    const hits: NativeSearchHit[] = []
    for (const [sessionId, session] of this.sessions) {
      for (const message of session.messages) {
        if (message.text.includes(query)) hits.push({ sessionId, messageId: message.messageId, excerpt: message.text })
      }
    }
    return hits
  }

  async stopSession(sessionId: string) {
    if (this.unknownStop) return { kind: 'unknown' as const }
    const session = this.sessions.get(sessionId)
    if (session !== undefined) {
      if (session.status === 'running') {
        pushEvent(session, 'turn/end', { turn: session.turn, reason: { kind: 'aborted', reason: { kind: 'user' } } })
      }
      if (session.queue.length > 0) {
        pushEvent(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: session.queue.length, inserted: [] })
      }
      session.status = 'idle'
      session.queue = []
    }
    return { kind: 'accepted' as const, receiptRef: `stopped:${sessionId}` }
  }

  async deletePrivateAttachments(sessionId: string) { return { kind: 'accepted' as const, receiptRef: `attachments:${sessionId}` } }

  async deletePrivateSession(sessionId: string) {
    this.sessions.delete(sessionId)
    if (this.unknownDispose) return { kind: 'unknown' as const }
    return { kind: 'accepted' as const, receiptRef: `deleted:${sessionId}` }
  }

  listRunningSessions() { return [...this.sessions].filter(([, session]) => session.status === 'running').map(([id]) => id) }

  agentStatus(sessionId: string) {
    const session = this.sessions.get(sessionId)
    return session === undefined ? 'missing' as const : session.status
  }

  currentTurn(sessionId: string) {
    const session = this.sessions.get(sessionId)
    return session === undefined || session.status !== 'running' ? null : session.turn
  }

  claim(sessionId: string, itemId: string) {
    const session = this.require(sessionId)
    const before = session.queue.length
    session.queue = session.queue.filter(entry => entry.itemId !== itemId)
    if (session.queue.length < before) {
      pushEvent(session, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: before - session.queue.length, inserted: [] })
    }
  }

  completeTurn(sessionId: string): number {
    const session = this.require(sessionId)
    session.status = 'idle'
    pushEvent(session, 'turn/end', { turn: session.turn, reason: { kind: 'completed' } })
    return session.events.length - 1
  }

  addLiveApproval(approvalId: string, sessionId: string): void {
    this.require(sessionId)
    this.liveApprovals.set(approvalId, { sessionId })
  }

  startTool(sessionId: string, callId: string, name: string): void {
    pushEvent(this.require(sessionId), 'tool/call', { callId, name })
  }

  endTool(sessionId: string, callId: string): void {
    pushEvent(this.require(sessionId), 'tool/result', { callId, message: { toolCallId: callId } })
  }

  private require(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw new Error(`session ${sessionId} missing`)
    return session
  }
}

function freshSession(cwd: string | null, presetId: string | null, permissionMode: string, writableRoots: string[]): FakeSession {
  return { queue: [], status: 'idle', turn: 0, prompts: [], messages: [], cwd, seq: 0, presetId, permissionMode, writableRoots, events: [] }
}

function pushEvent(session: FakeSession, type: string, data: Record<string, unknown>, time = Date.now()): void {
  session.events.push({ seq: session.events.length, time, type, data })
}
