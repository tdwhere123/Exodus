import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { buildForkSeed, SessionLogOffset, SessionSeq, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-skill'
import type { ModelEntry } from '@exodus/protocol'
import { denied, invalid } from './errors.ts'
import {
  collectAttachmentIds,
  ensureApprovalBridge,
  ensureForkHandles,
  fallbackAgentOptions,
  registerForkWritableRoots,
  resolveSourcePreset,
  toUserQuestionAnswer,
} from './live-native-helpers.ts'
import { extractMessage, lookupInboxRpc, lookupRpc, nativeEvents } from './native-events.ts'
import {
  runTrustedNative,
  type NativeAssistantStreamFrame,
  type NativeQueueItem,
  type NativeRuntime,
  type NativeSearchHit,
} from './native-runtime.ts'
import { enforceWorkerSandbox } from './worker-preset.ts'

type TextPart = { type?: unknown, text?: unknown }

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
        time: event.time,
        type: event.type,
        data: (typeof event.data === 'object' && event.data !== null ? event.data : {}) as Record<string, unknown>,
      }))
    },

    listProviders: () => ctx.llm.listProviders(),

    listConfigurableProviders: () => ctx.llm.listConfigurableProviders(),

    async listSkills(cwd) {
      const skills = ctx.get('skills')
      if (skills === undefined) throw denied('native Skill registry is unavailable')
      return (await skills.list({ cwd: cwd ?? undefined }))
        .filter(skill => skill.invocation.modelInvocable)
        .map(({ name, description, source }) => ({ name, description, source }))
    },

    async isSkillLoadable(cwd, name) {
      const skills = ctx.get('skills')
      if (skills === undefined) throw denied('native Skill registry is unavailable')
      const selected = await skills.get(name, { cwd: cwd ?? undefined })
      return selected?.invocation.modelInvocable === true
    },

    async listModelCatalog() {
      const entries: ModelEntry[] = []
      for (const provider of ctx.llm.listProviders()) {
        const models = await ctx.llm.listModels(provider.id)
        for (const model of models) {
          const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
          entries.push({
            providerId: provider.id,
            modelId: model.id,
            efforts: resolved.reasoning?.efforts.map(effort => String(effort.id)) ?? [],
            defaultEffort: resolved.reasoning?.defaultEffort === undefined ? null : String(resolved.reasoning.defaultEffort),
          })
        }
      }
      return entries
    },

    async resolveModelContextWindow(providerId, modelId) {
      try {
        const info = await ctx.llm.resolveModelInfo(providerId, modelId)
        const window = info.context?.contextWindow
        return typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null
      } catch {
        return null
      }
    },

    onAssistantStream(listener) {
      return ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (frame.type === 'start') {
          listener(agent.session.id, {
            type: 'start', attemptId: String(frame.attemptId), revision: frame.revision,
            turn: frame.turn, step: frame.step,
          })
        } else if (frame.type === 'chunk') {
          listener(agent.session.id, {
            type: 'chunk', attemptId: String(frame.attemptId), revision: frame.revision,
            index: frame.index, time: frame.time, chunk: frame.chunk as unknown as Record<string, unknown>,
          })
        } else {
          listener(agent.session.id, {
            type: 'end', attemptId: String(frame.attemptId), revision: frame.revision, index: frame.index,
            outcome: frame.outcome.kind === 'committed'
              ? { kind: 'committed', eventType: frame.outcome.eventType, seq: Number(frame.outcome.seq) }
              : { kind: 'abandoned' },
          })
        }
      })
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

    lookupInboxRequest(sessionIdValue, nativeRequestId) {
      return lookupInboxRpc(ctx, sessionIdValue, nativeRequestId)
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
