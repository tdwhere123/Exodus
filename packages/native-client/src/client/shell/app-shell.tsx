import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  botId as toBotId,
  roomId as toRoomId,
  type AlertCounts,
  type BotRecord,
  type HostEventResyncSnapshot,
  type ModelEntry,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkspaceSettings,
} from '@exodus/protocol'
import { useSurfaces } from '../data/surfaces.tsx'
import { ImportWizardModal } from '../import/import-wizard.tsx'
import { BotQuickCreateModal } from '../onboarding/bot-quick-create.tsx'
import { LeftRail, type RailRuntimeStatus } from '../rail/left-rail.tsx'
import { BotContextMenu, type BotContextMenuState } from './bot-context-menu.tsx'
import { deriveTopologyGraph, type ActiveBranchView } from './branch-view-models.ts'
import {
  CenterWorkspace,
  type BatchCardState,
  type ChatMessageView,
} from './center-workspace.tsx'
import { MemoryPopover, type MemoryPopoverState } from './memory-popover.tsx'
import { usePanelResize } from './panel-resize.ts'
import { RightPanel } from './right-panel.tsx'
import { useRightSurfaceLayout } from './right-surface-layout.ts'
import {
  loadPersistedRouteState,
  savePersistedRouteState,
  validateRestoredRoute,
  type PersistedRouteState,
} from './route-state.ts'
import { SessionBranchCard } from './session-branch-card.tsx'

export type AppShellInitialExtra = {
  readonly messagesByBot?: Readonly<Record<string, readonly ChatMessageView[]>>
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>>
  readonly batchCards?: readonly BatchCardState[]
  readonly mockImageDataUrl?: string | undefined
}

const EMPTY_SETTINGS: WorkspaceSettings = {
  primaryBotId: null,
  permissionPresetRef: 'workspace-write-ask',
  globalEmergencyStop: false,
  version: 0,
}

