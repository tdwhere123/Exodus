import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { PanelRight, UserRound } from 'lucide-react'
import type { BotRecord, DataSource, RoomRecord } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import type { RailRuntimeStatus } from '../rail/left-rail.tsx'
import type { ActiveBranchView, StageWorkerItem } from './branch-view-models.ts'
import { useSharedIdentityFlight } from './identity-shared-flight.ts'
import { FLOATING_STAGE_METRICS } from './liquid-peer-layout.ts'
import { LiquidPeerStage, NameMemoryMorph } from './liquid-peer-stage.tsx'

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

type WorkerView = Extract<ActiveBranchView, { kind: 'worker' }>

/** Floating-header peer expansion: local, resets per subject, Esc folds it back. */
function useFloatingPeers(subjectKey: string) {
  const [openSubject, setOpenSubject] = useState<string | null>(null)
  const open = openSubject === subjectKey
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpenSubject(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open])
  return {
    open,
    toggle: () => setOpenSubject(prev => (prev === subjectKey ? null : subjectKey)),
    close: () => setOpenSubject(null),
  }
}

function FloatingPeerHeader({
  kind, subjectKey, primary, workers, activeBranchView, onSelectWorker,
}: {
  readonly kind: 'bot' | 'room'
  readonly subjectKey: string
  readonly primary: ReactNode
  readonly workers: readonly StageWorkerItem[]
  readonly activeBranchView: ActiveBranchView
  readonly onSelectWorker: (view: WorkerView) => void
}) {
  const peers = useFloatingPeers(subjectKey)
  const metrics = kind === 'room'
    ? { ...FLOATING_STAGE_METRICS, primaryRest: 48, primaryOpen: 48 }
    : FLOATING_STAGE_METRICS
  return (
    <div
      className="ex-floating-stage"
      data-floating-bot-header={kind === 'bot' ? 'true' : undefined}
      data-floating-room-header={kind === 'room' ? 'true' : undefined}
      data-peers-open={peers.open ? 'true' : 'false'}
    >
      <div className="ex-floating-stage__inner">
        <LiquidPeerStage
          variant="floating" metrics={metrics} primary={primary} workers={workers}
          expanded={peers.open} activeBranchView={activeBranchView}
          onSelectWorker={view => { peers.close(); onSelectWorker(view) }}
        />
        {workers.length > 0 && (
          <button
            type="button"
            className="ex-floating-stage__workers ex-tabular"
            data-action="toggle-floating-workers"
            aria-expanded={peers.open}
            aria-label={peers.open ? '收起子任务' : `展开 ${workers.length} 个子任务`}
            onClick={peers.toggle}
          >
            <span className="ex-floating-stage__droplet" aria-hidden="true" />
            <span>{peers.open ? '收起子任务' : `${workers.length} 个子任务`}</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function CenterFloatingBotHeader({
  bot,
  status,
  workers,
  activeBranchView,
  onOpenBotMemory,
  onBotContextMenu,
  onSelectWorker,
}: {
  readonly bot: BotRecord
  readonly status?: RailRuntimeStatus | undefined
  readonly workers: readonly StageWorkerItem[]
  readonly activeBranchView: ActiveBranchView
  readonly onOpenBotMemory: (bot: BotRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onSelectWorker: (view: WorkerView) => void
}) {
  const sharedKey = `bot:${bot.botId}`
  const orbRef = useRef<HTMLButtonElement>(null)
  useSharedIdentityFlight(sharedKey, orbRef)

  const primary = (
    <>
      <button
        ref={orbRef}
        type="button"
        className="ex-floating-stage__orb"
        aria-label={`${bot.name}，点击查看记忆，右键快捷菜单`}
        data-action="center-bot-memory"
        data-shared-identity={sharedKey}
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
      </button>
      <button
        type="button"
        className="ex-peer-stage__primary-label-btn"
        aria-label={`${bot.name}，点击查看记忆`}
        data-action="center-bot-name-memory"
        onClick={e => onOpenBotMemory(bot, e.currentTarget)}
      >
        <NameMemoryMorph name={bot.name} />
      </button>
    </>
  )
  return (
    <FloatingPeerHeader
      kind="bot" subjectKey={sharedKey} primary={primary} workers={workers}
      activeBranchView={activeBranchView} onSelectWorker={onSelectWorker}
    />
  )
}

export function CenterFloatingRoomHeader({
  room,
  coordinator,
  members,
  botMap,
  workers,
  activeBranchView,
  onOpenRoomMemory,
  onBotContextMenu,
  onSelectWorker,
}: {
  readonly room: RoomRecord
  readonly coordinator: ClusterMember | null
  readonly members: readonly ClusterMember[]
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly workers: readonly StageWorkerItem[]
  readonly activeBranchView: ActiveBranchView
  readonly onOpenRoomMemory: (room: RoomRecord, anchorEl: HTMLElement | null) => void
  readonly onBotContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    bot: BotRecord,
    room: RoomRecord | null,
  ) => void
  readonly onSelectWorker: (view: WorkerView) => void
}) {
  const sharedKey = `room:${room.roomId}`
  const orbRef = useRef<HTMLButtonElement>(null)
  useSharedIdentityFlight(sharedKey, orbRef)

  const primary = (
    <>
      <button
        ref={orbRef}
        type="button"
        className="ex-floating-stage__orb"
        aria-label={`${room.name}，点击查看 Room 共享记忆`}
        data-action="center-room-memory"
        data-shared-identity={sharedKey}
        onClick={e => onOpenRoomMemory(room, e.currentTarget)}
        onContextMenu={e => {
          const coordBot = coordinator ? botMap.get(coordinator.botId) : undefined
          if (coordBot) onBotContextMenu(e, coordBot, room)
        }}
      >
        <RoomOrbCluster coordinator={coordinator} members={members} size={48} roomName={room.name} />
      </button>
      <button
        type="button"
        className="ex-peer-stage__primary-label-btn"
        aria-label={`${room.name}，点击查看 Room 共享记忆`}
        data-action="center-room-name-memory"
        onClick={e => onOpenRoomMemory(room, e.currentTarget)}
      >
        <NameMemoryMorph name={room.name} />
      </button>
    </>
  )
  return (
    <FloatingPeerHeader
      kind="room" subjectKey={sharedKey} primary={primary} workers={workers}
      activeBranchView={activeBranchView} onSelectWorker={onSelectWorker}
    />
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
        {canOpenMemory ? <NameMemoryMorph name={room.name} className="ex-center__title" /> : <span className="ex-center__title">{room.name}</span>}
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
        {canOpenMemory ? <NameMemoryMorph name={bot.name} className="ex-center__title" /> : <span className="ex-center__title">{bot.name}</span>}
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
