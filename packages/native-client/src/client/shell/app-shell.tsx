import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  botId as toBotId, roomId as toRoomId, type BotRecord, type ExodusMessageSourceView,
  type HostEventResyncSnapshot, type RoomRecord,
} from '@exodus/protocol'
import { useHostSnapshot } from '../data/host-event-feed.ts'
import { useSurfaces } from '../data/surfaces.tsx'
import { ImportWizardModal } from '../import/import-wizard.tsx'
import { BotQuickCreateModal } from '../onboarding/bot-quick-create.tsx'
import { LeftRail, type RailRuntimeStatus } from '../rail/left-rail.tsx'
import { BotContextMenu, type BotContextMenuState } from './bot-context-menu.tsx'
import { deriveTopologyGraph } from './branch-view-models.ts'
import { CenterWorkspace, type BatchCardState, type ChatMessageView } from './center-workspace.tsx'
import { MemoryPopover, type MemoryPopoverState } from './memory-popover.tsx'
import { usePanelResize } from './panel-resize.ts'
import { QuoteSinkProvider } from './quote-sink.tsx'
import { RightPanel } from './right-panel.tsx'
import { useRightSurfaceLayout } from './right-surface-layout.ts'
import {
  enterStaticRoute, jumpToMessageRoute, loadPersistedRouteState, returnFromStaticRoute, savePersistedRouteState,
  validateRestoredRoute, type PersistedRouteState, type RightPanelTab,
} from './route-state.ts'
import { SessionBranchCard } from './session-branch-card.tsx'
import { SelectionQuoteBar } from './selection-quote-bar.tsx'
import { readCenterMessageAnchor, useBranchNavigation } from './use-branch-navigation.ts'
import { useWorkTracks } from './use-work-tracks.ts'

