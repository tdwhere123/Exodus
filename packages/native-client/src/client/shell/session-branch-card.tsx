import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { ActionRequiredItem, BotRecord, DataSource, RoomMember, RoomRecord, WorkAttempt } from '@exodus/protocol'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { RespondActionInput } from './action-required-list.tsx'
import { focusCompanionTracks, type ActiveBranchView, type TopologyGraphModel } from './branch-view-models.ts'
import { CompanionDelegationList } from './companion-delegation-list.tsx'
import { CompanionDetailPopovers } from './companion-detail-popovers.tsx'
import { ConnectorDock } from './connector-dock.tsx'
import { IdentityStage } from './identity-stage.tsx'
import type { CancelWorkItemInput } from './use-work-tracks.ts'

export interface SessionBranchCardProps {
  readonly open: boolean
  readonly isOverlay: boolean
  readonly hasOverlayOpen?: boolean | undefined
  readonly dataSource: DataSource
  readonly graph: TopologyGraphModel
  readonly bots: readonly BotRecord[]
  readonly activeBot?: BotRecord | null | undefined
  readonly activeRoom?: RoomRecord | null | undefined
  readonly roomMembers: readonly RoomMember[]
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly focusedRoomBotId: string | null
  readonly activeBranchView: ActiveBranchView
  readonly attemptsByWorkItem?: Readonly<Record<string, readonly WorkAttempt[]>> | undefined
  readonly actionRequired?: readonly ActionRequiredItem[] | undefined
  readonly pendingActionIds?: ReadonlySet<string> | undefined
  readonly onFocusRoomBot: (botId: string | null) => void
  readonly onSelectBranchView: (view: ActiveBranchView) => void
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
  readonly onCancelWorkItem?: ((input: CancelWorkItemInput) => Promise<void>) | undefined
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (event: ReactMouseEvent<HTMLElement>, bot: BotRecord, room: RoomRecord | null) => void
  readonly onClose: () => void
}

export function SessionBranchCard({
  open, isOverlay, hasOverlayOpen = false, dataSource, graph, bots, activeBot, activeRoom,
  roomMembers, botActivity, focusedRoomBotId, activeBranchView, onFocusRoomBot, onSelectBranchView,
  attemptsByWorkItem, actionRequired, pendingActionIds, onRespondAction, onCancelWorkItem,
  onOpenBotMemory, onOpenRoomMemory, onBotContextMenu, onClose,
}: SessionBranchCardProps) {
  const [hoveredWorkItemId, setHoveredWorkItemId] = useState<string | null>(null)
  const [connectorPopoverOpen, setConnectorPopoverOpen] = useState(false)
  const [detailPopoverOpen, setDetailPopoverOpen] = useState(false)
  const cardRef = useRef<HTMLElement | null>(null)
  const internalOverlayOpen = connectorPopoverOpen || detailPopoverOpen
  const focusedGraph = useMemo(() => focusCompanionTracks(graph, activeRoom ? focusedRoomBotId : null),
    [graph, activeRoom, focusedRoomBotId])

  useEffect(() => {
    if (!open || !isOverlay || hasOverlayOpen || internalOverlayOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (cardRef.current?.contains(target)) return
      if (target.closest('[data-action="toggle-session-card"], [data-action="open-session-card-from-chip"]')) return
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [open, isOverlay, hasOverlayOpen, internalOverlayOpen, onClose])

  if (!open || (!activeBot && !activeRoom)) return null

  const isMock = dataSource === 'mock_unwired'
  const subjectKey = activeRoom ? `room:${activeRoom.roomId}` : `bot:${activeBot!.botId}`
  const subjectName = activeRoom ? activeRoom.name : activeBot!.name

  const handleSelectBranch = (view: ActiveBranchView) => {
    onSelectBranchView(view)
    if (isOverlay) onClose()
  }

  return (
    <aside
      ref={cardRef}
      className="ex-session-card"
      data-session-card="true"
      data-card-overlay={isOverlay ? 'true' : 'false'}
      aria-label="伴侣信息卡"
    >
      <IdentityStage
        activeBot={activeBot}
        activeRoom={activeRoom}
        bots={bots}
        roomMembers={roomMembers}
        botActivity={botActivity}
        focusedRoomBotId={focusedRoomBotId}
        workers={focusedGraph.workers}
        activeBranchView={activeBranchView}
        hoveredWorkItemId={hoveredWorkItemId}
        onHoverWorkItem={setHoveredWorkItemId}
        onFocusRoomBot={onFocusRoomBot}
        onSelectWorker={handleSelectBranch}
        onOpenBotMemory={onOpenBotMemory}
        onOpenRoomMemory={onOpenRoomMemory}
        onBotContextMenu={onBotContextMenu}
      />

      <div className="ex-companion-divider" aria-hidden="true" />

      <ConnectorDock
        subjectKey={subjectKey}
        subjectName={subjectName}
        dataSource={dataSource}
        onPopoverOpenChange={setConnectorPopoverOpen}
      />

      <div className="ex-companion-divider" aria-hidden="true" />

      <CompanionDelegationList
        key={`delegation:${subjectKey}`}
        graph={focusedGraph}
        actionScopeGraph={graph}
        activeBranchView={activeBranchView}
        attemptsByWorkItem={attemptsByWorkItem}
        actionRequired={actionRequired}
        pendingActionIds={pendingActionIds}
        onRespondAction={onRespondAction}
        onCancelWorkItem={onCancelWorkItem}
        onHoverWorker={setHoveredWorkItemId}
        onSelectBranch={handleSelectBranch}
      />

      <div className="ex-companion-divider" aria-hidden="true" />

      <CompanionDetailPopovers
        key={`details:${subjectKey}`}
        activeRoom={activeRoom ?? null}
        bots={bots}
        roomMembers={roomMembers}
        focusedRoomBotId={focusedRoomBotId}
        onFocusRoomBot={onFocusRoomBot}
        onPopoverOpenChange={setDetailPopoverOpen}
        isMock={isMock}
        subjectName={subjectName}
      />
    </aside>
  )
}
