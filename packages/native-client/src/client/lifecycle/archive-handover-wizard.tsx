import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BotRecord, ExodusHostPort, HostCommandRequests, LifecycleImpact, LifecycleOp } from '@exodus/protocol'
import {
  archiveStepReady, isLifecycleVersionConflict, sameLifecycleImpact, type CoordinatorChoices,
} from './lifecycle-impact-model.ts'

const steps = ['归档影响', '主 Bot 交接', 'Room Coordinator 交接', '在途工作', '确认归档'] as const

export function ArchiveHandoverWizard({ bot, hostPort, onArchive, onClose, progress }: {
  readonly bot: BotRecord
  readonly hostPort: ExodusHostPort
  readonly onArchive: (request: HostCommandRequests['archive']) => Promise<LifecycleOp>
  readonly onClose: () => void
  readonly progress: ReactNode
}) {
  const [impact, setImpact] = useState<LifecycleImpact>()
  const [step, setStep] = useState(0)
  const [primary, setPrimary] = useState<string | null>()
  const [rooms, setRooms] = useState<CoordinatorChoices>({})
  const [acknowledged, setAcknowledged] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    let active = true
    void hostPort.request('lifecycleImpact', { botId: bot.botId }).then(result => {
      if (active) setImpact(result)
    }, reason => { if (active) setError(String(reason?.message ?? reason)) })
    return () => { active = false }
  }, [hostPort, bot.botId])
  useEffect(() => { heading.current?.focus() }, [step])

  function resetImpact(next: LifecycleImpact) {
    setImpact(next)
    setStep(0)
    setPrimary(undefined)
    setRooms({})
    setAcknowledged(false)
  }

  async function confirm(reviewed: LifecycleImpact) {
    setSubmitting(true)
    setError(undefined)
    const handedOff: string[] = []
    try {
      const latest = await hostPort.request('lifecycleImpact', { botId: bot.botId })
      if (!sameLifecycleImpact(latest, reviewed)) {
        resetImpact(latest)
        setError('影响已变化，请重新核对。')
        return
      }
      for (const room of reviewed.coordinatorRooms) {
        const successor = rooms[room.roomId]
        if (successor == null) continue
        await hostPort.request('handoffCoordinator', {
          roomId: room.roomId, nextCoordinatorBotId: successor, expectedVersion: room.version,
        })
        handedOff.push(room.name)
      }
      if (handedOff.length > 0) {
        const afterHandoff = await hostPort.request('lifecycleImpact', { botId: bot.botId })
        const expected = { ...reviewed, coordinatorRooms: reviewed.coordinatorRooms.filter(room => rooms[room.roomId] === null) }
        if (!sameLifecycleImpact(expected, afterHandoff)) {
          resetImpact(afterHandoff)
          setError(`已交接 ${handedOff.join('、')}。其他影响已变化，请重新核对。`)
          return
        }
      }
      await onArchive({ botId: bot.botId, expectedVersion: reviewed.version, successorPrimaryBotId: primary ?? null })
      onClose()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      const handoff = handedOff.length > 0 ? `已交接 ${handedOff.join('、')}。 ` : ''
      try {
        resetImpact(await hostPort.request('lifecycleImpact', { botId: bot.botId }))
        setError(`${handoff}${isLifecycleVersionConflict(reason) ? '版本已变化，请重新核对。' : message}`)
      } catch {
        setError(`${handoff}${message}。无法刷新影响，请关闭后重试。`)
        setImpact(undefined)
      }
    } finally { setSubmitting(false) }
  }

  return (
    <>
      <header className="ex-lifecycle-dialog__head">
        <div className="ex-lifecycle-steps" aria-hidden="true">
          {steps.map((label, idx) => (
            <span
              key={label}
              className="ex-lifecycle-steps__bar"
              data-state={idx < step ? 'done' : idx === step ? 'active' : 'idle'}
            />
          ))}
        </div>
        <h3 id="ex-lifecycle-title" className="ex-section-title" ref={heading} tabIndex={-1}>归档 {bot.name}</h3>
        <p className="ex-meta-text ex-lifecycle-dialog__sub" aria-live="polite">第 {step + 1} / {steps.length} 步 · {steps[step]}</p>
      </header>
      {error && <p role="alert" className="ex-profile-editor__error">{error}</p>}
      {!impact && !error && (
        <div className="ex-skeleton-group" role="status" aria-label="正在读取归档影响">
          <span className="ex-meta-text">正在读取归档影响…</span>
          <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
          <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
        </div>
      )}
      {impact && (
        <div className="ex-lifecycle-dialog__body">
          {step === 0 && (
            <>
              <p className="ex-lifecycle-dialog__lead">保留私有对话和已发布的 Room 共享内容。此 Bot 停止接收新任务并退出所在 Room。</p>
              <dl className="ex-lifecycle-impact">
                <div><dt>主 Bot</dt><dd>{impact.isPrimary ? '需要决定继任者' : '没有主 Bot 职责'}</dd></div>
                <div><dt>所属 Room</dt><dd>{impact.memberRooms.map(room => room.name).join('、') || '无'}</dd></div>
                <div><dt>担任 Coordinator</dt><dd>{impact.coordinatorRooms.map(room => room.name).join('、') || '无'}</dd></div>
              </dl>
            </>
          )}
          {step === 1 && (impact.isPrimary ? (
            <label className="ex-form-field">
              <span className="ex-ui-label">选择主 Bot 继任者</span>
              <select className="ex-input" value={primary === null ? 'none' : primary === undefined ? '' : `bot:${primary}`}
                onChange={event => setPrimary(event.target.value === 'none' ? null : event.target.value.slice(4) || undefined)}>
                <option value="">请选择</option>
                <option value="none">不指定新主 Bot</option>
                {impact.primaryCandidates.map(candidate => <option key={candidate.botId} value={`bot:${candidate.botId}`}>{candidate.name}</option>)}
              </select>
            </label>
          ) : <p className="ex-lifecycle-dialog__lead">此 Bot 当前没有主 Bot 职责。</p>)}
          {step === 2 && (impact.coordinatorRooms.length > 0 ? impact.coordinatorRooms.map(room => (
            <label key={room.roomId} className="ex-form-field">
              <span className="ex-ui-label">{room.name} 的 Coordinator</span>
              <select className="ex-input" value={rooms[room.roomId] === null ? 'pause' : rooms[room.roomId] ? `bot:${rooms[room.roomId]}` : ''}
                onChange={event => {
                  const value = event.target.value
                  setRooms(current => {
                    const next = { ...current }
                    if (!value) delete next[room.roomId]
                    else next[room.roomId] = value === 'pause' ? null : value.slice(4)
                    return next
                  })
                }}>
                <option value="">请选择</option>
                <option value="pause">暂停 Coordinator</option>
                {room.eligibleSuccessors.map(candidate => <option key={candidate.botId} value={`bot:${candidate.botId}`}>{candidate.name}</option>)}
              </select>
            </label>
          )) : <p className="ex-lifecycle-dialog__lead">此 Bot 当前没有 Room Coordinator 职责。</p>)}
          {step === 3 && (
            <>
              <p className="ex-lifecycle-dialog__lead ex-tabular">{impact.activeWorkItems.length} 项在途工作 · {impact.pendingDeliveryCount} 条待处理投递 · {impact.enabledRoutineCount} 个已启用 Routine</p>
              {impact.activeWorkItems.length > 0 && (
                <ul className="ex-lifecycle-work-list">
                  {impact.activeWorkItems.map(work => <li key={work.workItemId}>{work.title}</li>)}
                </ul>
              )}
              <label className="ex-checkbox-row ex-lifecycle-ack">
                <span className="ex-ui-text">我确认停止在途工作、取消待处理投递并停用 Routine。</span>
                <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
              </label>
            </>
          )}
          {step === 4 && (
            <>
              {(impact.isPrimary || impact.coordinatorRooms.length > 0) && (
                <dl className="ex-lifecycle-impact">
                  {impact.isPrimary && <div><dt>主 Bot</dt><dd>{primary === null ? '留空' : impact.primaryCandidates.find(candidate => candidate.botId === primary)?.name}</dd></div>}
                  {impact.coordinatorRooms.map(room => (
                    <div key={room.roomId}><dt>{room.name}</dt><dd>{rooms[room.roomId] === null ? '暂停 Coordinator' : room.eligibleSuccessors.find(candidate => candidate.botId === rooms[room.roomId])?.name}</dd></div>
                  ))}
                </dl>
              )}
              <p className="ex-meta-text">确认后将先提交选定的 Coordinator 交接，再归档此 Bot。</p>
              {submitting && progress}
            </>
          )}
        </div>
      )}
      <div className="ex-lifecycle-dialog__actions">
        {step > 0 && <button type="button" className="ex-btn ex-btn--ghost" disabled={submitting} onClick={() => setStep(step - 1)}>上一步</button>}
        <button type="button" className="ex-btn ex-btn--ghost" disabled={submitting} onClick={onClose}>取消</button>
        {impact && (step === 4 ? (
          <button
            type="button"
            className={submitting ? 'ex-btn ex-btn--primary ex-btn-pending-glow' : 'ex-btn ex-btn--primary'}
            disabled={submitting}
            data-lifecycle-submitting={submitting ? true : undefined}
            onClick={() => void confirm(impact)}
          >
            {submitting ? '正在归档…' : '确认归档'}
          </button>
        ) : (
          <button type="button" className="ex-btn ex-btn--primary" disabled={!archiveStepReady(step, impact, primary, rooms, acknowledged)}
            onClick={() => setStep(step + 1)}>下一步</button>
        ))}
      </div>
    </>
  )
}
