import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Archive, BookOpen, Compass, SlidersHorizontal } from 'lucide-react'
import type { BotRecord, RoomRecord } from '@exodus/protocol'

export interface BotContextMenuAnchorRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

export interface BotContextMenuState {
  readonly bot: BotRecord
  readonly x: number
  readonly y: number
  readonly anchorRect?: BotContextMenuAnchorRect | undefined
  readonly room?: RoomRecord | null | undefined
  readonly restoreFocusTo?: HTMLElement | null | undefined
}

export interface BotContextMenuProps {
  readonly state: BotContextMenuState | null
  readonly activeBotCount: number
  readonly busy?: boolean | undefined
  readonly onClose: () => void
  readonly onViewProfile: (bot: BotRecord) => void
  readonly onViewMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onSetCoordinator?: ((bot: BotRecord, room: RoomRecord) => void) | undefined
  readonly onArchiveBot: (bot: BotRecord) => void
}

const VIEWPORT_MARGIN = 10

export function BotContextMenu({
  state,
  activeBotCount,
  busy = false,
  onClose,
  onViewProfile,
  onViewMemory,
  onSetCoordinator,
  onArchiveBot,
}: BotContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({
    left: state?.x ?? 0,
    top: state?.y ?? 0,
  })

  useLayoutEffect(() => {
    if (!state) return
    const el = menuRef.current
    const rect = el?.getBoundingClientRect()
    const menuW = rect?.width ?? 216
    const menuH = rect?.height ?? 188
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800

    if (state.anchorRect) {
      const a = state.anchorRect
      // Anchor strictly to the lower-right of the avatar orb so the menu never covers the orb face.
      const preferredLeft = Math.round(a.right - 4)
      const preferredTop = Math.round(a.bottom + 8)
      const fitsBelow = preferredTop + menuH <= vh - VIEWPORT_MARGIN
      const top = fitsBelow
        ? preferredTop
        : Math.max(VIEWPORT_MARGIN, Math.round(a.top - menuH - 8))
      const left = Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, vw - menuW - VIEWPORT_MARGIN))
      setPos({ left, top })
      return
    }

    const left = Math.max(VIEWPORT_MARGIN, Math.min(state.x + 8, vw - menuW - VIEWPORT_MARGIN))
    const top = Math.max(VIEWPORT_MARGIN, Math.min(state.y + 8, vh - menuH - VIEWPORT_MARGIN))
    setPos({ left, top })
  }, [state])

  useEffect(() => {
    if (!state) return
    const frame = window.requestAnimationFrame(() => {
      const firstEnabled = itemRefs.current.find(el => el && !el.disabled)
      firstEnabled?.focus()
    })

    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose()
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        state.restoreFocusTo?.focus()
      }
    }

    const handleViewportChange = () => onClose()

    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('blur', handleViewportChange)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('blur', handleViewportChange)
    }
  }, [state, onClose])

  if (!state) return null

  const { bot, room } = state
  const isCoordinator = Boolean(room && room.coordinatorBotId === bot.botId)
  const canArchive = bot.lifecycleState === 'active' && activeBotCount > 1
  const modelLabel = bot.defaultModelId
    ? `${bot.defaultProviderId ?? ''}${bot.defaultProviderId ? '/' : ''}${bot.defaultModelId}`
    : '模型未就绪'

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const enabled = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el && !el.disabled))
    if (enabled.length === 0) return
    event.preventDefault()
    const currentIdx = enabled.findIndex(el => el === document.activeElement)
    let nextIdx = 0
    if (event.key === 'ArrowDown') nextIdx = currentIdx >= 0 ? (currentIdx + 1) % enabled.length : 0
    else if (event.key === 'ArrowUp') nextIdx = currentIdx >= 0 ? (currentIdx - 1 + enabled.length) % enabled.length : enabled.length - 1
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = enabled.length - 1
    enabled[nextIdx]?.focus()
  }

  let idx = 0

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${bot.name} 快捷操作`}
      className="ex-bot-menu"
      data-bot-context-menu="true"
      data-target-bot={bot.botId}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={handleMenuKeyDown}
    >
      <div className="ex-bot-menu__head">
        <span className="ex-bot-menu__name">{bot.name}</span>
        <span className="ex-bot-menu__model ex-mono">{modelLabel}</span>
      </div>

      <button
        ref={el => { itemRefs.current[idx++] = el }}
        type="button"
        role="menuitem"
        className="ex-bot-menu__item"
        data-menu-action="view-profile"
        onClick={() => {
          onClose()
          onViewProfile(bot)
        }}
      >
        <SlidersHorizontal size={15} strokeWidth={1.5} aria-hidden="true" />
        <span className="ex-bot-menu__label">查看资料与模型</span>
      </button>

      <button
        ref={el => { itemRefs.current[idx++] = el }}
        type="button"
        role="menuitem"
        className="ex-bot-menu__item"
        data-menu-action="view-memory"
        onClick={() => {
          onClose()
          onViewMemory(bot, state.restoreFocusTo ?? null)
        }}
      >
        <BookOpen size={15} strokeWidth={1.5} aria-hidden="true" />
        <span className="ex-bot-menu__label">查看记忆</span>
      </button>

      {room && (
        <button
          ref={el => { itemRefs.current[idx++] = el }}
          type="button"
          role="menuitem"
          className="ex-bot-menu__item"
          data-menu-action="set-coordinator"
          disabled={isCoordinator || busy || !onSetCoordinator}
          onClick={() => {
            if (isCoordinator || !onSetCoordinator) return
            onClose()
            onSetCoordinator(bot, room)
          }}
        >
          <Compass size={15} strokeWidth={1.5} aria-hidden="true" />
          <span className="ex-bot-menu__label">设为协调者</span>
          {isCoordinator && <span className="ex-bot-menu__hint">当前</span>}
          {!isCoordinator && !onSetCoordinator && <span className="ex-bot-menu__hint">未接线</span>}
        </button>
      )}

      <div className="ex-bot-menu__divider" role="separator" />

      <button
        ref={el => { itemRefs.current[idx++] = el }}
        type="button"
        role="menuitem"
        className="ex-bot-menu__item ex-bot-menu__item--danger"
        data-menu-action="archive-bot"
        disabled={!canArchive || busy}
        onClick={() => {
          if (!canArchive) return
          onClose()
          onArchiveBot(bot)
        }}
      >
        <Archive size={15} strokeWidth={1.5} aria-hidden="true" />
        <span className="ex-bot-menu__label">归档 Bot</span>
        {!canArchive && (
          <span className="ex-bot-menu__hint">
            {bot.lifecycleState !== 'active' ? '已归档' : '唯一成员'}
          </span>
        )}
      </button>
    </div>
  )
}
