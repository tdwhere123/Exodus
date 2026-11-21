import { useEffect, useState } from 'react'
import { AlertCircle, ArchiveX, CheckCircle2, Clock, PenLine, RefreshCw, ShieldAlert } from 'lucide-react'
import type { GovernanceStatusView, MemoryRef, MemorySurfacePort } from '@exodus/protocol'
import {
  createCorrectionDraft,
  createRetireDraft,
  DEFERRED_GOVERNANCE_ACTIONS,
  GOVERNANCE_PHASE_LABELS,
  isGovernanceActionEnabled,
  submitCorrectionDraft,
  submitRetireDraft,
  type CorrectionDraft,
  type CorrectionPhase,
  type RetireDraft,
} from './memory-graph-query.ts'

function GovernanceStatusBanner({
  phase,
  message,
}: {
  readonly phase: Exclude<CorrectionPhase, 'idle'>
  readonly message: string | null
}) {
  return (
    <div className="ex-memory-gov__status" role="status" data-governance-state={phase}>
      {phase === 'completed' ? (
        <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : phase === 'failed' ? (
        <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : phase === 'unknown_pending_reconcile' ? (
        <ShieldAlert size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : phase === 'retry_needed' ? (
        <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
      )}
      <div className="ex-memory-gov__status-text">
        <strong>{GOVERNANCE_PHASE_LABELS[phase]}</strong>
        {message && <span>{message}</span>}
      </div>
    </div>
  )
}

export function MemoryCorrectionForm({
  memoryRef: ref,
  currentBody,
  governance,
  memoryPort,
  onDetailRefreshed,
  onMemoryRetired,
}: {
  readonly memoryRef: MemoryRef
  readonly currentBody: string
  readonly governance: GovernanceStatusView
  readonly memoryPort: MemorySurfacePort
  readonly onDetailRefreshed: () => void
  readonly onMemoryRetired?: (() => void) | undefined
}) {
  const [activeForm, setActiveForm] = useState<'none' | 'correct' | 'retire'>('none')
  const [draft, setDraft] = useState<CorrectionDraft>(() => createCorrectionDraft(ref, currentBody))
  const [retireDraft, setRetireDraft] = useState<RetireDraft>(() => createRetireDraft(ref))

  useEffect(() => {
    setActiveForm('none')
    setDraft(createCorrectionDraft(ref, currentBody))
    setRetireDraft(createRetireDraft(ref))
  }, [ref])

  const correctEnabled = isGovernanceActionEnabled('correct', governance)
  const correctCap = governance.capabilities.correct.state
  const retireEnabled = isGovernanceActionEnabled('retire', governance)
  const retireCap = governance.capabilities.retire.state
  const submittingCorrect = draft.phase === 'submitting'
  const submittingRetire = retireDraft.phase === 'submitting'

  const handleToggleCorrect = () => {
    if (activeForm === 'correct') {
      setActiveForm('none')
      return
    }
    setDraft(createCorrectionDraft(ref, currentBody))
    setActiveForm('correct')
  }

  const handleToggleRetire = () => {
    if (activeForm === 'retire') {
      setActiveForm('none')
      return
    }
    setRetireDraft(createRetireDraft(ref))
    setActiveForm('retire')
  }

  const handleSubmitCorrect = async () => {
    if (submittingCorrect || !correctEnabled) return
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

  const handleSubmitRetire = async () => {
    if (submittingRetire || !retireEnabled) return
    const pendingDraft: RetireDraft = {
      ...retireDraft,
      phase: 'submitting',
      message: '正在向 Alaya 提交幂等软移除请求…',
    }
    setRetireDraft(pendingDraft)
    const outcome = await submitRetireDraft(memoryPort, pendingDraft)
    setRetireDraft(outcome.draft)
    if (outcome.draft.phase === 'completed') {
      onDetailRefreshed()
      onMemoryRetired?.()
    } else if (outcome.refreshedDetail) {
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
            onClick={handleToggleCorrect}
          >
            <PenLine size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>
              {activeForm === 'correct'
                ? '收起更正'
                : correctEnabled
                  ? '更正此记忆'
                  : correctCap === 'denied'
                    ? '更正（无权限）'
                    : '更正（未接线）'}
            </span>
          </button>
          <button
            type="button"
            className="ex-memory-gov__trigger ex-memory-gov__trigger--retire"
            disabled={!retireEnabled}
            data-action="open-retire-form"
            onClick={handleToggleRetire}
          >
            <ArchiveX size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>
              {activeForm === 'retire'
                ? '收起移除'
                : retireEnabled
                  ? '移除记忆'
                  : retireCap === 'denied'
                    ? '移除（无权限）'
                    : '移除（未接线）'}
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

      {activeForm === 'correct' && (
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
              disabled={submittingCorrect}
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
              disabled={submittingCorrect}
              onChange={e => setDraft(prev => ({ ...prev, correctedText: e.target.value }))}
            />
          </label>

          {draft.phase !== 'idle' && <GovernanceStatusBanner phase={draft.phase} message={draft.message} />}

          <div className="ex-memory-gov__actions">
            <button
              type="button"
              className="ex-btn ex-btn--ghost"
              disabled={submittingCorrect}
              onClick={() => setActiveForm('none')}
            >
              取消
            </button>
            <button
              type="button"
              className={`ex-btn ex-btn--primary${submittingCorrect ? ' ex-btn-pending-glow' : ''}`}
              disabled={submittingCorrect || !correctEnabled}
              data-action="submit-correction"
              onClick={() => { void handleSubmitCorrect() }}
            >
              {submittingCorrect
                ? '提交中…'
                : draft.phase === 'retry_needed' || draft.phase === 'unknown_pending_reconcile'
                  ? '复用请求 ID 重试'
                  : '确认提交更正'}
            </button>
          </div>
        </div>
      )}

      {activeForm === 'retire' && (
        <div
          className="ex-memory-gov__form ex-memory-gov__form--retire ex-morph"
          data-retire-form="true"
          data-request-id={retireDraft.requestId}
        >
          <div className="ex-memory-gov__req-row">
            <span className="ex-meta-text">幂等请求 ID</span>
            <code className="ex-memory-gov__req-id ex-mono">{retireDraft.requestId}</code>
          </div>
          <p className="ex-memory-gov__retire-note">
            软移除后该记忆归入冷存墓碑，原始对话来源仍予以保留。
          </p>
          <label className="ex-form-field">
            <span className="ex-meta-text">软移除说明（可选）</span>
            <input
              type="text"
              className="ex-input"
              aria-label="软移除说明"
              placeholder="例如：该偏好已过时，不再参与后续召回…"
              value={retireDraft.note}
              disabled={submittingRetire}
              onChange={e => setRetireDraft(prev => ({ ...prev, note: e.target.value }))}
            />
          </label>

          {retireDraft.phase !== 'idle' && (
            <GovernanceStatusBanner phase={retireDraft.phase} message={retireDraft.message} />
          )}

          <div className="ex-memory-gov__actions">
            <button
              type="button"
              className="ex-btn ex-btn--ghost"
              disabled={submittingRetire}
              onClick={() => setActiveForm('none')}
            >
              取消
            </button>
            <button
              type="button"
              className={`ex-btn ex-memory-gov__retire-confirm${submittingRetire ? ' ex-btn-pending-glow' : ''}`}
              disabled={submittingRetire || !retireEnabled || retireDraft.phase === 'completed'}
              data-action="submit-retire"
              onClick={() => { void handleSubmitRetire() }}
            >
              {submittingRetire
                ? '提交中…'
                : retireDraft.phase === 'retry_needed' || retireDraft.phase === 'unknown_pending_reconcile'
                  ? '复用请求 ID 重试'
                  : '确认移除'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
