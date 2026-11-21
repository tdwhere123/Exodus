import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { ArrowDown } from 'lucide-react'
import {
  botId as toBotId,
  roomId as toRoomId,
  type ActionRequiredItem,
  type BotRecord,
  type ExodusHostPort,
  type MemorySurfacePort,
  type RoomDelivery,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkItem,
} from '@exodus/protocol'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { RespondActionInput } from './action-required-list.tsx'
import { MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import type { ActiveBranchView, TopologyGraphModel } from './branch-view-models.ts'
import { buildMainSpineItems, extractSpineLanes } from './center-stream-model.ts'
import { RoomChatStream } from './center-stream.tsx'
import { CenterFloatingRoomHeader } from './center-topbar.tsx'
import { Composer, type ComposerSubmitPayload } from './composer.tsx'
import { useWorkspaceGitBranch } from './directory-picker-popover.tsx'
import { InlineApprovalStack } from './inline-approval-card.tsx'
import { formatModelDisplayName } from './model-label.ts'
import {
  mergeRoomDeliveriesById,
  projectRoomDeliveriesByMessage,
  resolveRoomMemberStopTurn,
  type RoomDeliveryChipView,
} from './room-delivery-model.ts'
import { RoomDeliveryRow } from './room-delivery-row.tsx'
import { ScrollIndexRuler } from './scroll-index-ruler.tsx'
import {
  applyRestoredScroll,
  consumePendingScrollRestore,
  peekPendingScrollRestore,
  readFirstVisibleTurnAnchor,
  registerCenterScrollBridge,
} from './use-branch-navigation.ts'
import { useStreamFollow } from './use-stream-follow.ts'

export interface CenterRoomWorkspaceProps {
  readonly activeRoom: RoomRecord
  readonly topbar: ReactNode
  readonly sessionCardNode?: ReactNode
  readonly cardDocked: boolean
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly bindings?: readonly SessionBinding[] | undefined
  readonly roomMembers: readonly RoomMember[]
  readonly roomMessages: readonly RoomMessage[]
  readonly roomDeliveries: readonly RoomDelivery[]
  readonly workItems: readonly WorkItem[]
  readonly actionRequired?: readonly ActionRequiredItem[] | undefined
  readonly pendingActionIds?: ReadonlySet<string> | undefined
  readonly topologyGraph: TopologyGraphModel
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly draft: string
  readonly activeBindingCwd?: string | null | undefined
  readonly sessionCardOpen: boolean
  readonly workerCount: number
  readonly fallbackNotice: string | null
  readonly activeBranchView: ActiveBranchView
  readonly anchorMessageId: string | null
  readonly mockImageDataUrl?: string | undefined
  readonly hostPort: ExodusHostPort
  readonly memoryPort: MemorySurfacePort
  readonly onChangeDraft: (key: string, text: string) => void
  readonly onSelectBot: (botId: string) => void
  readonly onSelectBranchView: (view: ActiveBranchView) => void
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (event: ReactMouseEvent<HTMLElement>, bot: BotRecord, room: RoomRecord | null) => void
  readonly onOpenSessionCard: () => void
  readonly onRefreshHost: () => Promise<void>
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

export function CenterRoomWorkspace({
  activeRoom,
  topbar,
  sessionCardNode,
  cardDocked,
  botMap,
  bindings = [],
  roomMembers,
  roomMessages,
  roomDeliveries,
  actionRequired = [],
  pendingActionIds,
  topologyGraph,
  botActivity,
  draft,
  activeBindingCwd,
  sessionCardOpen,
  workerCount,
  fallbackNotice,
  activeBranchView,
  anchorMessageId,
  mockImageDataUrl,
  hostPort,
  memoryPort,
  onChangeDraft,
  onSelectBot,
  onSelectBranchView,
  onRespondAction,
  onOpenRoomMemory,
  onBotContextMenu,
  onOpenSessionCard,
  onRefreshHost,
}: CenterRoomWorkspaceProps) {
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [localDeliveryPatch, setLocalDeliveryPatch] = useState<readonly RoomDelivery[]>([])
  const [claimedDeliveryIds, setClaimedDeliveryIds] = useState<ReadonlySet<string>>(() => new Set())
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null)
  const [deliveryFeedbackByMsg, setDeliveryFeedbackByMsg] = useState<Readonly<Record<string, string>>>({})

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)
  const isMock = hostPort.dataSource === 'mock_unwired'
  const scopeKey = `room:${activeRoom.roomId}`

  const memberBots = useMemo(
    () => roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => b !== undefined),
    [roomMembers, activeRoom.roomId, botMap],
  )

  const members: readonly ClusterMember[] = useMemo(
    () => memberBots.map(b => ({
      botId: b.botId,
      name: b.name,
      avatarSpec: b.avatarSpec,
      lifecycle: b.lifecycleState,
      readiness: b.readinessState,
      activity: botActivity?.[b.botId]?.activity,
      attention: botActivity?.[b.botId]?.attention,
    })),
    [memberBots, botActivity],
  )

  const coord = useMemo(
    () => members.find(m => m.botId === activeRoom.coordinatorBotId) ?? null,
    [members, activeRoom.coordinatorBotId],
  )

  const mergedDeliveries = useMemo(
    () => mergeRoomDeliveriesById(roomDeliveries, localDeliveryPatch),
    [roomDeliveries, localDeliveryPatch],
  )

  const deliveriesByMessage = useMemo(
    () => projectRoomDeliveriesByMessage({ messages: roomMessages, deliveries: mergedDeliveries, botMap }),
    [roomMessages, mergedDeliveries, botMap],
  )

  const spineLanes = useMemo(
    () => extractSpineLanes(topologyGraph, { turnIdPrefix: 'room' }),
    [topologyGraph],
  )

  const spineItems = useMemo(
    () => buildMainSpineItems({
      routeKind: 'room',
      activeBranchKind: activeBranchView.kind,
      hasActiveRoom: true,
      roomMessages,
      chatMessages: [],
      batchCards: [],
      botMap,
    }),
    [activeBranchView.kind, roomMessages, botMap],
  )

  const anchorTurnId = anchorMessageId && roomMessages.some(message => message.roomMessageId === anchorMessageId)
    ? `room:${anchorMessageId}` : null
  const hasRestoreOrFocus = Boolean(
    anchorTurnId || (activeBranchView.kind === 'main' && activeBranchView.focusTurnId)
    || peekPendingScrollRestore('room', activeRoom.roomId),
  )
  const growthToken = roomMessages.map(m => `${m.roomMessageId}:${m.contentVersion}:${m.body.length}`).join('|')

  const { followState, unseenCount, jumpToLatest, syncFollowState } = useStreamFollow({
    scrollRef,
    contentRef: laneRef,
    scopeKey,
    itemCount: roomMessages.length,
    growthToken,
    skipInitialBottom: hasRestoreOrFocus,
  })

  useEffect(() => {
    setSendError(null)
    setLocalDeliveryPatch([])
    setClaimedDeliveryIds(new Set())
    setDeliveryFeedbackByMsg({})
  }, [activeRoom.roomId])

  useEffect(() => registerCenterScrollBridge({
    scopeKey,
    readAnchor: () => {
      const scroller = scrollRef.current
      const lane = laneRef.current
      if (!scroller || !lane) return { scrollTop: 0, anchorTurnId: null, anchorOffset: 0 }
      return readFirstVisibleTurnAnchor(scroller, lane)
    },
  }), [scopeKey])

  useIsomorphicLayoutEffect(() => {
    const scroller = scrollRef.current
    const lane = laneRef.current
    if (!scroller || !lane) return

    const restore = consumePendingScrollRestore('room', activeRoom.roomId)
    if (restore) {
      return applyRestoredScroll(scroller, lane, restore, syncFollowState)
    }

    if (activeBranchView.kind === 'main' && activeBranchView.focusTurnId) {
      const target = lane.querySelector(`[data-turn-id="${CSS.escape(activeBranchView.focusTurnId)}"]`)
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    } else if (anchorTurnId) {
      lane.querySelector(`[data-turn-id="${CSS.escape(anchorTurnId)}"]`)?.scrollIntoView({ block: 'start' })
    }
  }, [activeRoom.roomId, activeBranchView, anchorTurnId, syncFollowState])

  const submitRoomMessage = useCallback(async (payload: ComposerSubmitPayload) => {
    if (sending || !payload.text.trim()) return false
    setSending(true)
    setSendError(null)
    try {
      const mentions = payload.mentionedBotIds.map(id => ({ kind: 'bot' as const, botId: toBotId(id) }))
      const result = await hostPort.request('sendRoomMessage', {
        requestId: `room-send:${activeRoom.roomId}:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        roomId: activeRoom.roomId,
        text: payload.text.trim(),
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(activeBindingCwd ? { cwd: activeBindingCwd } : {}),
        ...(payload.fileRefs.length > 0 ? { fileRefs: payload.fileRefs } : {}),
        ...(payload.quoteRefs.length > 0 ? { quoteRefs: payload.quoteRefs } : {}),
      })
      if (result.kind === 'rejected_targets') {
        setSendError(result.error.message)
        return false
      }
      setLocalDeliveryPatch(prev => mergeRoomDeliveriesById(prev, result.deliveries))
      onChangeDraft(`room:${activeRoom.roomId}`, '')
      await onRefreshHost()
      return true
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally {
      setSending(false)
    }
  }, [sending, hostPort, activeRoom.roomId, activeBindingCwd, onChangeDraft, onRefreshHost])

  const handleCancelDelivery = useCallback(async (roomMessageId: string, deliveryId: string | null) => {
    setBusyDeliveryId(deliveryId ?? roomMessageId)
    try {
      const result = await hostPort.request('cancelRoomDelivery', {
        roomId: activeRoom.roomId,
        roomMessageId,
        deliveryId,
      })
      setLocalDeliveryPatch(prev => mergeRoomDeliveriesById(prev, result.deliveries))
      if (result.alreadyClaimedDeliveryIds.length > 0) {
        setClaimedDeliveryIds(prev => new Set([...prev, ...result.alreadyClaimedDeliveryIds]))
        setDeliveryFeedbackByMsg(prev => ({ ...prev, [roomMessageId]: '已开始处理' }))
      } else if (result.cancelledDeliveryIds.length > 0) {
        setDeliveryFeedbackByMsg(prev => ({
          ...prev,
          [roomMessageId]: `已取消 ${result.cancelledDeliveryIds.length} 项待处理投递`,
        }))
      }
      await onRefreshHost()
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : String(reason)
      setDeliveryFeedbackByMsg(prev => ({ ...prev, [roomMessageId]: msg }))
    } finally {
      setBusyDeliveryId(null)
    }
  }, [hostPort, activeRoom.roomId, onRefreshHost])

  const handleStopMember = useCallback(async (chip: RoomDeliveryChipView) => {
    setBusyDeliveryId(chip.deliveryId)
    try {
      let turn = resolveRoomMemberStopTurn({ chip, messages: roomMessages })
      if (turn === null) {
        const queueSnap = await hostPort.request('queue', { bindingId: chip.bindingId })
        turn = resolveRoomMemberStopTurn({ chip, messages: roomMessages, queueSnapshot: queueSnap })
      }
      if (turn === null) {
        setDeliveryFeedbackByMsg(prev => ({ ...prev, [chip.roomMessageId]: `${chip.recipientName} 当前无活动回合` }))
        return
      }
      const receipt = await hostPort.request('stop', { bindingId: chip.bindingId, turn })
      setDeliveryFeedbackByMsg(prev => ({
        ...prev,
        [chip.roomMessageId]: `已停止 ${chip.recipientName} · 保留 ${receipt.remaining} 条待处理消息`,
      }))
      await onRefreshHost()
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : String(reason)
      setDeliveryFeedbackByMsg(prev => ({ ...prev, [chip.roomMessageId]: msg }))
    } finally {
      setBusyDeliveryId(null)
    }
  }, [hostPort, roomMessages, onRefreshHost])

  const renderMessageDeliveries = useCallback((msg: RoomMessage) => {
    const chips = deliveriesByMessage[msg.roomMessageId]
    if (!chips || chips.length === 0) return null
    return (
      <RoomDeliveryRow
        roomMessageId={msg.roomMessageId}
        chips={chips}
        claimedDeliveryIds={claimedDeliveryIds}
        busyDeliveryId={busyDeliveryId}
        feedback={deliveryFeedbackByMsg[msg.roomMessageId] ?? null}
        onCancelDelivery={handleCancelDelivery}
        onStopMember={handleStopMember}
      />
    )
  }, [deliveriesByMessage, claimedDeliveryIds, busyDeliveryId, deliveryFeedbackByMsg, handleCancelDelivery, handleStopMember])

  const coordBot = coord ? botMap.get(coord.botId) : undefined
  const coordModelName = coordBot?.defaultModelId
    ? formatModelDisplayName(
        coordBot.defaultProviderId
          ? `${coordBot.defaultProviderId}/${coordBot.defaultModelId}`
          : coordBot.defaultModelId,
      )
    : null
  const roomReadonlyLabel = coord
    ? `协调 · ${coord.name}${coordModelName ? ` · ${coordModelName}` : ''}`
    : '未指定 Coordinator（仅 @ 提及可投递）'

  const showFloatingHeader = !sessionCardOpen
  const roomGitBranch = useWorkspaceGitBranch({
    dataSource: hostPort.dataSource,
    cwd: activeBindingCwd,
  })
  const roomPendingApprovals = useMemo(() => {
    const roomBindingIds = new Set(
      bindings.filter(b => b.roomId === activeRoom.roomId && b.status === 'active').map(b => b.bindingId),
    )
    return actionRequired.filter(item => item.status === 'pending' && roomBindingIds.has(item.bindingId))
  }, [bindings, activeRoom.roomId, actionRequired])

  return (
    <main className="ex-center" aria-label={`Room ${activeRoom.name}`}>
      {topbar}
      <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
        <div className="ex-center__canvas" data-floating-header={showFloatingHeader ? 'true' : 'false'}>
          {showFloatingHeader && (
            <CenterFloatingRoomHeader
              room={activeRoom}
              coordinator={coord}
              members={members}
              botMap={botMap}
              workers={topologyGraph.workers}
              activeBranchView={activeBranchView}
              onOpenRoomMemory={onOpenRoomMemory}
              onBotContextMenu={onBotContextMenu}
              onSelectWorker={onSelectBranchView}
            />
          )}
          <div ref={scrollRef} className="ex-center__scroll" data-follow-state={followState}>
            <div key={scopeKey} ref={laneRef} className="ex-reading-lane ex-route-enter">
              {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}
              {roomMessages.length === 0 ? (
                <div className="ex-empty-stage">
                  {sessionCardOpen && <RoomOrbCluster coordinator={coord} members={members} size={48} roomName={activeRoom.name} />}
                  <p className="ex-wenkai-greeting">一室清谈，各抒所长。</p>
                  <p className="ex-meta-text ex-empty-stage__sub">通过 @ 提及指定成员，或直接发出消息由 Coordinator 协调整理。</p>
                </div>
              ) : (
                <>
                  <RoomChatStream
                    messages={roomMessages}
                    richUiScope={{ kind: 'room', roomId: toRoomId(activeRoom.roomId) }}
                    botMap={botMap}
                    renderMessageDeliveries={renderMessageDeliveries}
                    onSelectBot={onSelectBot}
                    onSelectBranchView={onSelectBranchView}
                  />
                  <p className="ex-room-correction-hint" data-room-correction-hint="true">
                    Room 共享消息提交后保留原文不做原位改写；如需更正，请直接 @ 相关成员追加说明。
                  </p>
                </>
              )}
              <InlineApprovalStack
                items={roomPendingApprovals}
                pendingIds={pendingActionIds ?? new Set()}
                onRespond={onRespondAction}
              />
            </div>
          </div>

          {(followState === 'detached' || unseenCount > 0) && (
            <button
              type="button"
              className="ex-jump-latest"
              data-action="jump-latest"
              onClick={jumpToLatest}
            >
              <ArrowDown size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>{unseenCount > 0 ? `回到最新 · ${unseenCount}` : '回到最新'}</span>
            </button>
          )}

          <BranchSpineRail
            scrollRef={scrollRef}
            contentRef={laneRef}
            items={spineItems}
            forks={spineLanes.forks}
            workers={spineLanes.workers}
            mode="room"
            scopeKey={scopeKey}
            onSelectBranchView={onSelectBranchView}
          />
          <ScrollIndexRuler scrollRef={scrollRef} contentRef={laneRef} items={spineItems} scopeKey={scopeKey} />

          <Composer
            mode="room"
            value={draft}
            sending={sending}
            placeholder={`在 ${activeRoom.name} 中发言，@ 引用成员或文件…`}
            ariaLabel="Room 消息输入框"
            error={sendError}
            roomCoordinatorLabel={roomReadonlyLabel}
            cwd={activeBindingCwd}
            gitBranch={roomGitBranch}
            dataSource={hostPort.dataSource}
            hostPort={hostPort}
            memoryPort={memoryPort}
            contextRefreshKey={JSON.stringify([activeRoom.version, roomMessages.filter(message =>
              message.authorKind === 'bot' && message.finalityState !== 'streaming').map(message => [message.seq, message.contentVersion])])}
            contextTarget={{ kind: 'room', roomId: toRoomId(activeRoom.roomId), mentionedBotIds: [] }}
            workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []}
            mentionBots={memberBots}
            mockImageDataUrl={isMock ? mockImageDataUrl : undefined}
            onChange={text => onChangeDraft(`room:${activeRoom.roomId}`, text)}
            onSubmit={submitRoomMessage}
          />
        </div>
        {sessionCardNode}
      </div>
    </main>
  )
}
