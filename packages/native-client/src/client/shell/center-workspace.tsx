import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'
import {
  botId as toBotId,
  roomId as toRoomId,
  type BotRecord,
  type ExodusHostPort,
  type ImportSurfacePort,
  type MemorySurfacePort,
  type ModelEntry,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkItem,
} from '@exodus/protocol'
import { FirstBotFlow } from '../onboarding/first-bot-flow.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import { ProfileView } from '../profile/profile-view.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import { MOCK_CONTEXT_USAGE_BY_TARGET, MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import type { ActiveBranchView, TopologyGraphModel } from './branch-view-models.ts'
import { CenterSubViewWorkspace } from './center-branch-view.tsx'
import {
  buildComposerModelOptions,
  buildMainSpineItems,
  deriveRunStripState,
  extractSpineForks,
  formatModelSpec,
  projectDelegationsByMessage,
  type BatchCardState,
  type ChatMessageView,
} from './center-stream-model.ts'
import { BotChatStream, RoomChatStream } from './center-stream.tsx'
import { BotTopbarIdentity, CenterTopbarShell, RoomTopbarIdentity } from './center-topbar.tsx'
import {
  Composer,
  normalizeComposerEffort,
  type ComposerEffort,
  type ComposerSubmitPayload,
} from './composer.tsx'
import { formatEffortLabel, formatModelDisplayName } from './model-label.ts'
import type { RouteKind } from './route-state.ts'
import { SettingsView } from './workspace-views.tsx'

export type { BatchCardState, ChatMessageView }

export function CenterWorkspace({
  routeKind, activeBot, activeRoom, bots, primaryBotId, bindings, roomMembers, roomMessages,
  chatMessages, workItems, topologyGraph, catalog, botActivity, batchCards, draft, activeBindingCwd,
  sessionCardOpen, sessionCardOverlay, sessionCardNode, workerCount, rightPanelOpen, wenkaiEnabled,
  fallbackNotice, suppressHeaderProvenance = false, activeBranchView, mockImageDataUrl,
  hostPort, importPort, memoryPort,
  onChangeDraft, onToggleSessionCard, onToggleRightPanel, onToggleWenkai, onSelectBot, onOpenImport,
  onNavigateProfile, onRefreshHost, onRetryBatchFailed,
  onSelectBranchView, onReturnToOrigin, onSupplementWorker,
  onOpenBotMemory, onOpenRoomMemory, onBotContextMenu,
}: {
  readonly routeKind: RouteKind
  readonly activeBot: BotRecord | null
  readonly activeRoom: RoomRecord | null
  readonly bots: readonly BotRecord[]
  readonly primaryBotId: string | null
  readonly bindings: readonly SessionBinding[]
  readonly roomMembers: readonly RoomMember[]
  readonly roomMessages: readonly RoomMessage[]
  readonly chatMessages: readonly ChatMessageView[]
  readonly workItems: readonly WorkItem[]
  readonly topologyGraph: TopologyGraphModel
  readonly catalog: readonly ModelEntry[]
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly batchCards: readonly BatchCardState[]
  readonly draft: string
  readonly activeBindingCwd?: string | null | undefined
  readonly sessionCardOpen: boolean
  readonly sessionCardOverlay: boolean
  readonly sessionCardNode?: ReactNode
  readonly workerCount: number
  readonly rightPanelOpen: boolean
  readonly wenkaiEnabled: boolean
  readonly fallbackNotice: string | null
  readonly suppressHeaderProvenance?: boolean
  readonly activeBranchView: ActiveBranchView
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
  readonly onNavigateProfile: () => void
  readonly onRefreshHost: () => Promise<void>
  readonly onRetryBatchFailed?: ((requestId: string, failedIds: readonly string[]) => void) | undefined
  readonly onSelectBranchView: (view: ActiveBranchView) => void
  readonly onReturnToOrigin: () => void
  readonly onSupplementWorker: (workItemId: string, title: string) => void
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
}) {
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [modelByBot, setModelByBot] = useState<Readonly<Record<string, string>>>({})
  const [effortByBot, setEffortByBot] = useState<Readonly<Record<string, ComposerEffort>>>({})
  const [firstCreatedBot, setFirstCreatedBot] = useState<BotRecord | null>(null)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)
  const botMap = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])
  const isMock = hostPort.dataSource === 'mock_unwired'

  const catalogOptions = useMemo(() => buildComposerModelOptions(catalog), [catalog])

  const spineItems = useMemo(
    () => buildMainSpineItems({
      routeKind,
      activeBranchKind: activeBranchView.kind,
      hasActiveRoom: Boolean(activeRoom),
      activeBotName: activeBot?.name,
      roomMessages,
      chatMessages,
      batchCards,
      botMap,
    }),
    [activeBranchView.kind, routeKind, activeRoom, activeBot?.name, roomMessages, chatMessages, batchCards, botMap],
  )

  const spineForks = useMemo(() => extractSpineForks(topologyGraph), [topologyGraph])

  const scopeKey = `${routeKind}:${activeBot?.botId ?? ''}:${activeRoom?.roomId ?? ''}`
  useEffect(() => {
    setSendError(null)
    if (activeBranchView.kind === 'main' && activeBranchView.focusTurnId && laneRef.current) {
      const target = laneRef.current.querySelector(`[data-turn-id="${activeBranchView.focusTurnId}"]`)
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        return
      }
    }
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [scopeKey, activeBranchView])

  const runSend = async (draftKey: string, action: () => Promise<unknown>) => {
    if (sending) return
    setSending(true); setSendError(null)
    try {
      await action(); onChangeDraft(draftKey, ''); await onRefreshHost()
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : String(reason))
    } finally { setSending(false) }
  }

  const submitBotMessage = async (payload: ComposerSubmitPayload) => {
    if (!activeBot || activeBot.readinessState !== 'ready' || !draft.trim()) return
    const binding = bindings.find(b => b.botId === activeBot.botId && b.kind === 'bot_main' && b.status === 'active')
    await runSend(`bot:${activeBot.botId}`, () => hostPort.request('send', {
      requestId: `send-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      botId: activeBot.botId,
      ...(binding ? { bindingId: binding.bindingId } : {}),
      text: draft.trim(),
      ...(activeBindingCwd ? { cwd: activeBindingCwd } : {}),
      ...(payload.fileRefs.length > 0 ? { fileRefs: payload.fileRefs } : {}),
    }))
  }

  const submitRoomMessage = async (payload: ComposerSubmitPayload) => {
    if (!activeRoom || !draft.trim()) return
    const mentions = payload.mentionedBotIds.map(id => ({ kind: 'bot' as const, botId: toBotId(id) }))
    await runSend(`room:${activeRoom.roomId}`, () => hostPort.request('sendRoomMessage', {
      requestId: `room-send-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      roomId: activeRoom.roomId,
      text: draft.trim(),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(activeBindingCwd ? { cwd: activeBindingCwd } : {}),
      ...(payload.fileRefs.length > 0 ? { fileRefs: payload.fileRefs } : {}),
    }))
  }

  const hasSubject = (routeKind === 'bot' && Boolean(activeBot)) || (routeKind === 'room' && Boolean(activeRoom))
  const cardDocked = hasSubject && sessionCardOpen && !sessionCardOverlay

  const renderTopbar = (identityNode: ReactNode) => (
    <CenterTopbarShell
      identity={identityNode}
      dataSource={hostPort.dataSource}
      suppressProvenance={suppressHeaderProvenance}
      hasSubject={hasSubject}
      sessionCardOpen={sessionCardOpen}
      rightPanelOpen={rightPanelOpen}
      onToggleSessionCard={onToggleSessionCard}
      onToggleRightPanel={onToggleRightPanel}
    />
  )

  const renderStaticPage = (ariaLabel: string, title: string, content: ReactNode) => (
    <main className="ex-center" aria-label={ariaLabel}>
      {renderTopbar(<span className="ex-center__title">{title}</span>)}
      <div className="ex-center__scroll ex-center__scroll--static">{content}</div>
    </main>
  )

  const activeBinding = activeBot
    ? bindings.find(b => b.botId === activeBot.botId && b.kind === 'bot_main' && b.status === 'active') ?? null
    : null

  const delegationsByMessage = useMemo(
    () => projectDelegationsByMessage({
      workItems,
      stageWorkers: topologyGraph.workers,
      currentBindingId: activeBinding?.bindingId ?? null,
      botMap,
    }),
    [workItems, topologyGraph.workers, activeBinding?.bindingId, botMap],
  )

  const runStripState = useMemo(
    () => deriveRunStripState({
      sending,
      sessionRunning: false,
      activeBotName: activeBot?.name,
      queueCount: 0,
      stageWorkers: topologyGraph.workers,
      currentBindingId: activeBinding?.bindingId ?? null,
    }),
    [sending, activeBot?.name, topologyGraph.workers, activeBinding?.bindingId],
  )

  if (routeKind === 'onboarding') {
    return renderStaticPage('首次创建', 'Exodus', (
      <FirstBotFlow
        hostPort={hostPort} catalog={catalog} createdBot={firstCreatedBot}
        onCreated={bot => { setFirstCreatedBot(bot); void onRefreshHost() }}
        onStartChat={botId => { setFirstCreatedBot(null); onSelectBot(botId) }}
        onOpenModelSetup={onNavigateProfile} onOpenImport={() => onOpenImport(null)}
      />
    ))
  }

  if (routeKind === 'settings') {
    return renderStaticPage('设置', '全局设置', (
      <SettingsView
        bots={bots} primaryBotId={primaryBotId} wenkaiEnabled={wenkaiEnabled}
        fallbackNotice={fallbackNotice} hostPort={hostPort} importPort={importPort}
        onToggleWenkai={onToggleWenkai} onOpenImport={onOpenImport} onRefreshHost={onRefreshHost}
      />
    ))
  }

  if (routeKind === 'profile') {
    return renderStaticPage('个人中心', '个人中心', (
      <ProfileView bots={bots} catalog={catalog} hostPort={hostPort} memoryPort={memoryPort} onRefreshHost={onRefreshHost} />
    ))
  }

  if (routeKind === 'room' && activeRoom) {
    const memberBots = roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => b !== undefined)
    const members: ClusterMember[] = memberBots.map(b => ({
      botId: b.botId, name: b.name, avatarSpec: b.avatarSpec, lifecycle: b.lifecycleState,
      readiness: b.readinessState, activity: botActivity?.[b.botId]?.activity, attention: botActivity?.[b.botId]?.attention,
    }))
    const coord = members.find(m => m.botId === activeRoom.coordinatorBotId) ?? null

    const roomTopbar = renderTopbar(
      <RoomTopbarIdentity
        room={activeRoom}
        coordinator={coord}
        members={members}
        botMap={botMap}
        sessionCardOpen={sessionCardOpen}
        workerCount={workerCount}
        onOpenRoomMemory={onOpenRoomMemory}
        onBotContextMenu={onBotContextMenu}
        onOpenSessionCard={onToggleSessionCard}
      />,
    )

    if (activeBranchView.kind !== 'main') {
      return (
        <CenterSubViewWorkspace
          view={activeBranchView} topbar={roomTopbar} sessionCard={sessionCardNode} cardDocked={cardDocked}
          originLabel={activeRoom.name} fallbackBot={coord ? botMap.get(coord.botId) : null} botMap={botMap}
          catalog={catalog} cwd={activeBindingCwd} hostPort={hostPort} memoryPort={memoryPort}
          onRefreshHost={onRefreshHost} onReturnToOrigin={onReturnToOrigin} onSupplementWorker={onSupplementWorker}
        />
      )
    }

    return (
      <main className="ex-center" aria-label={`Room ${activeRoom.name}`}>
        {roomTopbar}
        <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
          <div ref={scrollRef} className="ex-center__scroll">
            <div ref={laneRef} className="ex-reading-lane">
              {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}
              {roomMessages.length === 0 ? (
                <div className="ex-empty-stage">
                  {!sessionCardOpen && <RoomOrbCluster coordinator={coord} members={members} size={40} roomName={activeRoom.name} />}
                  <p className="ex-wenkai-greeting">一室清谈，各抒所长。</p>
                  <p className="ex-meta-text ex-empty-stage__sub">通过 @ 提及指定成员，或直接发出消息由 Coordinator 协调整理。</p>
                </div>
              ) : (
                <RoomChatStream
                  messages={roomMessages}
                  botMap={botMap}
                  onSelectBot={onSelectBot}
                  onSelectBranchView={onSelectBranchView}
                />
              )}
            </div>
          </div>

          <BranchSpineRail
            scrollRef={scrollRef}
            contentRef={laneRef}
            items={spineItems}
            forks={[]}
            mode="room"
            scopeKey={scopeKey}
          />

          <Composer
            mode="room"
            value={draft}
            sending={sending}
            placeholder={`在 ${activeRoom.name} 中发言，@ 引用成员或文件…`}
            ariaLabel="Room 消息输入框"
            error={sendError}
            roomCoordinatorLabel={coord ? `协调 · ${coord.name}` : undefined}
            cwd={activeBindingCwd}
            gitBranch={isMock ? 'e05-staging' : null}
            dataSource={hostPort.dataSource}
            memoryPort={memoryPort}
            contextViewRef={{ kind: 'room', roomId: toRoomId(activeRoom.roomId) }}
            contextUsage={isMock ? MOCK_CONTEXT_USAGE_BY_TARGET[activeRoom.roomId] ?? null : null}
            workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []}
            mentionBots={memberBots}
            mockImageDataUrl={isMock ? mockImageDataUrl : undefined}
            onChange={text => onChangeDraft(`room:${activeRoom.roomId}`, text)}
            onSubmit={payload => { void submitRoomMessage(payload) }}
          />
          {sessionCardNode}
        </div>
      </main>
    )
  }

  const botReady = activeBot?.readinessState === 'ready'
  const activeStatus = activeBot ? botActivity?.[activeBot.botId] : undefined
  const activeModelSpec = activeBot
    ? (modelByBot[activeBot.botId] ?? formatModelSpec(activeBot.defaultProviderId, activeBot.defaultModelId))
    : null
  const matchedCatalog = catalogOptions.find(opt => opt.value === activeModelSpec)
  const activeModelDisplay = matchedCatalog?.label ?? (activeModelSpec ? formatModelDisplayName(activeModelSpec) : null)
  const activeEffort = activeBot
    ? (effortByBot[activeBot.botId] ?? normalizeComposerEffort(activeBot.defaultEffort))
    : null

  const handleStopSession = async () => {
    if (!activeBinding) return
    try {
      await hostPort.request('stop', { bindingId: activeBinding.bindingId, turn: 1 })
      setSending(false)
      await onRefreshHost()
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const botTopbar = renderTopbar(
    <BotTopbarIdentity
      bot={activeBot}
      status={activeStatus}
      activeBranchView={activeBranchView}
      sessionCardOpen={sessionCardOpen}
      workerCount={workerCount}
      onOpenBotMemory={onOpenBotMemory}
      onBotContextMenu={onBotContextMenu}
      onOpenSessionCard={onToggleSessionCard}
    />,
  )

  if (activeBranchView.kind !== 'main' && activeBot) {
    return (
      <CenterSubViewWorkspace
        view={activeBranchView} topbar={botTopbar} sessionCard={sessionCardNode} cardDocked={cardDocked}
        originLabel={activeBot.name} fallbackBot={activeBot} botMap={botMap} catalog={catalog}
        cwd={activeBindingCwd} hostPort={hostPort} memoryPort={memoryPort}
        onRefreshHost={onRefreshHost} onReturnToOrigin={onReturnToOrigin} onSupplementWorker={onSupplementWorker}
      />
    )
  }

  return (
    <main className="ex-center" aria-label={activeBot ? `${activeBot.name} 对话` : '工作区'}>
      {botTopbar}
      <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
        <div ref={scrollRef} className="ex-center__scroll">
          <div ref={laneRef} className="ex-reading-lane">
            {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}
            {activeBot && !botReady && (
              <div className="ex-status-banner ex-status-banner--unknown" data-readiness-gate="model_unavailable">
                <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                <div className="ex-status-banner__body">
                  <div className="ex-ui-label">模型暂不可调用</div>
                  <p className="ex-meta-text ex-status-banner__desc">当前 Bot 尚未连接可用模型，不可发送对话消息。请先前往个人中心完成模型配置。</p>
                </div>
                <button type="button" className="ex-btn ex-btn--secondary" onClick={onNavigateProfile}>前往连接模型</button>
              </div>
            )}

            {chatMessages.length === 0 ? (
              <div className="ex-empty-stage">
                {activeBot && !sessionCardOpen && (
                  <BotOrb
                    botId={activeBot.botId} name={activeBot.name} avatarSpec={activeBot.avatarSpec}
                    lifecycle={activeBot.lifecycleState} readiness={activeBot.readinessState}
                    activity={activeStatus?.activity} attention={activeStatus?.attention} size={40}
                  />
                )}
                <h1 className="ex-wenkai-greeting">
                  {activeBot ? `与 ${activeBot.name} 静坐清谈，从这一句开始。` : '安静地开始一段对话。'}
                </h1>
                {activeModelDisplay && (
                  <p className="ex-meta-text ex-empty-stage__sub">
                    {activeModelDisplay}{formatEffortLabel(activeEffort) ? ` · ${formatEffortLabel(activeEffort)}` : ''}
                  </p>
                )}
              </div>
            ) : (
              <BotChatStream
                messages={chatMessages}
                batchCards={batchCards}
                delegationsByMessage={delegationsByMessage}
                onSelectBot={onSelectBot}
                onSelectBranchView={onSelectBranchView}
                onRetryBatchFailed={onRetryBatchFailed}
              />
            )}
          </div>
        </div>

        <BranchSpineRail
          scrollRef={scrollRef}
          contentRef={laneRef}
          items={spineItems}
          forks={spineForks}
          mode="main"
          scopeKey={scopeKey}
          onSelectBranchView={onSelectBranchView}
        />

        {activeBot && (
          <Composer
            mode="bot"
            value={draft}
            disabled={!botReady}
            sending={sending}
            placeholder={botReady ? `想问 ${activeBot.name} 什么都可以，@ 引用文件…` : '模型暂不可调用，连接模型后即可输入'}
            ariaLabel="消息输入框"
            error={sendError}
            modelValue={activeModelSpec}
            modelDisplayName={activeModelDisplay}
            modelOptions={catalogOptions}
            effort={activeEffort}
            effortChoices={matchedCatalog?.efforts ?? []}
            cwd={activeBindingCwd}
            gitBranch={isMock ? 'e05-staging' : null}
            dataSource={hostPort.dataSource}
            memoryPort={memoryPort}
            contextViewRef={{ kind: 'main', botId: toBotId(activeBot.botId) }}
            contextUsage={isMock ? MOCK_CONTEXT_USAGE_BY_TARGET[activeBot.botId] ?? null : null}
            runStripState={runStripState}
            workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []}
            mockImageDataUrl={isMock ? mockImageDataUrl : undefined}
            onChange={text => onChangeDraft(`bot:${activeBot.botId}`, text)}
            onSubmit={payload => { void submitBotMessage(payload) }}
            onStop={() => { void handleStopSession() }}
            onOpenRunDetails={view => onSelectBranchView(view)}
            onModelChange={botReady && catalogOptions.length > 0 ? next => setModelByBot(prev => ({ ...prev, [activeBot.botId]: next })) : undefined}
            onEffortChange={botReady && (matchedCatalog?.efforts?.length ?? 0) > 0 ? next => setEffortByBot(prev => ({ ...prev, [activeBot.botId]: next })) : undefined}
          />
        )}
        {sessionCardNode}
      </div>
    </main>
  )
}
