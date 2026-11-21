import { useState, type ReactNode } from 'react'
import { ChevronRight, CircleDashed, GitBranch, X } from 'lucide-react'
import type { ActionRequiredItem, WorkAttempt, WorkItem, WorkItemStatus } from '@exodus/protocol'
import { ActionRequiredList, type RespondActionInput } from './action-required-list.tsx'
import {
  describeWorkStatus, isBranchViewActive, type ActiveBranchView, type TopologyGraphModel, type TopologyNode,
} from './branch-view-models.ts'
import { canCancelWorkItem, describeAttemptStatus, describeFrozenConfig, projectWorkTrack } from './work-track-model.ts'
import type { CancelWorkItemInput } from './use-work-tracks.ts'

const STATUS_PRIORITY: Record<WorkItemStatus, number> = {
  waiting_user: 0, failed: 1, unknown_pending_reconcile: 2, running: 3, open: 4, completed: 5, cancelled: 6,
}
const EMPTY_PENDING: ReadonlySet<string> = new Set()

interface DelegationProps {
  readonly graph: TopologyGraphModel
  readonly actionScopeGraph: TopologyGraphModel
  readonly activeBranchView: ActiveBranchView
  readonly stageWorkersExpanded?: boolean | undefined
  readonly attemptsByWorkItem?: Readonly<Record<string, readonly WorkAttempt[]>> | undefined
  readonly actionRequired?: readonly ActionRequiredItem[] | undefined
  readonly pendingActionIds?: ReadonlySet<string> | undefined
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
  readonly onCancelWorkItem?: ((input: CancelWorkItemInput) => Promise<void>) | undefined
  readonly onHoverWorker: (workItemId: string | null) => void
  readonly onSelectBranch: (view: ActiveBranchView) => void
}

