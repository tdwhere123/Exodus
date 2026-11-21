import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { BookOpen, FileCheck2, FileText } from 'lucide-react'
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

interface CompanionOutputItem {
  readonly id: string
  readonly kind: 'worker_result' | 'branch_doc'
  readonly title: string
  readonly meta: string
  readonly targetView: ActiveBranchView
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
  const [stageWorkersExpanded, setStageWorkersExpanded] = useState(false)
  const cardRef = useRef<HTMLElement | null>(null)
  const internalOverlayOpen = connectorPopoverOpen || detailPopoverOpen || stageWorkersExpanded
  const focusedGraph = useMemo(
    () => focusCompanionTracks(graph, activeRoom ? focusedRoomBotId : null),
    [graph, activeRoom, focusedRoomBotId],
  )

  const recentOutputs = useMemo<readonly CompanionOutputItem[]>(() => {
    const outputs: CompanionOutputItem[] = []
    for (const worker of focusedGraph.workers) {
      if (worker.workItem.status !== 'completed') continue
      outputs.push({
        id: `out-worker:${worker.workItem.workItemId}`,
        kind: 'worker_result',
        title: worker.workItem.title,
        meta: worker.targetView.resultSummary ? '产出结论' : '已完成',
        targetView: worker.targetView,
      })
    }
    if (dataSource === 'mock_unwired') {
      const seenForks = new Set<string>()
      for (const node of focusedGraph.nodes) {
        if (node.kind !== 'fork' || node.targetView.kind !== 'fork') continue
        if (seenForks.has(node.targetView.branchId)) continue
        seenForks.add(node.targetView.branchId)
        outputs.push({
          id: `out-fork:${node.targetView.branchId}`,
          kind: 'branch_doc',
          title: node.targetView.title,
          meta: '分支记录',
          targetView: node.targetView,
        })
      }
    }
    return outputs.slice(0, 4)
  }, [focusedGraph, dataSource])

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
  const forkOwner = activeBranchView.kind === 'fork'
    ? bots.find(b => b.botId === activeBranchView.ownerBotId)
    : undefined
  const canOpenMemory = activeBranchView.kind === 'main' || Boolean(forkOwner)
  const memoryBot = forkOwner ?? activeBot ?? null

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
      {/* Block 1: Centered Identity & Liquid Rightward Worker Stage */}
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
        onWorkersExpandedChange={setStageWorkersExpanded}
        onFocusRoomBot={onFocusRoomBot}
        onSelectWorker={handleSelectBranch}
        onOpenBotMemory={onOpenBotMemory}
        onOpenRoomMemory={onOpenRoomMemory}
        onBotContextMenu={onBotContextMenu}
      />

      {/* Block 2: Compact Action Bar (Memory + Live Connector trigger) */}
      <div className="ex-companion-actions" role="group" aria-label="快捷入口">
        {canOpenMemory && (activeRoom ? (
          <button
            type="button"
            className="ex-companion-pill"
            data-action="open-room-memory"
            aria-label={forkOwner ? `${forkOwner.name}，点击查看记忆` : `${activeRoom.name}，点击查看共享记忆`}
            onClick={e => onOpenRoomMemory(activeRoom, e.currentTarget)}
          >
            <BookOpen size={13.5} strokeWidth={1.5} aria-hidden="true" />
            <span>记忆</span>
          </button>
        ) : memoryBot ? (
          <button
            type="button"
            className="ex-companion-pill"
            data-action="open-bot-memory"
            aria-label={`${memoryBot.name}，点击查看记忆`}
            onClick={e => onOpenBotMemory(memoryBot, e.currentTarget)}
          >
            <BookOpen size={13.5} strokeWidth={1.5} aria-hidden="true" />
            <span>记忆</span>
          </button>
        ) : null)}

        <ConnectorDock
          subjectKey={subjectKey}
          subjectName={subjectName}
          dataSource={dataSource}
          onPopoverOpenChange={setConnectorPopoverOpen}
        />
      </div>

      {/* Block 3: Recent Activity (Workers, Forks, Pending Actions) */}
      <CompanionDelegationList
        key={`delegation:${subjectKey}`}
        graph={focusedGraph}
        actionScopeGraph={graph}
        activeBranchView={activeBranchView}
        stageWorkersExpanded={stageWorkersExpanded}
        attemptsByWorkItem={attemptsByWorkItem}
        actionRequired={actionRequired}
        pendingActionIds={pendingActionIds}
        onRespondAction={onRespondAction}
        onCancelWorkItem={onCancelWorkItem}
        onHoverWorker={setHoveredWorkItemId}
        onSelectBranch={handleSelectBranch}
      />

      {/* Block 4: Outputs / Artifacts (and Room Coordinator/Members when in Room mode) */}
      <section className="ex-companion-section ex-companion-section--outputs" aria-label="输出内容">
        <div className="ex-companion-section__label">输出内容</div>
        {recentOutputs.length > 0 ? (
          <div className="ex-companion-list">
            {recentOutputs.map(item => (
              <button
                key={item.id}
                type="button"
                className="ex-companion-row ex-companion-row--output"
                data-companion-output={item.id}
                onClick={() => handleSelectBranch(item.targetView)}
              >
                <span className="ex-companion-row__icon" aria-hidden="true">
                  {item.kind === 'worker_result'
                    ? <FileCheck2 size={14} strokeWidth={1.5} />
                    : <FileText size={14} strokeWidth={1.5} />}
                </span>
                <span className="ex-companion-row__body">
                  <span className="ex-companion-row__label">{item.title}</span>
                  <span className="ex-companion-row__sub">{item.meta}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="ex-companion-empty">本次对话尚无归档输出</div>
        )}

        {activeRoom && (
          <CompanionDetailPopovers
            key={`details:${subjectKey}`}
            activeRoom={activeRoom}
            bots={bots}
            roomMembers={roomMembers}
            focusedRoomBotId={focusedRoomBotId}
            onFocusRoomBot={onFocusRoomBot}
            onPopoverOpenChange={setDetailPopoverOpen}
            isMock={isMock}
            subjectName={subjectName}
          />
        )}
      </section>
    </aside>
  )
}
