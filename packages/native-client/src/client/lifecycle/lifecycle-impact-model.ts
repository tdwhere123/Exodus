import type { LifecycleImpact, LifecycleOp } from '@exodus/protocol'

export const restoreNotice = '恢复不会自动夺回主 Bot / Coordinator，不重启旧工作，不恢复旧授权与已停用 Routine。'

export type CoordinatorChoices = Readonly<Record<string, string | null>>

export function sameLifecycleImpact(a: LifecycleImpact, b: LifecycleImpact): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function archiveStepReady(
  step: number, impact: LifecycleImpact, primary: string | null | undefined,
  roomChoices: CoordinatorChoices, acknowledged: boolean,
): boolean {
  if (step === 1) return !impact.isPrimary || primary === null || impact.primaryCandidates.some(candidate => candidate.botId === primary)
  if (step === 2) return impact.coordinatorRooms.every(room =>
    roomChoices[room.roomId] === null || room.eligibleSuccessors.some(candidate => candidate.botId === roomChoices[room.roomId]))
  if (step === 3) return acknowledged
  return true
}

export function lifecycleOpStatus(op: LifecycleOp | null): 'pending' | 'retry' | 'unwired' | 'completed' {
  if (op === null) return 'pending'
  if (op.items.some(item => item.state === 'unknown_pending_reconcile' || item.state === 'failed')) return 'retry'
  if (op.items.some(item => item.state === 'pending')) return 'pending'
  if (op.items.some(item => item.state === 'unwired')) return 'unwired'
  return 'completed'
}

export function isLifecycleVersionConflict(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false
  return ('code' in reason && reason.code === 'version_conflict') || /version \d+ does not match \d+/i.test(reason.message)
}
