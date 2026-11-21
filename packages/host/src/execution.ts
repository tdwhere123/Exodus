import { randomUUID } from 'node:crypto'
import { parse } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { isTerminalWorkAttemptStatus, isTerminalWorkItemStatus, type ContextAuthorizationPort, type FrozenSendSnapshot, type SessionBinding } from '@exodus/protocol'
import { EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME, EXODUS_MEMORY_RECALL_TOOL_NAME } from './alaya-dsh-tools.ts'
import { readDelegatedWorkExcerpts } from './alaya-work-delegation.ts'
import { listBindings, managedBindingBySession } from './bindings.ts'
import { assertSkillToolAllowed, enforcePreStepSkillPolicy, shouldMaskSkillTool } from './bot-skills.ts'
import { CHARTER_TOOLS } from './charters.ts'
import { denied } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import { mountApprovalRecheck } from './native-owner-approval.ts'
import { resolveSendCwd } from './path.ts'
import { trustedRequestId, type NativeRuntime } from './native-runtime.ts'
import { captureRoomProviderDelivery, type RoomRequestContext } from './room-context-delivery.ts'
import { collectRoomHistoryDependencies, prepareAuthorizedRoomContext } from './room-context-sync.ts'
import { roomTurnWasRevoked } from './room-stream-projection.ts'
import { requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import { installResourcePolicy, recheckClaim, recheckHistoryAccess, snapshotForNativeRequest } from './send.ts'
import { bindTurnSnapshot, latestTurnBinding, turnSnapshot } from './turn-bindings.ts'
import { sessionOwnership } from './session-ownership.ts'
import type { HostStore } from './store.ts'
import { attemptAuthority, compareAttemptAuthority, type WorkTurns } from './work-item-queries.ts'
import { beginWorkTurn, findAttemptForSession, getWorkItem, reserveWorkRetry } from './work-items.ts'
import { acquireWriteLease, releaseWriteLease, roomTurnLeaseOwner } from './workspace-write-gate.ts'
import { effectiveWorkspaceRoots } from './workspace-roots-schema.ts'
import { WORKSPACE_NATIVE_TOOLS } from './workspace-native-tools.ts'
import { isPrivateWorkspacePath } from './workspace-private-paths.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'

/** Root composition installs stable identities before the unloadable business plugin. */
export function prepareHostComposition(ctx: Context): void {
  sessionOwnership(ctx)
  if (ctx.get('agentInboxAdmission') === undefined) ctx.provide('agentInboxAdmission', { beforeClaim() {}, check() {} })
  if (ctx.get('agentWorkingDirectory') === undefined) ctx.provide('agentWorkingDirectory', { resolve() { return undefined } })
  if (ctx.get('agentTurnSelection') === undefined) ctx.provide('agentTurnSelection', { async resolve() { return undefined } })
}

export type RoomContextHook = {
  getPort(): ContextAuthorizationPort | undefined
  isInjectionEnabled(): boolean
}

/** Native shared mutation/Step seams, retained fail-closed across Host unload. */
export function installExecution(
  ctx: Context, store: HostStore, native: NativeRuntime, currentRoot: () => string | undefined,
  turns: WorkTurns, roomContext?: RoomContextHook,
) {
  installResourcePolicy(store, currentRoot)
  const authority = sessionOwnership(ctx)
  authority.attach(store)
  let online = true
  const owned = new Set(listBindings(store).map(binding => binding.dshSessionId))
  const roomRequests = new WeakMap<AbortSignal, RoomRequestContext>()
  const assembledRoomRequests = new WeakMap<AbortSignal, RoomRequestContext>()
  function binding(id: string) {
    if (!online) {
      if (owned.has(id)) throw denied('managed Session owner is offline')
      return undefined
    }
    const found = managedBindingBySession(store, id)
    if (found !== undefined) owned.add(id)
    return found
  }
  function admit(session: Session, queueingNextTurn = false) {
    authority.assertNoCopiedHistory(session)
    const found = binding(session.id)
    if (found === undefined) {
      if (authority.managed(session.id)) throw denied('managed Session binding is not ready')
      return undefined
    }
    if (found.status !== 'active') throw denied('managed binding is closed')
    if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
    if (found.kind === 'room_member') {
      const turn = queueingNextTurn ? null : native.currentTurn(session.id)
      admitRoomBinding(store, found, turn === null ? undefined : turnSnapshot(store, session.id, turn))
      if (turn !== null && roomTurnWasRevoked(store, found.bindingId, turn)) throw denied('Room Turn publication was revoked')
    }
    const current = admitWorkBinding(store, found)
    const admitted = turns.get(session.id)
    if (admitted !== undefined && !compareAttemptAuthority(store, admitted.authority)) throw denied('stale attempt authority')
    return { found, current }
  }
  function active(session: Session): FrozenSendSnapshot | undefined {
    const turn = native.currentTurn(session.id)
    return turn === null ? undefined : turnSnapshot(store, session.id, turn)
  }
  const writableRoots = new Map<Session, { cwd: string, release: () => void }>()
  function releaseWritableRoot(session: Session): void {
    writableRoots.get(session)?.release()
    writableRoots.delete(session)
  }
  function syncWritableRoot(session: Session, cwd: string | null): void {
    if (writableRoots.get(session)?.cwd === cwd) return
    releaseWritableRoot(session)
    if (cwd === null || isPrivateWorkspacePath(store, cwd, cwd)) return
    const sandbox = ctx.get('sandboxPolicy')
    if (sandbox === undefined) return
    try { resolveSendCwd(effectiveWorkspaceRoots(store, currentRoot()), cwd) } catch { return }
    writableRoots.set(session, { cwd, release: sandbox.registerWritableRoot(session, cwd) })
  }
  function syncBindingWritableRoot(session: Session): void {
    const found = binding(session.id)
    if (found?.status !== 'active') { releaseWritableRoot(session); return }
    const snapshot = active(session)
    syncWritableRoot(session, snapshot === undefined ? found.cwd : snapshot.cwd)
  }
  const unsessionCreated = ctx.on('session/created', syncBindingWritableRoot, { global: true })
  const unsessionDisposed = ctx.on('session/disposed', releaseWritableRoot, { global: true })
  for (const agent of ctx.agents.list()) syncBindingWritableRoot(agent.session)
  const unapproval = mountApprovalRecheck(ctx, session => {
    if (admit(session) === undefined) throw denied('managed tool approval requires an active binding')
  })
  const admission: NonNullable<Context['agentInboxAdmission']> = {
    beforeClaim(session) {
      const admitted = admit(session)
      if (admitted?.found.kind !== 'room_member' || active(session) !== undefined) return
      if (store.db.prepare('SELECT 1 FROM alaya_room_clean_sessions WHERE binding_id = ?').get(admitted.found.bindingId)) {
        throw denied('Room binding requires a clean Session')
      }
      const source = ctx.agents.get(session.id)?.inbox.nextTurn[0]?.source
      if (source !== undefined && 'rpcId' in source && store.db.prepare(`SELECT 1 FROM outbox
        WHERE dsh_session_id = ? AND native_request_id = ? AND room_cancel_requested = 1`).get(session.id, source.rpcId)) {
        throw denied('Room Inbox cancellation is pending')
      }
    },
    check(session, target, inserted) {
      if (inserted.length === 0) return
      const admitted = admit(session, target === 'next-turn')
      if (admitted === undefined) return
      const { found } = admitted
      const trusted = trustedRequestId()
      if (trusted === undefined) throw denied('managed input requires trusted Host admission')
      for (const message of inserted) {
        if (message.source?.kind === 'user-question-reply' && trusted === `question:${session.id}:${message.source.callId}`) continue
        const rpc = message.source?.rpcId
        if (rpc !== undefined) authority.remember(rpc)
        const request = rpc === undefined ? undefined : snapshotForNativeRequest(store, session.id, rpc)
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
  const toolMasks = new Map<string, { key: string, release: () => void }>()
  const syncToolMasks = (session: Session, binding: SessionBinding, cwd: string | null): void => {
    const agent = ctx.agents.get(session.id)
    if (agent === undefined) return
    const deny = [
      ...(shouldMaskSkillTool(store, binding, cwd !== null) ? ['skill'] : []),
      ...(cwd === null ? WORKSPACE_NATIVE_TOOLS : []),
      ...(binding.kind === 'ephemeral_worker' ? CHARTER_TOOLS : []),
    ].filter(name => ctx.tools.get(name) !== undefined)
    const key = deny.join('\0')
    const existing = toolMasks.get(session.id)
    if (existing?.key === key) return
    existing?.release()
    toolMasks.delete(session.id)
    if (deny.length > 0) toolMasks.set(session.id, { key, release: agent.ctx.tools.restrict({ deny }) })
  }
  const selection: NonNullable<Context['agentTurnSelection']> = {
    async resolve(input) {
      const session = input.agent.session as Session
      const admitted = admit(session)
      if (admitted === undefined) return undefined
      const { found, current } = admitted
      if (current !== undefined && turns.get(session.id)?.turn !== input.turn) {
        turns.set(session.id, { turn: input.turn, authority: current, started: false })
      }
      let snapshot = turnSnapshot(store, session.id, input.turn)
      if (snapshot === undefined) {
        // claim(next-turn) puts exactly its FIFO Turn owner last, after next-step inputs.
        const source = input.claimed.at(-1)?.source as { kind: string, rpcId?: string } | undefined
        const request = source?.rpcId !== undefined ? snapshotForNativeRequest(store, session.id, source.rpcId)
          : source?.kind === 'user-question-reply' ? latestTurnBinding(store, session.id) : undefined
        if (request === undefined || request.snapshot.bindingId !== found.bindingId
          || request.snapshot.steerTargetTurn !== undefined) throw denied('managed Turn has no frozen owner')
        snapshot = bindTurnSnapshot(store, session.id, input.turn, request.requestId, request.snapshot)
      }
      recheckClaim(store, snapshot, responsibleBotId(found))
      recheckHistoryAccess(store, session.id, session.snapshotEvents())
      // No Provider/tool effect may precede durable Inbox acceptance.
      await ctx.sessionPersistence.flush()
      admit(session)
      recheckClaim(store, snapshot, responsibleBotId(found))
      recheckHistoryAccess(store, session.id, session.snapshotEvents())
      if (found.kind === 'room_member' && snapshot.cwd !== null) {
        const lease = acquireWriteLease(store, {
          scopePath: snapshot.cwd, ownerKind: 'room_member', ownerId: roomTurnLeaseOwner(session.id, input.turn), leaseEpoch: 1,
        })
        if (!lease.acquired) throw denied(`workspace directory is locked by active writer "${lease.conflictOwnerId}"`)
      }
      syncWritableRoot(session, snapshot.cwd)
      syncToolMasks(session, found, snapshot.cwd)
      return { provider: snapshot.providerId, model: snapshot.modelId,
        ...(snapshot.effort === null ? {} : { reasoningEffort: snapshot.effort }) }
    },
  }
  expose(ctx, 'agentTurnSelection', selection)
  const directory: NonNullable<Context['agentWorkingDirectory']> = {
    resolve(session) {
      const current = binding(session.id)
      if (current === undefined) return undefined
      const snapshot = active(session)
      if (snapshot !== undefined) recheckClaim(store, snapshot, responsibleBotId(current))
      const cwd = snapshot === undefined ? current.cwd : snapshot.cwd
      syncWritableRoot(session, cwd)
      syncToolMasks(session, current, cwd)
      return { cwd }
    },
  }
  expose(ctx, 'agentWorkingDirectory', directory)
  // DSH awaits agent/request before each synchronous context refresh, including same-Step retries.
  const unrequest = ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const config = await next()
    const { session } = agent
    const admitted = admit(session)
    if (admitted?.found.kind !== 'room_member') return config
    const { found } = admitted
    const port = roomContext?.getPort()
    const historyDependencies = collectRoomHistoryDependencies(store, found.bindingId, session.snapshotEvents())
    if (port === undefined && roomContext?.isInjectionEnabled() !== true && historyDependencies.length === 0) return config
    const room = requireActiveRoom(store, found.roomId!)
    const { request_id: reqId } = store.db.prepare('SELECT request_id FROM turn_bindings WHERE dsh_session_id = ? AND turn = ?')
      .get(session.id, turn) as { request_id: string }
    const prepared = await prepareAuthorizedRoomContext(store, {
      binding: found, dshSessionId: session.id, reqId, turn, step, contextAuthorization: port, historyDependencies,
    })
    signal.throwIfAborted()
    roomRequests.set(signal, { ...prepared, binding: found, requestId: reqId, turn, step, roomVersion: room.version, port })
    return config
  }, { prepend: true })
  const uncontext = ctx.systemPrompt.context({
    name: 'exodus:request-context', order: 500, required: true, interpolate: false,
    text(context) {
      if (context.agent === undefined) return ''
      const { session } = context.agent
      const admitted = admit(session)
      if (admitted === undefined) return ''
      const { found } = admitted
      const snapshot = active(session)
      const parts: string[] = []
      if (snapshot !== undefined) {
        const resources = recheckClaim(store, snapshot, responsibleBotId(found))
        recheckHistoryAccess(store, session.id, session.snapshotEvents())
        for (const ref of resources) {
          parts.push(`File reference ${JSON.stringify(ref.path)} (sha256 ${ref.version}):\n${ref.bytes.toString('utf8')}`)
        }
      }
      if (found.kind === 'bot_fork' && found.workItemId !== null && context.signal !== undefined) {
        const excerpts = readDelegatedWorkExcerpts(store, {
          workItemId: found.workItemId, targetBindingId: found.bindingId, dshSessionId: session.id,
        })
        for (const item of excerpts) parts.push(`Restricted WorkItem excerpt ${JSON.stringify(item.sourceRef)}:\n${item.excerptText}`)
      }
      const signal = context.signal
      const prepared = signal === undefined ? undefined : roomRequests.get(signal)
      if (prepared !== undefined && signal !== undefined) {
        roomRequests.delete(signal)
        const room = requireActiveRoom(store, found.roomId!)
        if (found.bindingId !== prepared.binding.bindingId || room.version !== prepared.roomVersion || roomContext?.getPort() !== prepared.port
          || prepared.port?.isCurrent?.(prepared.authorityVersion) === false) {
          throw denied('Room context authority changed before request assembly')
        }
        // These dependencies guard native history replay even when delivery evidence is unavailable.
        if (prepared.renderedText.length > 0) {
          store.transact(() => {
            const record = store.db.prepare('INSERT OR IGNORE INTO room_replay_dependencies VALUES (?, ?, ?, ?, ?)')
            for (const item of prepared.dependencies) {
              record.run(found.bindingId, item.sourceRef, item.contentVersion, item.fragmentRef, prepared.authorityVersion)
            }
          })
          parts.push(prepared.renderedText)
        }
        assembledRoomRequests.set(signal, prepared)
      }
      return parts.join('\n\n')
    },
  })
  const unstream = ctx.on('llm/stream', function (options, next) {
    const signal = options.signal
    const prepared = signal === undefined ? undefined : assembledRoomRequests.get(signal)
    if (signal === undefined || prepared === undefined) return next()
    assembledRoomRequests.delete(signal)
    return captureRoomProviderDelivery(store, prepared, options, next)
  })
  const unstep = ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    if (active(agent.session)?.cwd === null && (ctx.tools.get('skill') !== undefined || ctx.tools.get('skill', agent) !== undefined)
      && messages.some(message => message.source.kind === 'user'
        && message.content.some(part => part.type === 'text' && /(^|\s)\/[a-z0-9]+(?:-[a-z0-9]+)*(?=\s|$)/.test(part.text)))) {
      return { kind: 'reject' }
    }
    const execution = turns.get(agent.session.id)
    const rawDecision = await next()
    const bound = binding(agent.session.id)
    const decision = bound !== undefined
      ? enforcePreStepSkillPolicy(store, bound, agent.session, rawDecision)
      : rawDecision
    if (decision.kind === 'enter' && execution !== undefined && !execution.started) {
      admit(agent.session)
      execution.authority = beginWorkTurn(store, execution.authority)
      execution.started = true
    }
    return decision
  }, { prepend: true })
  const unretry = ctx.on('agent/request-error', async (payload, next) => {
    const { session } = payload.agent
    const admitted = admit(session)
    if (admitted === undefined) return next()
    const work = turns.get(session.id)?.authority
    const snapshot = active(session)
    if (snapshot === undefined) return undefined
    recheckClaim(store, snapshot, responsibleBotId(admitted.found))
    recheckHistoryAccess(store, session.id, session.snapshotEvents())
    if (!['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'].includes(payload.failure.code)) return undefined
    const before = session.snapshotEvents()
    const retries = before.filter(event => String(event.type) === 'llm/retry'
      && (event.data as unknown as { turn?: number }).turn === payload.turn).length
    if (retries >= 3) return undefined
    if (work !== undefined) {
      const item = getWorkItem(store, work.workItemId)
      if (item.retryBudgetUsed >= item.maxRetries) return undefined
    }
    const result = await next()
    if (result?.kind !== 'retry') return result
    const started = session.snapshotEvents().slice(before.length).some(event => {
      const retry = event.data as { turn?: number, step?: number, retryId?: string }
      return String(event.type) === 'llm/retry-started' && retry.turn === payload.turn && retry.step === payload.step
        && typeof retry.retryId === 'string'
    })
    if (!started) return undefined
    await ctx.sessionPersistence.flush()
    payload.signal.throwIfAborted()
    admit(session)
    recheckClaim(store, snapshot, responsibleBotId(admitted.found))
    recheckHistoryAccess(store, session.id, session.snapshotEvents())
    if (work !== undefined && !reserveWorkRetry(store, work, Date.now()).allowed) return undefined
    return result
  }, { prepend: true })
  const untools = ctx.on('tools/execute', async (exec, next) => {
    if (exec.agent === undefined) return next()
    const { session } = exec.agent
    const admitted = admit(session)
    if (admitted === undefined) return next()
    const { found } = admitted
    if (found.kind === 'bot_fork' && found.workItemId !== null) {
      readDelegatedWorkExcerpts(store, { workItemId: found.workItemId, targetBindingId: found.bindingId, dshSessionId: session.id })
    }
    const snapshot = active(session)
    const cwd = snapshot === undefined ? admitted.found.cwd : snapshot.cwd
    if (exec.name === 'skill' && cwd === null) throw denied('skill requires a workspace directory')
    if (exec.name === 'skill') assertSkillToolAllowed(store, admitted.found, exec.arguments)
    if (isReadOnlyTool(exec.name) || CHARTER_TOOLS.some(name => name === exec.name) || exec.name === 'exodus_create_bots') return next()
    const scope = cwd === null || exec.name === 'run_code' ? parse(cwd ?? currentRoot() ?? '/').root : cwd
    const work = admitted.current, turn = native.currentTurn(session.id)
    const owner = work !== undefined ? { id: work.attemptId, epoch: work.leaseEpoch }
      : admitted.found.kind === 'room_member' && turn !== null ? { id: roomTurnLeaseOwner(session.id, turn), epoch: 1 } : undefined
    if (owner !== undefined && store.db.prepare(`SELECT 1 FROM workspace_write_leases
      WHERE owner_id = ? AND lease_epoch = ? AND normalized_scope = ?`).get(owner.id, owner.epoch, scope)) return next()
    const key = `${session.id}:${exec.rootCallId}`
    if (activeToolLeases.has(key)) return next()
    const ownerId = `${session.id}/${turn ?? ''}/${randomUUID()}`
    const lease = acquireWriteLease(store, {
      scopePath: scope, ownerKind: 'native_tool', ownerId, leaseEpoch: 1,
      ...(owner === undefined ? {} : { parentOwnerId: owner.id }),
    })
    if (!lease.acquired) throw denied(`workspace directory is locked by active writer "${lease.conflictOwnerId}"`)
    activeToolLeases.add(key)
    try { return await next() } finally {
      activeToolLeases.delete(key)
      releaseWriteLease(store, ownerId, 1)
    }
  }, { prepend: true })
  const activeToolLeases = new Set<string>()
  function dispose() {
    for (const entry of listBindings(store)) owned.add(entry.dshSessionId)
    online = false
    authority.detach(store)
    uncontext()
    unrequest()
    unstream()
    unstep()
    unretry()
    untools()
    unapproval()
    unsessionCreated()
    unsessionDisposed()
    for (const session of writableRoots.keys()) releaseWritableRoot(session)
    for (const entry of toolMasks.values()) entry.release()
    toolMasks.clear()
    for (const id of owned) ctx.agents.get(id as never)?.cancel({ kind: 'disposed' }, { keepInbox: true })
  }
  return { dispose, syncBindingWritableRoot }
}

