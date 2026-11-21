import { useEffect, useRef } from 'react'
import { AlertTriangle, CheckCircle2, FileText, ShieldAlert, X } from 'lucide-react'
import type { ExternalSourceView, SourceRef, SurfaceResult } from '@exodus/protocol'
import { UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { memoryGraphNotice } from './memory-graph-query.ts'

function focusableElements(root: HTMLElement): HTMLElement[] {
  const selector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
}

export function MemorySourceViewer({
  sourceRef,
  result,
  loading,
  onClose,
}: {
  readonly sourceRef: SourceRef | null
  readonly result: SurfaceResult<ExternalSourceView> | null
  readonly loading: boolean
  readonly onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!sourceRef) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const frame = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true })
    })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusables = focusableElements(dialogRef.current)
      if (focusables.length === 0) return
      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown, true)
      previousFocus?.focus({ preventScroll: true })
    }
  }, [sourceRef, onClose])

  if (!sourceRef) return null

  return (
    <div
      className="ex-memory-modal-backdrop"
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="ex-memory-modal ex-morph"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ex-memory-source-title"
        data-memory-source-viewer="true"
      >
        <div className="ex-memory-modal__head">
          <div className="ex-memory-modal__title-row">
            <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
            <h3 id="ex-memory-source-title" className="ex-memory-modal__title">只读外部来源查看器</h3>
            <span className="ex-memory-group-tag">只读核验</span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="ex-memory-drawer__close"
            aria-label="关闭来源查看器"
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <div className="ex-memory-modal__body">
          <div className="ex-memory-modal__meta-list">
            <div className="ex-memory-modal__meta-row">
              <span className="ex-meta-text">来源标识</span>
              <code className="ex-memory-modal__mono ex-mono">{sourceRef}</code>
            </div>
            {result?.status === 'ok' && (
              <>
                <div className="ex-memory-modal__meta-row">
                  <span className="ex-meta-text">来源类型</span>
                  <span className="ex-ui-label ex-mono">{result.value.origin}</span>
                </div>
                <div className="ex-memory-modal__meta-row">
                  <span className="ex-meta-text">原始路径</span>
                  <span className="ex-memory-modal__path ex-mono">
                    {result.value.originalPath ?? '未记录原始路径'}
                  </span>
                </div>
              </>
            )}
          </div>

          {loading ? (
            <p className="ex-meta-text" role="status">正在经 Host 重核路径、版本、脱敏与实时授权…</p>
          ) : !result ? (
            <p className="ex-meta-text" role="status">等待来源核验结果…</p>
          ) : result.status === 'denied' ? (
            <div className="ex-status-banner ex-status-banner--failed" role="alert" data-source-denied="true">
              <ShieldAlert size={16} strokeWidth={1.5} aria-hidden="true" />
              <div className="ex-status-banner__body">
                <strong>无权查看此外部来源</strong>
                <p className="ex-meta-text ex-status-banner__desc">实时权限校验未通过，不展示任何受限摘录。</p>
              </div>
            </div>
          ) : result.status === 'unavailable' ? (
            <UnwiredNotice
              reason={result.reason}
              title={memoryGraphNotice(result)}
              detail="当前无法经 Host 重核该外部来源。"
            />
          ) : (
            <div className="ex-memory-modal__content">
              {!result.value.available ? (
                <div className="ex-status-banner ex-status-banner--waiting" role="status" data-source-unavailable="true">
                  <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
                  <div className="ex-status-banner__body">
                    <strong>原始文件不可用/路径已改变</strong>
                    <p className="ex-meta-text ex-status-banner__desc">
                      本机原文件已移动或删除，仅展示 Alaya 保留且当前获授权的证据摘录，不静默全盘寻址。
                    </p>
                  </div>
                </div>
              ) : (
                <div className="ex-memory-modal__verified" data-source-available="true">
                  <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>路径与只读权限已核验（只读模式，不修改原文件）</span>
                </div>
              )}

              <div className="ex-memory-modal__excerpt-box">
                <span className="ex-memory-section-eyebrow">获授权只读摘录</span>
                <blockquote className="ex-memory-modal__excerpt">{result.value.excerpt}</blockquote>
              </div>
            </div>
          )}
        </div>

        <div className="ex-memory-modal__foot">
          <button type="button" className="ex-btn ex-btn--secondary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
