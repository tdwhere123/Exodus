import { useRef, useState, type KeyboardEvent } from 'react'
import { AlertCircle, Check, ChevronDown, Pencil, RefreshCw, Trash2, X } from 'lucide-react'
import type { QueueSnapshot } from '@exodus/protocol'
import { RollingNumber } from '../theme/rolling-number.tsx'
import type { SendStateAttr } from './session-send-controller.ts'
import type { StopStatusState } from './use-session-send.ts'

export interface SessionQueueStripProps {
  readonly sendStateAttr: SendStateAttr | null
  readonly isVisiblyQueued: boolean
  readonly queue: QueueSnapshot | null
  readonly stopStatus: StopStatusState
  readonly queueNotice: string | null
  readonly onReconcile?: (() => void) | undefined
  readonly onEditQueued?: ((itemId: string, expectedVersion: number, text: string) => Promise<boolean>) | undefined
  readonly onRemoveQueued?: ((itemId: string, expectedVersion: number) => Promise<boolean>) | undefined
  readonly onDismissQueueNotice?: (() => void) | undefined
  readonly onDismissStopNotice?: (() => void) | undefined
}

function sendStateLabel(attr: SendStateAttr, isVisiblyQueued: boolean): string {
  switch (attr) {
    case 'sending': return '正在发送…'
    case 'admitted': return '已受理 · 等待原生回执'
    case 'native_accepted': return isVisiblyQueued ? '已加入等待队列' : ''
    case 'unknown_pending_reconcile': return '待核实 · 未收到原生回执'
    case 'rejected': return '请求未送达'
  }
}

