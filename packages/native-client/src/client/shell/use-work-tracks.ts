import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ActionRequiredItem,
  BotRecord,
  ExodusHostPort,
  HostEvent,
  RoomRecord,
  SessionBinding,
  WorkAttempt,
  WorkItem,
} from '@exodus/protocol'
import type { RespondActionInput } from './action-required-list.tsx'
import type { ActiveBranchView } from './branch-view-types.ts'
import { pendingActionPrefix, readPendingActions, reconcilePendingActions, recordPendingAction } from './pending-action-ledger.ts'
import { buildForkTargetView, projectWorkTrack } from './work-track-model.ts'

export interface CancelWorkItemInput {
  readonly workItemId: string
  readonly expectedVersion: number
  readonly reason?: string | undefined
}

export interface ForkFromMessageInput {
  readonly messageId: string
  readonly cutSeq?: number | undefined
  readonly title?: string | undefined
  readonly taskBrief?: string | undefined
  readonly cwd?: string | null | undefined
}

export interface UseWorkTracksOptions {
  readonly hostPort: ExodusHostPort
  readonly snapshotWorkItems: readonly WorkItem[]
  readonly snapshotAttempts: readonly WorkAttempt[]
  readonly snapshotActionRequired: readonly ActionRequiredItem[]
  readonly lastEvents: readonly HostEvent[]
  readonly activeBot: BotRecord | null
  readonly activeRoom: RoomRecord | null
  readonly activeBinding: SessionBinding | null
  readonly activeBranchView: ActiveBranchView
  readonly onRefreshHost: () => Promise<void>
  readonly onSelectBranchView: (view: ActiveBranchView) => void
}

export interface UseWorkTracksResult {
  readonly workItems: readonly WorkItem[]
  readonly attemptsByWorkItem: Readonly<Record<string, readonly WorkAttempt[]>>
  readonly actionRequired: readonly ActionRequiredItem[]
  readonly pendingActionIds: ReadonlySet<string>
  readonly respondAction: (input: RespondActionInput) => Promise<void>
  readonly cancelWorkItem: (input: CancelWorkItemInput) => Promise<void>
  readonly forkFromMessage?: ((input: ForkFromMessageInput) => Promise<void>) | undefined
}

function mergeRecords<T>(
  snapshot: readonly T[],
  refreshed: readonly T[],
  id: (item: T) => string,
  revision: (item: T) => number,
): readonly T[] {
  const byId = new Map(snapshot.map(item => [id(item), item]))
  for (const item of refreshed) {
    const old = byId.get(id(item))
    if (!old || revision(item) > revision(old)) byId.set(id(item), item)
  }
  return [...byId.values()]
}

const workId = (item: WorkItem) => item.workItemId
const attemptId = (item: WorkAttempt) => item.attemptId
const actionId = (item: ActionRequiredItem) => item.actionId
const version = (item: WorkItem | ActionRequiredItem) => item.version
const attemptRevision = (attempt: WorkAttempt) => attempt.updatedAt

