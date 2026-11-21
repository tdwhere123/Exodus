import { randomUUID } from 'node:crypto'
import {
  parseWorkResultDeliveryMode,
  type FrozenSendSnapshot,
  type SendCommand,
  type SessionBinding,
  type WorkDispatchReceipt,
  type WorkItem,
  type WorkResultAnchor,
  type WorkResultDeliveryMode,
} from '@exodus/protocol'
import { getBinding, insertBinding } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import type { NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import { recheckHistoryAccess } from './send.ts'
import { recheckInheritedEventPaths } from './send-authority.ts'
import type { HostStore } from './store.ts'
import {
  failPlannedAttempt,
  findExistingDispatchReceipt,
  insertDeliveryIntent,
  insertPlannedAttemptRow,
  nextAttemptInt,
  refuseWakeParent,
  reserveAttemptWriteLease,
  resolveDispatchConfig,
  submitPlannedBrief,
  type PlannedDispatch,
} from './worker-dispatch.ts'
import { applyAttemptOutcome, bindAttemptSession, getAttempt, getWorkItem, requireDispatchableWork, upsertAnchor } from './work-items.ts'
import { attemptAuthority, compareAttemptAuthority, readAnchor, setWorkStatus, type AnchorRow } from './work-item-queries.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'
import { hasAlayaWorkDelegation } from './alaya-work-delegation.ts'

export type ForkCutValidation =
  | { readonly valid: true, readonly turn: number }
  | { readonly valid: false, readonly reason: string }

export type ForkSessionInput = {
  readonly requestId: string
  readonly workItemId: string
  readonly sourceBindingId: string
  readonly cutSeq?: number
  readonly cutMessageId?: string | null
  readonly taskBrief: string
  readonly cwd?: string | null
  readonly fileRefs?: readonly { readonly path: string }[]
  readonly providerId?: string | null
  readonly modelId?: string | null
  readonly effort?: string | null
  readonly deliveryMode?: WorkResultDeliveryMode
  readonly leaseOwnerId?: string
}

export type MergeWorkResultInput = {
  readonly workItemId: string
  readonly attemptId: string
  readonly deliveryMode?: WorkResultDeliveryMode
}

export async function validateForkExecutionOverride(
  native: NativeRuntime,
  { providerId, modelId, effort }: NonNullable<SendCommand['executionOverride']>,
): Promise<void> {
  const catalog = await native.listModelCatalog()
  const model = catalog.find(entry => entry.providerId === providerId && entry.modelId === modelId)
  if (model === undefined) throw denied('executionOverride model is not in the native catalog')
  if (effort != null && !model.efforts.includes(effort)) throw denied('executionOverride effort is unsupported by the model')
}

export function forkExecutionConfig(store: HostStore, binding: SessionBinding): FrozenSendSnapshot | undefined {
  // Fork creation is the baseline. Only explicit next-Turn overrides supersede it,
  // including queued overrides whose Turns have yet to be claimed.
  const row = store.db.prepare(`
    SELECT snapshot_json FROM accepted_requests
    WHERE binding_id = ? AND execution_overridden = 1 ORDER BY rowid DESC LIMIT 1
  `).get(binding.bindingId) ?? store.db.prepare(`
    SELECT frozen_config_json AS snapshot_json FROM work_attempts
    WHERE work_item_id = ? AND executor_kind = 'bot_fork' AND (binding_id = ? OR planned_session_id = ?)
    ORDER BY attempt_no DESC LIMIT 1
  `).get(binding.workItemId, binding.bindingId, binding.dshSessionId)
  return row === undefined ? undefined : JSON.parse(row.snapshot_json as string) as FrozenSendSnapshot
}

export function parseForkCutPoint(ref: string | null): { cutSeq: number, cutTurn: number } | undefined {
  if (ref === null || ref.length === 0) return undefined
  const [seqText, turnText] = ref.split(':')
  const cutSeq = Number(seqText)
  if (!Number.isSafeInteger(cutSeq) || cutSeq < 0) return undefined
  const cutTurn = turnText === undefined || turnText.length === 0 ? cutSeq : Number(turnText)
  if (!Number.isSafeInteger(cutTurn) || cutTurn < 0) return undefined
  return { cutSeq, cutTurn }
}

export function assertForkAudience(store: HostStore, source: SessionBinding, item: WorkItem): void {
  if (hasAlayaWorkDelegation(store, source.bindingId)) throw denied('restricted WorkItem history cannot be inherited')
  if (source.kind === 'room_member' && store.db.prepare(
    'SELECT 1 FROM room_replay_dependencies WHERE binding_id = ? LIMIT 1',
  ).get(source.bindingId)) throw denied('a Fork cannot inherit Room context without its replay authority')
  requireActiveBot(store, item.ownerBotId)
  const origin = getBinding(store, item.originBindingId)
  if (source.roomId !== origin.roomId) throw denied('fork origin is not authorized for the source audience')
  for (const [role, binding] of [['source', source], ['origin', origin]] as const) {
    if (binding.status !== 'active' || binding.botId === null) throw denied(`fork ${role} binding must belong to an active Bot`)
    requireActiveBot(store, binding.botId)
    if ((binding.botId !== item.ownerBotId && (item.audienceScope.kind === 'bot_private'
      || !item.audienceScope.allowedBotIds.includes(binding.botId)))
      || binding.roomId !== item.audienceScope.roomId) {
      throw denied(`fork ${role} is not authorized for this work item`)
    }
  }
}

export function validateClosedForkCut(
  events: readonly NativeSessionEvent[],
  cutSeq: number,
): ForkCutValidation {
  if (!Number.isSafeInteger(cutSeq) || cutSeq < 0 || cutSeq >= events.length) {
    return { valid: false, reason: 'fork cut sequence does not exist' }
  }
  const target = events[cutSeq]
  if (target === undefined || target.seq !== cutSeq) {
    return { valid: false, reason: 'fork cut sequence is non-contiguous' }
  }
  if (target.type !== 'turn/end') {
    return { valid: false, reason: 'fork cut must land on a closed turn/end event' }
  }
  const endReason = target.data.reason as { kind?: unknown } | undefined
  if (endReason?.kind !== 'completed') {
    return { valid: false, reason: 'fork cut must land on a completed turn/end event' }
  }
  let openTurn = false
  let openStep = false
  let pendingInbox = 0
  let lastTurn = 0
  const openTools = new Set<string>()
  for (let index = 0; index <= cutSeq; index += 1) {
    const event = events[index]
    if (event === undefined) return { valid: false, reason: 'fork cut sequence has missing event' }
    if (event.type === 'turn/start') {
      openTurn = true
      if (typeof event.data.turn === 'number') lastTurn = event.data.turn
    } else if (event.type === 'turn/end') {
      openTurn = false
    } else if (event.type === 'step/start') {
      openStep = true
    } else if (event.type === 'step/end') {
      openStep = false
    } else if (event.type === 'tool/call' && typeof event.data.callId === 'string') {
      openTools.add(event.data.callId)
    } else if (event.type === 'tool/result') {
      const msg = event.data.message as { toolCallId?: unknown } | undefined
      const callId = typeof event.data.callId === 'string' ? event.data.callId : typeof msg?.toolCallId === 'string' ? msg.toolCallId : undefined
      if (callId !== undefined) openTools.delete(callId)
    } else if (event.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(event.data.inserted) ? event.data.inserted.length : 0
      const removed = typeof event.data.removedCount === 'number' ? event.data.removedCount : 0
      pendingInbox += inserted - removed
    }
  }
  if (openTurn) return { valid: false, reason: 'fork cut has an open turn' }
  if (openStep || openTools.size > 0) return { valid: false, reason: 'fork cut has an open step or tool call' }
  if (pendingInbox !== 0) return { valid: false, reason: 'fork cut has pending inherited inbox items' }
  const turn = typeof target.data.turn === 'number' ? target.data.turn : lastTurn
  return { valid: true, turn }
}

export async function forkSession(
  store: HostStore,
  native: NativeRuntime,
  workspaceRoot: string | undefined,
  input: ForkSessionInput,
): Promise<WorkDispatchReceipt> {
  const taskBrief = input.taskBrief.trim()
  if (taskBrief.length === 0) throw invalid('fork taskBrief is required')
  refuseWakeParent(input.deliveryMode)
  const digest = forkPayloadDigest(input, taskBrief)
  const existing = store.transact(() => findExistingDispatchReceipt(store, input.requestId, digest))
  if (existing !== undefined) return existing

  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  const sourceBinding = getBinding(store, input.sourceBindingId)
  if (sourceBinding.botId === null) throw denied('fork source binding must belong to an active Bot')
  const sourceBot = requireActiveBot(store, sourceBinding.botId)
  const workItem = getWorkItem(store, input.workItemId)
  requireDispatchableWork(workItem)
  assertForkAudience(store, sourceBinding, workItem)
  const originVersion = getBinding(store, workItem.originBindingId).version

  const events = await native.readSessionEvents(sourceBinding.dshSessionId)
  const cutSeq = input.cutSeq ?? closedMessageCut(events, input.cutMessageId)
  const cut = validateClosedForkCut(events, cutSeq)
  if (!cut.valid) throw denied(cut.reason)
  recheckInheritedEventPaths(store, events, cutSeq, workspaceRoot, sourceBinding)

  const resolved = resolveDispatchConfig(store, workspaceRoot, sourceBot, input)
  const recheckAudience = (item: WorkItem) => {
    const source = getBinding(store, sourceBinding.bindingId)
    assertForkAudience(store, source, item)
    if (source.version !== sourceBinding.version || getBinding(store, item.originBindingId).version !== originVersion) {
      throw denied('fork binding authority changed')
    }
  }
  const planned = store.transact(() => {
    const existing = findExistingDispatchReceipt(store, input.requestId, digest)
    if (existing !== undefined) return { receipt: existing }
    const item = getWorkItem(store, input.workItemId)
    recheckAudience(item)
    if (item.version !== workItem.version) throw denied('fork work authority changed')
    return planForkTransaction(store, item, { ...input, cutSeq }, sourceBot.botId, sourceBinding.dshSessionId, cut.turn, taskBrief, digest, resolved)
  })
  if ('receipt' in planned) return planned.receipt

  let authority = attemptAuthority(planned.workItem, planned.attempt)
  try {
    const created = await native.createForkSession({
      sourceSessionId: sourceBinding.dshSessionId,
      childSessionId: planned.plannedSessionId,
      cutSeq,
      cwd: resolved.cwd,
      writableRoots: resolved.cwd === null ? [] : [resolved.cwd],
      admit(seedEvents) {
        recheckAudience(getWorkItem(store, input.workItemId))
        if (readSettings(store).globalEmergencyStop || !compareAttemptAuthority(store, authority)) throw denied('stale attempt authority')
        recheckInheritedEventPaths(store, seedEvents, cutSeq, workspaceRoot, sourceBinding)
        recheckHistoryAccess(store, planned.plannedSessionId, seedEvents)
      },
    })
    try {
      recheckAudience(getWorkItem(store, input.workItemId))
      authority = bindAttemptSession(store, authority, {
        bindingId: planned.binding.bindingId,
        dshSessionId: created.sessionId,
        nativeRequestId: planned.nativeRequestId,
      })
    } catch (error) {
      await native.deletePrivateSession(created.sessionId).catch(() => undefined)
      throw error
    }
    return await submitPlannedBrief(store, native, planned, authority, taskBrief, refuseWakeParent(input.deliveryMode))
  } catch (error) {
    failPlannedAttempt(store, authority, planned.binding.bindingId, planned.deliveryId, error)
    throw error
  }
}

function closedMessageCut(events: readonly NativeSessionEvent[], messageId: string | null | undefined): number {
  if (!messageId) throw invalid('fork requires cutSeq or cutMessageId')
  let turn: unknown
  let matched = false
  for (const event of events) {
    if (event.type === 'turn/start') {
      if (matched) break
      turn = event.data.turn
    } else if (event.type === 'turn/end') {
      if (matched && event.data.turn === turn) return event.seq
      turn = undefined
    } else if (event.type === 'user/message' || event.type === 'assistant/message') {
      const nested = event.data.message as { id?: unknown } | undefined
      if (event.data.id === messageId || nested?.id === messageId) {
        matched = true
        if (turn === undefined) break
      }
    }
  }
  if (!matched) throw invalid('fork cut message does not exist in the source Session')
  throw denied('fork cut message does not belong to a closed Turn')
}

export function mergeWorkResult(store: HostStore, input: MergeWorkResultInput): WorkResultAnchor {
  const deliveryMode = refuseWakeParent(parseWorkResultDeliveryMode(input.deliveryMode ?? 'ui_only'))
  return store.transact(() => {
    const item = getWorkItem(store, input.workItemId)
    const attempt = getAttempt(store, input.attemptId)
    const authority = attemptAuthority(item, attempt)
    if (item.activeAttemptId !== attempt.attemptId) {
      throw denied('result does not belong to the current attempt')
    }
    if (attempt.bindingId !== null) {
      const owned = getBinding(store, attempt.bindingId)
      if (owned.kind === 'bot_fork') {
        if (owned.status !== 'active') throw denied('fork binding is not active')
        assertForkAudience(store, getBinding(store, owned.parentBindingId!), item)
      }
    }
    const now = Date.now()
    let anchor: WorkResultAnchor
    if (item.status === 'waiting_user' && attempt.status === 'waiting_user') {
      const result = applyAttemptOutcome(store, {
        authority, status: 'completed', usage: attempt.usage, deliverableRefs: attempt.deliverableRefs,
        resultSummary: attempt.resultSummary, error: null, deliveryMode,
      })
      if (!result.applied) throw denied('fork result authority changed')
      anchor = result.anchor!
    } else if (item.status === 'completed' && attempt.status === 'completed') {
      if (hasDeletedWorkAttribution(store, item.workItemId) || !compareAttemptAuthority(store, authority)) {
        throw denied('result does not belong to the current attempt')
      }
      const row = store.db.prepare('SELECT * FROM work_result_anchors WHERE attempt_id = ?').get(attempt.attemptId) as AnchorRow | undefined
      anchor = row === undefined ? upsertAnchor(store, item, attempt, deliveryMode, now) : readAnchor(row)
    } else {
      throw denied(`cannot merge result for attempt in status "${attempt.status}"`)
    }
    const mergedBefore = store.db.prepare(
      "SELECT 1 FROM event_log WHERE type = 'work/result_merged' AND json_extract(payload_json, '$.attemptId') = ?",
    ).get(attempt.attemptId)
    if (mergedBefore === undefined) {
      store.appendEvent('work/result_merged', {
        workItemId: item.workItemId,
        attemptId: attempt.attemptId,
        anchorId: anchor.anchorId,
        deliveryMode: anchor.deliveryMode,
      })
    }
    return anchor
  })
}

function forkPayloadDigest(input: ForkSessionInput, taskBrief: string): string {
  return digestStableJson({
    kind: 'forkSession',
    workItemId: input.workItemId,
    sourceBindingId: input.sourceBindingId,
    ...(input.cutSeq === undefined ? { cutMessageId: input.cutMessageId } : { cutSeq: input.cutSeq }),
    taskBrief,
    cwd: input.cwd === undefined ? null : input.cwd,
    fileRefs: (input.fileRefs ?? []).map(ref => ref.path),
    providerId: input.providerId ?? null,
    modelId: input.modelId ?? null,
    effort: input.effort ?? null,
    deliveryMode: input.deliveryMode ?? 'ui_only',
  })
}

function planForkTransaction(
  store: HostStore,
  item: WorkItem,
  input: ForkSessionInput & { readonly cutSeq: number },
  botId: string,
  sourceSessionId: string,
  cutTurn: number,
  taskBrief: string,
  digest: string,
  resolved: ReturnType<typeof resolveDispatchConfig>,
): PlannedDispatch {
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  requireDispatchableWork(item)
  if (hasDeletedWorkAttribution(store, item.workItemId)) throw denied('work attribution has been deleted')

  const now = Date.now()
  const plannedSessionId = randomUUID()
  const attemptNo = nextAttemptInt(store, 'attempt_no', item.workItemId)
  if (attemptNo > 1 && item.retryBudgetUsed >= item.maxRetries) throw denied('retry budget exhausted')
  const leaseEpoch = nextAttemptInt(store, 'lease_epoch', item.workItemId)
  const attemptId = randomUUID()

  if (resolved.cwd !== null) reserveAttemptWriteLease(store, resolved.cwd, attemptId, leaseEpoch)
  const binding = insertBinding(store, {
    kind: 'bot_fork',
    botId,
    workItemId: item.workItemId,
    dshSessionId: plannedSessionId,
    parentBindingId: input.sourceBindingId,
    cutPointRef: `${input.cutSeq}:${cutTurn}`,
    cwd: resolved.cwd,
  })
  const snapshot: FrozenSendSnapshot = {
    providerId: resolved.providerId,
    modelId: resolved.modelId,
    effort: resolved.effort,
    cwd: resolved.cwd,
    fileRefs: resolved.fileRefs,
    bindingId: binding.bindingId,
    coordinatorRoleVersion: null,
    workspaceRoot: resolved.workspaceRoot,
  }
  insertPlannedAttemptRow(store, {
    attemptId,
    workItemId: item.workItemId,
    attemptNo,
    executorKind: 'bot_fork',
    plannedSessionId,
    snapshot,
    leaseOwnerId: input.leaseOwnerId ?? 'exodus-host',
    leaseEpoch,
    now,
  })
  setWorkStatus(store, item, 'running', now, attemptId)
  store.db.prepare(`INSERT OR IGNORE INTO turn_bindings (dsh_session_id, turn, request_id, snapshot_json)
    SELECT ?, turn, request_id, snapshot_json FROM turn_bindings WHERE dsh_session_id = ? AND turn <= ?`)
    .run(plannedSessionId, sourceSessionId, cutTurn)

  const deliveryId = randomUUID()
  const nativeRequestId = input.requestId
  insertDeliveryIntent(store, { requestId: input.requestId, deliveryId, bindingId: binding.bindingId, dshSessionId: plannedSessionId, nativeRequestId, digest, snapshot, text: taskBrief, now })
  store.appendEvent('attempt/planned', { workItemId: item.workItemId, attemptId, attemptNo, leaseEpoch })
  store.appendEvent('send/accepted', { requestId: input.requestId, bindingId: binding.bindingId })

  return {
    workItem: getWorkItem(store, item.workItemId),
    attempt: getAttempt(store, attemptId),
    binding,
    plannedSessionId,
    deliveryId,
    nativeRequestId,
    payloadDigest: digest,
    snapshot,
  }
}
