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

export function RoomTopbarIdentity({
  room,
  coordinator,
  members,
  botMap,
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

  return (
    <>
      <button
        type="button"
        className="ex-center__identity-trigger"
        aria-label={`${room.name}，点击查看 Room 共享记忆`}
        data-action="center-room-memory"
        onClick={e => onOpenRoomMemory(room, e.currentTarget)}
        onContextMenu={e => {
          const coordBot = coordinator ? botMap.get(coordinator.botId) : undefined
          if (coordBot) onBotContextMenu(e, coordBot, room)
        }}
      >
        <RoomOrbCluster coordinator={coordinator} members={members} size={24} roomName={room.name} />
        <span className="ex-center__name-swap">
          <span className="ex-center__title ex-center__name-layer ex-center__name-layer--primary">{room.name}</span>
          <span className="ex-center__name-layer ex-center__name-layer--hint" aria-hidden="true">记忆</span>
        </span>
      </button>
      <span className="ex-center__migrated-cue ex-tabular">{members.length} 位成员</span>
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
  activeBranchView,
  sessionCardOpen,
  workerCount,
  onOpenBotMemory,
  onBotContextMenu,
  onOpenSessionCard,
}: {
  readonly bot: BotRecord | null
  readonly status?: RailRuntimeStatus | undefined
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

  return (
    <>
      <button
        type="button"
        className="ex-center__identity-trigger"
        aria-label={`${bot.name}，悬停或点击查看记忆，右键快捷菜单`}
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
          size={24}
        />
        <span className="ex-center__name-swap">
          <span className="ex-center__title ex-center__name-layer ex-center__name-layer--primary">{bot.name}</span>
          <span className="ex-center__name-layer ex-center__name-layer--hint" aria-hidden="true">记忆</span>
        </span>
      </button>
      {activeBranchView.kind === 'main' && <span className="ex-center__migrated-cue">主线对话</span>}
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
