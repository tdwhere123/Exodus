import {
  isTerminalWorkAttemptStatus, isTerminalWorkItemStatus, type SessionBinding,
} from '@exodus/protocol'
import type { DeliveryRow } from './delivery-port.ts'
import { denied } from './errors.ts'
import { containPath } from './path.ts'
import type { HostStore } from './store.ts'
import { commitAttemptOutcome, findAttemptForSession, getWorkItem } from './work-items.ts'
import { attemptAuthority } from './work-item-queries.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'

const PATH_KEYS = new Set(['path', 'filePath', 'cwd', 'resource', 'filename', 'file', 'root'])

export function responsibleDeliveryBotId(store: HostStore, binding: SessionBinding): string {
  if (binding.botId !== null) return binding.botId
  if (binding.callerBotId !== null) return binding.callerBotId
  if (binding.workItemId !== null) return getWorkItem(store, binding.workItemId).ownerBotId
  throw denied('managed binding is missing botId')
}

export function assertWorkDeliveryAuthority(store: HostStore, binding: SessionBinding, sessionId: string): void {
  if (binding.workItemId === null) return
  const item = getWorkItem(store, binding.workItemId)
  if (item.cancelRequested || isTerminalWorkItemStatus(item.status) || item.status === 'unknown_pending_reconcile'
    || hasDeletedWorkAttribution(store, item.workItemId)) {
    throw denied('work item is not runnable')
  }
  const attempt = findAttemptForSession(store, sessionId)
  if (attempt === undefined || attempt.dshSessionId !== sessionId || item.activeAttemptId !== attempt.attemptId) throw denied('session is not the active attempt')
  if (isTerminalWorkAttemptStatus(attempt.status)) throw denied('attempt is not runnable')
}

export function settleRejectedWorkDelivery(store: HostStore, delivery: DeliveryRow, error: unknown): void {
  const attempt = findAttemptForSession(store, delivery.dsh_session_id)
  if (attempt?.nativeRequestId !== delivery.native_request_id || attempt.status !== 'planned') return
  const message = error instanceof Error ? error.message : String(error)
  commitAttemptOutcome(store, {
    authority: attemptAuthority(getWorkItem(store, attempt.workItemId), attempt), status: 'failed',
    usage: { kind: 'unknown', reason: 'recovery rejected worker brief' }, deliverableRefs: [],
    resultSummary: null, error: { code: 'WORKER_RECOVERY_REJECTED', message, transient: false },
  })
}

export function recheckInheritedEventPaths(
  events: readonly { type: string, seq?: number, data?: unknown }[],
  cutSeq: number, currentRoot: string | undefined,
): void {
  for (const event of events) {
    if (typeof event.seq === 'number' && event.seq > cutSeq) continue
    const call = event.data as { name?: unknown } | undefined
    if (event.type === 'tool/call' && call?.name === 'skill') throw denied('inherited Skill tool output has no verifiable provenance')
    visitResourcePaths(event.data, (path) => {
      if (currentRoot === undefined) throw denied('inherited resources have no current workspace authority')
      containPath(currentRoot, path)
    })
  }
}

function visitResourcePaths(value: unknown, visit: (path: string) => void): void {
  if (typeof value !== 'object' || value === null) return
  if (Array.isArray(value)) { for (const item of value) visitResourcePaths(item, visit); return }
  const record = value as Record<string, unknown>
  const source = record.source as { kind?: unknown } | undefined
  if (source?.kind === 'skill-invocation' || source?.kind === 'skill-catalog') {
    throw denied('inherited Skill history has no verifiable provenance')
  }
  for (const [key, item] of Object.entries(record)) {
    if (PATH_KEYS.has(key) && typeof item === 'string' && item.startsWith('/')) visit(item)
    else visitResourcePaths(item, visit)
  }
}
