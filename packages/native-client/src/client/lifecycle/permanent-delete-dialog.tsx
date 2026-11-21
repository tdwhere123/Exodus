import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BotRecord, ExodusHostPort, HostCommandRequests, LifecycleImpact, LifecycleOp } from '@exodus/protocol'
import { isLifecycleVersionConflict, sameLifecycleImpact } from './lifecycle-impact-model.ts'

export function PermanentDeleteDialog({ bot, hostPort, onDelete, onClose, progress }: {
  readonly bot: BotRecord
  readonly hostPort: ExodusHostPort
  readonly onDelete: (request: HostCommandRequests['permanentlyDelete']) => Promise<LifecycleOp>
  readonly onClose: () => void
  readonly progress: ReactNode
}) {
  const [impact, setImpact] = useState<LifecycleImpact>()
  const [primary, setPrimary] = useState<string | null>()
  const [confirming, setConfirming] = useState(false)
  const [typedName, setTypedName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()
  const confirmInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void hostPort.request('lifecycleImpact', { botId: bot.botId }).then(next => {
      if (active) setImpact(next)
    }, reason => { if (active) setError(String(reason?.message ?? reason)) })
    return () => { active = false }
  }, [hostPort, bot.botId])
  useEffect(() => { if (confirming) confirmInput.current?.focus() }, [confirming])

  function review(next: LifecycleImpact) {
    setImpact(next)
    setConfirming(false)
    setTypedName('')
    setPrimary(undefined)
    setError('删除影响已变化，请重新核对。')
  }

  async function confirm(reviewed: LifecycleImpact) {
    setSubmitting(true)
    setError(undefined)
    try {
      const latest = await hostPort.request('lifecycleImpact', { botId: bot.botId })
      if (!sameLifecycleImpact(latest, reviewed)) { review(latest); return }
      await onDelete({ botId: bot.botId, successorPrimaryBotId: primary ?? null, expectedVersion: reviewed.version, confirmed: true })
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      if (isLifecycleVersionConflict(reason)) {
        try { review(await hostPort.request('lifecycleImpact', { botId: bot.botId })) }
        catch { setError('无法刷新删除影响，请关闭后重试。'); setImpact(undefined) }
      }
    } finally { setSubmitting(false) }
  }

  return (
    <>
      <header className="ex-lifecycle-dialog__head">
        <span className="ex-lifecycle-dialog__eyebrow">不可撤销操作</span>
        <h3 id="ex-lifecycle-title" className="ex-section-title">永久删除 {bot.name}</h3>
      </header>
      {error && <p role="alert" className="ex-profile-editor__error">{error}</p>}
      {impact ? (
        <div className="ex-lifecycle-dialog__body">
          {confirming ? (
            <>
              <label className="ex-form-field">
                <span className="ex-ui-label">输入 Bot 名称「{bot.name}」确认永久删除</span>
                <input ref={confirmInput} className="ex-input" value={typedName} disabled={submitting}
                  placeholder={bot.name} onChange={event => setTypedName(event.target.value)} />
              </label>
              {submitting && progress}
            </>
          ) : (
            <>
              <dl className="ex-lifecycle-impact">
                <div><dt>清理</dt><dd>该 Bot 独占的私有会话、附件及 Exodus 私有快照。Alaya 授权和私有记忆的清理待接入。</dd></div>
                <div><dt>保留</dt><dd>用户导入的来源及原文件、其他 Bot 的独立记忆、Room 共享历史和产物。共享发言的原作者显示为「已删除」。</dd></div>
                <div><dt>在途工作</dt><dd className="ex-tabular">停止 {impact.activeWorkItems.length} 项工作、取消 {impact.pendingDeliveryCount} 条投递、停用 {impact.enabledRoutineCount} 个 Routine。</dd></div>
                {impact.coordinatorRooms.length > 0 && <div><dt>暂停 Coordinator</dt><dd>{impact.coordinatorRooms.map(room => room.name).join('、')}</dd></div>}
              </dl>
              {impact.isPrimary && (
                <label className="ex-form-field">
                  <span className="ex-ui-label">选择主 Bot 继任者</span>
                  <select className="ex-input" value={primary === null ? 'none' : primary === undefined ? '' : `bot:${primary}`}
                    onChange={event => setPrimary(event.target.value === 'none' ? null : event.target.value.slice(4) || undefined)}>
                    <option value="">请选择</option>
                    <option value="none">不指定新主 Bot</option>
                    {impact.primaryCandidates.map(candidate => <option key={candidate.botId} value={`bot:${candidate.botId}`}>{candidate.name}</option>)}
                  </select>
                </label>
              )}
              <p className="ex-lifecycle-danger-note">永久删除无法撤销。</p>
            </>
          )}
        </div>
      ) : !error && (
        <div className="ex-skeleton-group" role="status" aria-label="正在读取删除影响">
          <span className="ex-meta-text">正在读取删除影响…</span>
          <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
          <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
        </div>
      )}
      <div className="ex-lifecycle-dialog__actions">
        {confirming && <button type="button" className="ex-btn ex-btn--ghost" disabled={submitting} onClick={() => { setConfirming(false); setTypedName('') }}>上一步</button>}
        <button type="button" className="ex-btn ex-btn--ghost" disabled={submitting} onClick={onClose}>取消</button>
        {impact && (confirming ? (
          <button
            type="button"
            className={submitting ? 'ex-btn ex-lifecycle-danger ex-btn-pending-glow' : 'ex-btn ex-lifecycle-danger'}
            disabled={submitting || typedName !== bot.name}
            data-lifecycle-submitting={submitting ? true : undefined}
            onClick={() => void confirm(impact)}
          >
            {submitting ? '正在提交…' : '确认永久删除'}
          </button>
        ) : (
          <button type="button" className="ex-btn ex-btn--secondary" disabled={impact.isPrimary && primary === undefined} onClick={() => setConfirming(true)}>下一步</button>
        ))}
      </div>
    </>
  )
}
