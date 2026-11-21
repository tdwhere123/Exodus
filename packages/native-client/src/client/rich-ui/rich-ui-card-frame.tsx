import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, Copy, Maximize2, Minimize2, MoreHorizontal, PanelRight, PanelRightClose, Quote, RefreshCw } from 'lucide-react'
import {
  RICH_UI_LIMITS,
  type QuoteRef,
  type RichUiDegradeReason,
  type RichUiItemView,
  type RichUiView,
} from '@exodus/protocol'
import { QUOTE_ANCHOR_ATTRS } from '../shell/quote-anchor-attrs.ts'
import { useQuoteSink } from '../shell/quote-sink.tsx'
import { requestCloseRightPreview, requestRightPreview, useVisibleRightPreviewKey } from '../shell/right-preview-channel.ts'
import { ACTION_REJECT_LABELS, type RichUiActionPhase } from './use-rich-ui-action.ts'

const RIGHT_PREVIEW_TYPES = new Set(['table', 'chart', 'document_preview', 'compare', 'excerpt'])

export const DEGRADE_REASON_LABELS: Readonly<Record<RichUiDegradeReason, string>> = {
  path_denied: '文件路径超出工作区授权范围',
  source_missing: '数据源文件不存在或已被移除',
  source_too_large: '数据源超出单次安全大小上限',
  parse_failed: '数据源格式解析失败',
  unknown_component: '未知组件类型，已降级为只读视图',
  version_unsupported: '组件版本暂不支持，已降级为只读视图',
  source_stale: '数据源已更新，旧缓存已停用',
  access_revoked: '数据源访问权限已撤回',
  invalid_params: '组件参数或字段映射无效',
}

const TYPE_LABELS: Readonly<Record<string, string>> = {
  table: '数据表',
  chart: '图表',
  metric: '指标',
  compare: '对比',
  excerpt: '摘录',
  choice: '单选',
  form: '表单',
  range: '区间',
  checklist: '清单',
  tabs: '分组',
  document_preview: '文档预览',
}

