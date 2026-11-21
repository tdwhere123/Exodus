import {
  AlertCircle, ArrowLeft, Check, Clock, FileText, GitBranch, GitMerge, LoaderCircle, Wrench,
} from 'lucide-react'
import { botId as toBotId, type ActionRequiredItem, type BotRecord } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import { AssistantBody } from '../rich-ui/assistant-body.tsx'
import { ActionRequiredList, type RespondActionInput } from './action-required-list.tsx'
import { formatForkSessionLabel } from './branch-origin.ts'
import { describeWorkStatus, type ActiveBranchView, type WorkerStepView } from './branch-view-models.ts'
import { requestRightPreview } from './right-preview-channel.ts'

export function BranchContextBanner({
  view,
  sessionLabel,
  callerBot,
  originLabel,
  canMerge = false,
  merging = false,
  merged = false,
  onMergeResult,
  onReturnToOrigin,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>
  readonly sessionLabel?: string | undefined
  readonly callerBot?: BotRecord | undefined
  readonly originLabel: string
  readonly canMerge?: boolean | undefined
  readonly merging?: boolean | undefined
  readonly merged?: boolean | undefined
  readonly onMergeResult?: (() => void) | undefined
  readonly onReturnToOrigin: () => void
}) {
  const mergeButton = (canMerge || merged) && onMergeResult ? (
    <button
      type="button"
      className="ex-btn ex-btn--soft-accent ex-branch-banner__merge"
      data-action="merge-work-result"
      disabled={merging || merged}
      onClick={onMergeResult}
    >
      {merged ? <Check size={13.5} strokeWidth={1.5} aria-hidden="true" /> : <GitMerge size={13.5} strokeWidth={1.5} aria-hidden="true" />}
      <span>{merged ? '已合并回主对话' : merging ? '合并中…' : '合并结论回主对话'}</span>
    </button>
  ) : null

  if (view.kind === 'fork') {
    const resolvedLabel = sessionLabel ?? formatForkSessionLabel({
      sessionLabel: view.sessionLabel, cutPointTitle: view.cutPointTitle, branchId: view.branchId,
    })
    return (
      <div className="ex-branch-banner" data-center-view="fork" data-branch-id={view.branchId}>
        <div className="ex-branch-banner__lead">
          <span className="ex-branch-banner__icon" aria-hidden="true"><GitBranch size={15} strokeWidth={1.5} /></span>
          <span className="ex-branch-banner__kind" data-fork-session-label="true">{resolvedLabel}</span>
          <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
          <span className="ex-branch-banner__title" title="关联工作任务标题">{view.title}</span>
          <span className="ex-branch-banner__cut">切点：{view.cutPointTitle}</span>
        </div>
        <div className="ex-branch-banner__actions">
          {mergeButton}
          <button type="button" className="ex-branch-banner__back" data-action="return-to-origin" onClick={onReturnToOrigin}>
            <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>返回原对话</span>
          </button>
        </div>
      </div>
    )
  }

  const statusInfo = describeWorkStatus(view.status)
  return (
    <div className="ex-branch-banner ex-branch-banner--worker" data-center-view="worker" data-work-item-id={view.workItemId}>
      <div className="ex-branch-banner__lead">
        <WorkerOrb {...(callerBot ? { callerAvatarSpec: callerBot.avatarSpec } : {})} running={view.status === 'running'} size={20} decorative />
        <span className="ex-branch-banner__kind">临时 Worker</span>
        <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
        <span className="ex-branch-banner__title">{view.title}</span>
        <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>{statusInfo.label}</span>
      </div>
      <div className="ex-branch-banner__actions">
        {mergeButton}
        <button type="button" className="ex-branch-banner__back" data-action="return-to-origin" title={`返回 ${originLabel}`} onClick={onReturnToOrigin}>
          <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>返回原对话</span>
        </button>
      </div>
    </div>
  )
}

function StepIcon({ kind }: { readonly kind: WorkerStepView['kind'] }) {
  switch (kind) {
    case 'tool': return <Wrench size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'progress': return <LoaderCircle size={14} strokeWidth={1.5} className="ex-topo__glyph-spin" aria-hidden="true" />
    case 'waiting': return <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'error': return <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'result': return <Check size={14} strokeWidth={1.5} aria-hidden="true" />
  }
}

