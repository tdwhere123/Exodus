import { lstatSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type AgentHandle, type AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { buildForkSeed, SessionLogOffset, SessionSeq, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { denied, invalid } from './errors.ts'
import { extractMessage, lookupRpc, nativeEvents } from './native-events.ts'
import { runTrustedNative, type NativeQueueItem, type NativeRuntime, type NativeSearchHit } from './native-runtime.ts'
import { enforceWorkerSandbox } from './worker-preset.ts'

type TextPart = { type?: unknown, text?: unknown }
type ApprovalBridge = {
  readonly pending: Map<string, { readonly sessionId: string, resolve: (outcome: ApprovalOutcome) => void }>
}

const approvalBridges = new WeakMap<Context, ApprovalBridge>()
const forkHandlesByCtx = new WeakMap<Context, Map<string, AgentHandle>>()

async function durableQueueMutation(ctx: Context): Promise<void> {
  try { await ctx.sessionPersistence.flush() }
  catch (cause) {
    // The splice already happened: a flush failure is not proof of non-mutation.
    throw new Error('queue mutation durability is unknown; reconcile native Inbox before retry', { cause })
  }
}

export function createLiveNative(ctx: Context): NativeRuntime {
  const bridge = ensureApprovalBridge(ctx)
  const forkHandles = ensureForkHandles(ctx)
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

    async createWorkerSession(input) {
      const created = await runTrustedNative(`create-worker:${input.sessionId}`, () => ctx.sessionController.create({
        ...(input.cwd === null ? {} : { cwd: input.cwd }),
        sessionId: sessionId(input.sessionId),
        agentPreset: input.presetId,
      })) as { sessionId: string, agentPreset?: string }
      if (created.sessionId !== input.sessionId) throw new Error('native Worker Session creation identity conflict')
      const agent = ctx.agents.get(sessionId(created.sessionId))
      if (agent === undefined) throw new Error('native Worker Agent is missing after creation')
      const activePreset = ctx.get('agentPresets')?.presetForSession(agent.session)
        ?? ctx.get('agentPresets')?.composedPreset(agent.ctx) ?? created.agentPreset
      if (activePreset !== input.presetId) {
        throw new Error(`native Worker preset mismatch: expected "${input.presetId}", got "${String(activePreset)}"`)
      }
      const sandbox = enforceWorkerSandbox(ctx, created.sessionId, input.cwd, input.writableRoots)
      await ctx.sessionPersistence.flush()
      return { sessionId: created.sessionId, presetId: activePreset, permissionMode: sandbox.permissionMode }
    },

    async createForkSession(input) {
      const owner = ctx.exodusSessionOwnership
      const events = await nativeEvents(ctx, input.sourceSessionId)
      if (!Number.isSafeInteger(input.cutSeq) || input.cutSeq < 0 || input.cutSeq >= events.length || events[input.cutSeq]?.seq !== input.cutSeq) {
        throw invalid(`fork cut seq ${String(input.cutSeq)} does not exist in "${input.sourceSessionId}"`)
      }
      const seed = buildForkSeed(events, SessionSeq(input.cutSeq))
      const presetId = await resolveSourcePreset(ctx, input.sourceSessionId)
      const presets = ctx.get('agentPresets')
      const agentOptions = fallbackAgentOptions(ctx)
      const admit = () => {
        owner?.gate(input.childSessionId, 'create')
        input.admit(events)
      }
      const unfence = owner?.forkSeedGate(input.childSessionId, admit)
      const handle = await runTrustedNative(`fork:${input.childSessionId}`, () => {
        admit()
        return ctx.agents.create({
        sessionId: sessionId(input.childSessionId),
        seed,
        inheritedEventCount: SessionLogOffset(input.cutSeq + 1),
        meta: {
          ...(input.cwd === null ? {} : { cwd: input.cwd }),
          parentSession: sessionId(input.sourceSessionId),
          isSeeded: true,
          ...(presetId === undefined ? {} : { agentPreset: presetId }),
        },
        ...(agentOptions === undefined ? {} : { agentOptions }),
        setup: async (agentCtx, agent) => {
          installModelSelection(agentCtx)
          if (presetId !== undefined && presets !== undefined) await presets.mount(agentCtx, presetId)
          registerForkWritableRoots(ctx, agentCtx, agent.session, input.writableRoots)
        },
      }).finally(unfence)
      })
      forkHandles.set(input.childSessionId, handle)
      await ctx.sessionPersistence.flush()
      return { sessionId: handle.agent.id, inheritedEventCount: input.cutSeq + 1 }
    },

    async readSessionEvents(sessionIdValue) {
      const events = await nativeEvents(ctx, sessionIdValue)
      return events.map(event => ({
        seq: Number(event.seq),
        type: event.type,
        data: (typeof event.data === 'object' && event.data !== null ? event.data : {}) as Record<string, unknown>,
      }))
    },

    async answerUserQuestion(input) {
      const userQuestions = ctx.get('userQuestions')
      if (userQuestions === undefined) throw denied('userQuestions service is unavailable')
      const agent = ctx.agents.get(sessionId(input.sessionId))
      if (agent === undefined) throw denied(`session "${input.sessionId}" is not live`)
      const batch = toUserQuestionAnswer(input.answers)
      await runTrustedNative(`question:${input.sessionId}:${input.callId}`, async () => {
        if (!userQuestions.answer(agent, brandString<ToolCallId>(input.callId), batch)) {
          throw denied(`question "${input.callId}" is no longer pending`)
        }
      })
      await durableQueueMutation(ctx)
    },

    async answerLiveApproval(input) {
      const pending = bridge.pending.get(input.approvalId)
      if (pending === undefined || pending.sessionId !== input.sessionId) return 'not_live'
      bridge.pending.delete(input.approvalId)
      pending.resolve(input.decision === 'allow' ? 'allowed-once' : 'rejected')
      return 'resolved'
    },

    listLiveApprovalIds(sessionIdValue) {
      return [...bridge.pending.entries()]
        .filter(([, entry]) => sessionIdValue === undefined || entry.sessionId === sessionIdValue)
        .map(([id]) => id)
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
      await runTrustedNative(`stop:${id}`, async () => ctx.sessionController.cancel({ sessionId: id, turn }))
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
        sessionId: id, itemId: itemId as never, ifVersion: expectedVersion,
        action: { kind: 'edit', content: [{ type: 'text', text }] },
      } as never)
      await durableQueueMutation(ctx)
      return queueItemVersion(ctx, sessionIdValue, itemId)
    },

    async removeQueueItem(sessionIdValue, itemId, expectedVersion) {
      const current = queueItemVersion(ctx, sessionIdValue, itemId)
      if (current !== expectedVersion) throw new Error('queue item version conflict')
      await ctx.sessionController.updateQueue({
        sessionId: sessionId(sessionIdValue), itemId: itemId as never, ifVersion: expectedVersion,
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
          hits.push({ sessionId: id, messageId: extracted.messageId, excerpt: extracted.text.slice(0, 240) })
        }
      }
      return hits
    },

    async stopSession(sessionIdValue) {
      const id = sessionId(sessionIdValue)
      let agent = ctx.agents.get(id)
      if (agent === undefined) {
        const stored = await ctx.sessionPersistence.stat(id)
        if (stored !== undefined) {
          const events = await nativeEvents(ctx, sessionIdValue)
          const pending = events.reduce((count, event) => event.type === 'agent/inbox/spliced'
            ? count + event.data.inserted.length - (event.data.removedCount ?? 0) : count, 0)
          if (currentTurnOf(events) !== null) return { kind: 'unknown' }
          if (pending > 0) {
            // Resolve repairs native history and leaves FIFO idle. Only resumePending wakes it.
            const resolved = await ctx.sessionController.resolveAgent(id)
            if ('error' in resolved) return { kind: 'unknown' }
            agent = resolved.agent
          }
        }
        agent ??= ctx.agents.get(id)
      }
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
      if (typeof persistence.delete !== 'function') return { kind: 'unknown' }
      try {
        const forkHandle = forkHandles.get(sessionIdValue)
        if (forkHandle !== undefined) {
          forkHandles.delete(sessionIdValue)
          await forkHandle.dispose()
        }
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

function ensureForkHandles(ctx: Context): Map<string, AgentHandle> {
  const existing = forkHandlesByCtx.get(ctx)
  if (existing !== undefined) return existing
  const map = new Map<string, AgentHandle>()
  forkHandlesByCtx.set(ctx, map)
  ctx.effect(() => async () => {
    const handles = [...map.values()]
    map.clear()
    await Promise.allSettled(handles.map(handle => handle.dispose()))
  }, 'live-native: forkHandles')
  return map
}

function ensureApprovalBridge(ctx: Context): ApprovalBridge {
  const existing = approvalBridges.get(ctx)
  if (existing !== undefined) return existing
  const bridge: ApprovalBridge = { pending: new Map() }
  approvalBridges.set(ctx, bridge)
  const off = ctx.on('approval/request', async (req, next) => {
    const downstream = await next()
    if (downstream !== 'unavailable') return downstream
    const approvalId = latestOpenApprovalId(req.agent.session.snapshotEvents(), req.toolName, req.callId)
    if (approvalId === undefined || req.signal?.aborted) return req.signal?.aborted ? 'cancelled' : 'unavailable'
    return new Promise<ApprovalOutcome>((resolve) => {
      const settle = (outcome: ApprovalOutcome) => {
        bridge.pending.delete(approvalId)
        req.signal?.removeEventListener('abort', onAbort)
        resolve(outcome)
      }
      const onAbort = () => settle('cancelled')
      bridge.pending.set(approvalId, { sessionId: req.agent.session.id, resolve: settle })
      req.signal?.addEventListener('abort', onAbort, { once: true })
    })
  })
  ctx.effect(() => () => {
    off()
    for (const entry of bridge.pending.values()) entry.resolve('cancelled')
    bridge.pending.clear()
  }, 'live-native: approvalBridge')
  return bridge
}

function latestOpenApprovalId(events: readonly SessionEvent[], toolName: string, callId?: ToolCallId): string | undefined {
  const decided = new Set<string>()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type === 'approval/decided') decided.add(String(event.data.id))
    else if (event.type === 'approval/asked' && !decided.has(String(event.data.id))) {
      if (event.data.toolName === toolName && (callId === undefined || event.data.callId === callId)) {
        return String(event.data.id)
      }
    }
  }
  return undefined
}

async function resolveSourcePreset(ctx: Context, sourceSessionId: string): Promise<string | undefined> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return undefined
  const live = ctx.agents.get(sessionId(sourceSessionId))
  if (live !== undefined) return presets.presetForSession(live.session) ?? presets.defaultId
  const handle = await ctx.sessionPersistence.open(sessionId(sourceSessionId), 'read')
  try { return handle.header.agentPreset ?? presets.defaultId } finally { await handle.close() }
}

