import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ChevronRight, CircleDashed, Compass, GitBranch, Sparkles, Users, X } from 'lucide-react'
import type { BotRecord, DataSource, RoomMember, RoomRecord } from '@exodus/protocol'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { ActiveBranchView, StageWorkerItem, TopologyGraphModel, TopologyNode } from './branch-view-models.ts'
import { ConnectorDock } from './connector-dock.tsx'
import { IdentityStage } from './identity-stage.tsx'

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
  readonly onFocusRoomBot: (botId: string | null) => void
  readonly onSelectBranchView: (view: ActiveBranchView) => void
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onClose: () => void
}

const MOCK_SKILLS = [
  { id: 'design-taste', name: 'Mint Mist 视觉规范', scope: '项目级' },
  { id: 'architecture-audit', name: '边界与权限核查', scope: '项目级' },
  { id: 'reading-notes', name: '长文摘录与索引', scope: '全局' },
] as const

function workerPriority(item: StageWorkerItem): number {
  switch (item.workItem.status) {
    case 'waiting_user': return 0
    case 'failed': return 1
    case 'unknown_pending_reconcile': return 2
    case 'running': return 3
    case 'open': return 4
    case 'completed': return 5
    case 'cancelled': return 6
  }
}

function workerRightLabel(item: StageWorkerItem): { readonly text: string; readonly chevron: boolean } {
  switch (item.workItem.status) {
    case 'waiting_user': return { text: '等待确认', chevron: true }
    case 'failed': return { text: '执行失败', chevron: true }
    case 'unknown_pending_reconcile': return { text: '核实中', chevron: true }
    case 'running': return { text: '执行中', chevron: false }
    case 'completed': return { text: '已完成', chevron: false }
    case 'cancelled': return { text: '已停止', chevron: false }
    case 'open': return { text: '待启动', chevron: false }
  }
}

