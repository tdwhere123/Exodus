import { useEffect, useRef, useState } from 'react'
import { Search, ShieldAlert, X } from 'lucide-react'
import type { BotRecord, ExodusMessageSourceView, MemorySurfacePort, RoomRecord } from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { formatMemoryTime } from '../shell/memory-popover-query.ts'
import type { MemoryFocus } from '../shell/route-state.ts'
import { MemoryDetailDrawer } from './memory-detail-drawer.tsx'
import { MemoryGraphCanvas } from './memory-graph-canvas.tsx'
import { memoryGraphNotice } from './memory-graph-query.ts'
import { MemoryListFallback } from './memory-list-fallback.tsx'
import { MemorySourceViewer } from './memory-source-viewer.tsx'
import { useMemoryGraph } from './use-memory-graph.ts'

export function ProfileMemory({
  bots,
  rooms,
  memoryPort,
  focus,
  onJumpToMessage,
}: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly memoryPort: MemorySurfacePort
  readonly focus: MemoryFocus | undefined
  readonly onJumpToMessage: (location: ExodusMessageSourceView['location'], messageId: string) => void
}) {
  const [viewMode, setViewMode] = useState<'graph' | 'list'>('graph')
  const [searchInput, setSearchInput] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchWrapRef = useRef<HTMLDivElement>(null)
  const mg = useMemoryGraph({ bots, rooms, memoryPort, focus })
  const state = mg.graphState
  const graphRes = state?.graphResult ?? null
  const nodes = state?.nodes ?? []
  const edges = state?.edges ?? []
  const selectedBot = mg.activeBots.find(b => b.botId === mg.effectiveBotId) ?? mg.activeBots[0] ?? null
  const selectedRoom = mg.activeRooms.find(r => r.roomId === mg.effectiveRoomId) ?? mg.activeRooms[0] ?? null
  const relationsUnavailable = graphRes?.status === 'ok' && nodes.length > 0 && edges.length === 0
  const showList = viewMode === 'list' || relationsUnavailable
  const detailNode = state?.detailRef ? (nodes.find(n => n.memoryRef === state.detailRef) ?? null) : null
  const recentItems = state?.recentResult?.status === 'ok' ? state.recentResult.value.items : []
  const searchHits = state?.searchResult?.status === 'ok' ? state.searchResult.value.items : []
  const showMetaStrip = memoryPort.dataSource === 'mock_unwired' || mg.scopeKind === 'user_admin'
  const scopeCaption = mg.scopeKind === 'room_shared'
    ? `共享范围 · ${selectedRoom?.name ?? '无 Room'}（一跳邻域）`
    : mg.scopeKind === 'user_admin'
      ? '管理视角 · 跨范围只读核查（一跳邻域）'
      : `${selectedBot?.name ?? '主 Bot'} · 个人记忆一跳邻域`

  useEffect(() => {
    if (!searchOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setSearchOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [searchOpen])

  const handleSearchChange = (next: string) => {
    setSearchInput(next)
    setSearchOpen(next.trim() !== '')
    mg.searchMemory(next)
  }

  const clearSearch = () => {
    setSearchInput('')
    setSearchOpen(false)
    mg.searchMemory('')
  }

  return (
    <div className="ex-profile-stack ex-memory-view" data-profile-memory="true">
      <div className="ex-memory-header">
        <div className="ex-memory-bar">
          <div className="ex-memory-scopes" role="group" aria-label="记忆查看范围">
            <div className="ex-memory-scope-seg" data-active={mg.scopeKind === 'bot' ? 'true' : 'false'}>
              <button
                type="button"
                className="ex-memory-scope-btn"
                aria-pressed={mg.scopeKind === 'bot'}
                onClick={() => mg.selectScopeKind('bot')}
              >
                {mg.activeBots.length > 1 ? 'Bot' : (selectedBot?.name ?? '主 Bot')}
              </button>
              {mg.activeBots.length > 1 && (
                <select
                  className="ex-memory-scope-select ex-select-quiet"
                  aria-label="切换查看的 Bot 记忆范围"
                  value={mg.effectiveBotId}
                  onChange={e => mg.selectBot(e.target.value)}
                >
                  {mg.activeBots.map(b => <option key={b.botId} value={b.botId}>{b.name}</option>)}
                </select>
              )}
            </div>

            <div className="ex-memory-scope-seg" data-active={mg.scopeKind === 'room_shared' ? 'true' : 'false'}>
              <button
                type="button"
                className="ex-memory-scope-btn"
                aria-pressed={mg.scopeKind === 'room_shared'}
                disabled={mg.activeRooms.length === 0}
                onClick={() => mg.selectScopeKind('room_shared')}
              >
                共享范围
              </button>
              {mg.activeRooms.length > 0 && (
                <select
                  className="ex-memory-scope-select ex-select-quiet"
                  aria-label="切换查看的 Room 共享记忆范围"
                  value={mg.effectiveRoomId}
                  onChange={e => mg.selectRoom(e.target.value)}
                >
                  {mg.activeRooms.map(r => <option key={r.roomId} value={r.roomId}>{r.name}</option>)}
                </select>
              )}
            </div>

            <button
              type="button"
              className="ex-memory-scope-btn ex-memory-scope-btn--solo"
              aria-pressed={mg.scopeKind === 'user_admin'}
              onClick={() => mg.selectScopeKind('user_admin')}
            >
              管理视角
            </button>
          </div>

          <div ref={searchWrapRef} className="ex-memory-search-wrap">
            <div className="ex-memory-search-field">
              <Search size={14} strokeWidth={1.5} aria-hidden="true" />
              <input
                type="search"
                className="ex-memory-search-input"
                aria-label="搜索并定位记忆节点"
                placeholder="搜索记忆并定位…"
                value={searchInput}
                onFocus={() => { if (searchInput.trim() !== '') setSearchOpen(true) }}
                onKeyDown={e => { if (e.key === 'Escape') setSearchOpen(false) }}
                onChange={e => handleSearchChange(e.target.value)}
              />
              {searchInput !== '' && (
                <button
                  type="button"
                  className="ex-memory-search-clear"
                  aria-label="清空搜索"
                  onClick={clearSearch}
                >
                  <X size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              )}
            </div>

            {searchOpen && searchInput.trim() !== '' && (
              <div className="ex-memory-search-results ex-morph" role="region" aria-label="记忆搜索定位结果">
                {state?.searching ? (
                  <span className="ex-meta-text ex-memory-search-empty">正在搜索…</span>
                ) : searchHits.length === 0 ? (
                  <span className="ex-meta-text ex-memory-search-empty">未找到匹配的记忆节点。</span>
                ) : (
                  searchHits.map(hit => (
                    <button
                      key={hit.memoryRef}
                      type="button"
                      className="ex-memory-search-hit"
                      data-locate-ref={hit.memoryRef}
                      onClick={() => {
                        setViewMode('graph')
                        setSearchOpen(false)
                        mg.locateMemory(hit.memoryRef)
                      }}
                    >
                      <span className="ex-memory-search-hit__text">{hit.excerpt}</span>
                      <span className="ex-meta-text ex-tabular">{formatMemoryTime(hit.updatedAt)}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {showMetaStrip && (
          <div className="ex-memory-meta-strip">
            {mg.scopeKind === 'user_admin' && (
              <p className="ex-memory-hint">管理视角仅用于使用者只读核查，不会扩大任一 Bot 的召回权限。</p>
            )}
            <ProvenanceRibbon dataSource={memoryPort.dataSource} label="Alaya 记忆网络" />
          </div>
        )}
      </div>

      <div className="ex-memory-canvas" data-view={showList ? 'list' : 'graph'}>
        {!mg.activeScope ? (
          <div className="ex-memory-canvas__empty"><p className="ex-meta-text">当前工作区尚无可用的共享 Room。</p></div>
        ) : graphRes?.status === 'unavailable' ? (
          <div className="ex-memory-canvas__empty">
            <UnwiredNotice
              reason={graphRes.reason}
              title={memoryGraphNotice(graphRes)}
              detail="当前 Alaya 图谱与记忆治理接口处于不可用或未接线状态，不渲染模拟节点。"
            />
          </div>
        ) : graphRes?.status === 'denied' ? (
          <div className="ex-memory-canvas__empty">
            <div className="ex-status-banner ex-status-banner--failed" role="alert" data-memory-denied="true">
              <ShieldAlert size={16} strokeWidth={1.5} aria-hidden="true" />
              <div className="ex-status-banner__body">
                <strong>{memoryGraphNotice(graphRes)}</strong>
                <p className="ex-meta-text ex-status-banner__desc">已清空当前视图私密节点缓存。</p>
              </div>
            </div>
          </div>
        ) : showList ? (
          <MemoryListFallback
            nodes={nodes}
            focusedRef={state?.focus ?? null}
            relationsUnavailable={relationsUnavailable}
            capped={state?.capped ?? false}
            canSwitchToGraph={!relationsUnavailable}
            onSelectNode={mg.openDetail}
            onSwitchToGraph={() => setViewMode('graph')}
          />
        ) : nodes.length > 0 ? (
          <MemoryGraphCanvas
            scopeCaption={scopeCaption}
            layout={mg.layout}
            edges={edges}
            focusRef={state?.focus ?? null}
            capped={mg.layout.capped || (state?.capped ?? false)}
            expandingRef={state?.expandingRef ?? null}
            selectedBot={selectedBot}
            centerTargetRef={mg.centerTargetRef}
            centerRevision={mg.centerRevision}
            onSelectNode={mg.expandAndInspect}
            onSwitchToList={() => setViewMode('list')}
          />
        ) : (
          <div className="ex-memory-canvas__empty">
            <p className="ex-meta-text">
              {state?.loadingGraph ? '正在加载记忆图谱…' : '当前范围内暂无可展开的记忆图谱节点。'}
            </p>
          </div>
        )}
      </div>

      <MemoryDetailDrawer
        detailRef={state?.detailRef ?? null}
        node={detailNode}
        result={state?.detailResult ?? null}
        loading={state?.loadingDetail ?? false}
        bots={bots}
        rooms={rooms}
        memoryPort={memoryPort}
        onClose={mg.closeDetail}
        onRefreshDetail={mg.openDetail}
        onJumpToMessage={onJumpToMessage}
        onOpenExternalSource={mg.openExternalSource}
      />

      <MemorySourceViewer
        sourceRef={state?.sourceRef ?? null}
        result={state?.sourceResult ?? null}
        loading={state?.loadingSource ?? false}
        onClose={mg.closeSource}
      />

      <section className="ex-profile-section" aria-label="近期记忆">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">近期记忆</h3>
          <span className="ex-meta-text ex-tabular">{recentItems.length} 条</span>
        </div>
        {recentItems.length === 0 ? (
          <p className="ex-meta-text ex-profile-empty-inline">
            {graphRes?.status === 'unavailable' ? 'Alaya 未连接，暂无近期记忆可展示。' : '当前范围内暂无近期记忆记录。'}
          </p>
        ) : (
          <div className="ex-editorial-list">
            {recentItems.map(item => (
              <div key={item.memoryRef} className="ex-editorial-row">
                <button
                  type="button"
                  className="ex-memory-recent-row"
                  data-recent-memory={item.memoryRef}
                  onClick={() => mg.locateMemory(item.memoryRef)}
                >
                  <span className="ex-memory-recent-row__excerpt">{item.excerpt}</span>
                  <span className="ex-memory-recent-row__meta ex-tabular">
                    <span>{formatMemoryTime(item.updatedAt)}</span>
                    {item.sourceCount !== null && <span>{item.sourceCount} 处来源</span>}
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
