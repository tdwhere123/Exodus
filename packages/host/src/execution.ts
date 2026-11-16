import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { FrozenSendSnapshot } from '@exodus/protocol'
import { listBindings, managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import { trustedRequestId, type NativeRuntime } from './native-runtime.ts'
import { bindTurnSnapshot, installResourcePolicy, recheckClaim, recheckHistoryAccess, snapshotForNativeRequest, turnSnapshot } from './send.ts'
import { sessionOwnership } from './session-ownership.ts'
import type { HostStore } from './store.ts'

/** Root composition installs stable identities before the unloadable business plugin. */
export function prepareHostComposition(ctx: Context): void {
  sessionOwnership(ctx)
  if (ctx.get('agentInboxAdmission') === undefined) ctx.provide('agentInboxAdmission', { beforeClaim() {}, check() {} })
  if (ctx.get('agentWorkingDirectory') === undefined) ctx.provide('agentWorkingDirectory', { resolve() { return undefined } })
  if (ctx.get('agentTurnSelection') === undefined) ctx.provide('agentTurnSelection', { async resolve() { return undefined } })
}

/** Native shared mutation/Step seams, retained fail-closed across Host unload. */
export function installExecution(ctx: Context, store: HostStore, native: NativeRuntime, currentRoot: () => string | undefined): () => void {
  installResourcePolicy(store, currentRoot)
  const authority = sessionOwnership(ctx)
  authority.attach(store)
  let online = true
  const owned = new Set(listBindings(store).map(binding => binding.dshSessionId))
  function binding(id: string) {
    if (!online) {
      if (owned.has(id)) throw denied('managed Session owner is offline')
      return undefined
    }
    const found = managedBindingBySession(store, id)
    if (found !== undefined) owned.add(id)
    return found
  }
  function admit(session: Session) {
    authority.assertNoCopiedHistory(session)
    const found = binding(session.id)
    if (found === undefined) {
      if (authority.managed(session.id)) throw denied('managed Session binding is not ready')
      return undefined
    }
    if (found.status !== 'active') throw denied('managed binding is closed')
    if (found.botId === null) throw denied('binding is owned by an inactive work consumer')
    requireActiveBot(store, found.botId)
    if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
    return found
  }
  function active(session: Session): FrozenSendSnapshot | undefined {
    if (binding(session.id) === undefined) return undefined
    const turn = native.currentTurn(session.id)
    return turn === null ? undefined : turnSnapshot(store, session.id, turn)
  }
  const admission: NonNullable<Context['agentInboxAdmission']> = {
    beforeClaim(session) { admit(session) },
    check(session, target, inserted) {
      if (inserted.length === 0) return
      const found = admit(session)
      if (found === undefined) return
      if (trustedRequestId() === undefined) throw denied('managed input requires trusted Host admission')
      for (const message of inserted) {
        const rpc = message.source?.rpcId
        if (rpc !== undefined) authority.remember(rpc)
        const request = rpc === undefined ? undefined : snapshotForNativeRequest(store, rpc)
        if (request === undefined || request.snapshot.bindingId !== found.bindingId) {
          throw denied('input has no frozen request for this binding')
        }
        if ((request.snapshot.steerTargetTurn !== undefined || target === 'next-step')
          && (target !== 'next-step' || request.snapshot.steerTargetTurn === undefined
            || request.snapshot.steerTargetTurn !== native.currentTurn(session.id))) {
          throw new RemoteError('session/steer-unavailable', 'Steer target Turn is no longer current', { itemId: message.id as never })
        }
      }
    },
  }
  expose(ctx, 'agentInboxAdmission', admission)
  const selection: NonNullable<Context['agentTurnSelection']> = {
    async resolve(input) {
      const found = admit(input.agent.session as Session)
      if (found === undefined) return undefined
      let snapshot = turnSnapshot(store, input.agent.session.id, input.turn)
      if (snapshot === undefined) {
        // claim(next-turn) puts exactly its FIFO Turn owner last, after next-step inputs.
        const rpc = input.claimed.at(-1)?.source?.rpcId
        const request = rpc === undefined ? undefined : snapshotForNativeRequest(store, rpc)
        if (request === undefined || request.snapshot.bindingId !== found.bindingId
          || request.snapshot.steerTargetTurn !== undefined) throw denied('managed Turn has no frozen owner')
        snapshot = bindTurnSnapshot(store, input.agent.session.id, input.turn, request.requestId, request.snapshot)
      }
      recheckClaim(store, snapshot, found.botId)
      recheckHistoryAccess(store, input.agent.session.id)
      // No Provider/tool effect may precede durable Inbox acceptance.
      await ctx.sessionPersistence.flush()
      admit(input.agent.session as Session)
      recheckClaim(store, snapshot, found.botId)
      recheckHistoryAccess(store, input.agent.session.id)
      return { provider: snapshot.providerId, model: snapshot.modelId,
        ...(snapshot.effort === null ? {} : { reasoningEffort: snapshot.effort }) }
    },
  }
  expose(ctx, 'agentTurnSelection', selection)
  const directory: NonNullable<Context['agentWorkingDirectory']> = {
    resolve(session) {
      if (binding(session.id) === undefined) return undefined
      const snapshot = active(session)
      if (snapshot !== undefined) recheckClaim(store, snapshot, managedBindingBySession(store, session.id)?.botId ?? null)
      return { cwd: snapshot?.cwd ?? null }
    },
  }
  expose(ctx, 'agentWorkingDirectory', directory)
  const uncontext = ctx.systemPrompt.context({
    name: 'exodus:frozen-resources', order: 500, required: true, interpolate: false,
    text(context) {
      if (context.agent === undefined) return ''
      const snapshot = active(context.agent.session)
      if (snapshot === undefined) return ''
      const found = admit(context.agent.session)
      if (found === undefined) return ''
      recheckClaim(store, snapshot, found.botId)
      recheckHistoryAccess(store, context.agent.session.id)
      return snapshot.fileRefs.map(ref => `File reference ${JSON.stringify(ref.path)} (sha256 ${ref.version}):\n${readFileSync(ref.path, 'utf8')}`).join('\n\n')
    },
  })
  const unretry = ctx.on('agent/request-error', async (payload, next) => {
    const found = admit(payload.agent.session)
    if (found === undefined) return next()
    const snapshot = active(payload.agent.session)
    if (snapshot === undefined) return undefined
    recheckClaim(store, snapshot, found.botId)
    recheckHistoryAccess(store, payload.agent.session.id)
    if (!['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'].includes(payload.failure.code)) return undefined
    const retries = payload.agent.session.snapshotEvents().filter(event => String(event.type) === 'llm/retry'
      && (event.data as unknown as { turn?: number }).turn === payload.turn).length
    if (retries >= 3) return undefined
    const result = await next()
    if (result?.kind === 'retry') {
      await ctx.sessionPersistence.flush()
      admit(payload.agent.session)
      recheckClaim(store, snapshot, found.botId)
      recheckHistoryAccess(store, payload.agent.session.id)
    }
    return result
  }, { prepend: true })
  return () => {
    for (const entry of listBindings(store)) owned.add(entry.dshSessionId)
    online = false
    authority.detach(store)
    uncontext()
    unretry()
    for (const id of owned) ctx.agents.get(id as never)?.cancel({ kind: 'disposed' }, { keepInbox: true })
  }
}

/** Composition-owned service identities survive a business plugin's unload. */
function expose(ctx: Context, name: string, value: object): void {
  const existing = ctx.get(name)
  if (existing === undefined) ctx.provide(name, value)
  else Object.assign(existing, value)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentInboxAdmission?: {
      beforeClaim(session: Session): void
      check(session: Session, target: string, inserted: readonly { id: string, source?: { rpcId?: string } }[]): void
    }
    agentWorkingDirectory?: { resolve(session: Session): { cwd: string | null } | undefined }
  }
}
