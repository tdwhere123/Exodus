import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Search, X } from 'lucide-react'
import type { MemoryItemView, MemoryScope, MemorySurfacePort } from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'

export interface MemoryPopoverState {
  readonly scope: MemoryScope
  readonly title: string
  readonly scopeCaption: string
  readonly anchorEl: HTMLElement | null
}

export interface MemoryPopoverProps {
  readonly state: MemoryPopoverState | null
  readonly memoryPort: MemorySurfacePort
  readonly onClose: () => void
  readonly onOpenFullNetwork: () => void
}

const POPOVER_MAX_WIDTH = 360
const VIEWPORT_MARGIN = 12

function formatMemoryTime(updatedAt: number | null): string {
  if (!updatedAt) return '时间未标明'
  try {
    const d = new Date(updatedAt)
    const month = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${month}-${day}`
  } catch {
    return '最近更新'
  }
}

export function MemoryPopover({
  state,
  memoryPort,
  onClose,
  onOpenFullNetwork,
}: MemoryPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [items, setItems] = useState<readonly MemoryItemView[]>([])
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null)
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 16, top: 56 })

  useEffect(() => {
    setQuery('')
  }, [state])

  useLayoutEffect(() => {
    if (!state) return
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const width = Math.min(POPOVER_MAX_WIDTH, vw - VIEWPORT_MARGIN * 2)
    const rect = state.anchorEl?.getBoundingClientRect()
    const rawLeft = rect ? rect.left + rect.width / 2 - width / 2 : vw - width - 20
    const rawTop = rect ? rect.bottom + 8 : 56
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rawLeft, vw - width - VIEWPORT_MARGIN))
    const maxHeight = 360
    const top = Math.max(VIEWPORT_MARGIN, Math.min(rawTop, vh - maxHeight - VIEWPORT_MARGIN))
    setPos({ left, top })
  }, [state])

  useEffect(() => {
    if (!state) return
    let active = true
    setLoading(true)
    const trimmed = query.trim()

    const load = async () => {
      try {
        if (!trimmed) {
          const res = await memoryPort.listRecent(state.scope, 5)
          if (!active) return
          if (res.status === 'ok') {
            setItems(res.value)
            setUnavailableReason(null)
          } else {
            setItems([])
            setUnavailableReason(res.reason)
          }
        } else {
          const res = await memoryPort.search(state.scope, trimmed, null)
          if (!active) return
          if (res.status === 'ok') {
            setItems(res.value.items)
            setUnavailableReason(null)
          } else {
            setItems([])
            setUnavailableReason(res.reason)
          }
        }
      } catch {
        if (!active) return
        setItems([])
        setUnavailableReason('service_unavailable')
      } finally {
        if (active) setLoading(false)
      }
    }

    void load()
    return () => { active = false }
  }, [state, query, memoryPort])

  useEffect(() => {
    if (!state) return
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true })
    })

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (popoverRef.current?.contains(target)) return
      if (state.anchorEl?.contains(target)) return
      onClose()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        state.anchorEl?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [state, onClose])

  if (!state) return null

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`${state.title} 记忆`}
      className="ex-memory-popover"
      data-memory-popover="true"
      style={{ left: pos.left, top: pos.top }}
    >
      <div className="ex-memory-popover__head">
        <div className="ex-memory-popover__title-wrap">
          <BookOpen size={15} strokeWidth={1.5} className="ex-memory-popover__icon" aria-hidden="true" />
          <div className="ex-memory-popover__titles">
            <span className="ex-memory-popover__title">{state.title} · 记忆</span>
            <span className="ex-memory-popover__scope">{state.scopeCaption}</span>
          </div>
        </div>
        <button
          type="button"
          className="ex-memory-popover__close"
          aria-label="关闭记忆浮层"
          onClick={() => {
            onClose()
            state.anchorEl?.focus()
          }}
        >
          <X size={15} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      <div className="ex-memory-popover__search">
        <Search size={14} strokeWidth={1.5} className="ex-memory-popover__search-icon" aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="search"
          className="ex-memory-popover__input"
          placeholder="搜索该范围内全部记忆…"
          aria-label="搜索记忆"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      <div className="ex-memory-popover__body">
        {loading ? (
          <p className="ex-meta-text ex-memory-popover__empty">正在查询 Alaya 记忆…</p>
        ) : unavailableReason ? (
          <UnwiredNotice
            reason={unavailableReason}
            title="Alaya 记忆网络暂未连接"
            detail="当前视图未接入实时 Alaya 记忆服务，仅展示真实连接状态，绝不编造记忆条目。"
          />
        ) : items.length === 0 ? (
          <p className="ex-meta-text ex-memory-popover__empty">
            {query.trim() ? '未命中相关记忆条目。' : '还没有记忆。'}
          </p>
        ) : (
          <ul className="ex-memory-popover__list">
            {items.map(item => (
              <li key={item.memoryRef} className="ex-memory-popover__item">
                <p className="ex-memory-popover__excerpt">{item.excerpt}</p>
                <div className="ex-memory-popover__meta ex-tabular">
                  <span>{formatMemoryTime(item.updatedAt)}</span>
                  {item.sourceCount !== null && <span>· {item.sourceCount} 处来源</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="ex-memory-popover__foot">
        {memoryPort.dataSource === 'mock_unwired' ? (
          <ProvenanceRibbon dataSource="mock_unwired" />
        ) : (
          <span className="ex-meta-text">由 Alaya 独立治理</span>
        )}
        <button
          type="button"
          className="ex-memory-popover__network-btn"
          data-action="open-full-memory-network"
          onClick={() => {
            onClose()
            onOpenFullNetwork()
          }}
        >
          <span>查看完整记忆网络</span>
          <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