function usePendingActions(hostPort: ExodusHostPort, items: readonly ActionRequiredItem[]) {
  const prefix = pendingActionPrefix(hostPort.dataSource)
  const [entries, setEntries] = useState<ReturnType<typeof readPendingActions>>(() => {
    try { return readPendingActions(window.localStorage, prefix) } catch { return new Map() }
  })
  const entriesRef = useRef(entries)

  const reconcile = useCallback((actions: readonly ActionRequiredItem[]) => {
    try {
      const next = reconcilePendingActions(window.localStorage, prefix, entriesRef.current, actions)
      if (next !== entriesRef.current) {
        entriesRef.current = new Map(next)
        setEntries(entriesRef.current)
      }
    } catch { /* A failed storage read cannot settle an outstanding response. */ }
  }, [prefix])

  useEffect(() => {
    reconcile(items)
  }, [items, reconcile])

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith(prefix)) return
      try {
        entriesRef.current = readPendingActions(window.localStorage, prefix)
        setEntries(entriesRef.current)
        reconcile(items)
      } catch { /* Keep pending responses when the ledger cannot be read. */ }
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [items, prefix, reconcile])

  const record = useCallback((input: RespondActionInput) => {
    const stored = readPendingActions(window.localStorage, prefix).get(input.actionId)
    const previous = stored ?? entriesRef.current.get(input.actionId)
    if (previous?.expectedVersion === input.expectedVersion) {
      throw new Error('此响应仍在处理中')
    }
    const entry = {
      actionId: input.actionId,
      expectedVersion: input.expectedVersion,
      expectedAttemptEpoch: input.expectedAttemptEpoch ?? null,
      decision: input.decision,
    }
    // Do not submit a response that cannot be reconciled after reload.
    recordPendingAction(window.localStorage, prefix, entry)
    entriesRef.current = new Map(entriesRef.current).set(entry.actionId, entry)
    setEntries(entriesRef.current)
  }, [prefix])

  const pendingActionIds = useMemo(() => {
    const current = new Map(items.map(item => [item.actionId, item]))
    return new Set([...entries.values()].filter(entry => {
      const item = current.get(entry.actionId)
      // The old intent stays in storage. Only a newer Host version permits a new response.
      return !item || (item.status === 'pending' && item.version <= entry.expectedVersion)
    }).map(entry => entry.actionId))
  }, [entries, items])

  return { pendingActionIds, record }
}