function openWorkerOutputInRightPreview(
  view: Extract<ActiveBranchView, { kind: 'worker' }>,
  steps: readonly WorkerStepView[],
  resultSummary: string | undefined,
): void {
  const sections = ['## 结论', resultSummary?.trim() || '结果摘要尚未回传。', '', '## 目标', view.goal.trim() || '未记录目标。']
  if (view.acceptanceCriteria.trim()) sections.push('', '## 验收标准', view.acceptanceCriteria.trim())
  if (steps.length > 0) {
    sections.push('', '## 过程')
    for (const step of steps) sections.push(`- **${step.title}**${step.detail ? ` — ${step.detail}` : ''}`)
  }
  requestRightPreview({
    key: `worker-result:${view.workItemId}`,
    title: view.title,
    subtitle: view.retryMeta ? `子任务结论 · ${view.retryMeta}` : '子任务结论 · 只读',
    kind: 'markdown',
    content: sections.join('\n'),
  })
}

export function WorkerReadonlyLane({
  view,
  steps,
  resultSummary,
  workerBindingId,
  workerMessageId,
  callerBot,
  actionRequired,
  pendingActionIds,
  onRespondAction,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'worker' }>
  readonly steps: readonly WorkerStepView[]
  readonly resultSummary: string | undefined
  readonly workerBindingId: string | null
  readonly workerMessageId: string
  readonly callerBot?: BotRecord | undefined
  readonly actionRequired: readonly ActionRequiredItem[]
  readonly pendingActionIds: ReadonlySet<string>
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
}) {
  const statusInfo = describeWorkStatus(view.status)
  return (
    <div className="ex-reading-lane ex-worker-view" data-worker-readonly-view={view.workItemId}>
      <section className="ex-worker-brief" aria-label="任务简报">
        <div className="ex-worker-brief__head">
          <div className="ex-worker-brief__caller">
            {callerBot && (
              <BotOrb
                botId={callerBot.botId} name={callerBot.name} avatarSpec={callerBot.avatarSpec}
                lifecycle={callerBot.lifecycleState} readiness={callerBot.readinessState} size={20} decorative
              />
            )}
            <span className="ex-ui-label">由 {callerBot?.name ?? view.callerBotId} 委派</span>
            <span className="ex-worker-brief__scope">临时独立会话 · 不挂载长期记忆</span>
          </div>
          <span className="ex-mono ex-meta-text ex-tabular">{view.retryMeta}</span>
        </div>
        <h2 className="ex-worker-brief__title">{view.title}</h2>
        <dl className="ex-worker-brief__meta">
          <div className="ex-worker-brief__field"><dt className="ex-meta-text">任务目标</dt><dd className="ex-ui-text">{view.goal}</dd></div>
          <div className="ex-worker-brief__field"><dt className="ex-meta-text">验收标准</dt><dd className="ex-ui-text">{view.acceptanceCriteria}</dd></div>
        </dl>
      </section>

      {onRespondAction && (
        <ActionRequiredList
          scope={{ workItemId: view.workItemId }}
          items={actionRequired}
          pendingIds={pendingActionIds}
          onRespond={onRespondAction}
        />
      )}

      <section className="ex-worker-section" aria-label="原始委派消息">
        <span className="ex-worker-section__eyebrow">委派指令</span>
        <div className="ex-worker-delegation"><p className="ex-worker-delegation__text">{view.delegationMessage}</p></div>
      </section>

      <section className="ex-worker-section" aria-label="执行过程与结果">
        <div className="ex-worker-section__head">
          <span className="ex-worker-section__eyebrow">执行记录</span>
          <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>{statusInfo.label}</span>
        </div>
        <ol className="ex-worker-steps">
          {steps.map(step => (
            <li key={step.id} className={`ex-worker-step ex-worker-step--${step.kind}`}>
              <span className="ex-worker-step__icon"><StepIcon kind={step.kind} /></span>
              <div className="ex-worker-step__body">
                <div className="ex-worker-step__head">
                  <span className="ex-worker-step__title">{step.title}</span>
                  {step.meta && <span className="ex-worker-step__meta ex-mono ex-tabular">{step.meta}</span>}
                </div>
                <p className="ex-worker-step__detail">{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>
        {resultSummary && (
          <div className="ex-worker-result" role="status">
            <div className="ex-worker-section__head">
              <span className="ex-worker-result__label">产出结论</span>
              <button
                type="button"
                className="ex-btn ex-btn--secondary"
                data-action="open-worker-preview"
                onClick={() => openWorkerOutputInRightPreview(view, steps, resultSummary)}
              >
                <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>在右侧预览</span>
              </button>
            </div>
            <div className="ex-worker-result__text">
              <AssistantBody
                scope={workerBindingId ? { kind: 'binding', bindingId: workerBindingId } : null}
                messageId={workerMessageId}
                text={resultSummary}
                final={view.status !== 'running'}
                authorBotId={callerBot ? toBotId(callerBot.botId) : undefined}
              />
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