function admitRoomBinding(store: HostStore, found: SessionBinding, snapshot: FrozenSendSnapshot | undefined): void {
  if (found.roomId === null || found.botId === null) throw denied('room member binding is missing room or bot identity')
  const room = requireActiveRoom(store, found.roomId)
  requireActiveRoomMember(store, found.roomId, found.botId)
  if (snapshot !== undefined && snapshot.coordinatorRoleVersion !== null) {
    const roleVersion = Number(snapshot.coordinatorRoleVersion)
    if (!Number.isSafeInteger(roleVersion) || roleVersion < 0 || roleVersion > room.coordinatorRoleVersion) {
      throw denied('stale or invalid coordinatorRoleVersion')
    }
  }
}

function admitWorkBinding(store: HostStore, found: SessionBinding) {
  if (found.kind === 'ephemeral_worker') {
    if (found.botId !== null || found.callerBotId === null || found.workItemId === null) {
      throw denied('temporary Worker requires caller/work identity, not botId')
    }
    requireActiveBot(store, found.callerBotId)
  } else {
    if (found.botId === null) throw denied('binding is owned by an inactive work consumer')
    requireActiveBot(store, found.botId)
  }
  if (found.workItemId === null) return undefined
  const item = getWorkItem(store, found.workItemId)
  if (item.cancelRequested || isTerminalWorkItemStatus(item.status) || item.status === 'unknown_pending_reconcile') {
    throw denied('work item is not runnable')
  }
  requireActiveBot(store, item.ownerBotId)
  if (hasDeletedWorkAttribution(store, item.workItemId)) throw denied('work attribution has been deleted')
  const attempt = findAttemptForSession(store, found.dshSessionId)
  if (attempt === undefined || attempt.dshSessionId !== found.dshSessionId || item.activeAttemptId !== attempt.attemptId) {
    throw denied('session is not the active attempt')
  }
  if (isTerminalWorkAttemptStatus(attempt.status)) throw denied('attempt is not runnable')
  return attemptAuthority(item, attempt)
}

function responsibleBotId(found: SessionBinding): string {
  const botId = found.botId ?? found.callerBotId
  if (botId === null) throw denied('managed binding is missing botId')
  return botId
}

function isReadOnlyTool(name: string): boolean {
  if (name === EXODUS_MEMORY_RECALL_TOOL_NAME || name === EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME) return true
  const n = name.toLowerCase().replace(/_/g, '-')
  return n === 'skill' || n === 'ask-user-question' || n === 'ask-user' || n === 'read' || n === 'grep'
    || n === 'glob' || n === 'search' || n === 'ls' || n === 'list' || n === 'find'
    || n === 'read-file' || n === 'list-directory'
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
      check(session: Session, target: string, inserted: readonly {
        id: string
        source?: { rpcId?: string, kind?: string, callId?: string }
      }[]): void
    }
    agentWorkingDirectory?: { resolve(session: Session): { cwd: string | null } | undefined }
  }
}