export function useWorkTracks({
  hostPort, snapshotWorkItems, snapshotAttempts, snapshotActionRequired, lastEvents,
  activeBot, activeRoom, activeBinding, activeBranchView, onRefreshHost, onSelectBranchView,
}: UseWorkTracksOptions): UseWorkTracksResult {
  const [workRead, setWorkRead] = useState<readonly WorkItem[]>([])
  const [attemptRead, setAttemptRead] = useState<readonly WorkAttempt[]>([])
  const [actionRead, setActionRead] = useState<readonly ActionRequiredItem[]>([])
  const workItems = useMemo(
    () => mergeRecords(snapshotWorkItems, workRead, workId, version), [snapshotWorkItems, workRead],
  )
  const actionRequired = useMemo(
    () => mergeRecords(snapshotActionRequired, actionRead, actionId, version), [snapshotActionRequired, actionRead],
  )
  const attemptsByWorkItem = useMemo(() => {
    const grouped: Record<string, WorkAttempt[]> = Object.create(null)
    for (const attempt of mergeRecords(snapshotAttempts, attemptRead, attemptId, attemptRevision)) {
      const list = grouped[attempt.workItemId] ??= []
      list.push(attempt)
    }
    for (const list of Object.values(grouped)) list.sort((a, b) => a.attemptNo - b.attemptNo)
    return grouped
  }, [snapshotAttempts, attemptRead])

  const { pendingActionIds, record } = usePendingActions(hostPort, actionRequired)
  const activeBotId = activeBot?.lifecycleState === 'active' ? activeBot.botId : null
  const readyBotId = activeBot?.readinessState === 'ready' ? activeBotId : null
  const roomId = activeRoom?.lifecycleState === 'active' ? activeRoom.roomId : null
  const bindingId = activeBinding?.bindingId ?? null
  const selectedWorkItemId = activeBranchView.kind === 'worker' ? activeBranchView.workItemId : null
  const selectedBindingId = activeBranchView.kind === 'fork' ? activeBranchView.branchId : null
  const lastWorkEvent = lastEvents.findLast(event => /^(work|attempt|action)\//.test(event.type) || event.type === 'native/action')
  const snapshotWorkRef = useRef(snapshotWorkItems)
  snapshotWorkRef.current = snapshotWorkItems

  const rememberWork = useCallback((items: readonly WorkItem[]) => {
    setWorkRead(previous => mergeRecords(previous, items, workId, version))
  }, [])
  const rememberAttempts = useCallback((items: readonly WorkAttempt[]) => {
    setAttemptRead(previous => mergeRecords(previous, items, attemptId, attemptRevision))
  }, [])
  const rememberActions = useCallback((items: readonly ActionRequiredItem[]) => {
    setActionRead(previous => mergeRecords(previous, items, actionId, version))
  }, [])

  useEffect(() => {
    if (!activeBotId && !roomId && !selectedWorkItemId && !selectedBindingId) return
    let current = true
    const refreshWork = async () => {
      const inScope = (item: WorkItem) => item.workItemId === selectedWorkItemId
        || (roomId
          ? item.audienceScope.roomId === roomId && item.audienceScope.kind === 'room_shared'
          : item.ownerBotId === activeBotId && item.audienceScope.roomId === null)
      const snapshotItems = snapshotWorkRef.current.filter(inScope)
      const origins = roomId ? new Set([
        ...snapshotItems.map(item => item.originBindingId),
        ...(bindingId && activeBinding?.kind === 'room_member' ? [bindingId] : []),
      ]) : new Set<string>()
      const filters = readyBotId ? [{ ownerBotId: readyBotId }]
        : [...origins].map(originBindingId => ({ originBindingId }))
      const reads = await Promise.allSettled(filters.map(filter => hostPort.request('listWorkItems', filter)))
      const listed = reads.flatMap(result => result.status === 'fulfilled' ? result.value : [])
      if (!current) return
      const visible = mergeRecords(snapshotItems, listed.filter(inScope), workId, version)
      rememberWork(visible)
      const results = await Promise.allSettled(visible.map(item =>
        hostPort.request('listAttempts', { workItemId: item.workItemId })))
      if (current) rememberAttempts(results.flatMap(result => result.status === 'fulfilled' ? result.value : []))
    }
    void refreshWork()
    const scope = selectedWorkItemId ? { workItemId: selectedWorkItemId }
      : { bindingId: selectedBindingId ?? bindingId }
    if (selectedWorkItemId || scope.bindingId) {
      const filter = scope.bindingId ? { bindingId: scope.bindingId } : { workItemId: selectedWorkItemId! }
      void hostPort.request('listActionRequired', { ...filter, includeResolved: true }).then(items => {
        if (current) rememberActions(items)
      }).catch(() => { /* The full snapshot remains available on a failed scoped read. */ })
    }
    return () => { current = false }
  }, [hostPort, activeBotId, readyBotId, activeBinding?.kind, roomId, bindingId, selectedWorkItemId, selectedBindingId, lastWorkEvent,
    rememberActions, rememberAttempts, rememberWork])

  const respondAction = useCallback(async (input: RespondActionInput) => {
    record(input)
    const { actionId, expectedVersion, decision, expectedAttemptEpoch, answers, note } = input
    try {
      const receipt = await hostPort.request('respondActionRequired', {
        actionId, expectedVersion, decision,
        ...(expectedAttemptEpoch !== undefined ? { expectedAttemptEpoch } : {}),
        ...(answers !== undefined ? { answers } : {}),
        ...(note !== undefined ? { note } : {}),
      })
      rememberActions([receipt])
    } finally {
      await onRefreshHost()
    }
  }, [hostPort, onRefreshHost, record, rememberActions])

  const cancelWorkItem = useCallback(async ({ workItemId, expectedVersion, reason }: CancelWorkItemInput) => {
    try {
      const receipt = await hostPort.request('cancelWorkItem', {
        workItemId, expectedVersion, ...(reason !== undefined ? { reason } : {}),
      })
      rememberWork([receipt])
    } catch (error) {
      const latest = await hostPort.request('getWorkItem', { workItemId }).catch(() => null)
      if (!latest) throw error
      rememberWork([latest])
      throw new Error(`${error instanceof Error ? error.message : String(error)} · Host 当前状态：${latest.status}`)
    } finally {
      const attempts = await hostPort.request('listAttempts', { workItemId }).catch(() => [])
      rememberAttempts(attempts)
      await onRefreshHost()
    }
  }, [hostPort, onRefreshHost, rememberAttempts, rememberWork])

  const forkFromMessage = useMessageFork({
    hostPort, activeBot, activeBinding, activeBranchView, onRefreshHost, onSelectBranchView,
  })

  // The selected Worker is a navigation snapshot. Refresh its projection when Host
  // reports a change, while preserving the original navigation target.
  useEffect(() => {
    if (activeBranchView.kind !== 'worker') return
    const item = workItems.find(item => item.workItemId === activeBranchView.workItemId)
    if (!item) return
    const attempts = attemptsByWorkItem[activeBranchView.workItemId] ?? []
    const { steps, resultSummary } = hostPort.dataSource === 'mock_unwired' && attempts.length === 0
      ? activeBranchView : projectWorkTrack(item, attempts)
    const retryMeta = `重试 ${item.retryBudgetUsed}/${item.maxRetries}`
    if (item.status === activeBranchView.status && retryMeta === activeBranchView.retryMeta
      && resultSummary === activeBranchView.resultSummary
      && JSON.stringify(steps) === JSON.stringify(activeBranchView.steps)) return
    onSelectBranchView({ ...activeBranchView, status: item.status, retryMeta, steps, resultSummary })
  }, [activeBranchView, attemptsByWorkItem, workItems, onSelectBranchView, hostPort.dataSource])

  return { workItems, attemptsByWorkItem, actionRequired, pendingActionIds, respondAction, cancelWorkItem, forkFromMessage }
}

function useMessageFork({
  hostPort, activeBot, activeBinding, activeBranchView, onRefreshHost, onSelectBranchView,
}: Pick<UseWorkTracksOptions, 'hostPort' | 'activeBot' | 'activeBinding' | 'activeBranchView' | 'onRefreshHost' | 'onSelectBranchView'>) {
  const source = activeBranchView.kind === 'main' && activeBot?.readinessState === 'ready'
    && activeBot.lifecycleState === 'active' && activeBinding?.kind === 'bot_main' ? activeBinding : null
  const sourceRef = useRef(source?.bindingId)
  sourceRef.current = source?.bindingId
  const inFlight = useRef(new Map<string, Promise<void>>())
  const forkFromMessage = useCallback((input: ForkFromMessageInput): Promise<void> => {
    const hasMessageCut = typeof input.messageId === 'string' && input.messageId.trim().length > 0
    const hasSeqCut = typeof input.cutSeq === 'number' && Number.isSafeInteger(input.cutSeq) && input.cutSeq >= 0
    if (!source?.botId || (!hasMessageCut && !hasSeqCut)) {
      return Promise.reject(new Error('缺少可分支的已结束回合'))
    }
    const ownerBotId = source.botId
    const requestKey = JSON.stringify([source.bindingId, input.messageId, input.cutSeq ?? null])
    const pending = inFlight.current.get(requestKey)
    if (pending) return pending
    const run = async () => {
      const title = input.title?.trim() || '从消息继续探索'
      const taskBrief = input.taskBrief?.trim() || '从这个已完成的回合开始独立分支。'
      try {
        const item = await hostPort.request('createWorkItem', {
          requestId: `fork-work:${requestKey}`,
          originBindingId: source.bindingId, originMessageId: input.messageId, ownerBotId,
          title, goal: taskBrief, acceptanceCriteria: '在分支中独立继续此任务',
        })
        const receipt = await hostPort.request('forkSession', {
          requestId: `fork-dispatch:${requestKey}`, workItemId: item.workItemId,
          sourceBindingId: source.bindingId,
          ...(hasMessageCut ? { cutMessageId: input.messageId } : { cutSeq: input.cutSeq! }),
          taskBrief,
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        })
        if (receipt.binding.status === 'active' && sourceRef.current === source.bindingId) {
          onSelectBranchView(buildForkTargetView(receipt.binding, receipt.workItem, [receipt.attempt], '主线对话'))
        }
      } finally {
        inFlight.current.delete(requestKey)
        await onRefreshHost()
      }
    }
    const operation = run()
    inFlight.current.set(requestKey, operation)
    return operation
  }, [hostPort, onRefreshHost, onSelectBranchView, source])

  return source ? forkFromMessage : undefined
}
