import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { CornerDownLeft, Search, Users, X } from 'lucide-react'
import type { BotRecord, ExodusHostPort, MainSearchHit, RoomRecord, RoomSearchHit } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import { clamp, useMagneticLean, useSpring } from './spring.ts'

/* Single-object inline expanding search faithful to bencho:seek:
   closed 32px hit target with 16px lens pinned at (32 - 16) / 2 = 8px inset,
   spring-driven width (tune 20), 90ms press beat, magnetic pull (R=74, max=3). */
const SEEK_SHUT = 32
const SEEK_LENS = 16
const SEEK_INSET = (SEEK_SHUT - SEEK_LENS) / 2
const SEEK_HEADER_INSET_X = 16
const SEEK_COLLAPSED_OPEN = 240
const SEEK_EXPANDED_DEFAULT = 232
const SEEK_SPRING_TUNE = 20

type SearchEntry =
  | { readonly key: string; readonly group: 'bots'; readonly bot: BotRecord; readonly title: string; readonly subtitle: string }
  | { readonly key: string; readonly group: 'rooms'; readonly room: RoomRecord; readonly coordinator: ClusterMember | null; readonly title: string; readonly subtitle: string }
  | { readonly key: string; readonly group: 'mainHits'; readonly hit: MainSearchHit; readonly bot: BotRecord | null; readonly title: string; readonly subtitle: string }
  | { readonly key: string; readonly group: 'roomHits'; readonly hit: RoomSearchHit; readonly room: RoomRecord | null; readonly coordinator: ClusterMember | null; readonly members: readonly ClusterMember[]; readonly title: string; readonly subtitle: string }

const GROUP_LABELS: Record<SearchEntry['group'], string> = {
  bots: 'Bot 对话',
  rooms: 'Room 协作',
  mainHits: '正式对话命中',
  roomHits: 'Room 消息命中',
}

function toClusterMember(bot: BotRecord | undefined): ClusterMember | null {
  if (!bot) return null
  return {
    botId: bot.botId,
    name: bot.name,
    avatarSpec: bot.avatarSpec,
    lifecycle: bot.lifecycleState,
    readiness: bot.readinessState,
  }
}

function buildSearchEntries(
  query: string,
  bots: readonly BotRecord[],
  rooms: readonly RoomRecord[],
  mainHits: readonly MainSearchHit[],
  roomHits: readonly RoomSearchHit[],
  botById: ReadonlyMap<string, BotRecord>,
  roomById: ReadonlyMap<string, RoomRecord>,
): readonly SearchEntry[] {
  const trimmed = query.trim().toLowerCase()
  const list: SearchEntry[] = []

  for (const bot of bots) {
    if (bot.lifecycleState !== 'active') continue
    if (trimmed && !bot.name.toLowerCase().includes(trimmed)) continue
    list.push({
      key: `bot-${bot.botId}`,
      group: 'bots',
      bot,
      title: bot.name,
      subtitle: bot.readinessState !== 'ready' ? 'Bot 对话 · 模型暂不可调用' : 'Bot 对话',
    })
  }
  for (const room of rooms) {
    if (room.lifecycleState !== 'active') continue
    if (trimmed && !room.name.toLowerCase().includes(trimmed)) continue
    const coordinator = toClusterMember(room.coordinatorBotId ? botById.get(room.coordinatorBotId) : undefined)
    list.push({
      key: `room-${room.roomId}`,
      group: 'rooms',
      room,
      coordinator,
      title: room.name,
      subtitle: coordinator ? `Room 协作 · 协调者 ${coordinator.name}` : 'Room 协作',
    })
  }
  for (const hit of mainHits) {
    const bot = botById.get(hit.botId) ?? null
    list.push({
      key: `main-${hit.messageId}`,
      group: 'mainHits',
      hit,
      bot,
      title: bot?.name ?? hit.botId,
      subtitle: hit.excerpt,
    })
  }
  for (const hit of roomHits) {
    const room = roomById.get(hit.roomId) ?? null
    const coordinator = toClusterMember(room?.coordinatorBotId ? botById.get(room.coordinatorBotId) : undefined)
    const author = hit.authorKind === 'bot' ? toClusterMember(botById.get(hit.authorId)) : null
    const members: ClusterMember[] = []
    if (coordinator) members.push(coordinator)
    if (author && author.botId !== coordinator?.botId) members.push(author)
    list.push({
      key: `rm-${hit.roomMessageId}`,
      group: 'roomHits',
      hit,
      room,
      coordinator,
      members,
      title: `${room?.name ?? hit.roomId} · seq ${hit.seq}`,
      subtitle: hit.excerpt,
    })
  }
  return list
}

