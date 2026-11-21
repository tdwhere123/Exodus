import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AlertCircle, ArrowDown } from 'lucide-react'
import {
  bindingId as toBindingId, botId as toBotId, type ActionRequiredItem, type BotRecord, type ExodusHostPort,
  type ImportSurfacePort, type MemorySurfacePort, type ModelEntry, type RoomDelivery, type RoomMember,
  type RoomMessage, type RoomRecord, type SessionBinding, type WorkAttempt, type WorkItem, type WorkspaceSettings,
} from '@exodus/protocol'
import type { DeliveryProjection } from '../data/host-event-feed.ts'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { FirstBotFlow } from '../onboarding/first-bot-flow.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { ClusterMember } from '../orb/room-orb-cluster.tsx'
import { ProfileView, type ProfileRoute } from '../profile/profile-view.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { RespondActionInput } from './action-required-list.tsx'
import { MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import type { ActiveBranchView, TopologyGraphModel } from './branch-view-models.ts'
import { CenterSubViewWorkspace } from './center-branch-view.tsx'
import { CenterRoomWorkspace } from './center-room-workspace.tsx'
import {
  buildComposerModelOptions, buildMainSpineItems, deriveRunStripState, extractSpineLanes,
  formatModelSpec, projectDelegationsByMessage, type BatchCardState, type ChatMessageView,
} from './center-stream-model.ts'
import { BotChatStream } from './center-stream.tsx'
import {
  BotTopbarIdentity, CenterFloatingBotHeader, CenterTopbarShell, RoomTopbarIdentity,
} from './center-topbar.tsx'
import {
  Composer, normalizeComposerEffort, resolveEffectiveEffortChoices,
  type ComposerEffort, type ComposerSubmitPayload,
} from './composer.tsx'
import { useWorkspaceGitBranch } from './directory-picker-popover.tsx'
import { InlineApprovalStack } from './inline-approval-card.tsx'
import { useLiveSessionTranscript } from './live-transcript-source.tsx'
import { formatEffortLabel, formatModelDisplayName } from './model-label.ts'
import type { RouteKind } from './route-state.ts'
import { ScrollIndexRuler } from './scroll-index-ruler.tsx'
import { SessionQueueStrip } from './session-queue-strip.tsx'
import {
  applyRestoredScroll, consumePendingScrollRestore, peekPendingScrollRestore,
  readFirstVisibleTurnAnchor, registerCenterScrollBridge,
} from './use-branch-navigation.ts'
import { useSessionSend } from './use-session-send.ts'
import { useStreamFollow } from './use-stream-follow.ts'
import type { CancelWorkItemInput, ForkFromMessageInput } from './use-work-tracks.ts'
import { SettingsView, type SettingsRoute } from './workspace-views.tsx'

export type { BatchCardState, ChatMessageView }

export interface CenterWorkspaceProps {
  readonly routeKind: RouteKind
  readonly activeBot: BotRecord | null
  readonly activeRoom: RoomRecord | null
  readonly bots: readonly BotRecord[]
  readonly settings: WorkspaceSettings
  readonly primaryBotId: string | null
  readonly bindings: readonly SessionBinding[]
  readonly roomMembers: readonly RoomMember[]
  readonly roomMessages: readonly RoomMessage[]
  readonly roomDeliveries?: readonly RoomDelivery[] | undefined
  readonly deliveries?: readonly DeliveryProjection[] | undefined
  readonly chatMessages: readonly ChatMessageView[]
  readonly workItems: readonly WorkItem[]
  readonly attemptsByWorkItem?: Readonly<Record<string, readonly WorkAttempt[]>> | undefined
  readonly actionRequired?: readonly ActionRequiredItem[] | undefined
  readonly pendingActionIds?: ReadonlySet<string> | undefined
  readonly topologyGraph: TopologyGraphModel
  readonly catalog: readonly ModelEntry[]
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly batchCards: readonly BatchCardState[]
  readonly draft: string
  readonly drafts?: Readonly<Record<string, string>> | undefined
  readonly activeBindingCwd?: string | null | undefined
  readonly sessionCardOpen: boolean
  readonly sessionCardOverlay: boolean
  readonly sessionCardNode?: ReactNode
  readonly workerCount: number
  readonly rightPanelOpen: boolean
  readonly wenkaiEnabled: boolean
  readonly fallbackNotice: string | null
  readonly originUnavailableNotice?: string | null | undefined
  readonly suppressHeaderProvenance?: boolean
  readonly activeBranchView: ActiveBranchView
  readonly anchorMessageId: string | null
  readonly profileRoute: ProfileRoute
  readonly settingsRoute: SettingsRoute
  readonly mockImageDataUrl?: string | undefined
  readonly hostPort: ExodusHostPort
  readonly importPort: ImportSurfacePort
  readonly memoryPort: MemorySurfacePort
  readonly onChangeDraft: (key: string, text: string) => void
  readonly onToggleSessionCard: () => void
  readonly onToggleRightPanel: () => void
  readonly onToggleWenkai: (enabled: boolean) => void
  readonly onSelectBot: (botId: string) => void
  readonly onOpenImport: (trigger: HTMLElement | null) => void
  readonly onNavigateProfile: (tab?: 'overview' | 'usage' | 'memory' | 'connections') => void
  readonly onRefreshHost: () => Promise<void>
  readonly onRetryBatchFailed?: ((requestId: string, failedIds: readonly string[]) => void) | undefined
  readonly onSelectBranchView: (view: ActiveBranchView) => void
  readonly onReturnToOrigin: () => void
  readonly onSupplementWorker: (workItemId: string, title?: string) => void
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
  readonly onCancelWorkItem?: ((input: CancelWorkItemInput) => Promise<void>) | undefined
  readonly onForkFromMessage?: ((input: ForkFromMessageInput) => Promise<void>) | undefined
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (event: ReactMouseEvent<HTMLElement>, bot: BotRecord, room: RoomRecord | null) => void
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect
const EMPTY_DELIVERIES: readonly RoomDelivery[] = []

export function CenterWorkspace({
  routeKind, activeBot, activeRoom, bots, settings, primaryBotId, bindings, roomMembers, roomMessages,
  roomDeliveries = EMPTY_DELIVERIES, chatMessages, workItems, attemptsByWorkItem,
  actionRequired, pendingActionIds, topologyGraph, catalog, botActivity, batchCards, draft, drafts,
  activeBindingCwd, sessionCardOpen, sessionCardOverlay, sessionCardNode, workerCount, rightPanelOpen,
  wenkaiEnabled, fallbackNotice, originUnavailableNotice = null, suppressHeaderProvenance = false,
  activeBranchView, anchorMessageId, profileRoute, settingsRoute, mockImageDataUrl, hostPort, importPort, memoryPort,
  onChangeDraft, onToggleSessionCard, onToggleRightPanel, onToggleWenkai, onSelectBot, onOpenImport,
  onNavigateProfile, onRefreshHost, onRetryBatchFailed, onSelectBranchView, onReturnToOrigin,
  onSupplementWorker, onRespondAction, onForkFromMessage, onOpenBotMemory, onOpenRoomMemory, onBotContextMenu,
}: CenterWorkspaceProps) {
  const [firstCreatedBot, setFirstCreatedBot] = useState<BotRecord | null>(null)
  const [receiptBot, setReceiptBot] = useState<BotRecord | null>(null)
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [updatingDefaults, setUpdatingDefaults] = useState(false)
  const [cwdNonce, setCwdNonce] = useState(0)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)
  const botMap = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])
  const isMock = hostPort.dataSource === 'mock_unwired'

  const authoritativeBot = activeBot && receiptBot && receiptBot.botId === activeBot.botId && receiptBot.version >= activeBot.version
    ? receiptBot
    : activeBot
  const botReady = authoritativeBot?.readinessState === 'ready'
  const activeBinding = authoritativeBot
    ? bindings.find(b => b.botId === authoritativeBot.botId && b.kind === 'bot_main' && b.status === 'active') ?? null
    : null

  const liveMainTranscript = useLiveSessionTranscript(
    activeBinding?.dshSessionId ?? null,
    routeKind === 'bot' && activeBranchView.kind === 'main' && !isMock && Boolean(botReady),
  )
  const displayMessages = useMemo(
    () => (isMock ? chatMessages : liveMainTranscript.messages),
    [isMock, chatMessages, liveMainTranscript.messages],
  )
  const catalogOptions = useMemo(() => buildComposerModelOptions(catalog), [catalog])
  const mainDraftKey = authoritativeBot ? `bot:${authoritativeBot.botId}` : ''

  const sessionSend = useSessionSend({
    hostPort, draftKey: mainDraftKey,
    botId: routeKind === 'bot' ? (authoritativeBot?.botId ?? null) : null,
    bindingId: routeKind === 'bot' ? (activeBinding?.bindingId ?? null) : null,
    ready: routeKind === 'bot' && activeBranchView.kind === 'main' && Boolean(botReady),
    cwd: activeBindingCwd,
    onClearDraft: () => { if (mainDraftKey) onChangeDraft(mainDraftKey, '') },
    onRefreshHost,
  })

  const spineItems = useMemo(
    () => buildMainSpineItems({
      routeKind, activeBranchKind: activeBranchView.kind, hasActiveRoom: Boolean(activeRoom),
      activeBotName: authoritativeBot?.name, roomMessages, chatMessages: displayMessages, batchCards, botMap,
    }),
    [activeBranchView.kind, routeKind, activeRoom, authoritativeBot?.name, roomMessages, displayMessages, batchCards, botMap],
  )
  const spineLanes = useMemo(() => extractSpineLanes(topologyGraph, { turnIdPrefix: routeKind === 'room' ? 'room' : 'chat' }), [topologyGraph, routeKind])
  const scopeKey = `${routeKind}:${authoritativeBot?.botId ?? ''}:${activeRoom?.roomId ?? ''}`
  const isBotMainActive = routeKind === 'bot' && activeBranchView.kind === 'main' && Boolean(authoritativeBot)
  const anchorTurnId = anchorMessageId && displayMessages.some(message => message.id === anchorMessageId)
    ? `chat:${anchorMessageId}` : null
  const hasRestoreOrFocus = Boolean(
    isBotMainActive && authoritativeBot
    && (anchorTurnId || (activeBranchView.kind === 'main' && activeBranchView.focusTurnId)
      || peekPendingScrollRestore('bot', authoritativeBot.botId)),
  )
  const mainGrowthToken = displayMessages.map(m => `${m.id}:${m.text.length}`).join('|')
  const { followState, unseenCount, jumpToLatest, syncFollowState } = useStreamFollow({
    scrollRef, contentRef: laneRef, scopeKey: `${scopeKey}:${activeBranchView.kind}`, itemCount: displayMessages.length,
    growthToken: mainGrowthToken, skipInitialBottom: hasRestoreOrFocus,
  })
  useEffect(() => { setDefaultsError(null) }, [scopeKey])
  useEffect(() => {
    if (!isBotMainActive) return
    return registerCenterScrollBridge({
      scopeKey,
      readAnchor: () => (scrollRef.current && laneRef.current
        ? readFirstVisibleTurnAnchor(scrollRef.current, laneRef.current)
        : { scrollTop: 0, anchorTurnId: null, anchorOffset: 0 }),
    })
  }, [isBotMainActive, scopeKey])

  useIsomorphicLayoutEffect(() => {
    if (!isBotMainActive || !authoritativeBot || !scrollRef.current || !laneRef.current) return
    if (!isMock && botReady && liveMainTranscript.status !== 'ready') return
    const scroller = scrollRef.current
    const lane = laneRef.current
    const restore = consumePendingScrollRestore('bot', authoritativeBot.botId)
    if (restore) return applyRestoredScroll(scroller, lane, restore, syncFollowState)
    if (activeBranchView.kind === 'main' && activeBranchView.focusTurnId) {
      lane.querySelector(`[data-turn-id="${CSS.escape(activeBranchView.focusTurnId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } else if (anchorTurnId) {
      lane.querySelector(`[data-turn-id="${CSS.escape(anchorTurnId)}"]`)?.scrollIntoView({ block: 'start' })
    }
  }, [isBotMainActive, authoritativeBot?.botId, activeBranchView, anchorTurnId, isMock, botReady, liveMainTranscript.status, syncFollowState])

  const handleUpdateDefaults = useCallback(async (patch: {
    readonly defaultProviderId: string | null; readonly defaultModelId: string | null; readonly defaultEffort: string | null
  }) => {
    if (!authoritativeBot || updatingDefaults) return
    setUpdatingDefaults(true); setDefaultsError(null)
    try {
      const updated = await hostPort.request('updateDefaults', { botId: authoritativeBot.botId, expectedVersion: authoritativeBot.version, ...patch })
      setReceiptBot(updated); await onRefreshHost()
    } catch (reason) {
      setDefaultsError(reason instanceof Error ? reason.message : String(reason))
    } finally { setUpdatingDefaults(false) }
  }, [authoritativeBot, updatingDefaults, hostPort, onRefreshHost])

  const handleMainModelChange = useCallback((nextSpec: string) => {
    const matched = authoritativeBot && catalog.find(entry => formatModelSpec(entry.providerId, entry.modelId) === nextSpec)
    if (!authoritativeBot || !matched) return
    const efforts = resolveEffectiveEffortChoices(nextSpec, matched.efforts)
    const nextEffort = authoritativeBot.defaultEffort && efforts.includes(authoritativeBot.defaultEffort)
      ? authoritativeBot.defaultEffort : (matched.defaultEffort ?? efforts[0] ?? null)
    void handleUpdateDefaults({ defaultProviderId: matched.providerId, defaultModelId: matched.modelId, defaultEffort: nextEffort })
  }, [authoritativeBot, catalog, handleUpdateDefaults])

  const handleMainEffortChange = useCallback((nextEffort: ComposerEffort) => {
    if (!authoritativeBot) return
    void handleUpdateDefaults({
      defaultProviderId: authoritativeBot.defaultProviderId,
      defaultModelId: authoritativeBot.defaultModelId,
      defaultEffort: nextEffort === 'default' ? null : nextEffort,
    })
  }, [authoritativeBot, handleUpdateDefaults])

  const handleMainCwdChange = useCallback(async (nextCwd: string | null) => {
    if (!activeBinding) return
    await hostPort.request('setBindingCwd', { bindingId: toBindingId(activeBinding.bindingId), cwd: nextCwd })
    setCwdNonce(n => n + 1)
    await onRefreshHost()
  }, [activeBinding, hostPort, onRefreshHost])
  const liveGitBranch = useWorkspaceGitBranch({
    dataSource: hostPort.dataSource, bindingId: activeBinding?.bindingId ?? null, cwd: activeBindingCwd, refreshNonce: cwdNonce,
  })
  const delegationsByMessage = useMemo(() => projectDelegationsByMessage({
    workItems, stageWorkers: topologyGraph.workers, currentBindingId: activeBinding?.bindingId ?? null, botMap,
  }), [workItems, topologyGraph.workers, activeBinding?.bindingId, botMap])
  const runStripState = useMemo(() => deriveRunStripState({
    sending: sessionSend.sending, sessionRunning: sessionSend.sessionRunning, activeBotName: authoritativeBot?.name,
    queueCount: sessionSend.queue?.remaining.length ?? 0, stageWorkers: topologyGraph.workers, currentBindingId: activeBinding?.bindingId ?? null,
  }), [sessionSend.sending, sessionSend.sessionRunning, sessionSend.queue?.remaining.length, authoritativeBot?.name, topologyGraph.workers, activeBinding?.bindingId])

  const hasSubject = (routeKind === 'bot' && Boolean(authoritativeBot)) || (routeKind === 'room' && Boolean(activeRoom))
  const cardDocked = hasSubject && sessionCardOpen && !sessionCardOverlay
  const renderTopbar = (identityNode: ReactNode) => (
    <CenterTopbarShell
      identity={identityNode} dataSource={hostPort.dataSource} suppressProvenance={suppressHeaderProvenance}
      hasSubject={hasSubject} sessionCardOpen={sessionCardOpen} rightPanelOpen={rightPanelOpen}
      onToggleSessionCard={onToggleSessionCard} onToggleRightPanel={onToggleRightPanel}
    />
  )
  const renderStaticPage = (ariaLabel: string, title: string, content: ReactNode) => (
    <main className="ex-center" aria-label={ariaLabel}>
      <header className="ex-center__topbar ex-center__topbar--static">
        <div className="ex-center__identity">
          <span className="ex-center__title">{title}</span>
          {!suppressHeaderProvenance && <ProvenanceRibbon dataSource={hostPort.dataSource} />}
        </div>
      </header>
      <div key={routeKind} className="ex-center__scroll ex-center__scroll--static ex-center__scroll--page ex-route-enter">{content}</div>
    </main>
  )
  const renderSubView = (
    view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>,
    topbar: ReactNode,
    originLabel: string,
    fallbackBot: BotRecord | null | undefined,
  ) => (
    <CenterSubViewWorkspace
      view={view} topbar={topbar} sessionCard={sessionCardNode} cardDocked={cardDocked}
      originLabel={originLabel} fallbackBot={fallbackBot} botMap={botMap} bindings={bindings}
      attemptsByWorkItem={attemptsByWorkItem} actionRequired={actionRequired} pendingActionIds={pendingActionIds}
      catalog={catalog} drafts={drafts} cwd={activeBindingCwd} originUnavailableNotice={originUnavailableNotice}
      hostPort={hostPort} memoryPort={memoryPort} onChangeDraft={onChangeDraft} onRefreshHost={onRefreshHost}
      onReturnToOrigin={onReturnToOrigin} onSupplementWorker={onSupplementWorker} onRespondAction={onRespondAction}
    />
  )

  if (routeKind === 'onboarding') {
    return renderStaticPage('首次创建', 'Exodus', (
      <FirstBotFlow
        hostPort={hostPort} catalog={catalog} createdBot={firstCreatedBot}
        onCreated={bot => { setFirstCreatedBot(bot); void onRefreshHost() }}
        onStartChat={botId => { setFirstCreatedBot(null); onSelectBot(botId) }}
        onOpenModelSetup={() => onNavigateProfile('connections')} onOpenImport={() => onOpenImport(null)}
        onRefreshHost={onRefreshHost}
      />
    ))
  }
  if (routeKind === 'settings') {
    return renderStaticPage('设置', '全局设置', (
      <SettingsView
        bots={bots} primaryBotId={primaryBotId} wenkaiEnabled={wenkaiEnabled}
        fallbackNotice={fallbackNotice} hostPort={hostPort} importPort={importPort} settingsRoute={settingsRoute}
        onToggleWenkai={onToggleWenkai} onOpenImport={onOpenImport} onRefreshHost={onRefreshHost}
      />
    ))
  }
  if (routeKind === 'profile') {
    return renderStaticPage('个人中心', '个人中心', (
      <ProfileView bots={bots} settings={settings} catalog={catalog} hostPort={hostPort} memoryPort={memoryPort} onRefreshHost={onRefreshHost}
        key={profileRoute.memoryFocus ? 'memory' : (profileRoute.initialTab ?? 'profile')} profileRoute={profileRoute} />
    ))
  }

  if (routeKind === 'room' && activeRoom) {
    const members: ClusterMember[] = roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => b !== undefined)
      .map(b => ({
        botId: b.botId, name: b.name, avatarSpec: b.avatarSpec, lifecycle: b.lifecycleState,
        readiness: b.readinessState, activity: botActivity?.[b.botId]?.activity, attention: botActivity?.[b.botId]?.attention,
      }))
    const coord = members.find(m => m.botId === activeRoom.coordinatorBotId) ?? null
    const roomTopbar = renderTopbar(
      <RoomTopbarIdentity
        room={activeRoom} coordinator={coord} members={members} botMap={botMap} activeBranchView={activeBranchView}
        sessionCardOpen={sessionCardOpen} workerCount={workerCount}
        onOpenRoomMemory={onOpenRoomMemory} onBotContextMenu={onBotContextMenu} onOpenSessionCard={onToggleSessionCard}
      />,
    )
    if (activeBranchView.kind !== 'main') {
      return renderSubView(activeBranchView, roomTopbar, activeRoom.name, coord ? botMap.get(coord.botId) : null)
    }
    return (
      <CenterRoomWorkspace
        activeRoom={activeRoom} topbar={roomTopbar} sessionCardNode={sessionCardNode} cardDocked={cardDocked}
        botMap={botMap} bindings={bindings} roomMembers={roomMembers} roomMessages={roomMessages} roomDeliveries={roomDeliveries}
        workItems={workItems} actionRequired={actionRequired} pendingActionIds={pendingActionIds}
        topologyGraph={topologyGraph} botActivity={botActivity} draft={draft}
        activeBindingCwd={activeBindingCwd} sessionCardOpen={sessionCardOpen} workerCount={workerCount}
        fallbackNotice={fallbackNotice} activeBranchView={activeBranchView} anchorMessageId={anchorMessageId}
        mockImageDataUrl={mockImageDataUrl} hostPort={hostPort} memoryPort={memoryPort}
        onChangeDraft={onChangeDraft} onSelectBot={onSelectBot} onSelectBranchView={onSelectBranchView}
        onRespondAction={onRespondAction} onOpenRoomMemory={onOpenRoomMemory} onBotContextMenu={onBotContextMenu}
        onOpenSessionCard={onToggleSessionCard} onRefreshHost={onRefreshHost}
      />
    )
  }

  const activeStatus = authoritativeBot ? botActivity?.[authoritativeBot.botId] : undefined
  const activeModelSpec = authoritativeBot
    ? formatModelSpec(authoritativeBot.defaultProviderId, authoritativeBot.defaultModelId)
    : null
  const matchedCatalog = catalogOptions.find(opt => opt.value === activeModelSpec)
  const effectiveEffortChoices = resolveEffectiveEffortChoices(activeModelSpec, matchedCatalog?.efforts ?? [])
  const activeModelDisplay = matchedCatalog?.label ?? (activeModelSpec ? formatModelDisplayName(activeModelSpec) : null)
  const activeEffort = authoritativeBot ? normalizeComposerEffort(authoritativeBot.defaultEffort) : null
  const botTopbar = renderTopbar(
    <BotTopbarIdentity
      bot={authoritativeBot} status={activeStatus} activeBranchView={activeBranchView}
      forkOwner={activeBranchView.kind === 'fork' ? botMap.get(activeBranchView.ownerBotId) : undefined}
      sessionCardOpen={sessionCardOpen} workerCount={workerCount}
      onOpenBotMemory={onOpenBotMemory} onBotContextMenu={onBotContextMenu} onOpenSessionCard={onToggleSessionCard}
    />,
  )
  if (activeBranchView.kind !== 'main' && authoritativeBot) {
    return renderSubView(activeBranchView, botTopbar, authoritativeBot.name, authoritativeBot)
  }

  const handleForkFromTurn = onForkFromMessage
    ? (messageId: string) => { void onForkFromMessage({ messageId, cwd: activeBindingCwd }) }
    : undefined

  const showFloatingHeader = !sessionCardOpen && Boolean(authoritativeBot)
  const streamingTurnHasText = displayMessages.some(m => m.streaming && m.text.trim().length > 0)
  const thinkingBotName = sessionSend.sessionRunning && !streamingTurnHasText ? (authoritativeBot?.name ?? null) : null
  const mainPendingApprovals = activeBinding
    ? (actionRequired ?? []).filter(item => item.status === 'pending' && item.bindingId === activeBinding.bindingId)
    : []

  return (
    <main className="ex-center" aria-label={authoritativeBot ? `${authoritativeBot.name} 对话` : '工作区'}>
      {botTopbar}
      <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
        <div className="ex-center__canvas" data-floating-header={showFloatingHeader ? 'true' : 'false'}>
          {showFloatingHeader && authoritativeBot && (
            <CenterFloatingBotHeader
              bot={authoritativeBot} status={activeStatus} workers={topologyGraph.workers} activeBranchView={activeBranchView}
              onOpenBotMemory={onOpenBotMemory} onBotContextMenu={onBotContextMenu} onSelectWorker={onSelectBranchView}
            />
          )}
          <div ref={scrollRef} className="ex-center__scroll" data-follow-state={followState}>
            <div key={scopeKey} ref={laneRef} className="ex-reading-lane ex-route-enter">
              {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}
              {originUnavailableNotice && (
                <div className="ex-status-banner ex-status-banner--unknown" data-origin-unavailable="true" role="status">{originUnavailableNotice}</div>
              )}
              {authoritativeBot && !botReady && (
                <div className="ex-status-banner ex-status-banner--unknown" data-readiness-gate="model_unavailable">
                  <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                  <div className="ex-status-banner__body">
                    <div className="ex-ui-label">模型暂不可调用</div>
                    <p className="ex-meta-text ex-status-banner__desc">当前 Bot 尚未连接可用模型，不可发送对话消息。请先前往个人中心完成模型配置。</p>
                  </div>
                  <button type="button" className="ex-btn ex-btn--secondary" onClick={() => onNavigateProfile('connections')}>前往连接模型</button>
                </div>
              )}
              {!isMock && botReady && liveMainTranscript.status === 'unavailable' && (
                <div className="ex-status-banner ex-status-banner--unknown" data-transcript-status="unavailable" role="status">
                  <span>{liveMainTranscript.unavailableReason ?? '原生会话投影未接通'}</span>
                </div>
              )}
              {displayMessages.length === 0 && !thinkingBotName ? (
                <div className="ex-empty-stage">
                  {authoritativeBot && sessionCardOpen && (
                    <BotOrb
                      botId={authoritativeBot.botId} name={authoritativeBot.name} avatarSpec={authoritativeBot.avatarSpec}
                      lifecycle={authoritativeBot.lifecycleState} readiness={authoritativeBot.readinessState}
                      activity={activeStatus?.activity} attention={activeStatus?.attention} size={48}
                    />
                  )}
                  <h1 className="ex-wenkai-greeting">{authoritativeBot ? `与 ${authoritativeBot.name} 静坐清谈，从这一句开始。` : '安静地开始一段对话。'}</h1>
                  {activeModelDisplay && (
                    <p className="ex-meta-text ex-empty-stage__sub">
                      {activeModelDisplay}{formatEffortLabel(activeEffort) ? ` · ${formatEffortLabel(activeEffort)}` : ''}
                    </p>
                  )}
                </div>
              ) : (
                <BotChatStream
                  messages={displayMessages} batchCards={batchCards} delegationsByMessage={delegationsByMessage}
                  richUiScope={activeBinding ? { kind: 'binding', bindingId: activeBinding.bindingId } : null}
                  authorBotId={authoritativeBot ? toBotId(authoritativeBot.botId) : undefined}
                  thinkingBotName={thinkingBotName} onSelectBot={onSelectBot} onSelectBranchView={onSelectBranchView}
                  onRetryBatchFailed={onRetryBatchFailed} onForkFromTurn={handleForkFromTurn}
                />
              )}
              <InlineApprovalStack items={mainPendingApprovals} pendingIds={pendingActionIds ?? new Set()} onRespond={onRespondAction} />
            </div>
          </div>
          {(followState === 'detached' || unseenCount > 0) && (
            <button type="button" className="ex-jump-latest" data-action="jump-latest" onClick={jumpToLatest}>
              <ArrowDown size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>{unseenCount > 0 ? `回到最新 · ${unseenCount}` : '回到最新'}</span>
            </button>
          )}
          <BranchSpineRail scrollRef={scrollRef} contentRef={laneRef} items={spineItems} forks={spineLanes.forks}
            workers={spineLanes.workers} mode="main" scopeKey={scopeKey} onSelectBranchView={onSelectBranchView} />
          <ScrollIndexRuler scrollRef={scrollRef} contentRef={laneRef} items={spineItems} scopeKey={scopeKey} />
          {authoritativeBot && (
            <Composer
              mode="bot" value={draft} disabled={!botReady} sending={sessionSend.sending} sessionRunning={sessionSend.sessionRunning}
              placeholder={botReady ? `想问 ${authoritativeBot.name} 什么都可以，@ 引用文件…` : '模型暂不可调用，连接模型后即可输入'}
              ariaLabel="消息输入框" error={defaultsError ?? sessionSend.error}
              modelValue={activeModelSpec} modelDisplayName={activeModelDisplay} modelOptions={catalogOptions}
              effort={activeEffort} effortChoices={effectiveEffortChoices}
              cwd={activeBindingCwd} gitBranch={liveGitBranch}
              dataSource={hostPort.dataSource} hostPort={hostPort} memoryPort={memoryPort}
              contextRefreshKey={displayMessages.findLast(message => message.role === 'bot' && !message.streaming)?.id}
              contextTarget={activeBinding ? { kind: 'binding', bindingId: activeBinding.bindingId, botId: toBotId(authoritativeBot.botId), viewKind: 'main' } : { kind: 'none' }}
              runStripState={runStripState}
              queueStripNode={(
                <SessionQueueStrip
                  sendStateAttr={sessionSend.sendStateAttr} isVisiblyQueued={sessionSend.isVisiblyQueued}
                  queue={sessionSend.queue} stopStatus={sessionSend.stopStatus} queueNotice={sessionSend.queueNotice}
                  onReconcile={() => { void sessionSend.reconcilePending() }} onEditQueued={sessionSend.editQueueItem}
                  onRemoveQueued={sessionSend.removeQueueItem} onDismissQueueNotice={sessionSend.dismissQueueNotice}
                  onDismissStopNotice={sessionSend.dismissStopNotice}
                />
              )}
              workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []} mockImageDataUrl={isMock ? mockImageDataUrl : undefined}
              onChange={text => onChangeDraft(`bot:${authoritativeBot.botId}`, text)}
              onSubmit={(payload: ComposerSubmitPayload) => sessionSend.submitSend(payload.text, payload.fileRefs, payload.quoteRefs)}
              onSteer={text => { void sessionSend.submitSteer(text) }} onStop={() => { void sessionSend.stopCurrentTurn() }}
              onOpenRunDetails={view => onSelectBranchView(view)}
              onModelChange={botReady && !updatingDefaults && catalogOptions.length > 0 ? handleMainModelChange : undefined}
              onEffortChange={botReady && !updatingDefaults && effectiveEffortChoices.length > 0 ? handleMainEffortChange : undefined}
              onChangeCwd={activeBinding ? handleMainCwdChange : undefined}
            />
          )}
        </div>
        {sessionCardNode}
      </div>
    </main>
  )
}
