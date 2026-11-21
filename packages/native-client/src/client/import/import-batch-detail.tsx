import { Fragment } from 'react'
import { AlertCircle, Check, ChevronRight, Clock, HelpCircle, Square } from 'lucide-react'
import type {
  ImportBatchItemView,
  ImportBatchView,
  MemoryProcessingState,
} from '@exodus/protocol'

function renderProcessingStatus(processing: MemoryProcessingState) {
  switch (processing.state) {
    case 'not_submitted':
      return { tone: 'unknown', label: '尚未提交', icon: <Clock size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'submitted':
      return { tone: 'running', label: '已提交至宿主', icon: <Clock size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'accepted':
      return { tone: 'running', label: 'Alaya 已受理', icon: <Check size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'processing':
      return { tone: 'running', label: 'Alaya 形成记忆中', icon: <Clock size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'completed':
      return processing.formation.kind === 'zero_memory_formed'
        ? { tone: 'neutral', label: '处理完成 · 形成 0 条记忆', icon: <Check size={16} strokeWidth={1.5} aria-hidden="true" /> }
        : { tone: 'neutral', label: `已完成 · 形成 ${processing.formation.memoryCount} 条记忆`, icon: <Check size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'failed':
      return { tone: 'failed', label: `处理失败：${processing.reason}`, icon: <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'status_unavailable':
      return { tone: 'unknown', label: '已提交／处理状态暂不可得', icon: <HelpCircle size={16} strokeWidth={1.5} aria-hidden="true" /> }
    case 'unknown_pending_reconcile':
      return { tone: 'unknown', label: '结果未知，正在核实回执', icon: <HelpCircle size={16} strokeWidth={1.5} aria-hidden="true" /> }
  }
}

function batchStageStates(processing: MemoryProcessingState): readonly ('done' | 'active' | 'warn' | 'idle')[] {
  switch (processing.state) {
    case 'not_submitted':
      return ['done', 'idle', 'idle']
    case 'submitted':
      return ['done', 'active', 'idle']
    case 'accepted':
    case 'processing':
      return ['done', 'done', 'active']
    case 'completed':
      return ['done', 'done', 'done']
    case 'failed':
    case 'status_unavailable':
    case 'unknown_pending_reconcile':
      return ['done', 'done', 'warn']
  }
}

function formatCount(value: number | null): string {
  return value === null ? '—' : String(value)
}

export function ImportBatchDetail({
  batch,
  items,
  cancelling = false,
  onCancelBatch,
}: {
  readonly batch: ImportBatchView
  readonly items: readonly ImportBatchItemView[]
  readonly cancelling?: boolean
  readonly onCancelBatch?: (batchId: string) => void
}) {
  const status = renderProcessingStatus(batch.processing)
  const stages = batchStageStates(batch.processing)
  const pipelineSteps = [
    { key: 'parsedSessions', label: '解析会话', count: formatCount(batch.counts.parsedSessions), state: stages[0] ?? 'idle' },
    { key: 'submittedSources', label: '冻结提交', count: formatCount(batch.counts.submittedSources), state: stages[1] ?? 'idle' },
    { key: 'formedMemories', label: 'Alaya 形成', count: formatCount(batch.counts.formedMemories), state: stages[2] ?? 'idle' },
  ] as const
  const canCancel = batch.processing.state === 'submitted'
    || batch.processing.state === 'accepted'
    || batch.processing.state === 'processing'

  return (
    <div className="ex-batch-detail" data-batch-detail={batch.batchId}>
      <div className="ex-batch-head">
        <div className="ex-batch-head__meta">
          <div className="ex-mono ex-ui-label">批次 {batch.batchId}</div>
          <div className="ex-meta-text">
            受权 Bot：<span className="ex-mono">{batch.authorizedBotId}</span>
          </div>
        </div>
        <span
          className={`ex-import-pill ex-import-pill--${
            status.tone === 'failed' ? 'fail' : status.tone === 'running' ? 'new' : 'neutral'
          }`}
          data-batch-processing-state={batch.processing.state}
          data-zero-memory={
            batch.processing.state === 'completed' && batch.processing.formation.kind === 'zero_memory_formed'
              ? 'true'
              : 'false'
          }
        >
          {status.icon}
          <span>{status.label}</span>
        </span>
      </div>

      <div className="ex-batch-pipeline" aria-label="批次阶段状态">
        {pipelineSteps.map((step, idx) => (
          <Fragment key={step.key}>
            <div
              className="ex-batch-pipeline__step"
              data-stage-state={step.state}
              data-batch-count={step.key}
            >
              <span className="ex-batch-pipeline__dot" aria-hidden="true" />
              <span className="ex-batch-pipeline__label">{step.label}</span>
              <span className="ex-batch-pipeline__value ex-tabular">{step.count}</span>
            </div>
            {idx < pipelineSteps.length - 1 && (
              <span className="ex-batch-pipeline__sep" aria-hidden="true">
                <ChevronRight size={13} strokeWidth={1.5} />
              </span>
            )}
          </Fragment>
        ))}
      </div>

      {canCancel && onCancelBatch && (
        <div className="ex-batch-actions">
          <button
            type="button"
            className="ex-btn ex-btn--secondary"
            disabled={cancelling}
            onClick={() => onCancelBatch(batch.batchId)}
          >
            <Square size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>{cancelling ? '正在取消未提交部分…' : '取消未提交部分'}</span>
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="ex-batch-items">
          {items.map(item => {
            const itemStatus = renderProcessingStatus(item.processing)
            return (
              <div key={item.sessionKey} className="ex-batch-item-row">
                <div className="ex-batch-item-row__info">
                  <div className="ex-mono ex-ui-text ex-batch-item-row__key">
                    {item.sessionKey}
                  </div>
                  {item.reason && <div className="ex-meta-text">{item.reason}</div>}
                </div>
                <span className="ex-batch-item-row__status ex-meta-text">
                  {itemStatus.icon}
                  <span>{itemStatus.label}</span>
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
