import { useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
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

const MAX_INLINE_WORKERS = 2

function AttachedWorkerCluster({
  workers,
  orbSize,
  activeBranchView,
  hoveredWorkItemId,
  onHoverWorkItem,
  onSelectWorker,
}: {
  readonly workers: readonly StageWorkerItem[]
  readonly orbSize: number
  readonly activeBranchView: ActiveBranchView
  readonly hoveredWorkItemId?: string | null | undefined
  readonly onHoverWorkItem?: ((workItemId: string | null) => void) | undefined
  readonly onSelectWorker: (view: Extract<ActiveBranchView, { kind: 'worker' }>) => void
}) {
  const [overflowOpen, setOverflowOpen] = useState(false)
  if (workers.length === 0) return null

  const visible = overflowOpen ? workers : workers.slice(0, MAX_INLINE_WORKERS)
  const overflowCount = Math.max(0, workers.length - MAX_INLINE_WORKERS)

  return (
    <div
      className="ex-stage__worker-cluster"
      role="group"
      aria-label="委派 Worker 簇"
      data-stage-worker-cluster="true"
      data-overflow-open={overflowOpen ? 'true' : 'false'}
      style={{ '--ex-worker-orb-size': `${orbSize}px` } as CSSProperties}
    >
      {visible.map((item, idx) => {
        const selected = activeBranchView.kind === 'worker'
          && activeBranchView.workItemId === item.workItem.workItemId
        const syncHovered = hoveredWorkItemId === item.workItem.workItemId
        const isDone = item.workItem.status === 'completed' || item.workItem.status === 'cancelled'
        const size = idx === 1 ? Math.max(18, orbSize - 2) : orbSize
        return (
          <button
            key={item.workItem.workItemId}
            type="button"
            className="ex-stage__worker-item"
            style={{ '--ex-stack-z': visible.length - idx + 1 } as CSSProperties}
            data-stage-worker={item.workItem.workItemId}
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
            <span className="ex-stage__cut-ring ex-stage__cut-ring--worker">
              <WorkerOrb
                {...(item.callerBot ? { callerAvatarSpec: item.callerBot.avatarSpec } : {})}
                running={item.workItem.status === 'running'}
                size={size}
                decorative
              />
              {item.statusTone === 'waiting' && (
                <span className="ex-stage__worker-dot ex-stage__worker-dot--waiting" aria-hidden="true" />
              )}
              {item.statusTone === 'failed' && (
                <span className="ex-stage__worker-dot ex-stage__worker-dot--failed" aria-hidden="true" />
              )}
            </span>
            <span className="ex-stage__hover-label ex-stage__hover-label--worker">
              {item.shortName}
            </span>
          </button>
        )
      })}
      {overflowCount > 0 && !overflowOpen && (
        <button
          type="button"
          className="ex-stage__worker-item ex-stage__worker-item--overflow"
          style={{ '--ex-stack-z': 1 } as CSSProperties}
          data-stage-worker-overflow={overflowCount}
          aria-label={`展开其余 ${overflowCount} 个 Worker`}
          onClick={() => setOverflowOpen(true)}
        >
          <span
            className="ex-stage__overflow-pill ex-tabular"
            style={{ width: orbSize, height: orbSize }}
          >
            +{overflowCount}
          </span>
          <span className="ex-stage__hover-label ex-stage__hover-label--worker">更多</span>
        </button>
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
  onFocusRoomBot,
  onSelectWorker,
  onOpenBotMemory,
  onOpenRoomMemory,
  onBotContextMenu,
}: IdentityStageProps) {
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
      : []
    const primaryIsCoord = Boolean(primaryBot && primaryBot.botId === coordinatorId)

    return (
      <section
        className="ex-stage ex-stage--room"
        aria-label={`${activeRoom.name} 成员与身份舞台`}
        data-identity-stage="room"
      >
        <div className="ex-stage__unified-track ex-stage__unified-track--room">
          {primaryBot && (
            <div className="ex-stage__hero">
              <div
                className="ex-stage__primary-slot"
                data-stage-bot={primaryBot.botId}
                data-stage-tier="primary"
                data-coordinator={primaryIsCoord ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="ex-stage__orb-btn ex-stage__orb-btn--primary"
                  aria-pressed={focusedRoomBotId === primaryBot.botId}
                  aria-label={
                    primaryIsCoord
                      ? `${primaryBot.name}（协调者），点击恢复全员视图，右键快捷操作`
                      : `${primaryBot.name}，点击恢复全员视图，右键快捷操作`
                  }
                  title={
                    primaryIsCoord
                      ? `${primaryBot.name} · 协调 · 点击恢复全员，右键快捷操作`
                      : `${primaryBot.name} · 点击恢复全员，右键快捷操作`
                  }
                  onClick={() => onFocusRoomBot(null)}
                  onContextMenu={e => onBotContextMenu(e, primaryBot, activeRoom)}
                >
                  <span className="ex-stage__orb-shell">
                    <BotOrb
                      botId={primaryBot.botId}
                      name={primaryBot.name}
                      avatarSpec={primaryBot.avatarSpec}
                      lifecycle={primaryBot.lifecycleState}
                      readiness={primaryBot.readinessState}
                      activity={botActivity?.[primaryBot.botId]?.activity}
                      attention={botActivity?.[primaryBot.botId]?.attention}
                      size={46}
                      decorative
                    />
                    {primaryIsCoord && (
                      <span
                        className="ex-stage__coord-badge"
                        title="Coordinator 协调者"
                        aria-label="协调者"
                      >
                        <Compass size={10} strokeWidth={1.5} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                </button>
              </div>

              <AttachedWorkerCluster
                workers={primaryWorkers}
                orbSize={20}
                activeBranchView={activeBranchView}
                hoveredWorkItemId={hoveredWorkItemId}
                onHoverWorkItem={onHoverWorkItem}
                onSelectWorker={onSelectWorker}
              />
            </div>
          )}

          {otherMembers.length > 0 && (
            <div
              className="ex-stage__member-cluster"
              role="group"
              aria-label="其余 Room 长期成员"
              data-stage-member-cluster="true"
            >
              {otherMembers.map((member, idx) => {
                const isCoord = member.botId === coordinatorId
                const runtime = botActivity?.[member.botId]
                return (
                  <button
                    key={member.botId}
                    type="button"
                    className="ex-stage__member-item"
                    style={{ '--ex-stack-z': otherMembers.length - idx + 1 } as CSSProperties}
                    data-stage-bot={member.botId}
                    data-stage-tier="secondary"
                    data-coordinator={isCoord ? 'true' : 'false'}
                    aria-pressed={focusedRoomBotId === member.botId}
                    title={isCoord ? `${member.name}（协调者）· 点击切换为主位，右键快捷操作` : `${member.name} · 点击聚焦轨道，右键快捷操作`}
                    onClick={() => onFocusRoomBot(isCoord ? null : member.botId)}
                    onContextMenu={e => onBotContextMenu(e, member, activeRoom)}
                  >
                    <span className="ex-stage__cut-ring ex-stage__cut-ring--member">
                      <BotOrb
                        botId={member.botId}
                        name={member.name}
                        avatarSpec={member.avatarSpec}
                        lifecycle={member.lifecycleState}
                        readiness={member.readinessState}
                        activity={runtime?.activity}
                        attention={runtime?.attention}
                        size={30}
                        decorative
                      />
                      {isCoord && (
                        <span
                          className="ex-stage__coord-badge ex-stage__coord-badge--sm"
                          title="Coordinator 协调者"
                          aria-label="协调者"
                        >
                          <Compass size={9} strokeWidth={1.5} aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="ex-stage__hover-label ex-stage__hover-label--member">
                      {member.name}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="ex-stage__caption-row">
          {canOpenMemory ? (
            <button type="button" className="ex-stage__memory-morph"
              aria-label={forkOwner ? `${forkOwner.name}，点击查看记忆` : `${activeRoom.name}，点击查看共享记忆`}
              data-action="open-room-memory" onClick={e => onOpenRoomMemory(activeRoom, e.currentTarget)}>
              <span className="ex-stage__morph-layer ex-stage__morph-layer--name">{forkOwner?.name ?? activeRoom.name}</span>
              <span className="ex-stage__morph-layer ex-stage__morph-layer--memory" aria-hidden="true">记忆</span>
            </button>
          ) : <span className="ex-stage__caption-name">{activeRoom.name}</span>}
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
      </section>
    )
  }

  if (!activeBot) return null

  const runtime = botActivity?.[activeBot.botId]
  const memoryBot = forkOwner ?? activeBot
  const PrimaryOrb = canOpenMemory ? 'button' : 'span'

  return (
    <section
      className="ex-stage ex-stage--bot"
      aria-label={`${activeBot.name} 身份与委派区`}
      data-identity-stage="bot"
    >
      <div className="ex-stage__unified-track ex-stage__unified-track--bot">
        <div className="ex-stage__hero">
          <div
            className="ex-stage__primary-slot"
            data-stage-bot={activeBot.botId}
            data-stage-tier="primary"
          >
            <PrimaryOrb
              type={canOpenMemory ? 'button' : undefined}
              className="ex-stage__orb-btn ex-stage__orb-btn--primary"
              aria-label={canOpenMemory ? `${memoryBot.name}，点击查看记忆，右键打开快捷菜单` : activeBot.name}
              data-action="stage-primary-orb"
              onClick={canOpenMemory ? e => onOpenBotMemory(memoryBot, e.currentTarget) : undefined}
              onContextMenu={e => onBotContextMenu(e, activeBot, null)}
            >
              <BotOrb
                botId={activeBot.botId}
                name={activeBot.name}
                avatarSpec={activeBot.avatarSpec}
                lifecycle={activeBot.lifecycleState}
                readiness={activeBot.readinessState}
                activity={runtime?.activity}
                attention={runtime?.attention}
                size={52}
              />
            </PrimaryOrb>
          </div>

          <AttachedWorkerCluster
            workers={workers}
            orbSize={22}
            activeBranchView={activeBranchView}
            hoveredWorkItemId={hoveredWorkItemId}
            onHoverWorkItem={onHoverWorkItem}
            onSelectWorker={onSelectWorker}
          />
        </div>
      </div>

      <div className="ex-stage__caption-row">
        {canOpenMemory ? (
          <button type="button" className="ex-stage__memory-morph" aria-label={`${memoryBot.name}，点击查看记忆`}
            data-action="open-bot-memory" onClick={e => onOpenBotMemory(memoryBot, e.currentTarget)}>
            <span className="ex-stage__morph-layer ex-stage__morph-layer--name">{memoryBot.name}</span>
            <span className="ex-stage__morph-layer ex-stage__morph-layer--memory" aria-hidden="true">记忆</span>
          </button>
        ) : <span className="ex-stage__caption-name">{activeBot.name}</span>}
      </div>
    </section>
  )
}
