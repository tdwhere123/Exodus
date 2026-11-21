import {
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { Compass } from 'lucide-react'
import type { BotRecord, RoomMember, RoomRecord } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { ActiveBranchView, StageWorkerItem } from './branch-view-models.ts'

export interface IdentityStageProps {
  readonly activeBot?: BotRecord | null | undefined
  readonly activeRoom?: RoomRecord | null | undefined
  readonly bots: readonly BotRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly focusedRoomBotId: string | null
  readonly workers: readonly StageWorkerItem[]
  readonly activeBranchView: ActiveBranchView
  readonly hoveredWorkItemId?: string | null | undefined
  readonly onHoverWorkItem?: ((workItemId: string | null) => void) | undefined
  readonly onWorkersExpandedChange?: ((expanded: boolean) => void) | undefined
  readonly onFocusRoomBot: (botId: string | null) => void
  readonly onSelectWorker: (view: Extract<ActiveBranchView, { kind: 'worker' }>) => void
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
}

const MAX_EXPANDED_WORKERS = 3

function describeBotStatus(
  bot: BotRecord,
  runtime?: RailRuntimeStatus | undefined,
): string {
  if (bot.lifecycleState === 'archived' || bot.lifecycleState === 'archiving_pending') return '已归档'
  if (bot.readinessState !== 'ready') return '待连接模型'
  if (runtime?.attention === 'waiting_user') return '等待确认'
  if (runtime?.activity === 'running') return '思考中'
  if (runtime?.activity === 'failed') return '上次回复失败'
  return '空闲'
}

function LiquidWorkerStage({
  gooId,
  orbSize,
  primaryOrb,
  workers,
  expanded,
  activeBranchView,
  hoveredWorkItemId,
  onHoverWorkItem,
  onSelectWorker,
}: {
  readonly gooId: string
  readonly orbSize: number
  readonly primaryOrb: React.ReactNode
  readonly workers: readonly StageWorkerItem[]
  readonly expanded: boolean
  readonly activeBranchView: ActiveBranchView
  readonly hoveredWorkItemId?: string | null | undefined
  readonly onHoverWorkItem?: ((workItemId: string | null) => void) | undefined
  readonly onSelectWorker: (view: Extract<ActiveBranchView, { kind: 'worker' }>) => void
}) {
  const visibleWorkers = workers.slice(0, MAX_EXPANDED_WORKERS)
  const hasWorkers = visibleWorkers.length > 0
  const isExpanded = expanded && hasWorkers

  return (
    <div
      className="ex-stage__arena"
      data-workers-expanded={isExpanded ? 'true' : 'false'}
      data-has-workers={hasWorkers ? 'true' : 'false'}
      style={{ '--ex-stage-orb-size': `${orbSize}px` } as CSSProperties}
    >
      {hasWorkers && (
        <svg className="ex-stage__goo-defs" width="0" height="0" aria-hidden="true" focusable="false">
          <defs>
            <filter id={gooId} colorInterpolationFilters="sRGB">
              <feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur" />
              <feColorMatrix
                in="blur"
                mode="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -8"
                result="goo"
              />
            </filter>
          </defs>
        </svg>
      )}

      {/* Dedicated opaque pigment layer under SVG metaball filter (never touches crisp text) */}
      {hasWorkers && (
        <div
          className="ex-stage__liquid-layer"
          style={{ filter: `url(#${gooId})` }}
          aria-hidden="true"
        >
          <span className="ex-stage__blob ex-stage__blob--anchor" />
          <span className="ex-stage__blob ex-stage__blob--neck" />
          {visibleWorkers.map((item, idx) => (
            <span
              key={item.workItem.workItemId}
              className="ex-stage__blob ex-stage__blob--capsule"
              style={{ '--ex-worker-idx': idx, '--ex-worker-count': visibleWorkers.length } as CSSProperties}
            />
          ))}
        </div>
      )}

      {/* Crisp unfiltered primary orb — dead center at rest, glides left on worker expansion */}
      <div className="ex-stage__primary-anchor">
        {primaryOrb}
      </div>

      {/* Crisp unfiltered Worker capsules emerging organically to the right */}
      {hasWorkers && (
        <div
          className="ex-stage__worker-list"
          role="group"
          aria-label="展开的子任务"
          aria-hidden={!isExpanded}
          data-stage-worker-cluster="true"
        >
          {visibleWorkers.map((item, idx) => {
            const selected = activeBranchView.kind === 'worker'
              && activeBranchView.workItemId === item.workItem.workItemId
            const syncHovered = hoveredWorkItemId === item.workItem.workItemId
            const isDone = item.workItem.status === 'completed' || item.workItem.status === 'cancelled'
            return (
              <button
                key={item.workItem.workItemId}
                type="button"
                className="ex-stage__worker-capsule"
                style={{ '--ex-worker-idx': idx } as CSSProperties}
                tabIndex={isExpanded ? 0 : -1}
                data-stage-worker={isExpanded ? item.workItem.workItemId : undefined}
                data-selected={selected ? 'true' : 'false'}
                data-sync-hovered={syncHovered ? 'true' : 'false'}
                data-done={isDone ? 'true' : 'false'}
                aria-label={`${item.workItem.title}（${item.statusLabel}）`}
                title={`${item.workItem.title}（${item.statusLabel}）`}
                onPointerEnter={() => onHoverWorkItem?.(item.workItem.workItemId)}
                onPointerLeave={() => onHoverWorkItem?.(null)}
                onFocus={() => onHoverWorkItem?.(item.workItem.workItemId)}
                onBlur={() => onHoverWorkItem?.(null)}
                onClick={() => onSelectWorker(item.targetView)}
              >
                <span className="ex-stage__worker-orb-slot" aria-hidden="true">
                  <WorkerOrb
                    {...(item.callerBot ? { callerAvatarSpec: item.callerBot.avatarSpec } : {})}
                    running={item.workItem.status === 'running'}
                    size={22}
                    decorative
                  />
                  {item.statusTone === 'waiting' && (
                    <span className="ex-stage__worker-dot ex-stage__worker-dot--waiting" />
                  )}
                  {item.statusTone === 'failed' && (
                    <span className="ex-stage__worker-dot ex-stage__worker-dot--failed" />
                  )}
                </span>
                <span className="ex-stage__worker-copy">
                  <span className="ex-stage__worker-name">{item.shortName}</span>
                  <span className={`ex-stage__worker-status ex-stage__worker-status--${item.statusTone}`}>
                    {item.statusLabel}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function IdentityStage({
  activeBot,
  activeRoom,
  bots,
  roomMembers,
  botActivity,
  focusedRoomBotId,
  workers,
  activeBranchView,
  hoveredWorkItemId,
  onHoverWorkItem,
  onWorkersExpandedChange,
  onFocusRoomBot,
  onSelectWorker,
  onOpenBotMemory,
  onOpenRoomMemory,
  onBotContextMenu,
}: IdentityStageProps) {
  const rawId = useId()
  const gooId = `ex-stage-goo-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const subjectId = activeRoom ? `room:${activeRoom.roomId}` : `bot:${activeBot?.botId ?? ''}`
  const [expandedSubject, setExpandedSubject] = useState<string | null>(null)
  const workersExpanded = expandedSubject === subjectId && workers.length > 0

  useEffect(() => {
    onWorkersExpandedChange?.(workersExpanded)
  }, [workersExpanded, onWorkersExpandedChange])

  useEffect(() => {
    if (!workersExpanded) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setExpandedSubject(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [workersExpanded])

  const toggleWorkers = () => {
    setExpandedSubject(prev => (prev === subjectId ? null : subjectId))
  }

  const botMap = new Map(bots.map(b => [b.botId, b]))
  const forkOwner = activeBranchView.kind === 'fork' ? botMap.get(activeBranchView.ownerBotId) : undefined
  const canOpenMemory = activeBranchView.kind === 'main' || Boolean(forkOwner)

  if (activeRoom) {
    const activeMembers = roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => Boolean(b))

    const coordinatorId = activeRoom.coordinatorBotId
    const primaryBot = (focusedRoomBotId && activeMembers.find(b => b.botId === focusedRoomBotId))
      || (coordinatorId && activeMembers.find(b => b.botId === coordinatorId))
      || activeMembers[0]
      || null

    const otherMembers = activeMembers
      .filter(b => b.botId !== primaryBot?.botId)
      .sort((a, b) => {
        if (a.botId === coordinatorId) return -1
        if (b.botId === coordinatorId) return 1
        return 0
      })

    const primaryWorkers = primaryBot
      ? workers.filter(w => w.workItem.ownerBotId === primaryBot.botId)
      : workers
    const primaryIsCoord = Boolean(primaryBot && primaryBot.botId === coordinatorId)
    const stageWorkers = primaryWorkers.length > 0 ? primaryWorkers : workers
    const roomStatus = focusedRoomBotId && primaryBot
      ? `聚焦 · ${primaryBot.name}`
      : primaryBot
        ? `${activeMembers.length} 位成员 · ${primaryBot.name} 协调`
        : `${activeMembers.length} 位成员`

    const primaryOrb = primaryBot ? (
      <div
        className="ex-stage__primary-slot"
        data-stage-bot={primaryBot.botId}
        data-stage-tier="primary"
        data-coordinator={primaryIsCoord ? 'true' : 'false'}
      >
        <button
          type="button"
          className="ex-stage__orb-btn ex-stage__orb-btn--primary"
          data-action="stage-primary-orb"
          aria-expanded={stageWorkers.length > 0 ? workersExpanded : undefined}
          aria-label={
            stageWorkers.length > 0
              ? `${primaryBot.name}，点击展开或收起子任务，右键快捷操作`
              : `${primaryBot.name}，右键快捷操作`
          }
          onClick={e => {
            if (stageWorkers.length > 0) {
              toggleWorkers()
            } else if (focusedRoomBotId) {
              onFocusRoomBot(null)
            } else if (canOpenMemory) {
              onOpenRoomMemory(activeRoom, e.currentTarget)
            }
          }}
          onContextMenu={e => onBotContextMenu(e, primaryBot, activeRoom)}
        >
          <span className="ex-stage__orb-shell">
            <BotOrb
              botId={primaryBot.botId} name={primaryBot.name} avatarSpec={primaryBot.avatarSpec}
              lifecycle={primaryBot.lifecycleState} readiness={primaryBot.readinessState}
              activity={botActivity?.[primaryBot.botId]?.activity} attention={botActivity?.[primaryBot.botId]?.attention}
              size={56} decorative
            />
            {primaryIsCoord && (
              <span className="ex-stage__coord-badge" title="Coordinator 协调者" aria-label="协调者">
                <Compass size={10} strokeWidth={1.5} aria-hidden="true" />
              </span>
            )}
          </span>
        </button>
      </div>
    ) : null

    return (
      <section
        className="ex-stage ex-stage--room"
        aria-label={`${activeRoom.name} 成员与身份舞台`}
        data-identity-stage="room"
      >
        <LiquidWorkerStage
          gooId={gooId}
          orbSize={56}
          primaryOrb={primaryOrb}
          workers={stageWorkers}
          expanded={workersExpanded}
          activeBranchView={activeBranchView}
          hoveredWorkItemId={hoveredWorkItemId}
          onHoverWorkItem={onHoverWorkItem}
          onSelectWorker={onSelectWorker}
        />

        <div className="ex-stage__identity-copy">
          <div className="ex-stage__name-row">
            <span className="ex-stage__name">{forkOwner?.name ?? activeRoom.name}</span>
            {focusedRoomBotId && (
              <button
                type="button"
                className="ex-stage__reset-btn"
                data-action="reset-room-focus"
                onClick={() => onFocusRoomBot(null)}
              >
                全部
              </button>
            )}
          </div>
          <span className="ex-stage__status ex-tabular">{roomStatus}</span>
        </div>

        {otherMembers.length > 0 && (
          <div
            className="ex-stage__member-row"
            role="group"
            aria-label="其余 Room 长期成员"
            data-stage-member-cluster="true"
          >
            {otherMembers.map(member => {
              const isCoord = member.botId === coordinatorId
              const runtime = botActivity?.[member.botId]
              return (
                <button
                  key={member.botId}
                  type="button"
                  className="ex-stage__member-btn"
                  data-stage-bot={member.botId}
                  data-stage-tier="secondary"
                  data-coordinator={isCoord ? 'true' : 'false'}
                  aria-pressed={focusedRoomBotId === member.botId}
                  title={isCoord ? `${member.name}（协调者）· 点击恢复全员` : `${member.name} · 点击聚焦轨道`}
                  onClick={() => onFocusRoomBot(isCoord ? null : member.botId)}
                  onContextMenu={e => onBotContextMenu(e, member, activeRoom)}
                >
                  <span className="ex-stage__member-orb">
                    <BotOrb
                      botId={member.botId} name={member.name} avatarSpec={member.avatarSpec}
                      lifecycle={member.lifecycleState} readiness={member.readinessState}
                      activity={runtime?.activity} attention={runtime?.attention}
                      size={26} decorative
                    />
                    {isCoord && (
                      <span className="ex-stage__coord-badge ex-stage__coord-badge--sm" aria-label="协调者">
                        <Compass size={9} strokeWidth={1.5} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {stageWorkers.length > 0 && (
          <button
            type="button"
            className="ex-stage__worker-trigger ex-tabular"
            data-action="toggle-stage-workers"
            aria-expanded={workersExpanded}
            onClick={toggleWorkers}
          >
            <span className="ex-stage__droplet" aria-hidden="true" />
            <span>{workersExpanded ? '收起子任务' : `${stageWorkers.length} 个子任务 · 展开`}</span>
          </button>
        )}
      </section>
    )
  }

  if (!activeBot) return null

  const runtime = botActivity?.[activeBot.botId]
  const memoryBot = forkOwner ?? activeBot
  const statusText = describeBotStatus(activeBot, runtime)
  const hasWorkers = workers.length > 0

  const primaryOrb = (
    <div
      className="ex-stage__primary-slot"
      data-stage-bot={activeBot.botId}
      data-stage-tier="primary"
    >
      <button
        type="button"
        className="ex-stage__orb-btn ex-stage__orb-btn--primary"
        data-action="stage-primary-orb"
        aria-expanded={hasWorkers ? workersExpanded : undefined}
        aria-label={
          hasWorkers
            ? `${activeBot.name}，点击展开或收起子任务，右键快捷菜单`
            : canOpenMemory
              ? `${memoryBot.name}，点击查看记忆，右键快捷菜单`
              : activeBot.name
        }
        onClick={e => {
          if (hasWorkers) {
            toggleWorkers()
          } else if (canOpenMemory) {
            onOpenBotMemory(memoryBot, e.currentTarget)
          }
        }}
        onContextMenu={e => onBotContextMenu(e, activeBot, null)}
      >
        <BotOrb
          botId={activeBot.botId} name={activeBot.name} avatarSpec={activeBot.avatarSpec}
          lifecycle={activeBot.lifecycleState} readiness={activeBot.readinessState}
          activity={runtime?.activity} attention={runtime?.attention} size={64}
        />
      </button>
    </div>
  )

  return (
    <section
      className="ex-stage ex-stage--bot"
      aria-label={`${activeBot.name} 身份与委派区`}
      data-identity-stage="bot"
    >
      <LiquidWorkerStage
        gooId={gooId}
        orbSize={64}
        primaryOrb={primaryOrb}
        workers={workers}
        expanded={workersExpanded}
        activeBranchView={activeBranchView}
        hoveredWorkItemId={hoveredWorkItemId}
        onHoverWorkItem={onHoverWorkItem}
        onSelectWorker={onSelectWorker}
      />

      <div className="ex-stage__identity-copy">
        <span className="ex-stage__name">{memoryBot.name}</span>
        <span className="ex-stage__status">{statusText}</span>
      </div>

      {hasWorkers && (
        <button
          type="button"
          className="ex-stage__worker-trigger ex-tabular"
          data-action="toggle-stage-workers"
          aria-expanded={workersExpanded}
          onClick={toggleWorkers}
        >
          <span className="ex-stage__droplet" aria-hidden="true" />
          <span>{workersExpanded ? '收起子任务' : `${workers.length} 个子任务 · 展开`}</span>
        </button>
      )}
    </section>
  )
}