export type AppShellInitialExtra = {
  readonly messagesByBot?: Readonly<Record<string, readonly ChatMessageView[]>>
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>>
  readonly batchCards?: readonly BatchCardState[]
  readonly mockImageDataUrl?: string | undefined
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
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusNonce, setSearchFocusNonce] = useState(0)
  const [quickCreateOpen, setQuickCreateOpen] = useState(false)
  const [quickCreateKind, setQuickCreateKind] = useState<'bot' | 'room'>('bot')
  const [quickCreateRoomBotId, setQuickCreateRoomBotId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [batchCards, setBatchCards] = useState<readonly BatchCardState[]>(() => initialExtra?.batchCards ?? [])
  const [focusedRoomBotId, setFocusedRoomBotId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<BotContextMenuState | null>(null)
  const [memoryPopover, setMemoryPopover] = useState<MemoryPopoverState | null>(null)
  const [menuBusy, setMenuBusy] = useState(false)
  const [rightPanelTabsBySubject, setRightPanelTabsBySubject] = useState<Readonly<Record<string, RightPanelTab>>>({})

  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const {
    isCardOverlay,
    onToggleSessionCard: handleToggleSessionCard,
    onToggleRightPanel: handleToggleRightPanel,
    onCloseRightPanel: handleCloseRightPanel,
    onCloseSessionCard: handleCloseSessionCard,
  } = useRightSurfaceLayout(routeState, setRouteState)

  const handleResyncSnapshot = useCallback((nextSnapshot: HostEventResyncSnapshot) => {
    setRouteState(prev => {
      const validated = validateRestoredRoute(
        prev,
        nextSnapshot.bots,
        nextSnapshot.rooms ?? [],
        nextSnapshot.settings,
      )
      if (validated.fallbackNotice) setFallbackNotice(validated.fallbackNotice)
      return validated.state
    })
  }, [])

  const activeRoomId = routeState.routeKind === 'room' ? routeState.targetId : null
  const host = useHostSnapshot({
    hostPort,
    refreshEpoch,
    activeRoomId,
    onResyncSnapshot: handleResyncSnapshot,
  })
  const {
    snapshot, loading, loadError, bots, settings, bindings, rooms, roomMembers,
    alerts, latestPreviews, deliveries, roomDeliveries, roomMessages, catalog, refreshHost,
  } = host

  useEffect(() => { savePersistedRouteState(routeState) }, [routeState])

  useEffect(() => {
    setFocusedRoomBotId(null)
    setContextMenu(null)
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

  const draftKey = routeState.routeKind === 'room' && routeState.targetId
    ? `room:${routeState.targetId}`
    : routeState.routeKind === 'bot' && routeState.targetId
      ? `bot:${routeState.targetId}`
      : ''
  const subjectKey = draftKey || routeState.routeKind

  const activeBinding = useMemo(() => {
    if (activeBot) {
      return bindings.find(b => b.botId === activeBot.botId && b.kind === 'bot_main' && b.status === 'active') ?? null
    }
    if (activeRoom) {
      return bindings.find(b => b.roomId === activeRoom.roomId && b.status === 'active') ?? null
    }
    return null
  }, [activeBot, activeRoom, bindings])

  const branchNav = useBranchNavigation({
    routeState,
    setRouteState,
    bots,
    rooms,
    roomMembers,
    bindings,
    workItems: host.workItems,
    draftKey,
  })

  const workTracks = useWorkTracks({
    hostPort,
    snapshotWorkItems: host.workItems,
    snapshotAttempts: host.attempts,
    snapshotActionRequired: host.actionRequired,
    lastEvents: host.lastEvents,
    activeBot,
    activeRoom,
    activeBinding,
    activeBranchView: branchNav.activeBranchView,
    onRefreshHost: refreshHost,
    onSelectBranchView: branchNav.selectBranchView,
  })
  const branchView = branchNav.activeBranchView
  const quoteDraftKey = branchView.kind === 'fork' ? `fork:${branchView.branchId}`
    : branchView.kind === 'main' ? draftKey || null : null
  const memoryRouteKey = quoteDraftKey ?? routeState.routeKind
  const visibleMemoryPopover = memoryPopover?.routeKey === memoryRouteKey && branchView.kind !== 'worker' ? memoryPopover : null
  const closeMemoryPopover = useCallback(() => setMemoryPopover(null), [])
  useEffect(closeMemoryPopover, [memoryRouteKey, closeMemoryPopover])

  const topologyGraph = useMemo(
    () => deriveTopologyGraph({
      bots,
      bindings,
      workItems: workTracks.workItems,
      attemptsByWorkItem: workTracks.attemptsByWorkItem,
      activeBot,
      activeRoom,
      roomMembers,
      focusedRoomBotId,
      chatMessages,
      roomMessages,
      dataSource: memoryPort.dataSource,
    }),
    [
      bots, bindings, workTracks.workItems, workTracks.attemptsByWorkItem,
      activeBot, activeRoom, roomMembers, focusedRoomBotId, chatMessages, roomMessages, memoryPort.dataSource,
    ],
  )

  const activeBindingCwd = activeBot
    ? (bindings.find(b => b.kind === 'bot_main' && b.botId === activeBot.botId)?.cwd ?? null)
    : activeRoom
      ? (bindings.find(b => b.roomId === activeRoom.roomId && b.cwd)?.cwd ?? null)
      : null

  const resourceOrigin: 'composer' | 'branch' = branchNav.activeBranchView.kind === 'main' ? 'composer' : 'branch'
  const rightPanelWorkspaceCwd = useMemo(() => {
    const view = branchNav.activeBranchView
    if (view.kind === 'main') return activeBindingCwd
    if (view.kind === 'fork') {
      return bindings.find(b => b.bindingId === view.branchId)?.cwd
        ?? view.frozenConfig?.cwd
        ?? activeBindingCwd
    }
    const workerBinding = bindings.find(b => b.workItemId === view.workItemId)
    if (workerBinding?.cwd) return workerBinding.cwd
    const attempts = workTracks.attemptsByWorkItem[view.workItemId] ?? []
    const latestCwd = [...attempts].reverse().find(a => a.frozenConfig.cwd)?.frozenConfig.cwd ?? null
    return latestCwd ?? activeBindingCwd
  }, [branchNav.activeBranchView, activeBindingCwd, bindings, workTracks.attemptsByWorkItem])

  const activeRightPanelTab: RightPanelTab = Object.hasOwn(rightPanelTabsBySubject, subjectKey)
    ? rightPanelTabsBySubject[subjectKey]!
    : routeState.rightPanelTab

  const handleSelectRightPanelTab = useCallback((tab: RightPanelTab) => {
    setRightPanelTabsBySubject(prev => ({ ...prev, [subjectKey]: tab }))
    setRouteState(prev => ({ ...prev, rightPanelTab: tab }))
  }, [subjectKey])

  const handleSelectBot = useCallback((botId: string, anchorMessageId: string | null = null) => {
    setFallbackNotice(null)
    setRouteState(prev => jumpToMessageRoute(prev, 'bot', botId, anchorMessageId))
  }, [])

  const handleSelectRoom = useCallback((roomId: string, anchorMessageId: string | null = null) => {
    setFallbackNotice(null)
    setRouteState(prev => jumpToMessageRoute(prev, 'room', roomId, anchorMessageId))
  }, [])

  const openStatic = (kind: Parameters<typeof enterStaticRoute>[1], extras?: Parameters<typeof enterStaticRoute>[2]) => {
    const { routeKind, targetId } = routeState
    const anchorMessageId = targetId && (routeKind === 'bot' || routeKind === 'room')
      ? readCenterMessageAnchor(routeKind, targetId) : null
    setRouteState(prev => enterStaticRoute(prev, kind, { anchorMessageId, rightPanelTab: activeRightPanelTab, ...extras }))
  }
  const openProfile = (tab?: 'overview' | 'usage' | 'memory' | 'connections') => openStatic('profile', tab ? { profileTab: tab } : undefined)
  const navigateFromStatic = (next: PersistedRouteState) => {
    const validated = validateRestoredRoute(next, bots, rooms, settings)
    setFallbackNotice(validated.fallbackNotice)
    setRouteState(validated.state)
  }
  const returnToConversation = () => navigateFromStatic(returnFromStaticRoute(routeState))
  const jumpToMessage = (location: ExodusMessageSourceView['location'], messageId: string) =>
    navigateFromStatic(jumpToMessageRoute(routeState, location.kind, location.kind === 'bot' ? location.botId : location.roomId, messageId))

  const handleOpenBotMemory = useCallback((bot: BotRecord, anchorEl: HTMLElement | null) => {
    if (branchView.kind === 'worker') return
    setContextMenu(null)
    setMemoryPopover(prev => (
      prev?.routeKey === memoryRouteKey && prev.scope.kind === 'bot' && prev.scope.botId === bot.botId
        ? null
        : { scope: { kind: 'bot', botId: toBotId(bot.botId) }, title: bot.name, scopeCaption: 'Bot 专属授权记忆范围', anchorEl, routeKey: memoryRouteKey }
    ))
  }, [memoryRouteKey, branchView.kind])

  const handleOpenRoomMemory = useCallback((room: RoomRecord, anchorEl: HTMLElement | null) => {
    if (branchView.kind === 'worker') return
    if (branchView.kind === 'fork') {
      const owner = bots.find(bot => bot.botId === branchView.ownerBotId)
      if (owner) handleOpenBotMemory(owner, anchorEl)
      return
    }
    setContextMenu(null)
    setMemoryPopover(prev => (
      prev?.routeKey === memoryRouteKey && prev.scope.kind === 'room_shared' && prev.scope.roomId === room.roomId
        ? null
        : { scope: { kind: 'room_shared', roomId: toRoomId(room.roomId) }, title: room.name, scopeCaption: 'Room 共享记忆范围（不含成员私库）', anchorEl, routeKey: memoryRouteKey }
    ))
  }, [memoryRouteKey, branchView, bots, handleOpenBotMemory])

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

  const hasPopoverOpen = Boolean(contextMenu || visibleMemoryPopover)

  const sessionCardNode = (
    <SessionBranchCard
      open={routeState.sessionCardOpen} isOverlay={isCardOverlay} hasOverlayOpen={hasPopoverOpen || searchOpen}
      dataSource={hostPort.dataSource} hostPort={hostPort} graph={topologyGraph} bots={bots}
      activeBot={activeBot} activeRoom={activeRoom} activeBinding={activeBinding} activeBindingCwd={activeBindingCwd}
      roomMembers={roomMembers} botActivity={initialExtra?.botActivity}
      focusedRoomBotId={focusedRoomBotId} activeBranchView={branchNav.activeBranchView}
      attemptsByWorkItem={workTracks.attemptsByWorkItem} actionRequired={workTracks.actionRequired}
      pendingActionIds={workTracks.pendingActionIds} onFocusRoomBot={setFocusedRoomBotId}
      onSelectBranchView={branchNav.selectBranchView} onRespondAction={workTracks.respondAction}
      onCancelWorkItem={workTracks.cancelWorkItem} onRefreshHost={refreshHost}
      onOpenBotMemory={handleOpenBotMemory} onOpenRoomMemory={handleOpenRoomMemory}
      onBotContextMenu={handleBotContextMenu} onClose={handleCloseSessionCard}
    />
  )

  const shell = (
    <div
      className="ex-shell"
      data-contained={contained ? 'true' : 'false'}
      data-exodus-shell="true"
      data-mode={hostPort.dataSource}
    >
      <LeftRail
        hostPort={hostPort} bots={bots} primaryBotId={settings.primaryBotId}
        userDisplayName={settings.userDisplayName} userAvatarSpec={settings.userAvatarSpec}
        bindings={bindings}
        rooms={rooms} roomMembers={roomMembers} alerts={alerts} latestPreviews={latestPreviews}
        botActivity={initialExtra?.botActivity} activeRoute={routeState.routeKind} activeTargetId={routeState.targetId}
        collapsed={routeState.railCollapsed} searchOpen={searchOpen} searchFocusNonce={searchFocusNonce}
        onSearchOpenChange={setSearchOpen}
        onToggleCollapse={() => setRouteState(prev => ({ ...prev, railCollapsed: !prev.railCollapsed }))}
        onSelectBot={handleSelectBot} onSelectRoom={handleSelectRoom}
        onOpenQuickCreate={(el, kind = 'bot', initialBotId) => {
          restoreFocusRef.current = el; setQuickCreateKind(kind); setQuickCreateRoomBotId(initialBotId ?? null); setQuickCreateOpen(true)
        }}
        onOpenImport={el => { restoreFocusRef.current = el; setImportOpen(true) }}
        onSelectProfile={() => openProfile()} onSelectSettings={() => openStatic('settings')}
      />

      <CenterWorkspace
        routeKind={routeState.routeKind} activeBot={activeBot} activeRoom={activeRoom}
        bots={bots} settings={settings} primaryBotId={settings.primaryBotId} bindings={bindings}
        roomMembers={roomMembers} roomMessages={roomMessages} roomDeliveries={roomDeliveries}
        deliveries={deliveries} chatMessages={chatMessages} workItems={workTracks.workItems}
        attemptsByWorkItem={workTracks.attemptsByWorkItem} actionRequired={workTracks.actionRequired}
        pendingActionIds={workTracks.pendingActionIds} topologyGraph={topologyGraph} catalog={catalog}
        botActivity={initialExtra?.botActivity}
        batchCards={activeBot && activeBot.botId === primaryBot?.botId ? batchCards : []}
        draft={draftKey ? (routeState.drafts[draftKey] ?? '') : ''}
        drafts={routeState.drafts}
        activeBindingCwd={activeBindingCwd}
        sessionCardOpen={routeState.sessionCardOpen} sessionCardOverlay={isCardOverlay} sessionCardNode={sessionCardNode}
        workerCount={topologyGraph.workerCount} rightPanelOpen={routeState.rightPanelOpen}
        wenkaiEnabled={routeState.wenkaiEnabled} fallbackNotice={fallbackNotice}
        originUnavailableNotice={branchNav.originUnavailableNotice}
        suppressHeaderProvenance={suppressHeaderProvenance}
        activeBranchView={branchNav.activeBranchView}
        anchorMessageId={routeState.anchorMessageId}
        profileRoute={{ memoryFocus: routeState.memoryFocus, initialTab: routeState.profileTab, rooms, returnContext: routeState.returnContext, memoryEngineEpoch: host.memoryEngineEpoch, onReturn: returnToConversation, onJumpToMessage: jumpToMessage }}
        settingsRoute={{ lifecycleFocusBotId: routeState.lifecycleFocus ?? null, returnContext: routeState.returnContext, onReturn: returnToConversation }}
        mockImageDataUrl={initialExtra?.mockImageDataUrl}
        hostPort={hostPort} importPort={importPort} memoryPort={memoryPort}
        onChangeDraft={(key, text) => setRouteState(prev => ({ ...prev, drafts: { ...prev.drafts, [key]: text } }))}
        onToggleSessionCard={handleToggleSessionCard} onToggleRightPanel={handleToggleRightPanel}
        onToggleWenkai={enabled => setRouteState(prev => ({ ...prev, wenkaiEnabled: enabled }))}
        onSelectBot={botId => handleSelectBot(botId)}
        onOpenImport={el => { restoreFocusRef.current = el; setImportOpen(true) }}
        onNavigateProfile={openProfile}
        onRefreshHost={refreshHost}
        onRetryBatchFailed={(requestId, failedIds) => { void handleRetryBatch(requestId, failedIds) }}
        onSelectBranchView={branchNav.selectBranchView}
        onReturnToOrigin={branchNav.returnToOrigin}
        onSupplementWorker={branchNav.supplementWorker}
        onRespondAction={workTracks.respondAction}
        onCancelWorkItem={workTracks.cancelWorkItem}
        onForkFromMessage={workTracks.forkFromMessage}
        onOpenBotMemory={handleOpenBotMemory} onOpenRoomMemory={handleOpenRoomMemory} onBotContextMenu={handleBotContextMenu}
      />

      <RightPanel
        open={routeState.rightPanelOpen && (routeState.routeKind === 'bot' || routeState.routeKind === 'room')}
        width={routeState.rightPanelWidth} activeTab={activeRightPanelTab}
        dragging={dragging} hasOverlayOpen={hasPopoverOpen} dataSource={hostPort.dataSource}
        subjectKey={subjectKey} resourceOrigin={resourceOrigin} workspaceCwd={rightPanelWorkspaceCwd}
        activeBot={activeBot} activeRoom={activeRoom} activeBranchView={branchNav.activeBranchView}
        onResizeStart={onResizeStart}
        onResizeWidth={next => setRouteState(prev => ({ ...prev, rightPanelWidth: next }))}
        onSelectTab={handleSelectRightPanelTab}
        onClose={handleCloseRightPanel}
      />

      <BotContextMenu
        state={contextMenu} activeBotCount={activeBotCount} busy={menuBusy}
        onClose={() => setContextMenu(null)}
        onViewProfile={() => openProfile()}
        onViewMemory={branchView.kind === 'main' ? handleOpenBotMemory : undefined}
        onSetCoordinator={(bot, room) => { void handleSetCoordinator(bot, room) }}
        onArchiveBot={bot => openStatic('settings', { lifecycleFocus: bot.botId })}
      />

      <MemoryPopover
        state={visibleMemoryPopover} hostPort={hostPort} memoryPort={memoryPort} onClose={closeMemoryPopover}
        onOpenFullNetwork={memoryFocus => openStatic('profile', { memoryFocus })}
      />

      <BotQuickCreateModal
        open={quickCreateOpen} initialKind={quickCreateKind} initialRoomBotId={quickCreateRoomBotId}
        hostPort={hostPort} bots={bots} primaryBot={primaryBot} restoreFocusTo={restoreFocusRef.current}
        onClose={() => { setQuickCreateOpen(false); setQuickCreateRoomBotId(null) }}
        onBotCreated={bot => { void refreshHost().then(() => handleSelectBot(bot.botId)) }}
        onRoomCreated={room => { void refreshHost().then(() => handleSelectRoom(room.roomId)) }}
      />

      <ImportWizardModal
        open={importOpen} importPort={importPort} primaryBot={primaryBot}
        restoreFocusTo={restoreFocusRef.current}
        onClose={() => setImportOpen(false)}
      />
    </div>
  )
  return <QuoteSinkProvider scopeKey={quoteDraftKey}>{shell}<SelectionQuoteBar /></QuoteSinkProvider>
}