function fallbackAgentOptions(ctx: Context): AgentOptions | undefined {
  const defaults = ctx.get('agentDefaultModel') as {
    currentSelection(): { provider: string, model: string, reasoningEffort?: string }
  } | undefined
  if (defaults === undefined) return undefined
  return {
    get provider() { return defaults.currentSelection().provider },
    get model() { return defaults.currentSelection().model },
    get reasoningEffort() {
      const effort = defaults.currentSelection().reasoningEffort
      return effort === undefined ? undefined : brandString<ReasoningEffortId>(effort)
    },
  }
}

function registerForkWritableRoots(ctx: Context, agentCtx: Context, session: AgentHandle['agent']['session'], roots: readonly string[]): void {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  if (sandboxPolicy === undefined) return
  for (const root of roots) {
    if (isVerifiedDirectoryPath(root)) {
      agentCtx.effect(() => sandboxPolicy.registerWritableRoot(session, root), 'fork.writableRoot')
    }
  }
}

function isVerifiedDirectoryPath(root: string): boolean {
  if (!isAbsolute(root) || root.includes('\0')) return false
  try {
    const stat = lstatSync(root)
    return !stat.isSymbolicLink() && stat.isDirectory()
  } catch { return false }
}

function toUserQuestionAnswer(raw: Record<string, unknown>): AskUserQuestionAnswer {
  if (Array.isArray(raw.answers)) {
    return {
      answers: raw.answers.map((item) => {
        const entry = item as { id?: unknown, selected?: unknown, custom?: unknown }
        if (typeof entry.id !== 'string' || !Array.isArray(entry.selected)) {
          throw invalid('user question answer item requires id and selected[]')
        }
        return { id: entry.id, selected: entry.selected.map(String), ...(typeof entry.custom === 'string' ? { custom: entry.custom } : {}) }
      }),
    }
  }
  return {
    answers: Object.entries(raw).map(([id, value]) => {
      if (Array.isArray(value)) return { id, selected: value.map(String) }
      if (typeof value === 'string') return { id, selected: [], custom: value }
      if (typeof value === 'object' && value !== null) {
        const entry = value as { selected?: unknown, custom?: unknown }
        return {
          id,
          selected: Array.isArray(entry.selected) ? entry.selected.map(String) : [],
          ...(typeof entry.custom === 'string' ? { custom: entry.custom } : {}),
        }
      }
      return { id, selected: [], custom: String(value) }
    }),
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

function sessionId(value: string): SessionId { return brandString<SessionId>(value) }

function item(message: { id: string, content: readonly TextPart[] }, target: NativeQueueItem['target'], version: number): NativeQueueItem {
  return { itemId: message.id, target, text: textOf(message.content), version }
}

function textOf(content: readonly TextPart[]): string {
  return content.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text as string).join('')
}

function queueVersions(events: readonly { type: string, seq: number, data: unknown }[]): Map<string, number> {
  const versions = new Map<string, number>()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    for (const message of (event.data as { inserted?: { id?: string }[] }).inserted ?? []) {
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
