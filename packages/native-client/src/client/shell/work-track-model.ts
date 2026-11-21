import {
  isTerminalWorkItemStatus,
  type SessionBinding,
  type WorkAttempt,
  type WorkAttemptStatus,
  type WorkItem,
} from '@exodus/protocol'

const attemptStates = {
  planned: ['progress', '待启动'],
  running: ['progress', '执行中'],
  waiting_user: ['waiting', '等待确认'],
  completed: ['result', '已完成'],
  failed: ['error', '执行失败'],
  cancelled: ['progress', '已取消'],
  interrupted: ['error', '已中断'],
  unknown_pending_reconcile: ['waiting', '核实中'],
} as const satisfies Record<WorkAttemptStatus, readonly [string, string]>

export function projectWorkTrack(item: WorkItem, attempts: readonly WorkAttempt[]) {
  const ordered = attempts.filter(attempt => attempt.workItemId === item.workItemId)
    .sort((a, b) => a.attemptNo - b.attemptNo)
  const current = ordered.find(attempt => attempt.attemptId === item.activeAttemptId) ?? ordered.at(-1)
  const steps = ordered.map(attempt => {
    const [kind, label] = attemptStates[attempt.status]
    return {
      id: attempt.attemptId,
      kind,
      title: `尝试 ${attempt.attemptNo} · ${label}`,
      detail: attempt.error?.message
        ?? (attempt.status === 'completed' ? attempt.resultSummary : null)
        ?? describeFrozenConfig(attempt),
      meta: label,
    }
  })
  return {
    steps,
    resultSummary: item.status === 'completed' && current?.status === 'completed'
      ? current.resultSummary ?? undefined
      : undefined,
    frozenConfig: current?.frozenConfig ?? null,
    canCancel: canCancelWorkItem(item),
  }
}

export function canCancelWorkItem(item: WorkItem): boolean {
  return !item.cancelRequested && !isTerminalWorkItemStatus(item.status)
}

export function describeAttemptStatus(status: WorkAttemptStatus): string {
  return attemptStates[status][1]
}

export function describeFrozenConfig({ frozenConfig }: WorkAttempt): string {
  return [frozenConfig.providerId, frozenConfig.modelId, frozenConfig.effort, frozenConfig.cwd]
    .filter(part => part !== null).join(' · ')
}

export function buildForkTargetView(
  binding: SessionBinding,
  workItem: WorkItem | undefined,
  attempts: readonly WorkAttempt[],
  originLabel: string,
) {
  const cutTurn = binding.cutPointRef?.match(/^\d+:(\d+)$/)?.[1]
  const cutSeq = binding.cutPointRef?.match(/^(?:seq:)?(\d+)$/)?.[1]
  const cutPointTitle = cutTurn !== undefined ? `第 ${cutTurn} 轮`
    : cutSeq !== undefined ? `切点 ${cutSeq}` : originLabel
  const attempt = attempts.filter(candidate => candidate.executorKind === 'bot_fork'
    && (candidate.bindingId === binding.bindingId || candidate.dshSessionId === binding.dshSessionId))
    .reduce<WorkAttempt | undefined>((latest, next) => !latest || next.attemptNo > latest.attemptNo ? next : latest, undefined)
  return {
    kind: 'fork' as const,
    branchId: binding.bindingId,
    workItemId: binding.workItemId ?? workItem?.workItemId ?? null,
    title: workItem?.title ?? '同身份分支',
    sessionLabel: `Fork · ${cutPointTitle}`,
    parentBindingId: binding.parentBindingId,
    cutPointTitle,
    cutPointTurnId: workItem?.originMessageId ? `chat:${workItem.originMessageId}` : null,
    ownerBotId: binding.botId ?? workItem?.ownerBotId ?? '',
    frozenConfig: attempt?.frozenConfig ?? null,
    messages: [],
  }
}
