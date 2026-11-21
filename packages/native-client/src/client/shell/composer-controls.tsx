import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { AtSign, Check, ChevronDown, Plus } from 'lucide-react'
import type { ExodusHostPort, MemorySurfacePort } from '@exodus/protocol'
import { ContextUsageRing, type ContextUsageTarget } from './composer-context-popover.tsx'
import { ComposerSendButton } from './composer-send-button.tsx'
import {
  formatEffortLabel,
  normalizeComposerEffort,
  resolveEffectiveEffortChoices,
  type ComposerEffort,
} from './model-label.ts'

export { normalizeComposerEffort, resolveEffectiveEffortChoices, type ComposerEffort }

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
  const openedByKeyboardRef = useRef(false)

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
    const frame = openedByKeyboardRef.current
      ? window.requestAnimationFrame(() => {
          itemRefs.current[selectedIndex >= 0 ? selectedIndex : 0]?.focus()
        })
      : 0
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeMenu(openedByKeyboardRef.current)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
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
    <div ref={rootRef} className="ex-pick" data-picker={dataPicker} data-composer-pick={dataPicker} data-open={open ? 'true' : 'false'}>
      <button
        ref={triggerRef}
        type="button"
        className="ex-pick__trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        data-configured={value ? 'true' : 'false'}
        onPointerDown={() => { openedByKeyboardRef.current = false }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            openedByKeyboardRef.current = true
          }
        }}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="ex-pick__text">{shown}</span>
        <ChevronDown size={13} strokeWidth={1.5} className="ex-pick__chevron" aria-hidden="true" />
      </button>

      {open && !disabled && (
        <div role="menu" aria-label={label} className="ex-pick__menu ex-pick__menu--end ex-morph" onKeyDown={handleMenuKeyDown}>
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
                  closeMenu(openedByKeyboardRef.current)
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

export interface ComposerControlStripProps {
  readonly mode: 'bot' | 'room'
  readonly disabled: boolean
  readonly sending: boolean
  readonly sessionRunning: boolean
  readonly hasDraft: boolean
  readonly canSend: boolean
  readonly canStopPrimary: boolean
  readonly modelValue: string | null
  readonly modelShown: string
  readonly modelOptions: readonly PickOption[]
  readonly effort: ComposerEffort | null
  readonly effortChoices: readonly string[]
  readonly roomCoordinatorLabel?: string | undefined
  readonly forkExecutionMode?: 'override' | 'frozen-readonly' | undefined
  readonly frozenExecutionSummary?: string | undefined
  readonly contextTarget: ContextUsageTarget
  readonly hostPort?: ExodusHostPort | undefined
  readonly memoryPort?: MemorySurfacePort | undefined
  readonly contextRefreshKey: string | number | null
  readonly recipientNames: ReadonlyMap<string, string>
  readonly activeMenu: 'attach' | 'mention' | null
  readonly onToggleMenu: (kind: 'attach' | 'mention') => void
  readonly onModelChange?: ((value: string) => void) | undefined
  readonly onEffortChange?: ((effort: ComposerEffort) => void) | undefined
  readonly onSteer?: (() => void) | undefined
  readonly onStop?: (() => void) | undefined
}

export function ComposerControlStrip({
  mode, disabled, sending, sessionRunning, hasDraft, canSend, canStopPrimary,
  modelValue, modelShown, modelOptions, effort, effortChoices,
  roomCoordinatorLabel, forkExecutionMode, frozenExecutionSummary,
  contextTarget, hostPort, memoryPort, contextRefreshKey, recipientNames, activeMenu,
  onToggleMenu, onModelChange, onEffortChange, onSteer, onStop,
}: ComposerControlStripProps) {
  const isForkReadonly = forkExecutionMode === 'frozen-readonly'
  const modelCanSwitch = mode === 'bot' && !isForkReadonly && Boolean(onModelChange) && modelOptions.some(opt => !opt.disabled)
  const effectiveEfforts = resolveEffectiveEffortChoices(modelValue, effortChoices)
  const effortOptions: readonly PickOption[] = effectiveEfforts
    .map(item => {
      const label = formatEffortLabel(item)
      return label ? { value: item, label } : null
    })
    .filter((item): item is PickOption => item !== null)
  const showEffort = mode === 'bot' && !isForkReadonly && effortOptions.length > 0
  const effortShown = formatEffortLabel(effort) ?? effortOptions[0]?.label ?? '默认'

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
          contextTarget={contextTarget}
          hostPort={hostPort}
          memoryPort={memoryPort}
          refreshKey={contextRefreshKey}
          recipientNames={recipientNames}
        />

        {mode === 'room' ? (
          <span className="ex-composer__room-readonly" title="Room 对话遵循目标成员的默认配置">
            {roomCoordinatorLabel ?? '协调 · 默认配置'}
          </span>
        ) : isForkReadonly ? (
          <span
            className="ex-composer__room-readonly"
            data-fork-execution="frozen-readonly"
            title="当前目录不可用，沿用该 Fork 冻结执行配置（只读）"
          >
            {frozenExecutionSummary ?? modelShown}
          </span>
        ) : (
          <span
            className="ex-composer__exec-group"
            data-paired={showEffort ? 'true' : 'false'}
            {...(forkExecutionMode ? { 'data-fork-execution': forkExecutionMode } : {})}
          >
            <ComposerPick
              label="模型"
              headerLabel={forkExecutionMode === 'override' ? '仅本分支后续请求' : (modelCanSwitch ? '模型' : '当前模型')}
              value={modelValue}
              shown={modelShown}
              options={modelOptions}
              disabled={disabled}
              readOnly={!modelCanSwitch}
              dataPicker="model"
              onValueChange={onModelChange}
            />

            {showEffort && (
              <>
                <span className="ex-composer__exec-divider" aria-hidden="true" />
                <ComposerPick
                  label="思考强度"
                  headerLabel={forkExecutionMode === 'override' ? '分支思考强度' : '思考强度'}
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
              </>
            )}
          </span>
        )}

        <ComposerSendButton
          mode={mode}
          canSend={canSend}
          canStopPrimary={canStopPrimary}
          sending={sending}
          sessionRunning={sessionRunning}
          hasDraft={hasDraft}
          onSteer={onSteer}
          onStop={onStop}
        />
      </div>
    </div>
  )
}
