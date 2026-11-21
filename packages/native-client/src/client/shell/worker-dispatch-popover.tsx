import { useEffect, useRef, useState } from 'react'
import { Play, Sparkles, X } from 'lucide-react'
import type { BotRecord, ExodusHostPort, SessionBinding } from '@exodus/protocol'
import type { ActiveBranchView } from './branch-view-types.ts'
import { DirectoryPickerField } from './directory-picker-popover.tsx'

export function WorkerDispatchButton({
  hostPort,
  bot,
  binding,
  defaultCwd,
  onDispatched,
}: {
  readonly hostPort: ExodusHostPort
  readonly bot: BotRecord
  readonly binding: SessionBinding
  readonly defaultCwd?: string | null | undefined
  readonly onDispatched: (view: Extract<ActiveBranchView, { kind: 'worker' }>) => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [brief, setBrief] = useState('')
  const [cwd, setCwd] = useState<string | null>(defaultCwd ?? binding.cwd ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 120, right: 24 })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!open) return
    setCwd(defaultCwd ?? binding.cwd ?? null)
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const right = Math.max(12, window.innerWidth - rect.right)
      const top = Math.max(16, Math.min(window.innerHeight - 340, rect.bottom + 8))
      setPos({ top, right })
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, defaultCwd, binding.cwd])

  const handleDispatch = async (event: React.FormEvent) => {
    event.preventDefault()
    const cleanTitle = title.trim()
    if (!cleanTitle || busy) return
    const taskBrief = brief.trim() || cleanTitle
    setBusy(true)
    setError(null)
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    try {
      const workItem = await hostPort.request('createWorkItem', {
        requestId: `worker-work:${nonce}`,
        ownerBotId: bot.botId,
        originBindingId: binding.bindingId,
        title: cleanTitle,
        goal: taskBrief,
        acceptanceCriteria: '返回清晰可合并的结论摘要',
      })
      const receipt = await hostPort.request('dispatchWorker', {
        requestId: `worker-dispatch:${nonce}`,
        workItemId: workItem.workItemId,
        callerBotId: bot.botId,
        taskBrief,
        ...(cwd ? { cwd } : {}),
      })
      setTitle('')
      setBrief('')
      setOpen(false)
      await onDispatched({
        kind: 'worker',
        workItemId: receipt.workItem.workItemId,
        branchId: receipt.binding.bindingId,
        originBindingId: receipt.workItem.originBindingId,
        title: receipt.workItem.title,
        callerBotId: receipt.workItem.ownerBotId,
        status: receipt.workItem.status,
        goal: receipt.workItem.goal,
        acceptanceCriteria: receipt.workItem.acceptanceCriteria,
        delegationMessage: taskBrief,
        steps: [],
        retryMeta: `重试 ${receipt.workItem.retryBudgetUsed}/${receipt.workItem.maxRetries}`,
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ex-worker-dispatch">
      <button
        ref={triggerRef}
        type="button"
        className="ex-companion-pill"
        data-action="dispatch-worker"
        aria-expanded={open}
        disabled={bot.readinessState !== 'ready'}
        title={bot.readinessState === 'ready' ? '派发独立后台 Worker 执行专项任务' : '模型未就绪，暂不可派发 Worker'}
        onClick={() => setOpen(prev => !prev)}
      >
        <Sparkles size={13.5} strokeWidth={1.5} aria-hidden="true" />
        <span>派发后台 Worker</span>
      </button>

      {open && (
        <form
          ref={popoverRef}
          className="ex-worker-dispatch__popover ex-morph"
          role="dialog"
          aria-label="派发后台 Worker"
          data-worker-dispatch-popover="true"
          style={{ top: pos.top, right: pos.right }}
          onSubmit={handleDispatch}
        >
          <div className="ex-worker-dispatch__head">
            <span className="ex-worker-dispatch__title">派发后台 Worker</span>
            <button type="button" className="ex-dir-picker__close" aria-label="关闭派发窗口" onClick={() => setOpen(false)}>
              <X size={13.5} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <label className="ex-form-field">
            <span className="ex-ui-label">任务标题</span>
            <input
              type="text"
              className="ex-input"
              aria-label="Worker 任务标题"
              placeholder="例如：核查近期变更与测试覆盖"
              value={title}
              disabled={busy}
              autoFocus
              onChange={e => setTitle(e.target.value)}
            />
          </label>
          <label className="ex-form-field">
            <span className="ex-ui-label">执行说明（可选）</span>
            <textarea
              className="ex-charter-panel__textarea"
              rows={3}
              aria-label="Worker 执行说明"
              placeholder="临时独立会话，不挂载长期记忆；写明目标与期望产出。"
              value={brief}
              disabled={busy}
              onChange={e => setBrief(e.target.value)}
            />
          </label>
          <DirectoryPickerField value={cwd} label="执行目录（可选）" onChange={setCwd} />
          {error && <p className="ex-profile-editor__error" role="alert">{error}</p>}
          <div className="ex-worker-dispatch__actions">
            <button type="button" className="ex-btn ex-btn--ghost" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </button>
            <button
              type="submit"
              className="ex-btn ex-btn--primary"
              data-action="confirm-dispatch-worker"
              disabled={busy || !title.trim()}
            >
              <Play size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>{busy ? '派发中…' : '立即派发'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
