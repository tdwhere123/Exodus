import { snapshotsMatchForSteer, type FrozenSendSnapshot, type StopReceipt } from '@exodus/protocol'
import { bindingBySession, getBinding, listBindings, managedBindingBySession } from './bindings.ts'
import { denied, invalid, versionConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import { runTrustedNative, type NativeQueueItem, type NativeRuntime } from './native-runtime.ts'
import { getAcceptedRequest } from './send.ts'
import type { HostStore } from './store.ts'
import { cancelWorkItem } from './work-items.ts'
import { settleStoppedSessionLeases } from './workspace-write-gate.ts'
import type { WorkItem } from '@exodus/protocol'

export type QueueView = {
  readonly sessionId: string
  readonly bindingId: string
  readonly agentStatus: 'idle' | 'running' | 'missing'
  readonly remaining: readonly NativeQueueItem[]
}

export type StopTurnInput = {
  readonly bindingId: string
  readonly turn: number
}

export function queueView(store: HostStore, native: NativeRuntime, bindingId: string): QueueView {
  const binding = getBinding(store, bindingId)
  return {
    sessionId: binding.dshSessionId,
    bindingId: binding.bindingId,
    agentStatus: native.agentStatus(binding.dshSessionId),
    remaining: native.listQueue(binding.dshSessionId),
  }
}

export async function editQueuedText(
  store: HostStore,
  native: NativeRuntime,
  input: { readonly bindingId: string, readonly itemId: string, readonly expectedVersion: number, readonly text: string },
): Promise<number> {
  const binding = getBinding(store, input.bindingId)
  requireQueueWritable(store, binding.botId)
  const item = native.listQueue(binding.dshSessionId).find(entry => entry.itemId === input.itemId)
  if (item === undefined) throw denied('queued item has already started processing', { itemId: input.itemId })
  if (binding.kind !== 'bot_main' && binding.kind !== 'bot_fork') throw denied('queue editing belongs to the binding consumer')
  if (!input.text.trim()) throw invalid('queued text must not be empty')
  if (item.target !== 'next-turn') throw denied('only unclaimed next-turn text can be edited')
  try {
    return await runTrustedNative(input.itemId, () => native.editQueueItem(
      binding.dshSessionId, input.itemId, input.expectedVersion, input.text,
    ))
  } catch (error) {
    throw denied(error instanceof Error ? error.message : 'queued item has already started processing', {
      itemId: input.itemId,
    })
  }
}

export async function removeQueuedItem(
  store: HostStore,
  native: NativeRuntime,
  input: { readonly bindingId: string, readonly itemId: string, readonly expectedVersion: number },
): Promise<void> {
  const binding = getBinding(store, input.bindingId)
  requireQueueWritable(store, binding.botId)
  try {
    await runTrustedNative(input.itemId, () => native.removeQueueItem(
      binding.dshSessionId, input.itemId, input.expectedVersion,
    ))
  } catch (error) {
    throw denied(error instanceof Error ? error.message : 'queued item has already started processing', {
      itemId: input.itemId,
    })
  }
}

export function refuseQueuedSteerConversion(): never {
  throw denied(
    'converting a queued item into Steer is unavailable: native remove-then-steer is not atomically recoverable',
    { fallback: 'explicit_steer' },
  )
}

export function assertSteerSnapshot(
  queued: FrozenSendSnapshot,
  active: FrozenSendSnapshot,
): void {
  if (!snapshotsMatchForSteer(queued, active)) {
    throw denied('queued item execution config does not match the active Turn')
  }
}

export async function stopCurrentTurn(
  store: HostStore,
  native: NativeRuntime,
  input: StopTurnInput,
): Promise<StopReceipt> {
  const binding = getBinding(store, input.bindingId)
  const result = await native.cancelTurn(binding.dshSessionId, input.turn)
  if (result === 'mismatch') {
    throw denied('stop target Turn is no longer current', { turn: input.turn })
  }
  const remaining = native.listQueue(binding.dshSessionId).length
  store.appendEvent('turn/stop', { bindingId: input.bindingId, remaining, result, turn: input.turn })
  return { remaining, stoppedTurn: null, result }
}

export async function setEmergencyStop(
  store: HostStore,
  native: NativeRuntime,
  active: boolean,
  expectedVersion: number | null = null,
): Promise<void> {
  store.transact(() => {
    const settings = readSettings(store)
    if (expectedVersion !== null && settings.version !== expectedVersion) throw versionConflict('emergency stop', expectedVersion, settings.version)
    store.db.prepare(
      'UPDATE workspace_settings SET global_emergency_stop = ?, version = version + 1 WHERE id = 1',
    ).run(active ? 1 : 0)
    store.appendEvent('workspace/emergency-stop', { active })
  })
  if (!active) return
  for (const binding of listBindings(store)) {
    if (binding.status !== 'active') continue
    const turn = native.currentTurn(binding.dshSessionId)
    if (turn !== null) await native.cancelTurn(binding.dshSessionId, turn)
    if (binding.kind === 'ephemeral_worker' || binding.kind === 'bot_fork') {
      await native.stopSession(binding.dshSessionId)
    }
  }
}

export async function cancelWorkItemAndStop(
  store: HostStore,
  native: NativeRuntime,
  input: { readonly workItemId: string, readonly expectedVersion: number, readonly reason?: string },
): Promise<WorkItem> {
  const cancelled = cancelWorkItem(store, input.workItemId, input.expectedVersion, input.reason ?? 'cancelled')
  for (const sessionId of new Set(cancelled.cancelledSessionIds)) {
    const owned = managedBindingBySession(store, sessionId)
    if (owned === undefined || (owned.kind !== 'ephemeral_worker' && owned.kind !== 'bot_fork')) continue
    const turn = native.currentTurn(sessionId)
    if (turn !== null) await native.cancelTurn(sessionId, turn)
    const result = await native.stopSession(sessionId)
    if (result.kind === 'accepted') store.transact(() => settleStoppedSessionLeases(store, sessionId, result.receiptRef))
  }
  return cancelled.workItem
}

export function requireNotEmergencyStopped(store: HostStore): void {
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
}

function requireQueueWritable(store: HostStore, botId: string | null): void {
  requireNotEmergencyStopped(store)
  if (botId === null) throw invalid('binding has no botId')
  requireActiveBot(store, botId)
}

export { getAcceptedRequest, bindingBySession }
