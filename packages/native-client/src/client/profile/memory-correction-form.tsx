import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Clock, PenLine, RefreshCw, ShieldAlert } from 'lucide-react'
import type { GovernanceStatusView, MemoryRef, MemorySurfacePort } from '@exodus/protocol'
import {
  createCorrectionDraft,
  DEFERRED_GOVERNANCE_ACTIONS,
  GOVERNANCE_PHASE_LABELS,
  isGovernanceActionEnabled,
  submitCorrectionDraft,
  type CorrectionDraft,
} from './memory-graph-query.ts'

export function MemoryCorrectionForm({
  memoryRef: ref,
  currentBody,
  governance,
  memoryPort,
  onDetailRefreshed,
}: {
  readonly memoryRef: MemoryRef
  readonly currentBody: string
  readonly governance: GovernanceStatusView
  readonly memoryPort: MemorySurfacePort
  readonly onDetailRefreshed: () => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<CorrectionDraft>(() => createCorrectionDraft(ref, currentBody))

  useEffect(() => {
    setOpen(false)
    setDraft(createCorrectionDraft(ref, currentBody))
  }, [ref])

  const correctEnabled = isGovernanceActionEnabled('correct', governance)
  const correctCap = governance.capabilities.correct.state
  const submitting = draft.phase === 'submitting'

  const handleOpen = () => {
    setDraft(createCorrectionDraft(ref, currentBody))
    setOpen(true)
  }

  const handleSubmit = async () => {
    if (submitting || !correctEnabled) return
    const pendingDraft: CorrectionDraft = {
      ...draft,
      phase: 'submitting',
      message: '正在向 Alaya 提交幂等纠错请求…',
    }
    setDraft(pendingDraft)
    const outcome = await submitCorrectionDraft(memoryPort, pendingDraft)
    setDraft(outcome.draft)
    if (outcome.draft.phase === 'completed' || outcome.refreshedDetail) {
      onDetailRefreshed()
    }
  }

  return (
    <section className="ex-memory-gov" aria-label="记忆治理" data-memory-governance="true">
      <div className="ex-memory-gov__head">
        <div className="ex-memory-gov__lead">
          <span className="ex-memory-section-eyebrow">核对与治理</span>
          <button
            type="button"
            className="ex-memory-gov__trigger"
            disabled={!correctEnabled}
            data-action="open-correction-form"
            onClick={() => (open ? setOpen(false) : handleOpen())}
          >
            <PenLine size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>
              {open ? '收起更正' : correctEnabled ? '更正此记忆' : correctCap === 'denied' ? '更正（无权限）' : '更正（未接线）'}
            </span>
          </button>
        </div>

        <div className="ex-memory-gov__deferred" aria-label="待成本评估治理动作">
          {DEFERRED_GOVERNANCE_ACTIONS.map(item => (
            <button
              key={item.action}
              type="button"
              className="ex-memory-gov__deferred-btn"
              disabled
              data-deferred-action={item.action}
            >
              <span>{item.label}</span>
              <span className="ex-memory-gov__deferred-tag">{item.statusLabel}</span>
            </button>
          ))}
        </div>
      </div>

      {open && (
        <div className="ex-memory-gov__form ex-morph" data-correction-form="true" data-request-id={draft.requestId}>
          <div className="ex-memory-gov__req-row">
            <span className="ex-meta-text">幂等请求 ID</span>
            <code className="ex-memory-gov__req-id ex-mono">{draft.requestId}</code>
          </div>
          <label className="ex-form-field">
            <span className="ex-meta-text">纠错说明（可选）</span>
            <input
              type="text"
              className="ex-input"
              aria-label="纠错说明"
              placeholder="说明原记忆哪里不准确…"
              value={draft.note}
              disabled={submitting}
              onChange={e => setDraft(prev => ({ ...prev, note: e.target.value }))}
            />
          </label>
          <label className="ex-form-field">
            <span className="ex-meta-text">建议更正内容（由 Alaya 异步处理，不改动原始来源）</span>
            <textarea
              className="ex-input ex-memory-gov__textarea"
              aria-label="更正内容"
              rows={3}
              value={draft.correctedText}
              disabled={submitting}
              onChange={e => setDraft(prev => ({ ...prev, correctedText: e.target.value }))}
            />
          </label>

          {draft.phase !== 'idle' && (
            <div className="ex-memory-gov__status" role="status" data-governance-state={draft.phase}>
              {draft.phase === 'completed' ? (
                <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : draft.phase === 'failed' ? (
                <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : draft.phase === 'unknown_pending_reconcile' ? (
                <ShieldAlert size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : draft.phase === 'retry_needed' ? (
                <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
              )}
              <div className="ex-memory-gov__status-text">
                <strong>{GOVERNANCE_PHASE_LABELS[draft.phase]}</strong>
                {draft.message && <span>{draft.message}</span>}
              </div>
            </div>
          )}

          <div className="ex-memory-gov__actions">
            <button
              type="button"
              className="ex-btn ex-btn--ghost"
              disabled={submitting}
              onClick={() => setOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="ex-btn ex-btn--primary"
              disabled={submitting || !correctEnabled}
              data-action="submit-correction"
              onClick={() => { void handleSubmit() }}
            >
              {submitting
                ? '提交中…'
                : draft.phase === 'retry_needed' || draft.phase === 'unknown_pending_reconcile'
                  ? '复用请求 ID 重试'
                  : '确认提交更正'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