export function RichUiCardFrame({
  view,
  item,
  degradedReason,
  quoteSummary,
  previewContent,
  children,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly degradedReason?: RichUiDegradeReason | null | undefined
  readonly quoteSummary?: (() => string) | undefined
  readonly previewContent?: (() => string) | undefined
  readonly children?: ReactNode | undefined
}) {
  const quoteSink = useQuoteSink()
  const [expanded, setExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copiedRef, setCopiedRef] = useState(false)
  const [quotedFlash, setQuotedFlash] = useState(false)
  const expandBtnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const title = item.title ?? TYPE_LABELS[item.type] ?? item.type
  const effectiveDegrade = degradedReason ?? (item.status === 'degraded' ? item.degradedReason : null)
  const canRightPreview = !effectiveDegrade && (Boolean(previewContent) || RIGHT_PREVIEW_TYPES.has(item.type))
  const previewKey = `${view.viewId}:${item.itemId}`
  // Canvas behaviour: while the Right Preview shows this card, the inline copy
  // folds to a calm indicator instead of rendering the same data twice.
  const previewingRight = useVisibleRightPreviewKey() === previewKey && canRightPreview && !expanded

  useEffect(() => {
    if (!expanded) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setExpanded(false)
        expandBtnRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])

  useEffect(() => {
    if (!menuOpen) return
    const onPointer = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [menuOpen])

  const handleQuote = useCallback(() => {
    if (!quoteSink) return
    const summaryText = (quoteSummary ? quoteSummary() : title).trim()
    const bounded = summaryText.length > RICH_UI_LIMITS.maxQuoteChars
      ? `${summaryText.slice(0, RICH_UI_LIMITS.maxQuoteChars - 1)}…`
      : (summaryText || title)
    const ref: QuoteRef = {
      kind: 'rich_ui',
      viewId: view.viewId,
      itemId: item.itemId,
      sourceVersion: item.dataset?.sourceVersion ?? null,
      snippet: bounded,
    }
    quoteSink.setQuoteRefs(prev => {
      const deduped = prev.filter(entry => !(entry.kind === 'rich_ui' && entry.viewId === ref.viewId && entry.itemId === ref.itemId))
      return [...deduped, ref].slice(-RICH_UI_LIMITS.maxQuoteRefs)
    })
    setQuotedFlash(true)
    window.setTimeout(() => setQuotedFlash(false), 1400)
  }, [item.dataset?.sourceVersion, item.itemId, quoteSink, quoteSummary, title, view.viewId])

  const handleCopyRef = useCallback(() => {
    const versionPart = item.dataset ? `@${item.dataset.sourceVersion}` : ''
    const refText = `${view.viewId}:${item.itemId}${versionPart}`
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(refText).catch(() => undefined)
    }
    setCopiedRef(true)
    setMenuOpen(false)
    window.setTimeout(() => setCopiedRef(false), 1600)
  }, [item.dataset, item.itemId, view.viewId])

  const handleRightPreview = useCallback(() => {
    const subtitle = item.dataset
      ? `${item.dataset.displayName}${item.dataset.rowCount !== null ? ` · ${item.dataset.rowCount} 行` : ''}`
      : (TYPE_LABELS[item.type] ?? item.type)
    const content = (previewContent ? previewContent() : (quoteSummary ? quoteSummary() : title)).trim()
    requestRightPreview({
      key: previewKey,
      title,
      subtitle,
      kind: 'rich_ui',
      content: content || title,
    })
  }, [item.dataset, item.type, previewContent, previewKey, quoteSummary, title])

  const quoteAttrs = {
    [QUOTE_ANCHOR_ATTRS.source]: 'rich_ui',
    [QUOTE_ANCHOR_ATTRS.viewId]: view.viewId,
    [QUOTE_ANCHOR_ATTRS.itemId]: item.itemId,
    ...(item.dataset ? { [QUOTE_ANCHOR_ATTRS.sourceVersion]: item.dataset.sourceVersion } : {}),
  }

  return (
    <div className={expanded ? 'ex-rui-host ex-rui-host--expanded' : 'ex-rui-host'}>
      {expanded && (
        <div
          className="ex-rui-backdrop"
          aria-hidden="true"
          onClick={() => {
            setExpanded(false)
            expandBtnRef.current?.focus()
          }}
        />
      )}
      <article
        className={expanded ? 'ex-rui-card ex-rui-card--expanded' : 'ex-rui-card'}
        role={expanded ? 'dialog' : 'region'}
        aria-modal={expanded ? true : undefined}
        aria-label={title}
        data-rich-ui-card={item.type}
        data-rich-ui-key={item.key}
        data-rich-ui-status={effectiveDegrade ? 'degraded' : 'ready'}
        data-previewing-right={previewingRight ? 'true' : 'false'}
        {...quoteAttrs}
      >
        <header className="ex-rui-card__header">
          <div className="ex-rui-card__title-group">
            <span className="ex-rui-card__title">{title}</span>
            {item.dataset && (
              <span className="ex-rui-card__meta ex-tabular">
                {item.dataset.displayName}
                {item.dataset.rowCount !== null ? ` · ${item.dataset.rowCount} 行` : ''}
              </span>
            )}
          </div>
          <div className="ex-rui-toolbar" role="toolbar" aria-label="组件操作">
            {canRightPreview && (
              <button
                type="button"
                className="ex-rui-tool-btn"
                data-rich-ui-action="right-preview"
                aria-label={previewingRight ? '收起右侧预览' : '在右侧预览'}
                aria-pressed={previewingRight}
                title={previewingRight ? '收起预览' : '右侧预览'}
                onClick={previewingRight ? () => requestCloseRightPreview(previewKey) : handleRightPreview}
              >
                {previewingRight
                  ? <PanelRightClose size={14} strokeWidth={1.5} aria-hidden="true" />
                  : <PanelRight size={14} strokeWidth={1.5} aria-hidden="true" />}
                <span className="ex-rui-tool-btn__label">{previewingRight ? '收起预览' : '右侧预览'}</span>
              </button>
            )}
            <button
              ref={expandBtnRef}
              type="button"
              className="ex-rui-tool-btn"
              data-rich-ui-action="expand"
              aria-label={expanded ? '收起视图' : '放大视图'}
              title={expanded ? '收起' : '放大'}
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded
                ? <Minimize2 size={14} strokeWidth={1.5} aria-hidden="true" />
                : <Maximize2 size={14} strokeWidth={1.5} aria-hidden="true" />}
              <span className="ex-rui-tool-btn__label">{expanded ? '收起' : '放大'}</span>
            </button>
            <button
              type="button"
              className="ex-rui-tool-btn"
              data-rich-ui-action="quote"
              aria-label="引用继续提问"
              title="引用"
              disabled={!quoteSink}
              onClick={handleQuote}
            >
              {quotedFlash
                ? <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                : <Quote size={14} strokeWidth={1.5} aria-hidden="true" />}
              <span className="ex-rui-tool-btn__label">{quotedFlash ? '已引用' : '引用'}</span>
            </button>
            <div className="ex-rui-more" ref={menuRef}>
              <button
                type="button"
                className="ex-rui-tool-btn"
                data-rich-ui-action="more"
                aria-label="更多操作"
                aria-expanded={menuOpen}
                title="更多"
                onClick={() => setMenuOpen(prev => !prev)}
              >
                <MoreHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
              {menuOpen && (
                <div className="ex-rui-more__menu ex-morph" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="ex-rui-more__item"
                    onClick={handleCopyRef}
                  >
                    {copiedRef
                      ? <Check size={13} strokeWidth={1.5} aria-hidden="true" />
                      : <Copy size={13} strokeWidth={1.5} aria-hidden="true" />}
                    <span>{copiedRef ? '已复制引用' : '复制数据引用'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {effectiveDegrade ? (
          <div className="ex-rui-degraded" role="status" data-rich-ui-degraded={effectiveDegrade}>
            <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
            <div className="ex-rui-degraded__text">
              <span className="ex-rui-degraded__reason">{DEGRADE_REASON_LABELS[effectiveDegrade]}</span>
              <span className="ex-rui-degraded__code ex-tabular">{effectiveDegrade}</span>
            </div>
          </div>
        ) : (
          <>
            {previewingRight && (
              <div className="ex-rui-previewing" role="status" data-rich-ui-previewing="right">
                <span className="ex-rui-previewing__dot" aria-hidden="true" />
                <span className="ex-rui-previewing__text">正在右侧预览</span>
                <button type="button" className="ex-rui-inline-btn" onClick={() => requestCloseRightPreview(previewKey)}>
                  在此展开
                </button>
              </div>
            )}
            <div className="ex-rui-card__body" hidden={previewingRight}>{children}</div>
          </>
        )}
      </article>
    </div>
  )
}

export function RichUiActionStatus({
  phase,
  onReconcile,
  onReset,
}: {
  readonly phase: RichUiActionPhase
  readonly onReconcile: () => void
  readonly onReset: () => void
}) {
  if (phase.kind === 'idle') return null
  if (phase.kind === 'submitting') {
    return (
      <span className="ex-rui-status ex-rui-status--pending" role="status" aria-live="polite">
        提交中…
      </span>
    )
  }
  if (phase.kind === 'accepted') {
    return (
      <span className="ex-rui-status ex-rui-status--accepted" role="status" data-action-status="accepted">
        <Check size={13} strokeWidth={1.5} aria-hidden="true" />
        <span>已接收（交回原作者处理）</span>
      </span>
    )
  }
  if (phase.kind === 'pending_reconcile') {
    return (
      <span className="ex-rui-status ex-rui-status--reconcile" role="status" data-action-status="unknown_pending_reconcile">
        <span>已提交，确认中</span>
        <button type="button" className="ex-rui-inline-btn" onClick={onReconcile}>
          <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>重新确认</span>
        </button>
      </span>
    )
  }
  return (
    <span className="ex-rui-status ex-rui-status--rejected" role="alert" data-action-status="rejected" data-reject-reason={phase.reason}>
      <AlertCircle size={13} strokeWidth={1.5} aria-hidden="true" />
      <span>{ACTION_REJECT_LABELS[phase.reason]}</span>
      <button type="button" className="ex-rui-inline-btn" onClick={onReset}>关闭</button>
    </span>
  )
}