export function SessionBranchCard({
  open,
  isOverlay,
  hasOverlayOpen = false,
  dataSource,
  graph,
  bots,
  activeBot,
  activeRoom,
  roomMembers,
  botActivity,
  focusedRoomBotId,
  activeBranchView,
  onFocusRoomBot,
  onSelectBranchView,
  onOpenBotMemory,
  onOpenRoomMemory,
  onBotContextMenu,
  onClose,
}: SessionBranchCardProps) {
  const [hoveredWorkItemId, setHoveredWorkItemId] = useState<string | null>(null)
  const [connectorPopoverOpen, setConnectorPopoverOpen] = useState(false)
  const [detailPopover, setDetailPopover] = useState<'skills' | 'members' | null>(null)
  const [detailPos, setDetailPos] = useState<{ top: number; right: number }>({ top: 320, right: 296 })
  const cardRef = useRef<HTMLElement | null>(null)
  const detailPopoverRef = useRef<HTMLDivElement | null>(null)

  const internalOverlayOpen = connectorPopoverOpen || detailPopover !== null

  useEffect(() => {
    setDetailPopover(null)
    setConnectorPopoverOpen(false)
  }, [activeBot?.botId, activeRoom?.roomId])

  useEffect(() => {
    if (!detailPopover) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDetailPopover(null)
      }
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (detailPopoverRef.current?.contains(target)) return
      if (target.closest('[data-action="open-skills-popover"], [data-action="open-members-popover"]')) return
      setDetailPopover(null)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [detailPopover])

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

  const sortedWorkers = useMemo(
    () => [...graph.workers].sort((a, b) => workerPriority(a) - workerPriority(b)),
    [graph.workers],
  )

  const uniqueForks = useMemo<readonly TopologyNode[]>(() => {
    const seen = new Set<string>()
    const list: TopologyNode[] = []
    for (const node of graph.nodes) {
      if (node.kind !== 'fork') continue
      const key = node.branchId ?? node.id
      if (seen.has(key)) continue
      seen.add(key)
      list.push(node)
    }
    return list
  }, [graph.nodes])

  const activeRoomMembersList = useMemo(() => {
    if (!activeRoom) return []
    const botMap = new Map(bots.map(b => [b.botId, b]))
    return roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => Boolean(b))
  }, [activeRoom, bots, roomMembers])

  const coordinatorBot = useMemo(() => {
    if (!activeRoom) return null
    return activeRoomMembersList.find(b => b.botId === activeRoom.coordinatorBotId)
      ?? activeRoomMembersList[0]
      ?? null
  }, [activeRoom, activeRoomMembersList])

  if (!open || (!activeBot && !activeRoom)) return null

  const isMock = dataSource === 'mock_unwired'
  const subjectKey = activeRoom ? `room:${activeRoom.roomId}` : `bot:${activeBot!.botId}`
  const subjectName = activeRoom ? activeRoom.name : activeBot!.name

  const handleSelectBranch = (view: ActiveBranchView) => {
    onSelectBranchView(view)
    if (isOverlay) onClose()
  }

  const toggleDetailPopover = (kind: 'skills' | 'members', triggerEl: HTMLElement | null) => {
    if (detailPopover === kind) {
      setDetailPopover(null)
      return
    }
    const rect = triggerEl?.getBoundingClientRect() ?? cardRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const cardRect = cardRef.current?.getBoundingClientRect()
      const right = Math.max(12, window.innerWidth - (cardRect?.left ?? rect.left) + 10)
      const top = Math.max(16, Math.min(window.innerHeight - 220, rect.top - 48))
      setDetailPos({ top, right })
    }
    setDetailPopover(kind)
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
        workers={graph.workers}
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

      <section
        className="ex-companion-section ex-companion-section--delegation"
        aria-label="工作与委派"
        data-delegation-section="true"
      >
        <div className="ex-companion-section__label">工作与委派</div>
        {sortedWorkers.length === 0 && uniqueForks.length === 0 ? (
          <div className="ex-companion-empty">当前无进行中的委派或分支</div>
        ) : (
          <div className="ex-companion-list">
            {sortedWorkers.map(item => {
              const selected = activeBranchView.kind === 'worker'
                && activeBranchView.workItemId === item.workItem.workItemId
              const isAttention = item.workItem.status === 'waiting_user'
                || item.workItem.status === 'failed'
                || item.workItem.status === 'unknown_pending_reconcile'
              const isRunning = item.workItem.status === 'running'
              const rightInfo = workerRightLabel(item)
              return (
                <button
                  key={item.workItem.workItemId}
                  type="button"
                  className="ex-companion-row"
                  data-delegation-kind="worker"
                  data-work-item-id={item.workItem.workItemId}
                  data-work-status={item.workItem.status}
                  data-selected={selected ? 'true' : 'false'}
                  onPointerEnter={() => setHoveredWorkItemId(item.workItem.workItemId)}
                  onPointerLeave={() => setHoveredWorkItemId(null)}
                  onFocus={() => setHoveredWorkItemId(item.workItem.workItemId)}
                  onBlur={() => setHoveredWorkItemId(null)}
                  onClick={() => handleSelectBranch(item.targetView)}
                >
                  <span className="ex-companion-row__left">
                    <span className="ex-companion-row__icon" aria-hidden="true">
                      {isAttention ? (
                        <span
                          className={`ex-companion-row__dot ex-companion-row__dot--${item.statusTone}`}
                        />
                      ) : (
                        <CircleDashed
                          size={13.5}
                          strokeWidth={1.5}
                          className={
                            isRunning
                              ? 'ex-companion-row__worker-spin'
                              : 'ex-companion-row__worker-muted'
                          }
                        />
                      )}
                    </span>
                    <span className="ex-companion-row__label">{item.workItem.title}</span>
                  </span>
                  <span className="ex-companion-row__right">
                    <span className="ex-companion-row__val">{rightInfo.text}</span>
                    {rightInfo.chevron && (
                      <ChevronRight
                        size={12}
                        strokeWidth={1.5}
                        className="ex-companion-row__chevron"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              )
            })}

            {uniqueForks.map(fork => {
              const selected = activeBranchView.kind === 'fork'
                && activeBranchView.branchId === fork.branchId
              return (
                <button
                  key={fork.id}
                  type="button"
                  className="ex-companion-row"
                  data-delegation-kind="fork"
                  data-fork-branch-id={fork.branchId}
                  data-selected={selected ? 'true' : 'false'}
                  onClick={() => handleSelectBranch(fork.targetView)}
                >
                  <span className="ex-companion-row__left">
                    <span className="ex-companion-row__icon ex-companion-row__icon--fork" aria-hidden="true">
                      <GitBranch size={13.5} strokeWidth={1.5} />
                    </span>
                    <span className="ex-companion-row__label">{fork.title}</span>
                  </span>
                  <span className="ex-companion-row__right">
                    <span className="ex-companion-row__val">Fork</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>

      <div className="ex-companion-divider" aria-hidden="true" />

      <section className="ex-companion-section ex-companion-section--compact" aria-label="能力与成员">
        {activeRoom ? (
          <>
            <button
              type="button"
              className="ex-companion-row"
              data-action="focus-room-coordinator"
              onClick={() => onFocusRoomBot(null)}
            >
              <span className="ex-companion-row__left">
                <span className="ex-companion-row__icon" aria-hidden="true">
                  <Compass size={13.5} strokeWidth={1.5} />
                </span>
                <span className="ex-companion-row__label">协调者</span>
              </span>
              <span className="ex-companion-row__right">
                <span className="ex-companion-row__val">{coordinatorBot?.name ?? '未指定'}</span>
              </span>
            </button>
            <button
              type="button"
              className="ex-companion-row"
              data-action="open-members-popover"
              aria-expanded={detailPopover === 'members'}
              onClick={e => toggleDetailPopover('members', e.currentTarget)}
            >
              <span className="ex-companion-row__left">
                <span className="ex-companion-row__icon" aria-hidden="true">
                  <Users size={13.5} strokeWidth={1.5} />
                </span>
                <span className="ex-companion-row__label">成员</span>
              </span>
              <span className="ex-companion-row__right">
                <span className="ex-companion-row__val ex-tabular">{activeRoomMembersList.length} 位</span>
                <ChevronRight size={12} strokeWidth={1.5} className="ex-companion-row__chevron" aria-hidden="true" />
              </span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="ex-companion-row"
            data-action="open-skills-popover"
            aria-expanded={detailPopover === 'skills'}
            onClick={e => toggleDetailPopover('skills', e.currentTarget)}
          >
            <span className="ex-companion-row__left">
              <span className="ex-companion-row__icon" aria-hidden="true">
                <Sparkles size={13.5} strokeWidth={1.5} />
              </span>
              <span className="ex-companion-row__label">Skills</span>
            </span>
            <span className="ex-companion-row__right">
              <span className="ex-companion-row__val ex-tabular">
                {isMock ? `${MOCK_SKILLS.length} 项已启用` : '暂未接入'}
              </span>
              <ChevronRight size={12} strokeWidth={1.5} className="ex-companion-row__chevron" aria-hidden="true" />
            </span>
          </button>
        )}
      </section>

      {detailPopover === 'skills' && (
        <div
          ref={detailPopoverRef}
          className="ex-companion-popover"
          role="dialog"
          aria-label="已启用 Skills"
          data-skills-popover="true"
          style={{ top: detailPos.top, right: detailPos.right }}
        >
          <div className="ex-companion-popover__head">
            <div className="ex-companion-popover__titles">
              <span className="ex-companion-popover__title">{subjectName} · Skills</span>
              <span className="ex-companion-popover__badge">
                {isMock ? '模拟预览 · 待接 DSH Skills' : '暂未接入 DSH Skills 列表'}
              </span>
            </div>
            <button
              type="button"
              className="ex-companion-popover__close"
              aria-label="关闭 Skills 列表"
              onClick={() => setDetailPopover(null)}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          {isMock ? (
            <div className="ex-companion-popover__list">
              {MOCK_SKILLS.map(skill => (
                <div key={skill.id} className="ex-companion-popover__item">
                  <span className="ex-companion-popover__item-name">{skill.name}</span>
                  <span className="ex-companion-popover__item-meta">{skill.scope}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="ex-companion-popover__empty">
              实时模式尚未接入 DSH Skill 发现投影，接入后将自动列出当前 Bot 可用的全局与项目级 Skills。
            </p>
          )}
        </div>
      )}

      {detailPopover === 'members' && activeRoom && (
        <div
          ref={detailPopoverRef}
          className="ex-companion-popover"
          role="dialog"
          aria-label={`${activeRoom.name} 成员列表`}
          data-members-popover="true"
          style={{ top: detailPos.top, right: detailPos.right }}
        >
          <div className="ex-companion-popover__head">
            <div className="ex-companion-popover__titles">
              <span className="ex-companion-popover__title">{activeRoom.name} · 成员</span>
              <span className="ex-companion-popover__badge ex-tabular">
                共 {activeRoomMembersList.length} 位活跃成员
              </span>
            </div>
            <button
              type="button"
              className="ex-companion-popover__close"
              aria-label="关闭成员列表"
              onClick={() => setDetailPopover(null)}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="ex-companion-popover__list">
            {activeRoomMembersList.map(member => {
              const isCoord = member.botId === activeRoom.coordinatorBotId
              const isFocused = focusedRoomBotId === member.botId
              return (
                <button
                  key={member.botId}
                  type="button"
                  className="ex-companion-popover__member-btn"
                  data-selected={isFocused ? 'true' : 'false'}
                  onClick={() => {
                    onFocusRoomBot(isFocused || isCoord ? null : member.botId)
                    setDetailPopover(null)
                  }}
                >
                  <span className="ex-companion-popover__item-name">{member.name}</span>
                  <span className="ex-companion-popover__item-meta">
                    {isCoord ? '协调者' : '成员'}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </aside>
  )
}
