import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Plus, Sparkles, Upload, Users } from 'lucide-react'
import { clamp, LIQUID_STILL, usePhysicsSpring } from './spring.ts'

/* Single-body concentric create menu faithful to bencho:liq-create:
   closed 30px circular pill (r=15) morphs via LIQUID_STILL (no overshoot, ~180ms)
   into a 216px wide panel (r=18, pad=8, concentric row r=10, 40px airy rows)
   after a 60ms handoff from a gentle press yield. */
const CRT_SHUT = 30
const CRT_SHUT_R = 15
const CRT_OPEN_W = 216
const CRT_OPEN_H = 140
const CRT_PANEL_R = 18
const CRT_PAD = 8
const CRT_ROW_R = CRT_PANEL_R - CRT_PAD

type CreateAction = {
  readonly id: 'bot' | 'room' | 'import'
  readonly label: string
  readonly hint: string
  readonly icon: typeof Sparkles
}

const CREATE_ACTIONS: readonly CreateAction[] = [
  { id: 'bot', label: '新建 Bot', hint: 'B', icon: Sparkles },
  { id: 'room', label: '新建 Room', hint: 'R', icon: Users },
  { id: 'import', label: '导入历史会话', hint: 'I', icon: Upload },
]

export function RailCreateMenu({
  collapsed,
  reducedMotion,
  forceClose = false,
  onOpenQuickCreate,
  onOpenImport,
  onTipEnter,
  onTipLeave,
}: {
  readonly collapsed: boolean
  readonly reducedMotion: boolean
  readonly forceClose?: boolean
  readonly onOpenQuickCreate: (triggerEl: HTMLElement | null, kind?: 'bot' | 'room') => void
  readonly onOpenImport: (triggerEl: HTMLElement | null) => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  const anchorRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const beatRef = useRef(0)

  const [sink, setSink] = useState(false)
  const [open, setOpen] = useState(false)
  const [rightNudge, setRightNudge] = useState(0)

  const progress = clamp(usePhysicsSpring(open ? 1 : 0, LIQUID_STILL, reducedMotion), 0, 1)
  const panelMounted = open || progress > 0.002

  useEffect(() => () => {
    window.clearTimeout(beatRef.current)
  }, [])

  useEffect(() => {
    if (forceClose && open) setOpen(false)
  }, [forceClose, open])

  /* Keep down-and-left expansion inside the viewport (at least 12px from left edge). */
  useLayoutEffect(() => {
    if (!open || collapsed || !anchorRef.current) {
      setRightNudge(0)
      return
    }
    const rect = anchorRef.current.getBoundingClientRect()
    const rawLeft = rect.right - CRT_OPEN_W
    setRightNudge(rawLeft < 12 ? Math.ceil(12 - rawLeft) : 0)
  }, [open, collapsed])

  const triggerAction = (id: CreateAction['id']) => {
    setOpen(false)
    if (id === 'bot') onOpenQuickCreate(btnRef.current, 'bot')
    else if (id === 'room') onOpenQuickCreate(btnRef.current, 'room')
    else onOpenImport(btnRef.current)
  }

  /* Faithful outside-close: real pointer press only (event.isTrusted),
     hit-tested against the visible morphing panel rectangle. */
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!event.isTrusted) return
      const box = bodyRef.current?.getBoundingClientRect()
      const inside = !!box
        && event.clientX >= box.left
        && event.clientX <= box.right
        && event.clientY >= box.top
        && event.clientY <= box.bottom
      if (!inside) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        btnRef.current?.focus()
        return
      }
      const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
      if (items.length === 0) return
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        items[(activeIdx + 1) % items.length]?.focus()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        items[activeIdx < 0 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length]?.focus()
      } else if (event.key === 'Home') {
        event.preventDefault()
        items[0]?.focus()
      } else if (event.key === 'End') {
        event.preventDefault()
        items[items.length - 1]?.focus()
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        const lower = event.key.toLowerCase()
        if (lower === 'b') {
          event.preventDefault()
          triggerAction('bot')
        } else if (lower === 'r') {
          event.preventDefault()
          triggerAction('room')
        } else if (lower === 'i') {
          event.preventDefault()
          triggerAction('import')
        }
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenQuickCreate, onOpenImport])

  const handlePress = () => {
    if (open) return
    onTipLeave()
    if (reducedMotion) {
      setOpen(true)
      return
    }
    setSink(true)
    window.clearTimeout(beatRef.current)
    beatRef.current = window.setTimeout(() => {
      setSink(false)
      setOpen(true)
    }, 60)
  }

  const currentW = CRT_SHUT + (CRT_OPEN_W - CRT_SHUT) * progress
  const currentH = CRT_SHUT + (CRT_OPEN_H - CRT_SHUT) * progress
  const currentR = CRT_SHUT_R + (CRT_PANEL_R - CRT_SHUT_R) * progress
  const currentRightOffset = collapsed ? 0 : -rightNudge * progress

  return (
    <div
      ref={anchorRef}
      className="ex-crt"
      data-open={open ? 'true' : 'false'}
      data-sink={sink ? 'true' : 'false'}
      data-side={collapsed ? 'right' : 'bottom-left'}
      style={{
        '--ex-crt-pad': `${CRT_PAD}px`,
        '--ex-crt-row-r': `${CRT_ROW_R}px`,
      } as CSSProperties}
    >
      <div
        ref={bodyRef}
        className="ex-crt__body"
        data-morphed={progress > 0.02 || open ? 'true' : 'false'}
        style={{
          width: `${currentW.toFixed(2)}px`,
          height: `${currentH.toFixed(2)}px`,
          borderRadius: `${currentR.toFixed(2)}px`,
          right: collapsed ? undefined : `${currentRightOffset.toFixed(2)}px`,
          left: collapsed ? '0px' : undefined,
        }}
      >
        <button
          ref={btnRef}
          type="button"
          className="ex-crt__trigger"
          aria-label="新建 Bot 或 Room"
          aria-expanded={open}
          aria-haspopup="menu"
          aria-controls={open ? 'ex-create-menu' : undefined}
          aria-hidden={open || undefined}
          tabIndex={open ? -1 : 0}
          onClick={handlePress}
          onPointerEnter={collapsed && !open ? e => onTipEnter(e.currentTarget, '新建或导入') : undefined}
          onPointerLeave={collapsed ? onTipLeave : undefined}
          onFocus={collapsed && !open ? e => onTipEnter(e.currentTarget, '新建或导入') : undefined}
          onBlur={collapsed ? onTipLeave : undefined}
        >
          <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>

        {panelMounted && (
          <div
            ref={panelRef}
            id="ex-create-menu"
            className="ex-crt__panel"
            role="menu"
            aria-label="快速新建"
            aria-hidden={!open || undefined}
          >
            <ul className="ex-crt__menu">
              {CREATE_ACTIONS.map((item, index) => {
                const Icon = item.icon
                return (
                  <li
                    key={item.id}
                    className="ex-crt__item"
                    role="none"
                    style={{
                      transitionDelay: open ? `${30 + index * 22}ms` : '0ms',
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="ex-crt__row"
                      tabIndex={open ? 0 : -1}
                      onClick={() => triggerAction(item.id)}
                    >
                      <span className="ex-crt__lead">
                        <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>{item.label}</span>
                      </span>
                      <span className="ex-crt__hint" aria-hidden="true">{item.hint}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
