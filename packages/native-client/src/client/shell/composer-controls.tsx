import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { ArrowUp, AtSign, Check, ChevronDown, Plus, Square } from 'lucide-react'
import type {
  ContextDeliveryView,
  ConversationViewRef,
  DataSource,
  MemorySurfacePort,
} from '@exodus/protocol'
import { UnwiredNotice } from '../data/provenance-ribbon.tsx'
import type { ContextUsageEstimate } from './center-stream-model.ts'
import { formatEffortLabel } from './model-label.ts'

export type ComposerEffort = 'low' | 'medium' | 'high'

export interface ComposerModelOption {
  readonly value: string
  readonly label: string
  readonly efforts?: readonly string[] | undefined
}

interface PickOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean | undefined
}

export function normalizeComposerEffort(effort: string | null | undefined): ComposerEffort | null {
  return effort === 'low' || effort === 'medium' || effort === 'high' ? effort : null
}

/**
 * Quiet upward dropdown picker adapted from Solid Glass ComposerPick (MIT).
 * Closes on outside pointerdown or Escape, returning focus cleanly to its trigger.
 */
export function ComposerPick({
  label,
  headerLabel,
  value,
  shown,
  options,
  disabled = false,
  readOnly = false,
  dataPicker,
  onValueChange,
}: {
  readonly label: string
  readonly headerLabel?: string | undefined
  readonly value: string | null
  readonly shown: string
  readonly options: readonly PickOption[]
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly dataPicker: string
  readonly onValueChange?: ((value: string) => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  useEffect(() => {
    if (!open) return
    const selectedIndex = options.findIndex(opt => opt.value === value)
    const frame = window.requestAnimationFrame(() => {
      itemRefs.current[selectedIndex >= 0 ? selectedIndex : 0]?.focus()
    })
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeMenu(true)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, options, value, closeMenu])

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') { closeMenu(false); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const total = options.length
    if (total === 0) return
    const currentIndex = itemRefs.current.findIndex(el => el === document.activeElement)
    let nextIndex = 0
    if (event.key === 'ArrowDown') nextIndex = currentIndex >= 0 ? (currentIndex + 1) % total : 0
    else if (event.key === 'ArrowUp') nextIndex = currentIndex >= 0 ? (currentIndex - 1 + total) % total : total - 1
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = total - 1
    itemRefs.current[nextIndex]?.focus()
  }

  return (
    <div ref={rootRef} className="ex-pick" data-picker={dataPicker} data-open={open ? 'true' : 'false'}>
      <button
        ref={triggerRef}
        type="button"
        className="ex-pick__trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        data-configured={value ? 'true' : 'false'}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="ex-pick__text">{shown}</span>
        <ChevronDown size={13} strokeWidth={1.5} className="ex-pick__chevron" aria-hidden="true" />
      </button>

      {open && !disabled && (
        <div role="menu" aria-label={label} className="ex-pick__menu ex-pick__menu--end" onKeyDown={handleMenuKeyDown}>
          <div className="ex-pick__header">{headerLabel ?? label}</div>
          {options.map((option, index) => {
            const selected = value !== null && option.value === value
            const itemReadOnly = readOnly || !onValueChange || Boolean(option.disabled)
            return (
              <button
                key={option.value}
                ref={el => { itemRefs.current[index] = el }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                aria-disabled={itemReadOnly || undefined}
                className="ex-pick__item"
                data-selected={selected ? 'true' : 'false'}
                data-readonly={itemReadOnly ? 'true' : 'false'}
                onClick={() => {
                  if (itemReadOnly) return
                  onValueChange?.(option.value)
                  closeMenu(true)
                }}
              >
                <span className="ex-pick__check" aria-hidden="true">
                  {selected && <Check size={14} strokeWidth={1.5} />}
                </span>
                <span className="ex-pick__item-label">{option.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function formatTokenCount(count: number | null): string {
  if (count === null) return '不可核实'
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`
  return String(count)
}

export function ContextUsageRing({
  usage,
  memoryPort,
  contextViewRef,
  dataSource,
}: {
  readonly usage?: ContextUsageEstimate | null | undefined
  readonly memoryPort?: MemorySurfacePort | undefined
  readonly contextViewRef?: ConversationViewRef | null | undefined
  readonly dataSource: DataSource
}) {
  const [open, setOpen] = useState(false)
  const [delivery, setDelivery] = useState<ContextDeliveryView | null>(null)
  const [deliveryReason, setDeliveryReason] = useState<string | null>(null)
  const [loadingDelivery, setLoadingDelivery] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const ratio = usage && usage.limitTokens > 0
    ? Math.min(Math.max(usage.usedTokens / usage.limitTokens, 0), 1)
    : null
  const percent = ratio !== null ? Math.round(ratio * 100) : null
  const tone = percent === null ? 'unknown' : percent >= 95 ? 'critical' : percent >= 80 ? 'warn' : 'normal'
  const circumference = 2 * Math.PI * 6.5
  const dashOffset = ratio !== null ? circumference * (1 - ratio) : circumference

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || !memoryPort || !contextViewRef) return
    let active = true
    setLoadingDelivery(true)
    setDeliveryReason(null)
    void memoryPort.getContextDelivery(contextViewRef)
      .then(result => {
        if (!active) return
        if (result.status === 'ok') setDelivery(result.value)
        else { setDelivery(null); setDeliveryReason(result.reason) }
      })
      .catch(() => {
        if (active) { setDelivery(null); setDeliveryReason('service_unavailable') }
      })
      .finally(() => { if (active) setLoadingDelivery(false) })
    return () => { active = false }
  }, [open, memoryPort, contextViewRef])

  return (
    <div ref={rootRef} className="ex-ctx-ring" data-context-ring="true" data-tone={tone}>
      <button
        ref={triggerRef}
        type="button"
        className="ex-ctx-ring__trigger"
        aria-label={percent !== null ? `查看上下文用量 · 约 ${percent}%` : '上下文用量 · 暂无记录'}
        title={percent !== null ? `上下文用量（估算约 ${percent}%）` : '上下文用量 · 暂无记录'}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-action="toggle-context-popover"
        onClick={() => setOpen(prev => !prev)}
      >
        <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6.5"
            className="ex-ctx-ring__track"
            strokeWidth="2"
            strokeDasharray={ratio === null ? '1.5 2' : undefined}
          />
          {ratio !== null && (
            <circle
              cx="8"
              cy="8"
              r="6.5"
              className="ex-ctx-ring__fill"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference.toFixed(2)}
              strokeDashoffset={dashOffset.toFixed(2)}
              transform="rotate(-90 8 8)"
            />
          )}
        </svg>
      </button>

      {open && (
        <div className="ex-ctx-popover" role="dialog" aria-label="上下文用量与记忆注入明细" data-context-popover="true">
          <div className="ex-ctx-popover__head">
            <span className="ex-ctx-popover__title">上下文用量</span>
            {usage ? (
              <span className="ex-ctx-popover__badge ex-tabular">
                {formatTokenCount(usage.usedTokens)} / {formatTokenCount(usage.limitTokens)} · {usage.estimated ? '估算' : '已核实'}
              </span>
            ) : (
              <span className="ex-ctx-popover__badge">暂无记录</span>
            )}
          </div>

          {usage ? (
            <dl className="ex-ctx-popover__rows">
              <div className="ex-ctx-popover__row">
                <dt>System</dt>
                <dd className="ex-tabular">{formatTokenCount(usage.systemTokens)}</dd>
              </div>
              <div className="ex-ctx-popover__row">
                <dt>Tools</dt>
                <dd className="ex-tabular">{formatTokenCount(usage.toolsTokens)}</dd>
              </div>
              <div className="ex-ctx-popover__row">
                <dt>Messages</dt>
                <dd className="ex-tabular">{formatTokenCount(usage.messagesTokens)}</dd>
              </div>
              <div className="ex-ctx-popover__row ex-ctx-popover__row--muted">
                <dt>未分类 / 不可核实</dt>
                <dd className="ex-tabular">{formatTokenCount(usage.unclassifiedTokens)}</dd>
              </div>
            </dl>
          ) : (
            <p className="ex-ctx-popover__empty">当前会话尚无已提交请求的上下文用量统计，不虚报 0%。</p>
          )}

          <div className="ex-ctx-popover__divider" aria-hidden="true" />

          <div className="ex-ctx-popover__subhead">
            <span>Alaya 记忆实际注入</span>
            {dataSource === 'mock_unwired' && <span className="ex-ctx-popover__tag">mock_unwired</span>}
          </div>

          {!memoryPort || deliveryReason ? (
            <UnwiredNotice
              reason={deliveryReason ?? 'unwired'}
              title="记忆快照未接线"
              detail="当前环境尚未接入真实 Context Snapshot 交付明细，不以最新记忆库冒充已注入条目。"
            />
          ) : loadingDelivery ? (
            <p className="ex-ctx-popover__empty">正在读取最近一次请求快照…</p>
          ) : delivery?.status === 'delivered' && delivery.entries.length > 0 ? (
            <ul className="ex-ctx-popover__entries">
              {delivery.entries.map(entry => (
                <li key={entry.memoryRef} className="ex-ctx-popover__entry">
                  <span className="ex-ctx-popover__entry-text">{entry.excerpt}</span>
                  {entry.sourceRef && <span className="ex-mono ex-ctx-popover__entry-ref">{entry.sourceRef}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ex-ctx-popover__empty">最近请求尚无实际注入的 Alaya 记忆条目。</p>
          )}
        </div>
      )}
    </div>
  )
}

export function ComposerControlStrip({
  mode,
  disabled,
  sending,
  sessionRunning,
  canSend,
  canStopPrimary,
  modelValue,
  modelShown,
  modelOptions,
  effort,
  effortChoices,
  roomCoordinatorLabel,
  contextUsage,
  memoryPort,
  contextViewRef,
  dataSource,
  activeMenu,
  onToggleMenu,
  onModelChange,
  onEffortChange,
  onStop,
}: {
  readonly mode: 'bot' | 'room'
  readonly disabled: boolean
  readonly sending: boolean
  readonly sessionRunning: boolean
  readonly canSend: boolean
  readonly canStopPrimary: boolean
  readonly modelValue: string | null
  readonly modelShown: string
  readonly modelOptions: readonly PickOption[]
  readonly effort: ComposerEffort | null
  readonly effortChoices: readonly string[]
  readonly roomCoordinatorLabel?: string | undefined
  readonly contextUsage?: ContextUsageEstimate | null | undefined
  readonly memoryPort?: MemorySurfacePort | undefined
  readonly contextViewRef?: ConversationViewRef | null | undefined
  readonly dataSource: DataSource
  readonly activeMenu: 'attach' | 'mention' | null
  readonly onToggleMenu: (kind: 'attach' | 'mention') => void
  readonly onModelChange?: ((value: string) => void) | undefined
  readonly onEffortChange?: ((effort: ComposerEffort) => void) | undefined
  readonly onStop?: (() => void) | undefined
}) {
  const modelCanSwitch = mode === 'bot' && Boolean(onModelChange) && modelOptions.some(opt => !opt.disabled)
  const effortOptions: readonly PickOption[] = effortChoices
    .map(item => {
      const label = formatEffortLabel(item)
      return label ? { value: item, label } : null
    })
    .filter((item): item is PickOption => item !== null)
  const showEffort = mode === 'bot' && effortOptions.length > 0
  const effortShown = formatEffortLabel(effort) ?? effortOptions[0]?.label ?? '中'
  const isQueueing = (sending || sessionRunning) && canSend

  return (
    <div className="ex-composer__bar">
      <div className="ex-composer__tools">
        <button
          type="button"
          className="ex-composer__tool-btn"
          aria-label="添加引用或附件"
          aria-expanded={activeMenu === 'attach'}
          disabled={disabled}
          data-action="composer-attach"
          onClick={() => onToggleMenu('attach')}
        >
          <Plus size={17} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="ex-composer__tool-btn"
          aria-label="快速引用文件或成员"
          aria-expanded={activeMenu === 'mention'}
          disabled={disabled}
          data-action="composer-mention"
          onClick={() => onToggleMenu('mention')}
        >
          <AtSign size={17} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      <div className="ex-composer__right">
        <ContextUsageRing
          usage={contextUsage}
          memoryPort={memoryPort}
          contextViewRef={contextViewRef}
          dataSource={dataSource}
        />

        {mode === 'room' ? (
          <span className="ex-composer__room-readonly" title="Room 对话遵循目标成员的默认配置">
            {roomCoordinatorLabel ?? '协调 · 默认配置'}
          </span>
        ) : (
          <ComposerPick
            label="模型"
            headerLabel={modelCanSwitch ? '模型' : '当前模型'}
            value={modelValue}
            shown={modelShown}
            options={modelOptions}
            disabled={disabled}
            readOnly={!modelCanSwitch}
            dataPicker="model"
            onValueChange={onModelChange}
          />
        )}

        {showEffort && (
          <ComposerPick
            label="思考强度"
            headerLabel="思考强度"
            value={effort}
            shown={effortShown}
            options={effortOptions}
            disabled={disabled}
            readOnly={!onEffortChange}
            dataPicker="effort"
            onValueChange={next => {
              const normalized = normalizeComposerEffort(next)
              if (normalized) onEffortChange?.(normalized)
            }}
          />
        )}

        <button
          type={canStopPrimary ? 'button' : 'submit'}
          className="ex-send-btn"
          disabled={!canStopPrimary && !canSend}
          onClick={canStopPrimary ? onStop : undefined}
          aria-label={canStopPrimary ? '停止' : isQueueing ? '加入队列' : '发送消息'}
          title={canStopPrimary ? '停止当前回复（保留等待队列）' : isQueueing ? '加入队列' : '发送消息'}
          data-action="send-message"
          data-stopping={canStopPrimary ? 'true' : 'false'}
          data-ready={canSend ? 'true' : 'false'}
        >
          <span className="ex-send-btn__icon ex-send-btn__icon--send" aria-hidden="true">
            <ArrowUp size={16} strokeWidth={1.5} />
          </span>
          <span className="ex-send-btn__icon ex-send-btn__icon--stop" aria-hidden="true">
            <Square size={10} strokeWidth={1.5} />
          </span>
        </button>
      </div>
    </div>
  )
}