export function CompanionDelegationList({
  graph, actionScopeGraph, activeBranchView, stageWorkersExpanded = false,
  attemptsByWorkItem, actionRequired = [], pendingActionIds = EMPTY_PENDING,
  onRespondAction, onCancelWorkItem, onHoverWorker, onSelectBranch,
}: DelegationProps) {
  const [cancelPending, setCancelPending] = useState<ReadonlySet<string>>(new Set())
  const [cancelNotices, setCancelNotices] = useState<Readonly<Record<string, string>>>({})
  const workers = [...graph.workers].sort((a, b) => STATUS_PRIORITY[a.workItem.status] - STATUS_PRIORITY[b.workItem.status])
  const forks = new Map<string, TopologyNode>()
  for (const node of graph.nodes) {
    if (node.kind === 'fork' && !forks.has(node.branchId ?? node.id)) forks.set(node.branchId ?? node.id, node)
  }
  const subjectBindings = new Set(actionScopeGraph.actionBindingIds)
  const subjectWork = new Set(actionScopeGraph.nodes.flatMap(node => node.workItemId ? [node.workItemId] : []))
  const scopedActions = actionRequired.filter(item => subjectBindings.has(item.bindingId)
    || (item.workItemId !== null && subjectWork.has(item.workItemId))
    || (activeBranchView.kind === 'fork' && item.bindingId === activeBranchView.branchId)
    || (activeBranchView.kind === 'worker' && item.workItemId === activeBranchView.workItemId))
  const scopedIds = new Set(scopedActions.map(item => item.actionId))
  const otherPending = actionRequired.filter(item => !scopedIds.has(item.actionId)
    && (item.status === 'pending' || item.status === 'interrupted'))

  const cancel = async (input: CancelWorkItemInput) => {
    if (!onCancelWorkItem) return
    setCancelPending(previous => new Set(previous).add(input.workItemId))
    setCancelNotices(previous => ({ ...previous, [input.workItemId]: '' }))
    try {
      await onCancelWorkItem(input)
    } catch (error) {
      setCancelNotices(previous => ({
        ...previous, [input.workItemId]: error instanceof Error ? error.message : String(error),
      }))
    } finally {
      setCancelPending(previous => new Set([...previous].filter(id => id !== input.workItemId)))
    }
  }

  const cancelButton = (item: WorkItem) => canCancelWorkItem(item) && onCancelWorkItem && (
    <button
      type="button"
      className="ex-companion-work__cancel"
      data-action="cancel-work-item"
      data-work-item-id={item.workItemId}
      aria-label={`取消工作：${item.title}`}
      title="取消此工作项"
      disabled={cancelPending.has(item.workItemId)}
      onClick={() => { void cancel({ workItemId: item.workItemId, expectedVersion: item.version }) }}
    >
      <X size={13} strokeWidth={1.5} aria-hidden="true" />
    </button>
  )
  const cancelNotice = (workItemId: string) => cancelNotices[workItemId]
    && <p className="ex-companion-work__notice" role="status">{cancelNotices[workItemId]}</p>

  return (
    <section
      className="ex-companion-section ex-companion-section--delegation"
      aria-label="近期活动"
      data-delegation-section="true"
    >
      <div className="ex-companion-section__label">近期活动</div>
      {!workers.length && !forks.size && scopedActions.length === 0 && (
        <div className="ex-companion-empty">当前无进行中的活动</div>
      )}
      <div className="ex-companion-list">
        {workers.map(worker => {
          const { workItem, targetView, statusTone } = worker
          const { workItemId, status, title } = workItem
          const selected = activeBranchView.kind === 'worker' && activeBranchView.workItemId === workItemId
          const { steps } = projectWorkTrack(workItem, attemptsByWorkItem?.[workItemId] ?? [])
          const attention = status === 'waiting_user' || status === 'failed' || status === 'unknown_pending_reconcile'
          const label = status === 'waiting_user' ? '等待确认' : status === 'unknown_pending_reconcile' ? '核实中'
            : describeWorkStatus(status).label
          return (
            <div key={workItemId} className="ex-companion-work">
              <div className="ex-companion-work__controls">
                <button
                  type="button"
                  className="ex-companion-row ex-companion-row--activity"
                  data-delegation-kind="worker"
                  data-work-item-id={workItemId}
                  data-stage-worker={!stageWorkersExpanded ? workItemId : undefined}
                  data-work-status={status}
                  data-selected={selected ? 'true' : 'false'}
                  onPointerEnter={() => onHoverWorker(workItemId)}
                  onPointerLeave={() => onHoverWorker(null)}
                  onFocus={() => onHoverWorker(workItemId)}
                  onBlur={() => onHoverWorker(null)}
                  onClick={() => onSelectBranch(targetView)}
                >
                  <span className="ex-companion-row__icon" aria-hidden="true">
                    {attention ? (
                      <span className={`ex-companion-row__dot ex-companion-row__dot--${statusTone}`} />
                    ) : (
                      <CircleDashed
                        size={14}
                        strokeWidth={1.5}
                        className={status === 'running' ? 'ex-companion-row__worker-spin' : 'ex-companion-row__worker-muted'}
                      />
                    )}
                  </span>
                  <span className="ex-companion-row__body">
                    <span className="ex-companion-row__label">{title}</span>
                    <span className={`ex-companion-row__sub ex-companion-row__sub--${statusTone}`}>{label}</span>
                  </span>
                  {attention && <ChevronRight size={13} strokeWidth={1.5} className="ex-companion-row__chevron" aria-hidden="true" />}
                </button>
                {cancelButton(workItem)}
              </div>
              {(selected ? steps : steps.slice(-1)).map(step => (
                <div
                  key={step.id}
                  className="ex-companion-work__attempt"
                  data-work-attempt={step.id}
                  data-attempt-kind={step.kind}
                  title={step.detail}
                >
                  <span>{step.title}</span>
                  {selected && <span>{step.detail}</span>}
                </div>
              ))}
              {cancelNotice(workItemId)}
            </div>
          )
        })}
        {[...forks.values()].map(fork => (
          <ForkRow
            key={fork.id}
            fork={fork}
            selected={isBranchViewActive(fork, activeBranchView)}
            onSelectBranch={onSelectBranch}
            attempts={fork.workItemId ? attemptsByWorkItem?.[fork.workItemId] : undefined}
            cancel={fork.forkWorkItem ? cancelButton(fork.forkWorkItem) : null}
            notice={fork.workItemId ? cancelNotice(fork.workItemId) : null}
          />
        ))}
      </div>
      {onRespondAction && <ActionRequiredList scope={{}} items={scopedActions} pendingIds={pendingActionIds} onRespond={onRespondAction} />}
      {onRespondAction && otherPending.length > 0 && (
        <details className="ex-companion-work__pending">
          <summary>其他会话待处理</summary>
          <ActionRequiredList scope={{}} items={otherPending} pendingIds={pendingActionIds} onRespond={onRespondAction} />
        </details>
      )}
    </section>
  )
}

function ForkRow({ fork, attempts, selected, onSelectBranch, cancel, notice }: {
  readonly fork: TopologyNode
  readonly attempts?: readonly WorkAttempt[] | undefined
  readonly selected: boolean
  readonly onSelectBranch: DelegationProps['onSelectBranch']
  readonly cancel: ReactNode
  readonly notice: ReactNode
}) {
  const attempt = attempts?.findLast(candidate => candidate.bindingId === fork.branchId)
  const status = attempt?.status
  return (
    <div className="ex-companion-work">
      <div className="ex-companion-work__controls">
        <button
          type="button"
          className="ex-companion-row ex-companion-row--activity"
          data-delegation-kind="fork"
          data-fork-branch-id={fork.branchId}
          data-selected={selected ? 'true' : 'false'}
          onClick={() => onSelectBranch(fork.targetView)}
        >
          <span className="ex-companion-row__icon ex-companion-row__icon--fork" aria-hidden="true">
            <GitBranch size={14} strokeWidth={1.5} />
          </span>
          <span className="ex-companion-row__body">
            <span className="ex-companion-row__label">{fork.title}</span>
            <span className="ex-companion-row__sub">Fork</span>
          </span>
        </button>
        {cancel}
      </div>
      {attempt && (
        <div className="ex-companion-work__attempt" data-work-attempt={attempt.attemptId} data-attempt-status={status}>
          <span>{fork.summary} · {describeAttemptStatus(attempt.status)}</span>
          {selected && <span>{attempt.error?.message ?? attempt.resultSummary ?? describeFrozenConfig(attempt)}</span>}
        </div>
      )}
      {notice}
    </div>
  )
}
