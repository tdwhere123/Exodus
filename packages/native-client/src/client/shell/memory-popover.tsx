import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Database, Search, X } from 'lucide-react'
import type { ExodusHostPort, MemoryRef, MemoryScope, MemorySurfacePort } from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { CharterEditorPanel } from './charter-editor-panel.tsx'
import { formatMemoryTime, memoryQueryNotice } from './memory-popover-query.ts'
import { useMemoryPopoverQuery } from './use-memory-popover-query.ts'
import { usePresence } from './use-presence.ts'

export interface MemoryPopoverState {
  readonly scope: MemoryScope
  readonly routeKey: string
  readonly title: string
  readonly scopeCaption: string
  readonly anchorEl: HTMLElement | null
}

export interface MemoryPopoverProps {
  readonly state: MemoryPopoverState | null
  readonly hostPort: ExodusHostPort
  readonly memoryPort: MemorySurfacePort
  readonly onClose: () => void
  readonly onOpenFullNetwork: (focus: { readonly scope: MemoryScope, readonly memoryRef: MemoryRef | null }) => void
}

const POPOVER_MAX_WIDTH = 384
const VIEWPORT_MARGIN = 12

export function MemoryPopover({
  state,
  hostPort,
  memoryPort,
  onClose,
  onOpenFullNetwork,
}: MemoryPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState<{ readonly view: MemoryPopoverState, readonly query: string } | null>(null)
  const [tabSelection, setTabSelection] = useState<{ readonly view: MemoryPopoverState, readonly tab: 'charter' | 'alaya' } | null>(null)
  const lastStateRef = useRef<MemoryPopoverState | null>(null)
  if (state) lastStateRef.current = state
  const presence = usePresence(Boolean(state), 160)
  const activeState = state ?? lastStateRef.current
  const query = search?.view === activeState ? search.query : ''
  const { result, loadingMore, loadMore } = useMemoryPopoverQuery(memoryPort, state, state?.routeKey ?? '', query)
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 16, top: 56 })

  useLayoutEffect(() => {
    if (!state) return
    const position = () => {
      const width = Math.min(POPOVER_MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
      const rect = state.anchorEl?.getBoundingClientRect()
      const rawLeft = rect ? rect.left + rect.width / 2 - width / 2 : window.innerWidth - width - 20
      const left = Math.max(VIEWPORT_MARGIN, Math.min(rawLeft, window.innerWidth - width - VIEWPORT_MARGIN))
      const top = Math.max(VIEWPORT_MARGIN, Math.min((rect?.bottom ?? 48) + 8, window.innerHeight - 420 - VIEWPORT_MARGIN))
      setPos({ left, top })
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [state])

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
      state.anchorEl?.focus({ preventScroll: true })
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        state.anchorEl?.focus({ preventScroll: true })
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

  if (!presence.mounted || !activeState) return null
  const isMemoryOptional = result?.status === 'unavailable' && result.reason === 'alaya_not_configured'
  const chosenTab = tabSelection?.view === activeState ? tabSelection.tab : null
  const activeTab: 'charter' | 'alaya' = chosenTab ?? (isMemoryOptional ? 'charter' : 'alaya')
  const charterBotId = activeState.scope.kind === 'bot' ? activeState.scope.botId : null
  const openNetwork = (memoryRef: MemoryRef | null) => {
    onClose()
    onOpenFullNetwork({ scope: activeState.scope, memoryRef })
  }

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`${activeState.title} 记忆`}
      aria-hidden={presence.phase === 'exiting' || undefined}
      className="ex-memory-popover ex-presence ex-presence--popover"
      data-memory-popover="true"
      data-presence={presence.phase}
      style={{ left: pos.left, top: pos.top }}
    >
      <div className="ex-memory-popover__head">
        <div className="ex-memory-popover__title-wrap">
          <BookOpen size={15} strokeWidth={1.5} className="ex-memory-popover__icon" aria-hidden="true" />
          <div className="ex-memory-popover__titles">
            <span className="ex-memory-popover__title">{activeState.title} · 记忆</span>
            <span className="ex-memory-popover__scope">{activeState.scopeCaption}</span>
          </div>
        </div>
        <button
          type="button"
          className="ex-memory-popover__close"
          aria-label="关闭记忆浮层"
          onClick={() => {
            onClose()
            activeState.anchorEl?.focus({ preventScroll: true })
          }}
        >
          <X size={15} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      <div className="ex-memory-popover__tabs" role="tablist" aria-label="记忆类型切换">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'charter'}
          className="ex-memory-popover__tab"
          data-memory-tab="charter"
          onClick={() => setTabSelection({ view: activeState, tab: 'charter' })}
        >
          明确约定 (AGENTS.md)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'alaya'}
          className="ex-memory-popover__tab"
          data-memory-tab="alaya"
          onClick={() => setTabSelection({ view: activeState, tab: 'alaya' })}
        >
          长期经历 (Alaya)
        </button>
      </div>

      {activeTab === 'alaya' && !isMemoryOptional && (
        <div className="ex-memory-popover__search">
          <Search size={14} strokeWidth={1.5} className="ex-memory-popover__search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="ex-memory-popover__input"
            placeholder="搜索该范围内全部记忆…"
            aria-label="搜索记忆"
            value={query}
            onChange={e => setSearch({ view: activeState, query: e.target.value })}
          />
        </div>
      )}

      <div className="ex-memory-popover__body">
        {activeTab === 'charter' ? (
          <>
            <CharterEditorPanel
              hostPort={hostPort}
              botId={charterBotId}
              botName={activeState.scope.kind === 'bot' ? activeState.title : undefined}
              allowScopeSwitch={activeState.scope.kind === 'bot'}
              compact
            />
            {isMemoryOptional && (
              <div className="ex-memory-popover__optional-strip" data-memory-optional="not_configured" role="status">
                <span className="ex-memory-popover__optional-strip-copy">
                  Alaya 长期经历暂未开启，可随时前往开启。
                </span>
                <button
                  type="button"
                  className="ex-btn ex-btn--soft-accent ex-memory-popover__optional-cta"
                  data-action="open-memory-setup"
                  onClick={() => openNetwork(null)}
                >
                  <span>前往开启</span>
                  <ArrowUpRight size={12.5} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            )}
          </>
        ) : !result ? (
          <div className="ex-skeleton-group" role="status" aria-label="正在查询 Alaya 记忆">
            <span className="ex-meta-text ex-memory-popover__empty">正在查询 Alaya 记忆…</span>
            <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
            <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
          </div>
        ) : result.status === 'denied' ? (
          <p className="ex-meta-text ex-memory-popover__empty" role="status" data-memory-status="denied">{memoryQueryNotice(result)}</p>
        ) : result.status === 'unavailable' && result.reason === 'alaya_not_configured' ? (
          <div className="ex-memory-popover__optional" data-memory-optional="not_configured" role="status">
            <div className="ex-memory-popover__optional-head">
              <span className="ex-memory-popover__optional-icon" aria-hidden="true">
                <Database size={14} strokeWidth={1.5} />
              </span>
              <strong className="ex-memory-popover__optional-title">{memoryQueryNotice(result)}</strong>
            </div>
            <p className="ex-memory-popover__optional-copy">
              当前对话与工具协作已完整可用。开启 Alaya 后可在此快速检索与溯源长期记忆。
            </p>
            <button
              type="button"
              className="ex-btn ex-btn--soft-accent ex-memory-popover__optional-cta"
              data-action="open-memory-setup"
              onClick={() => openNetwork(null)}
            >
              <span>前往开启长期记忆</span>
              <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        ) : result.status === 'unavailable' ? (
          <UnwiredNotice
            reason={result.reason}
            title={memoryQueryNotice(result)}
            detail="无法查询当前范围的记忆。"
          />
        ) : (
          <>
            {result.value.completeness !== 'complete' && (
              <p className="ex-meta-text ex-memory-popover__empty" role="status">
                {result.value.completeness === 'partial' ? '仅返回部分结果' : '结果完整性不可核实'}
              </p>
            )}
            {result.value.items.length === 0 ? (
              <p className="ex-meta-text ex-memory-popover__empty" role="status">
                {result.value.completeness !== 'complete' ? '本次未返回记忆条目。'
                  : query.trim() ? '未命中相关记忆条目。' : '还没有记忆。'}
              </p>
            ) : (
              <ul className="ex-memory-popover__list">
                {result.value.items.map(item => (
                  <li key={item.memoryRef}>
                    <button type="button" className="ex-memory-popover__item" data-memory-ref={item.memoryRef}
                      onClick={() => openNetwork(item.memoryRef)}>
                      <span className="ex-memory-popover__excerpt">{item.excerpt}</span>
                      <span className="ex-memory-popover__meta ex-tabular">
                        <span>{formatMemoryTime(item.updatedAt)}</span>
                        {item.sourceCount !== null && <span>· {item.sourceCount} 处来源</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {result.value.continuation !== null && (
              <button type="button" className="ex-memory-popover__network-btn ex-memory-popover__more"
                disabled={loadingMore} onClick={loadMore}>{loadingMore ? '正在加载…' : '加载更多'}</button>
            )}
          </>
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
          onClick={() => openNetwork(null)}
        >
          <span>查看完整记忆网络</span>
          <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