export function SessionQueueStrip({
  sendStateAttr,
  isVisiblyQueued,
  queue,
  stopStatus,
  queueNotice,
  onReconcile,
  onEditQueued,
  onRemoveQueued,
  onDismissQueueNotice,
  onDismissStopNotice,
}: SessionQueueStripProps) {
  const [expanded, setExpanded] = useState(true)
  const [edit, setEdit] = useState<{ itemId: string, version: number, text: string } | null>(null)
  const [busyItemId, setBusyItemId] = useState<string | null>(null)
  const composingRef = useRef(false)

  const items = queue?.remaining ?? []
  // Omit the heavy status bar during sub-second sending and never show a stuck green banner
  // for normal non-queued native_accepted sends; keep queued, admitted, unknown, and rejected states.
  const showSendBanner = sendStateAttr !== null
    && sendStateAttr !== 'sending'
    && !(sendStateAttr === 'native_accepted' && !isVisiblyQueued)
  const showStopNotice = stopStatus.kind !== 'idle' && Boolean(stopStatus.message)
  const showQueueBox = items.length > 0 || queueNotice !== null
  const hasVisibleContent = showSendBanner || showStopNotice || showQueueBox

  const commitEdit = async () => {
    if (!onEditQueued || !edit?.text.trim() || busyItemId) return
    setBusyItemId(edit.itemId)
    try {
      await onEditQueued(edit.itemId, edit.version, edit.text.trim())
      setEdit(null)
    } finally {
      setBusyItemId(null)
    }
  }

  const handleRemove = async (itemId: string, expectedVersion: number) => {
    if (!onRemoveQueued || busyItemId) return
    setBusyItemId(itemId)
    try {
      await onRemoveQueued(itemId, expectedVersion)
      if (edit?.itemId === itemId) setEdit(null)
    } finally {
      setBusyItemId(null)
    }
  }

  const handleEditKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      void commitEdit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setEdit(null)
    }
  }

  return (
    <div
      ref={el => { if (el) el.inert = !hasVisibleContent }}
      className="ex-queue-drawer"
      data-open={hasVisibleContent ? 'true' : 'false'}
      aria-hidden={!hasVisibleContent || undefined}
    >
      <div className="ex-queue-drawer__inner">
        {hasVisibleContent && (
          <div className="ex-queue-stack">
      {showSendBanner && sendStateAttr && (
        <div
          className={`ex-send-status ex-send-status--${sendStateAttr}`}
          data-send-state={sendStateAttr}
          role="status"
          aria-live="polite"
        >
          <span className="ex-send-status__text">
            {sendStateAttr === 'unknown_pending_reconcile' && (
              <AlertCircle size={13} strokeWidth={1.5} aria-hidden="true" />
            )}
            <span>{sendStateLabel(sendStateAttr, isVisiblyQueued)}</span>
          </span>
          {sendStateAttr === 'unknown_pending_reconcile' && onReconcile && (
            <button
              type="button"
              className="ex-queue-action-btn ex-queue-action-btn--reconcile"
              data-action="reconcile-send"
              onClick={onReconcile}
            >
              <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
              <span>核实并续发</span>
            </button>
          )}
        </div>
      )}

      {showStopNotice && stopStatus.message && (
        <div
          className={`ex-stop-notice ex-stop-notice--${stopStatus.kind}`}
          data-stop-notice={stopStatus.kind}
          role="status"
          aria-live="polite"
        >
          <span>{stopStatus.message}</span>
          {onDismissStopNotice && stopStatus.kind !== 'stopping' && (
            <button
              type="button"
              className="ex-queue-icon-btn"
              aria-label="关闭停止提示"
              onClick={onDismissStopNotice}
            >
              <X size={12} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {showQueueBox && (
        <section className="ex-queue-strip" data-queue-strip="true" aria-label="当前会话等待队列">
          <div className="ex-queue-strip__head">
            <button
              type="button"
              className="ex-queue-strip__toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(prev => !prev)}
            >
              <ChevronDown
                size={13}
                strokeWidth={1.5}
                className={expanded ? 'ex-queue-strip__chevron ex-queue-strip__chevron--open' : 'ex-queue-strip__chevron'}
                aria-hidden="true"
              />
              <span className="ex-tabular">
                排队中 · <RollingNumber value={items.length} /> 条待处理
              </span>
            </button>
            {queueNotice && (
              <span className="ex-queue-strip__notice" role="status">
                <span>{queueNotice}</span>
                {onDismissQueueNotice && (
                  <button
                    type="button"
                    className="ex-queue-icon-btn"
                    aria-label="关闭队列提示"
                    onClick={onDismissQueueNotice}
                  >
                    <X size={11} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                )}
              </span>
            )}
          </div>

          {items.length > 0 && (
            <div
              ref={el => { if (el) el.inert = !expanded }}
              className="ex-queue-strip__fold"
              data-expanded={expanded ? 'true' : 'false'}
              aria-hidden={!expanded || undefined}
            >
              <div className="ex-queue-strip__fold-inner">
                <ul className="ex-queue-strip__list">
                  {items.map(item => {
                    const isEditing = edit?.itemId === item.itemId
                    const isBusy = busyItemId === item.itemId
                    const canEdit = item.target === 'next-turn' && Boolean(onEditQueued)
                    return (
                      <li
                        key={item.itemId}
                        className="ex-queue-item"
                        data-queue-item={item.itemId}
                        data-queue-version={item.version}
                        data-queue-target={item.target}
                      >
                        {isEditing ? (
                          <div className="ex-queue-item__edit-row">
                            <input
                              type="text"
                              className="ex-queue-item__input"
                              value={edit.text}
                              aria-label="编辑待处理文本"
                              disabled={isBusy}
                              autoFocus
                              onCompositionStart={() => { composingRef.current = true }}
                              onCompositionEnd={() => { composingRef.current = false }}
                              onChange={e => setEdit({ ...edit, text: e.target.value })}
                              onKeyDown={handleEditKeyDown}
                            />
                            <button
                              type="button"
                              className="ex-queue-icon-btn ex-queue-icon-btn--confirm"
                              aria-label="保存修改"
                              data-action="queue-edit-save"
                              disabled={isBusy || !edit.text.trim()}
                              onClick={() => { void commitEdit() }}
                            >
                              <Check size={13} strokeWidth={1.5} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="ex-queue-icon-btn"
                              aria-label="取消编辑"
                              disabled={isBusy}
                              onClick={() => setEdit(null)}
                            >
                              <X size={13} strokeWidth={1.5} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="ex-queue-item__text" title={item.text}>{item.text}</span>
                            <span className="ex-queue-item__actions">
                              {canEdit && (
                                <button
                                  type="button"
                                  className="ex-queue-icon-btn"
                                  aria-label="编辑排队文本"
                                  title="编辑未开始处理的纯文本"
                                  data-action="queue-edit"
                                  disabled={isBusy}
                                  onClick={() => setEdit({ itemId: item.itemId, version: item.version, text: item.text })}
                                >
                                  <Pencil size={12} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              )}
                              {onRemoveQueued && (
                                <button
                                  type="button"
                                  className="ex-queue-icon-btn ex-queue-icon-btn--danger"
                                  aria-label="移除排队消息"
                                  title="移除此条排队消息"
                                  data-action="queue-remove"
                                  disabled={isBusy}
                                  onClick={() => { void handleRemove(item.itemId, item.version) }}
                                >
                                  <Trash2 size={12} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              )}
                            </span>
                          </>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </div>
          )}
        </section>
      )}
          </div>
        )}
      </div>
    </div>
  )
}