function renderEntryThumb(entry: SearchEntry) {
  if ((entry.group === 'bots' || entry.group === 'mainHits') && entry.bot) {
    return (
      <BotOrb
        botId={entry.bot.botId}
        name={entry.bot.name}
        avatarSpec={entry.bot.avatarSpec}
        lifecycle={entry.bot.lifecycleState}
        readiness={entry.bot.readinessState}
        size={20}
      />
    )
  }
  if ((entry.group === 'rooms' || entry.group === 'roomHits') && entry.coordinator) {
    return (
      <RoomOrbCluster
        coordinator={entry.coordinator}
        members={entry.group === 'rooms' ? [entry.coordinator] : entry.members}
        size={20}
        compact
        roomName={entry.room?.name ?? 'Room'}
      />
    )
  }
  return <Users size={16} strokeWidth={1.5} />
}

export function RailSeek({
  open,
  focusNonce = 0,
  collapsed,
  openWidth = SEEK_EXPANDED_DEFAULT,
  reducedMotion,
  hostPort,
  bots,
  rooms,
  onOpenChange,
  onNavigateBot,
  onNavigateRoom,
  onTipEnter,
  onTipLeave,
}: {
  readonly open: boolean
  readonly focusNonce?: number
  readonly collapsed: boolean
  readonly openWidth?: number
  readonly reducedMotion: boolean
  readonly hostPort: ExodusHostPort
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly onOpenChange: (next: boolean) => void
  readonly onNavigateBot: (botId: string, anchorMessageId?: string) => void
  readonly onNavigateRoom: (roomId: string, anchorMessageId?: string) => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const skinRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const hitBtnRef = useRef<HTMLButtonElement>(null)
  const hitRefs = useRef<Array<HTMLButtonElement | null>>([])
  const beatTimerRef = useRef(0)
  const busyTimerRef = useRef(0)
  const restoreFocusRef = useRef(false)

  const [press, setPress] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [mainHits, setMainHits] = useState<readonly MainSearchHit[]>([])
  const [roomHits, setRoomHits] = useState<readonly RoomSearchHit[]>([])
  const [roomNote, setRoomNote] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [rightShift, setRightShift] = useState(74)

  const resolvedOpenWidth = collapsed ? SEEK_COLLAPSED_OPEN : Math.max(120, openWidth)
  const width = useSpring(open ? resolvedOpenWidth : SEEK_SHUT, SEEK_SPRING_TUNE, reducedMotion)
  const progress = clamp((width - SEEK_SHUT) / Math.max(1, resolvedOpenWidth - SEEK_SHUT), 0, 1)
  const sayOpacity = open || progress > 0 ? clamp((progress - 0.55) / 0.45, 0, 1) : 0

  useLayoutEffect(() => {
    if (collapsed) {
      setRightShift(0)
      return
    }
    const frame = frameRef.current
    const header = frame?.closest<HTMLElement>('.ex-rail__top-actions')
    if (!frame || !header) return
    const measure = () => {
      const headerRect = header.getBoundingClientRect()
      const frameRect = frame.getBoundingClientRect()
      if (headerRect.width <= 0 || frameRect.width <= 0) return
      const shift = Math.max(0, Math.round((headerRect.right - SEEK_HEADER_INSET_X) - frameRect.right))
      setRightShift(shift)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [collapsed, open, openWidth])

  useMagneticLean(frameRef, skinRef, { disabled: open || reducedMotion, radius: 74, maxPull: 3 })

  useEffect(() => () => {
    window.clearTimeout(beatTimerRef.current)
    window.clearTimeout(busyTimerRef.current)
  }, [])

  useLayoutEffect(() => {
    if (open) {
      inputRef.current?.focus()
      return
    }
    setPress(false)
    setBusy(false)
    setQuery('')
    setMainHits([])
    setRoomHits([])
    setRoomNote(null)
    setLoading(false)
    setActiveIndex(0)
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false
      hitBtnRef.current?.focus()
    }
  }, [open, focusNonce])

  const closeAndRestoreFocus = useCallback(() => {
    restoreFocusRef.current = true
    setQuery('')
    onOpenChange(false)
    hitBtnRef.current?.focus()
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closeAndRestoreFocus()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [open, closeAndRestoreFocus])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setMainHits([])
      setRoomHits([])
      setRoomNote(null)
      setLoading(false)
      return
    }
    let active = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      void Promise.allSettled([
        hostPort.request('searchMain', { query: trimmed }),
        hostPort.request('searchRoom', { query: trimmed, limit: 12 }),
      ]).then(([mainResult, roomResult]) => {
        if (!active) return
        setLoading(false)
        setMainHits(mainResult.status === 'fulfilled' ? mainResult.value : [])
        if (roomResult.status === 'fulfilled') {
          setRoomHits(roomResult.value)
          setRoomNote(null)
        } else {
          setRoomHits([])
          setRoomNote('Room 搜索暂未开放，仅展示 Bot 正式聊天结果')
        }
      })
    }, 110)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [open, query, hostPort])

  const botById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])
  const roomById = useMemo(() => new Map(rooms.map(r => [r.roomId, r])), [rooms])
  const entries = useMemo(
    () => buildSearchEntries(query, bots, rooms, mainHits, roomHits, botById, roomById),
    [query, bots, rooms, mainHits, roomHits, botById, roomById],
  )

  useEffect(() => {
    setActiveIndex(0)
  }, [query, mainHits, roomHits])

  useEffect(() => {
    hitRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex])

  const clampedActive = entries.length > 0 ? Math.min(activeIndex, entries.length - 1) : -1

  const startOpen = () => {
    if (open) return
    onTipLeave()
    if (reducedMotion) {
      onOpenChange(true)
      inputRef.current?.focus()
      return
    }
    setPress(true)
    window.clearTimeout(beatTimerRef.current)
    beatTimerRef.current = window.setTimeout(() => {
      setPress(false)
      onOpenChange(true)
      inputRef.current?.focus()
    }, 90)
  }

  const markTyping = () => {
    setBusy(true)
    window.clearTimeout(busyTimerRef.current)
    busyTimerRef.current = window.setTimeout(() => setBusy(false), 340)
  }

  const handleInputBlur = (event: FocusEvent<HTMLInputElement>) => {
    const next = event.relatedTarget as Node | null
    if (next && frameRef.current?.contains(next)) return
    if (query.trim()) return
    onOpenChange(false)
  }

  const activateEntry = (entry: SearchEntry) => {
    if (entry.group === 'bots') onNavigateBot(entry.bot.botId)
    else if (entry.group === 'rooms') onNavigateRoom(entry.room.roomId)
    else if (entry.group === 'mainHits') onNavigateBot(entry.hit.botId, entry.hit.messageId)
    else onNavigateRoom(entry.hit.roomId, entry.hit.roomMessageId)
    setQuery('')
    onOpenChange(false)
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeAndRestoreFocus()
      return
    }
    if (entries.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex(prev => (prev + 1) % entries.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex(prev => (prev - 1 + entries.length) % entries.length)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(entries.length - 1)
    } else if (event.key === 'Enter' && clampedActive >= 0) {
      const target = entries[clampedActive]
      if (!target) return
      event.preventDefault()
      activateEntry(target)
    }
  }

  return (
    <div
      ref={frameRef}
      className="ex-seek"
      data-open={open ? 'true' : 'false'}
      data-press={press ? 'true' : 'false'}
      data-busy={busy ? 'true' : 'false'}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-search-overlay={open ? 'true' : undefined}
      style={{
        '--ex-seek-w': `${width.toFixed(2)}px`,
        '--ex-seek-open-w': `${resolvedOpenWidth}px`,
        '--ex-seek-shut': `${SEEK_SHUT}px`,
        '--ex-seek-lens': `${SEEK_LENS}px`,
        '--ex-seek-inset': `${SEEK_INSET}px`,
        '--ex-seek-shift': `${rightShift}px`,
        '--ex-seek-p': progress.toFixed(3),
        '--ex-seek-say': sayOpacity.toFixed(3),
      } as CSSProperties}
    >
      <div ref={skinRef} className="ex-seek__skin">
        <Search size={SEEK_LENS} strokeWidth={1.5} className="ex-seek__lens" aria-hidden="true" />
        <input
          ref={inputRef}
          className="ex-seek__field"
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? 'ex-search-listbox' : undefined}
          aria-activedescendant={open && clampedActive >= 0 ? `ex-search-opt-${clampedActive}` : undefined}
          aria-label="搜索对话"
          aria-hidden={!open || undefined}
          tabIndex={open ? 0 : -1}
          value={query}
          placeholder="搜索对话…"
          onChange={e => { setQuery(e.target.value); markTyping() }}
          onBlur={handleInputBlur}
          onKeyDown={handleInputKeyDown}
        />
        {open && query.length > 0 && (
          <button
            type="button"
            className="ex-seek__clear"
            aria-label="清空搜索"
            onMouseDown={e => e.preventDefault()}
            onClick={() => { setQuery(''); inputRef.current?.focus() }}
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        <button
          ref={hitBtnRef}
          type="button"
          className="ex-rail__search-btn"
          aria-label="搜索对话"
          aria-hidden={open || undefined}
          tabIndex={open ? -1 : 0}
          onClick={startOpen}
          onPointerEnter={collapsed && !open ? e => onTipEnter(e.currentTarget, '搜索对话', '⌘K') : undefined}
          onPointerLeave={collapsed ? onTipLeave : undefined}
          onFocus={collapsed && !open ? e => onTipEnter(e.currentTarget, '搜索对话', '⌘K') : undefined}
          onBlur={collapsed ? onTipLeave : undefined}
        />
      </div>

      {open && (
        <div id="ex-search-listbox" className="ex-seek__dropdown" role="listbox" aria-label="搜索结果">
          <div className="ex-seek__results">
            {loading && <p className="ex-meta-text ex-seek__status">正在搜索…</p>}
            {entries.map((entry, index) => {
              const showGroupHead = index === 0 || entry.group !== entries[index - 1]?.group
              const isActive = index === clampedActive
              return (
                <div key={entry.key} className="ex-seek__group-item">
                  {showGroupHead && <div className="ex-seek__group-label">{GROUP_LABELS[entry.group]}</div>}
                  <button
                    ref={el => { hitRefs.current[index] = el }}
                    id={`ex-search-opt-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-active={isActive ? 'true' : 'false'}
                    className="ex-search-modal__hit"
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => activateEntry(entry)}
                  >
                    <span className="ex-seek__thumb" aria-hidden="true">{renderEntryThumb(entry)}</span>
                    <span className="ex-seek__hit-body">
                      <span className="ex-ui-label ex-seek__hit-title">{entry.title}</span>
                      <span className="ex-meta-text ex-seek__hit-excerpt">{entry.subtitle}</span>
                    </span>
                    {isActive && (
                      <span className="ex-seek__enter-hint" aria-hidden="true">
                        <CornerDownLeft size={16} strokeWidth={1.5} />
                      </span>
                    )}
                  </button>
                </div>
              )
            })}
            {roomNote && <p className="ex-meta-text ex-seek__status">{roomNote}</p>}
            {!loading && query.trim() && entries.length === 0 && (
              <p className="ex-meta-text ex-seek__status">未找到匹配的正式聊天或身份对象</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
