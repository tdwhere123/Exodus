import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { PanelRight, UserRound } from 'lucide-react'
import type { BotRecord, DataSource, RoomRecord } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { ActiveBranchView } from './branch-view-models.ts'

export interface CenterTopbarShellProps {
  readonly identity: ReactNode
  readonly dataSource: DataSource
  readonly suppressProvenance: boolean
  readonly hasSubject: boolean
  readonly sessionCardOpen: boolean
  readonly rightPanelOpen: boolean
  readonly onToggleSessionCard: () => void
  readonly onToggleRightPanel: () => void
}

export function CenterTopbarShell({
  identity,
  dataSource,
  suppressProvenance,
  hasSubject,
  sessionCardOpen,
  rightPanelOpen,
  onToggleSessionCard,
  onToggleRightPanel,
}: CenterTopbarShellProps) {
  return (
    <header className="ex-center__topbar">
      <div className="ex-center__identity">
        {identity}
        {!suppressProvenance && <ProvenanceRibbon dataSource={dataSource} />}
      </div>
      <div className="ex-center__switches">
        {hasSubject && (
          <button
            type="button"
            className="ex-center__switch-btn"
            aria-label="伴侣信息卡"
            title="伴侣信息卡"
            aria-pressed={sessionCardOpen}
            data-action="toggle-session-card"
            onClick={onToggleSessionCard}
          >
            <UserRound size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="ex-center__switch-btn"
          aria-label="右侧工作区面板"
          title="右侧工作区面板"
          aria-pressed={rightPanelOpen}
          data-action="open-right-panel"
          onClick={onToggleRightPanel}
        >
          <PanelRight size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </header>
  )
}

export function CenterFloatingBotHeader({
  bot,
  status,
  workerCount,
  onOpenBotMemory,
  onBotContextMenu,
  onOpenSessionCard,
}: {
  readonly bot: BotRecord
  readonly status?: RailRuntimeStatus | undefined
  readonly workerCount: number
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onOpenSessionCard: () => void
}) {
  return (
    <div className="ex-floating-stage" data-floating-bot-header="true">
      <div className="ex-floating-stage__inner">
        <button
          type="button"
          className="ex-floating-stage__trigger"
          aria-label={`${bot.name}，点击查看记忆，右键快捷菜单`}
          data-action="center-bot-memory"
          onClick={e => onOpenBotMemory(bot, e.currentTarget)}
          onContextMenu={e => onBotContextMenu(e, bot, null)}
        >
          <BotOrb
            botId={bot.botId}
            name={bot.name}
            avatarSpec={bot.avatarSpec}
            lifecycle={bot.lifecycleState}
            readiness={bot.readinessState}
            activity={status?.activity}
            attention={status?.attention}
            size={56}
          />
          <span className="ex-floating-stage__name">{bot.name}</span>
        </button>
        {workerCount > 0 && (
          <button
            type="button"
            className="ex-floating-stage__workers ex-tabular"
            data-action="open-session-card-from-chip"
            aria-label={`展开 ${workerCount} 个子任务`}
            onClick={onOpenSessionCard}
          >
            <span className="ex-floating-stage__droplet" aria-hidden="true" />
            <span>{workerCount} 个子任务</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function CenterFloatingRoomHeader({
  room,
  coordinator,
  members,
  botMap,
  workerCount,
  onOpenRoomMemory,
  onBotContextMenu,
  onOpenSessionCard,
}: {
  readonly room: RoomRecord
  readonly coordinator: ClusterMember | null
  readonly members: readonly ClusterMember[]
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly workerCount: number
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onOpenSessionCard: () => void
}) {
  return (
    <div className="ex-floating-stage" data-floating-room-header="true">
      <div className="ex-floating-stage__inner">
        <button
          type="button"
          className="ex-floating-stage__trigger"
          aria-label={`${room.name}，点击查看 Room 共享记忆`}
          data-action="center-room-memory"
          onClick={e => onOpenRoomMemory(room, e.currentTarget)}
          onContextMenu={e => {
            const coordBot = coordinator ? botMap.get(coordinator.botId) : undefined
            if (coordBot) onBotContextMenu(e, coordBot, room)
          }}
        >
          <RoomOrbCluster coordinator={coordinator} members={members} size={48} roomName={room.name} />
          <span className="ex-floating-stage__name">{room.name}</span>
        </button>
        {workerCount > 0 && (
          <button
            type="button"
            className="ex-floating-stage__workers ex-tabular"
            data-action="open-session-card-from-chip"
            aria-label={`展开 ${workerCount} 个子任务`}
            onClick={onOpenSessionCard}
          >
            <span className="ex-floating-stage__droplet" aria-hidden="true" />
            <span>{workerCount} 个子任务</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function RoomTopbarIdentity({
  room,
  coordinator,
  members,
  botMap,
  activeBranchView,
  sessionCardOpen,
  workerCount,
  onOpenRoomMemory,
  onBotContextMenu,
  onOpenSessionCard,
}: {
  readonly room: RoomRecord
  readonly coordinator: ClusterMember | null
  readonly members: readonly ClusterMember[]
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly activeBranchView: ActiveBranchView
  readonly sessionCardOpen: boolean
  readonly workerCount: number
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onOpenSessionCard: () => void
}) {
  if (sessionCardOpen) {
    return (
      <div className="ex-center__migrated-title" data-identity-migrated="true">
        <span className="ex-center__title">{room.name}</span>
        <span className="ex-center__migrated-cue ex-tabular">{members.length} 位成员</span>
      </div>
    )
  }

  // Main view uses the Dots-style centered floating Room header over the canvas.
  if (activeBranchView.kind === 'main') return null

  const forkOwner = activeBranchView.kind === 'fork' ? botMap.get(activeBranchView.ownerBotId) : undefined
  const canOpenMemory = Boolean(forkOwner)
  const Identity = canOpenMemory ? 'button' : 'span'
  return (
    <>
      <Identity
        type={canOpenMemory ? 'button' : undefined}
        className="ex-center__identity-trigger"
        aria-label={canOpenMemory && forkOwner ? `${forkOwner.name}，点击查看记忆` : room.name}
        data-action={canOpenMemory ? 'center-room-memory' : undefined}
        onClick={canOpenMemory ? e => onOpenRoomMemory(room, e.currentTarget) : undefined}
        onContextMenu={e => {
          const coordBot = coordinator ? botMap.get(coordinator.botId) : undefined
          if (coordBot) onBotContextMenu(e, coordBot, room)
        }}
      >
        <RoomOrbCluster coordinator={coordinator} members={members} size={24} roomName={room.name} />
        <span className="ex-center__title">{room.name}</span>
      </Identity>
      {workerCount > 0 && (
        <button
          type="button"
          className="ex-center__worker-chip ex-tabular"
          data-action="open-session-card-from-chip"
          onClick={onOpenSessionCard}
        >
          <span className="ex-center__worker-chip-dot" aria-hidden="true" />
          <span>{workerCount} Worker</span>
        </button>
      )}
    </>
  )
}

export function BotTopbarIdentity({
  bot,
  status,
  forkOwner,
  activeBranchView,
  sessionCardOpen,
  workerCount,
  onOpenBotMemory,
  onBotContextMenu,
  onOpenSessionCard,
}: {
  readonly bot: BotRecord | null
  readonly status?: RailRuntimeStatus | undefined
  readonly forkOwner?: BotRecord | undefined
  readonly activeBranchView: ActiveBranchView
  readonly sessionCardOpen: boolean
  readonly workerCount: number
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onOpenSessionCard: () => void
}) {
  if (!bot) return <span className="ex-center__title">Exodus</span>

  if (sessionCardOpen) {
    return (
      <div className="ex-center__migrated-title" data-identity-migrated="true">
        <span className="ex-center__title">{bot.name}</span>
        {activeBranchView.kind === 'main' && <span className="ex-center__migrated-cue">主线对话</span>}
      </div>
    )
  }

  // Main view uses the Dots-style centered floating Bot header over the canvas.
  if (activeBranchView.kind === 'main') return null

  const canOpenMemory = Boolean(forkOwner)
  const memoryBot = forkOwner ?? bot
  const Identity = canOpenMemory ? 'button' : 'span'
  return (
    <>
      <Identity
        type={canOpenMemory ? 'button' : undefined}
        className="ex-center__identity-trigger"
        aria-label={canOpenMemory ? `${memoryBot.name}，点击查看记忆，右键快捷菜单` : bot.name}
        data-action={canOpenMemory ? 'center-bot-memory' : undefined}
        onClick={canOpenMemory ? e => onOpenBotMemory(memoryBot, e.currentTarget) : undefined}
        onContextMenu={e => onBotContextMenu(e, bot, null)}
      >
        <BotOrb
          botId={bot.botId}
          name={bot.name}
          avatarSpec={bot.avatarSpec}
          lifecycle={bot.lifecycleState}
          readiness={bot.readinessState}
          activity={status?.activity}
          attention={status?.attention}
          size={24}
        />
        <span className="ex-center__title">{bot.name}</span>
      </Identity>
      {workerCount > 0 && (
        <button
          type="button"
          className="ex-center__worker-chip ex-tabular"
          data-action="open-session-card-from-chip"
          onClick={onOpenSessionCard}
        >
          <span className="ex-center__worker-chip-dot" aria-hidden="true" />
          <span>{workerCount} Worker</span>
        </button>
      )}
    </>
  )
}