export function AppShell({
  initialExtra,
  refreshEpoch = 0,
  contained = false,
  suppressHeaderProvenance = false,
}: {
  readonly initialExtra?: AppShellInitialExtra
  readonly refreshEpoch?: number
  readonly contained?: boolean
  readonly suppressHeaderProvenance?: boolean
}) {
  const { hostPort, importPort, memoryPort } = useSurfaces()
  const [routeState, setRouteState] = useState<PersistedRouteState>(() => loadPersistedRouteState())
  const [snapshot, setSnapshot] = useState<HostEventResyncSnapshot | null>(null)
  const [catalog, setCatalog] = useState<readonly ModelEntry[]>([])
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusNonce, setSearchFocusNonce] = useState(0)
  const [quickCreateOpen, setQuickCreateOpen] = useState(false)
  const [quickCreateKind, setQuickCreateKind] = useState<'bot' | 'room'>('bot')
  const [importOpen, setImportOpen] = useState(false)
  const [roomMessages, setRoomMessages] = useState<readonly RoomMessage[]>([])
  const [batchCards, setBatchCards] = useState<readonly BatchCardState[]>(() => initialExtra?.batchCards ?? [])

  const [activeBranchView, setActiveBranchView] = useState<ActiveBranchView>({ kind: 'main' })
  const [focusedRoomBotId, setFocusedRoomBotId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<BotContextMenuState | null>(null)
  const [memoryPopover, setMemoryPopover] = useState<MemoryPopoverState | null>(null)
  const [menuBusy, setMenuBusy] = useState(false)

  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const {
    isCardOverlay,
    onToggleSessionCard: handleToggleSessionCard,
    onToggleRightPanel: handleToggleRightPanel,
    onCloseRightPanel: handleCloseRightPanel,
    onCloseSessionCard: handleCloseSessionCard,
  } = useRightSurfaceLayout(routeState, setRouteState)

  const refreshHost = useCallback(async () => {
    try {
      const [page, models] = await Promise.all([
        hostPort.request('events', { cursor: { kind: 'resync' } }),
        hostPort.request('catalog', {}),
      ])
      if (page.kind === 'resync') {
        setSnapshot(page.snapshot)
        setCatalog(models)
        setLoadError(null)
        setRouteState(prev => {
          const validated = validateRestoredRoute(
            prev,
            page.snapshot.bots,
            page.snapshot.rooms ?? [],
            page.snapshot.settings,
          )
          if (validated.fallbackNotice) setFallbackNotice(validated.fallbackNotice)
          return validated.state
        })
      }
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [hostPort])

  useEffect(() => { void refreshHost() }, [refreshHost, refreshEpoch])
  useEffect(() => { savePersistedRouteState(routeState) }, [routeState])

  useEffect(() => {
    setActiveBranchView({ kind: 'main' })
    setFocusedRoomBotId(null)
    setContextMenu(null)
    setMemoryPopover(null)
  }, [routeState.routeKind, routeState.targetId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen(true)
        setSearchFocusNonce(n => n + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const bots: readonly BotRecord[] = snapshot?.bots ?? []
  const settings: WorkspaceSettings = snapshot?.settings ?? EMPTY_SETTINGS
  const bindings: readonly SessionBinding[] = snapshot?.bindings ?? []
  const rooms: readonly RoomRecord[] = snapshot?.rooms ?? []
  const roomMembers: readonly RoomMember[] = snapshot?.roomMembers ?? []
  const alerts: Readonly<Record<string, AlertCounts>> = snapshot?.alerts ?? {}
  const latestPreviews = snapshot?.latestPreviews ?? []
  const workItems = snapshot?.workItems ?? []

  useEffect(() => {
    if (routeState.routeKind !== 'room' || !routeState.targetId) {
      setRoomMessages([])
      return
    }
    let active = true
    void hostPort.request('roomMessages', { roomId: routeState.targetId, limit: 40 })
      .then(page => { if (active) setRoomMessages(page.messages) })
      .catch(() => {
        if (active) setRoomMessages(snapshot?.roomMessages?.filter(m => m.roomId === routeState.targetId) ?? [])
      })
    return () => { active = false }
  }, [routeState.routeKind, routeState.targetId, hostPort, snapshot?.roomMessages])

  const { dragging, onPointerDown: onResizeStart } = usePanelResize(
    routeState.rightPanelWidth,
    width => setRouteState(prev => ({ ...prev, rightPanelWidth: width })),
  )

  const activeBot = useMemo(
    () => (routeState.routeKind === 'bot' && routeState.targetId
      ? bots.find(b => b.botId === routeState.targetId) ?? null
      : null),
    [routeState.routeKind, routeState.targetId, bots],
  )
  const activeRoom = useMemo(
    () => (routeState.routeKind === 'room' && routeState.targetId
      ? rooms.find(r => r.roomId === routeState.targetId) ?? null
      : null),
    [routeState.routeKind, routeState.targetId, rooms],
  )
  const primaryBot = useMemo(() => {
    const active = bots.filter(b => b.lifecycleState === 'active')
    return active.find(b => b.botId === settings.primaryBotId) ?? active[0] ?? null
  }, [bots, settings.primaryBotId])
  const activeBotCount = useMemo(() => bots.filter(b => b.lifecycleState === 'active').length, [bots])
  const chatMessages = useMemo(
    () => (activeBot ? (initialExtra?.messagesByBot?.[activeBot.botId] ?? []) : []),
    [activeBot, initialExtra?.messagesByBot],
  )

  const topologyGraph = useMemo(
    () => deriveTopologyGraph({
      bots, bindings, workItems, activeBot, activeRoom, roomMembers,
      focusedRoomBotId, chatMessages, roomMessages, dataSource: memoryPort.dataSource,
    }),
    [bots, bindings, workItems, activeBot, activeRoom, roomMembers, focusedRoomBotId, chatMessages, roomMessages, memoryPort.dataSource],
  )

  const draftKey = routeState.routeKind === 'room' && routeState.targetId
    ? `room:${routeState.targetId}`
    : routeState.routeKind === 'bot' && routeState.targetId
      ? `bot:${routeState.targetId}`
      : ''

  const handleSelectBot = useCallback((botId: string, anchorMessageId: string | null = null) => {
    setFallbackNotice(null)
    setRouteState(prev => ({ ...prev, routeKind: 'bot', targetId: botId, anchorMessageId }))
  }, [])

  const handleSelectRoom = useCallback((roomId: string, anchorMessageId: string | null = null) => {
    setFallbackNotice(null)
    setRouteState(prev => ({ ...prev, routeKind: 'room', targetId: roomId, anchorMessageId }))
  }, [])

  const handleOpenBotMemory = useCallback((bot: BotRecord, anchorEl: HTMLElement | null) => {
    setContextMenu(null)
    setMemoryPopover(prev => (
      prev && prev.scope.kind === 'bot' && prev.scope.botId === bot.botId
        ? null
        : { scope: { kind: 'bot', botId: toBotId(bot.botId) }, title: bot.name, scopeCaption: 'Bot 专属授权记忆范围', anchorEl }
    ))
  }, [])

  const handleOpenRoomMemory = useCallback((room: RoomRecord, anchorEl: HTMLElement | null) => {
    setContextMenu(null)
    setMemoryPopover(prev => (
      prev && prev.scope.kind === 'room_shared' && prev.scope.roomId === room.roomId
        ? null
        : { scope: { kind: 'room_shared', roomId: toRoomId(room.roomId) }, title: room.name, scopeCaption: 'Room 共享记忆范围（不含成员私库）', anchorEl }
    ))
  }, [])

  const handleBotContextMenu = useCallback((
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    setMemoryPopover(null)
    const orbEl = event.currentTarget.querySelector('.ex-orb-wrap, .ex-orb')
    const { left, right, top, bottom } = (orbEl ?? event.currentTarget).getBoundingClientRect()
    setContextMenu({
      bot, x: event.clientX, y: event.clientY,
      anchorRect: { left, right, top, bottom },
      room, restoreFocusTo: event.currentTarget,
    })
  }, [])

  const handleSetCoordinator = useCallback(async (bot: BotRecord, room: RoomRecord) => {
    setMenuBusy(true)
    try {
      await hostPort.request('handoffCoordinator', {
        roomId: room.roomId, nextCoordinatorBotId: bot.botId, expectedVersion: room.version,
      })
      await refreshHost()
    } catch (reason) {
      setFallbackNotice(reason instanceof Error ? reason.message : String(reason))
    } finally { setMenuBusy(false) }
  }, [hostPort, refreshHost])

  const handleArchiveBot = useCallback(async (bot: BotRecord) => {
    setMenuBusy(true)
    try {
      const nextPrimary = bots.find(b => b.botId !== bot.botId && b.lifecycleState === 'active')?.botId ?? null
      await hostPort.request('archive', {
        botId: bot.botId,
        successorPrimaryBotId: bot.botId === settings.primaryBotId ? nextPrimary : null,
        expectedVersion: bot.version,
      })
      await refreshHost()
    } catch (reason) {
      setFallbackNotice(reason instanceof Error ? reason.message : String(reason))
    } finally { setMenuBusy(false) }
  }, [bots, hostPort, refreshHost, settings.primaryBotId])

  const handleSupplementWorker = useCallback((workItemId: string, title: string) => {
    setActiveBranchView({ kind: 'main' })
    if (!draftKey) return
    const prefix = `关于后台任务「${title}」(${workItemId}) 的补充要求：`
    setRouteState(prev => {
      const existing = prev.drafts[draftKey] ?? ''
      const nextText = existing.includes(workItemId) ? existing : (existing ? `${existing}\n${prefix}` : prefix)
      return { ...prev, drafts: { ...prev.drafts, [draftKey]: nextText } }
    })
  }, [draftKey])

  const handleRetryBatch = useCallback(async (requestId: string, failedIds: readonly string[]) => {
    const res = await hostPort.request('batchCreate', {
      requestId, items: failedIds.map(id => ({ itemId: id, name: id })), retry: true,
    })
    setBatchCards(prev =>
      prev.map(card => (card.requestId === requestId ? { requestId, bots: res.bots, failures: res.failures } : card)),
    )
    await refreshHost()
  }, [hostPort, refreshHost])

  if (loading) {
    return (
      <div className="ex-shell" data-contained={contained ? 'true' : 'false'} data-shell-loading="true">
        <div style={{ margin: 'auto', textAlign: 'center' }}>
          <p className="ex-meta-text">正在加载工作区…</p>
        </div>
      </div>
    )
  }

  if (loadError && !snapshot) {
    return (
      <div className="ex-shell" data-contained={contained ? 'true' : 'false'} data-shell-error="true">
        <div style={{ margin: 'auto', maxWidth: 420, padding: 24 }}>
          <div className="ex-status-banner ex-status-banner--failed" role="alert"><span>{loadError}</span></div>
          <button type="button" className="ex-btn ex-btn--secondary" style={{ marginTop: 12 }} onClick={() => void refreshHost()}>
            重试连接
          </button>
        </div>
      </div>
    )
  }

  const hasPopoverOpen = Boolean(contextMenu || memoryPopover)
  const activeBindingCwd = activeBot
    ? (bindings.find(b => b.kind === 'bot_main' && b.botId === activeBot.botId)?.cwd ?? null)
    : activeRoom
      ? (bindings.find(b => b.roomId === activeRoom.roomId && b.cwd)?.cwd ?? null)
      : null

  const sessionCardNode = (
    <SessionBranchCard
      open={routeState.sessionCardOpen} isOverlay={isCardOverlay} hasOverlayOpen={hasPopoverOpen || searchOpen}
      dataSource={hostPort.dataSource} graph={topologyGraph} bots={bots} activeBot={activeBot} activeRoom={activeRoom}
      roomMembers={roomMembers} botActivity={initialExtra?.botActivity} focusedRoomBotId={focusedRoomBotId}
      activeBranchView={activeBranchView} onFocusRoomBot={setFocusedRoomBotId} onSelectBranchView={setActiveBranchView}
      onOpenBotMemory={handleOpenBotMemory} onOpenRoomMemory={handleOpenRoomMemory} onBotContextMenu={handleBotContextMenu}
      onClose={handleCloseSessionCard}
    />
  )

  return (
    <div
      className="ex-shell"
      data-contained={contained ? 'true' : 'false'}
      data-exodus-shell="true"
      data-mode={hostPort.dataSource}
    >
      <LeftRail
        hostPort={hostPort}
        bots={bots}
        primaryBotId={settings.primaryBotId}
        bindings={bindings}
        rooms={rooms}
        roomMembers={roomMembers}
        alerts={alerts}
        latestPreviews={latestPreviews}
        botActivity={initialExtra?.botActivity}
        activeRoute={routeState.routeKind}
        activeTargetId={routeState.targetId}
        collapsed={routeState.railCollapsed}
        searchOpen={searchOpen}
        searchFocusNonce={searchFocusNonce}
        onSearchOpenChange={setSearchOpen}
        onToggleCollapse={() => setRouteState(prev => ({ ...prev, railCollapsed: !prev.railCollapsed }))}
        onSelectBot={(botId, msgId) => handleSelectBot(botId, msgId ?? null)}
        onSelectRoom={(roomId, msgId) => handleSelectRoom(roomId, msgId ?? null)}
        onOpenQuickCreate={(el, kind = 'bot') => {
          restoreFocusRef.current = el
          setQuickCreateKind(kind)
          setQuickCreateOpen(true)
        }}
        onOpenImport={el => { restoreFocusRef.current = el; setImportOpen(true) }}
        onSelectProfile={() => setRouteState(prev => ({ ...prev, routeKind: 'profile', targetId: null }))}
        onSelectSettings={() => setRouteState(prev => ({ ...prev, routeKind: 'settings', targetId: null }))}
      />

      <CenterWorkspace
        routeKind={routeState.routeKind}
        activeBot={activeBot}
        activeRoom={activeRoom}
        bots={bots}
        primaryBotId={settings.primaryBotId}
        bindings={bindings}
        roomMembers={roomMembers}
        roomMessages={roomMessages}
        chatMessages={chatMessages}
        workItems={workItems}
        topologyGraph={topologyGraph}
        catalog={catalog}
        botActivity={initialExtra?.botActivity}
        batchCards={activeBot && activeBot.botId === primaryBot?.botId ? batchCards : []}
        draft={draftKey ? (routeState.drafts[draftKey] ?? '') : ''}
        activeBindingCwd={activeBindingCwd}
        sessionCardOpen={routeState.sessionCardOpen}
        sessionCardOverlay={isCardOverlay}
        sessionCardNode={sessionCardNode}
        workerCount={topologyGraph.workerCount}
        rightPanelOpen={routeState.rightPanelOpen}
        wenkaiEnabled={routeState.wenkaiEnabled}
        fallbackNotice={fallbackNotice}
        suppressHeaderProvenance={suppressHeaderProvenance}
        activeBranchView={activeBranchView}
        mockImageDataUrl={initialExtra?.mockImageDataUrl}
        hostPort={hostPort}
        importPort={importPort}
        memoryPort={memoryPort}
        onChangeDraft={(key, text) =>
          setRouteState(prev => ({ ...prev, drafts: { ...prev.drafts, [key]: text } }))
        }
        onToggleSessionCard={handleToggleSessionCard}
        onToggleRightPanel={handleToggleRightPanel}
        onToggleWenkai={enabled => setRouteState(prev => ({ ...prev, wenkaiEnabled: enabled }))}
        onSelectBot={botId => handleSelectBot(botId)}
        onOpenImport={el => { restoreFocusRef.current = el; setImportOpen(true) }}
        onNavigateProfile={() => setRouteState(prev => ({ ...prev, routeKind: 'profile', targetId: null }))}
        onRefreshHost={refreshHost}
        onRetryBatchFailed={(requestId, failedIds) => { void handleRetryBatch(requestId, failedIds) }}
        onSelectBranchView={setActiveBranchView}
        onReturnToOrigin={() => setActiveBranchView({ kind: 'main' })}
        onSupplementWorker={handleSupplementWorker}
        onOpenBotMemory={handleOpenBotMemory}
        onOpenRoomMemory={handleOpenRoomMemory}
        onBotContextMenu={handleBotContextMenu}
      />

      <RightPanel
        open={routeState.rightPanelOpen}
        width={routeState.rightPanelWidth}
        activeTab={routeState.rightPanelTab}
        dragging={dragging}
        hasOverlayOpen={hasPopoverOpen}
        dataSource={hostPort.dataSource}
        workspaceCwd={activeBindingCwd}
        activeBot={activeBot}
        activeRoom={activeRoom}
        onResizeStart={onResizeStart}
        onResizeWidth={next => setRouteState(prev => ({ ...prev, rightPanelWidth: next }))}
        onSelectTab={tab => setRouteState(prev => ({ ...prev, rightPanelTab: tab }))}
        onClose={handleCloseRightPanel}
      />

      <BotContextMenu
        state={contextMenu}
        activeBotCount={activeBotCount}
        busy={menuBusy}
        onClose={() => setContextMenu(null)}
        onViewProfile={() => setRouteState(prev => ({ ...prev, routeKind: 'profile', targetId: null }))}
        onViewMemory={handleOpenBotMemory}
        onSetCoordinator={(bot, room) => { void handleSetCoordinator(bot, room) }}
        onArchiveBot={bot => { void handleArchiveBot(bot) }}
      />

      <MemoryPopover
        state={memoryPopover}
        memoryPort={memoryPort}
        onClose={() => setMemoryPopover(null)}
        onOpenFullNetwork={() => setRouteState(prev => ({ ...prev, routeKind: 'profile', targetId: null }))}
      />

      <BotQuickCreateModal
        open={quickCreateOpen}
        initialKind={quickCreateKind}
        hostPort={hostPort}
        bots={bots}
        primaryBot={primaryBot}
        restoreFocusTo={restoreFocusRef.current}
        onClose={() => setQuickCreateOpen(false)}
        onBotCreated={bot => { void refreshHost().then(() => handleSelectBot(bot.botId)) }}
        onRoomCreated={room => { void refreshHost().then(() => handleSelectRoom(room.roomId)) }}
      />

      <ImportWizardModal
        open={importOpen}
        importPort={importPort}
        primaryBot={primaryBot}
        restoreFocusTo={restoreFocusRef.current}
        onClose={() => setImportOpen(false)}
      />
    </div>
  )
}
