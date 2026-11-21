import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import {
  EMPTY_ALERT_COUNTS,
  type AlertCounts,
  type AvatarSpec,
  type BotRecord,
  type ExodusHostPort,
  type LatestPreview,
  type RoomMember,
  type RoomRecord,
  type SessionBinding,
} from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { OrbActivityState, OrbAttentionState } from '../orb/orb-appearance.ts'
import { RoomOrbCluster, type ClusterMember } from '../orb/room-orb-cluster.tsx'
import type { RouteKind } from '../shell/route-state.ts'
import { ExodusWordmark } from './exodus-wordmark.tsx'
import { RailCreateMenu } from './rail-create-menu.tsx'
import { RailFluidTooltip, useRailFluidTooltip } from './rail-fluid-tooltip.tsx'
import { RailFooter } from './rail-footer.tsx'
import { RailHero } from './rail-hero.tsx'
import { useFrozenFlipOrder } from './rail-reorder.ts'
import { RailRow } from './rail-row.tsx'
import { RailSeek } from './rail-search-overlay.tsx'
import { useReducedMotion } from './spring.ts'

export type RailRuntimeStatus = {
  readonly activity: OrbActivityState
  readonly attention: OrbAttentionState
}

export function LeftRail({
  hostPort,
  bots,
  primaryBotId,
  userDisplayName,
  userAvatarSpec,
  bindings,
  rooms,
  roomMembers,
  alerts,
  latestPreviews,
  botActivity,
  activeRoute,
  activeTargetId,
  collapsed,
  searchOpen,
  searchFocusNonce = 0,
  onSearchOpenChange,
  onToggleCollapse,
  onSelectBot,
  onSelectRoom,
  onOpenQuickCreate,
  onOpenImport,
  onSelectProfile,
  onSelectSettings,
}: {
  readonly hostPort: ExodusHostPort
  readonly bots: readonly BotRecord[]
  readonly primaryBotId: string | null
  readonly userDisplayName?: string | null | undefined
  readonly userAvatarSpec?: AvatarSpec | null | undefined
  readonly bindings: readonly SessionBinding[]
  readonly rooms: readonly RoomRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly alerts: Readonly<Record<string, AlertCounts>>
  readonly latestPreviews: readonly LatestPreview[]
  readonly botActivity?: Readonly<Record<string, RailRuntimeStatus>> | undefined
  readonly activeRoute: RouteKind
  readonly activeTargetId: string | null
  readonly collapsed: boolean
  readonly searchOpen: boolean
  readonly searchFocusNonce?: number
  readonly onSearchOpenChange: (open: boolean) => void
  readonly onToggleCollapse: () => void
  readonly onSelectBot: (botId: string, anchorMessageId?: string) => void
  readonly onSelectRoom: (roomId: string, anchorMessageId?: string) => void
  readonly onOpenQuickCreate: (triggerEl: HTMLElement | null, kind?: 'bot' | 'room', initialBotId?: string) => void
  readonly onOpenImport: (triggerEl: HTMLElement | null) => void
  readonly onSelectProfile: () => void
  readonly onSelectSettings: () => void
}) {
  const railRef = useRef<HTMLElement>(null)
  const topActionsRef = useRef<HTMLDivElement>(null)

  const reducedMotion = useReducedMotion()
  const [seekExpandedWidth, setSeekExpandedWidth] = useState(232)
  const [roomDropOver, setRoomDropOver] = useState(false)

  useLayoutEffect(() => {
    const header = topActionsRef.current
    if (!header || collapsed) return
    const measure = () => {
      /* Expand strictly inside the rail header bounds: left 16px to right 16px. */
      const inner = Math.round(header.clientWidth - 32)
      if (inner >= 120) setSeekExpandedWidth(inner)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [collapsed])

  const tip = useRailFluidTooltip(railRef, collapsed)
  const showFluidTip = tip.show
  const hideFluidTip = tip.hide

  useEffect(() => {
    if (searchOpen) hideFluidTip()
  }, [searchOpen, hideFluidTip])

  const activeBots = useMemo(
    () => bots.filter(b => b.lifecycleState === 'active' || b.lifecycleState === 'archiving_pending'),
    [bots],
  )
  const primaryBot = useMemo(
    () => activeBots.find(b => b.botId === primaryBotId) ?? activeBots[0] ?? null,
    [activeBots, primaryBotId],
  )

  const previewMap = useMemo(() => {
    const map = new Map<string, LatestPreview>()
    for (const p of latestPreviews) map.set(`${p.scopeKind}:${p.scopeId}`, p)
    return map
  }, [latestPreviews])

  const mainBindingByBot = useMemo(() => {
    const map = new Map<string, SessionBinding>()
    for (const b of bindings) {
      if (b.kind === 'bot_main' && b.botId && b.status === 'active') map.set(b.botId, b)
    }
    return map
  }, [bindings])

  const sortedRooms = useMemo(() => {
    return rooms
      .filter(r => r.lifecycleState === 'active')
      .map(room => {
        const preview = previewMap.get(`room:${room.roomId}`)
        return {
          key: room.roomId,
          room,
          excerpt: preview?.excerpt ?? '',
          previewTime: preview?.updatedAt ?? null,
          sortTime: preview?.updatedAt ?? room.updatedAt,
          alerts: alerts[`room:${room.roomId}`] ?? alerts[room.roomId] ?? EMPTY_ALERT_COUNTS,
        }
      })
      .sort((a, b) => b.sortTime - a.sortTime || a.room.roomId.localeCompare(b.room.roomId))
  }, [rooms, previewMap, alerts])

  const sortedSecondaryBots = useMemo(() => {
    return activeBots
      .filter(b => b.botId !== primaryBot?.botId)
      .map(bot => {
        const binding = mainBindingByBot.get(bot.botId)
        const preview = binding ? previewMap.get(`binding:${binding.bindingId}`) : undefined
        const alertKey = binding ? binding.bindingId : bot.botId
        return {
          key: bot.botId,
          bot,
          excerpt: preview?.excerpt ?? '',
          previewTime: preview?.updatedAt ?? null,
          sortTime: preview?.updatedAt ?? bot.updatedAt,
          alerts: alerts[alertKey] ?? alerts[bot.botId] ?? EMPTY_ALERT_COUNTS,
        }
      })
      .sort((a, b) => b.sortTime - a.sortTime || a.bot.botId.localeCompare(b.bot.botId))
  }, [activeBots, primaryBot, mainBindingByBot, previewMap, alerts])

  const roomFlip = useFrozenFlipOrder(sortedRooms)
  const botFlip = useFrozenFlipOrder(sortedSecondaryBots)
  const botMap = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])

  const buildCluster = (room: RoomRecord): { coordinator: ClusterMember | null; members: ClusterMember[] } => {
    const memberIds = roomMembers
      .filter(m => m.roomId === room.roomId && m.status === 'active')
      .map(m => m.botId)
    const toMember = (botId: string): ClusterMember | null => {
      const b = botMap.get(botId)
      if (!b) return null
      const status = botActivity?.[b.botId]
      return {
        botId: b.botId,
        name: b.name,
        avatarSpec: b.avatarSpec,
        lifecycle: b.lifecycleState,
        readiness: b.readinessState,
        activity: status?.activity,
        attention: status?.attention,
      }
    }
    const members = memberIds.map(toMember).filter((m): m is ClusterMember => m !== null)
    const coordinator = room.coordinatorBotId ? toMember(room.coordinatorBotId) : null
    return { coordinator, members }
  }

  const primaryBinding = primaryBot ? mainBindingByBot.get(primaryBot.botId) : undefined
  const primaryAlerts = primaryBot
    ? (alerts[primaryBinding?.bindingId ?? primaryBot.botId] ?? alerts[primaryBot.botId] ?? EMPTY_ALERT_COUNTS)
    : EMPTY_ALERT_COUNTS
  const primaryStatus = primaryBot ? botActivity?.[primaryBot.botId] : undefined
  const rowAvatarSize = 32

  return (
    <aside
      ref={railRef}
      className="ex-rail"
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label="工作区导航"
    >
      <div
        ref={topActionsRef}
        className="ex-rail__top-actions"
        data-search-open={searchOpen ? 'true' : 'false'}
      >
        {!collapsed && <ExodusWordmark hidden={searchOpen} />}

        <div className="ex-rail__top-spacer" aria-hidden="true" />

        <div className="ex-rail__top-controls">
          <RailSeek
            open={searchOpen}
            focusNonce={searchFocusNonce}
            collapsed={collapsed}
            openWidth={seekExpandedWidth}
            reducedMotion={reducedMotion}
            hostPort={hostPort}
            bots={bots}
            rooms={rooms}
            onOpenChange={onSearchOpenChange}
            onNavigateBot={onSelectBot}
            onNavigateRoom={onSelectRoom}
            onTipEnter={showFluidTip}
            onTipLeave={hideFluidTip}
          />

          <div className="ex-rail__top-secondary">
            <RailCreateMenu
              collapsed={collapsed}
              reducedMotion={reducedMotion}
              forceClose={searchOpen}
              onOpenQuickCreate={onOpenQuickCreate}
              onOpenImport={onOpenImport}
              onTipEnter={showFluidTip}
              onTipLeave={hideFluidTip}
            />

            <button
              type="button"
              className="ex-rail__icon-btn"
              aria-label={collapsed ? '展开左栏' : '收起左栏'}
              onClick={onToggleCollapse}
              onPointerEnter={collapsed ? e => showFluidTip(e.currentTarget, '展开左栏') : undefined}
              onPointerLeave={collapsed ? hideFluidTip : undefined}
              onFocus={collapsed ? e => showFluidTip(e.currentTarget, '展开左栏') : undefined}
              onBlur={collapsed ? hideFluidTip : undefined}
            >
              {collapsed
                ? <PanelLeftOpen size={16} strokeWidth={1.5} />
                : <PanelLeftClose size={16} strokeWidth={1.5} />}
            </button>
          </div>
        </div>
      </div>

      {primaryBot && (
        <RailHero
          bot={primaryBot}
          status={primaryStatus}
          alerts={primaryAlerts}
          selected={activeRoute === 'bot' && activeTargetId === primaryBot.botId}
          collapsed={collapsed}
          onSelect={() => onSelectBot(primaryBot.botId)}
          onTipEnter={showFluidTip}
          onTipLeave={hideFluidTip}
        />
      )}

      <div className="ex-rail__scroll" onScroll={collapsed ? hideFluidTip : undefined}>
        {(roomFlip.orderedItems.length > 0 || !collapsed) && (
          <section aria-label="Room">
            <div className="ex-rail__section-head">
              <span className={collapsed ? 'ex-sr-only' : undefined}>群聊协作</span>
            </div>
            {roomFlip.orderedItems.length > 0 ? (
              <div
                className="ex-rail__list"
                data-rail-section="rooms"
                data-reorder-frozen={roomFlip.isFrozen ? 'true' : 'false'}
                onPointerEnter={roomFlip.onInteractionEnter}
                onPointerLeave={roomFlip.onInteractionLeave}
                onFocus={roomFlip.onInteractionEnter}
                onBlur={roomFlip.onInteractionLeave}
              >
                {roomFlip.orderedItems.map(item => {
                  const cluster = buildCluster(item.room)
                  return (
                    <RailRow
                      key={item.key}
                      itemKey={`room:${item.key}`}
                      rowRef={roomFlip.registerRowRef(item.key)}
                      name={item.room.name}
                      excerpt={item.excerpt}
                      updatedAt={item.previewTime}
                      avatar={(
                        <RoomOrbCluster
                          coordinator={cluster.coordinator}
                          members={cluster.members}
                          size={rowAvatarSize}
                          compact
                          roomName={item.room.name}
                        />
                      )}
                      alerts={item.alerts}
                      selected={activeRoute === 'room' && activeTargetId === item.room.roomId}
                      collapsed={collapsed}
                      onSelect={() => onSelectRoom(item.room.roomId)}
                      onTipEnter={showFluidTip}
                      onTipLeave={hideFluidTip}
                    />
                  )
                })}
              </div>
            ) : !collapsed ? (
              <div className="ex-rail__list" data-rail-section="rooms">
                <button
                  type="button"
                  className="ex-rail__room-drop-slot"
                  data-action="rail-create-room"
                  data-drag-over={roomDropOver ? 'true' : 'false'}
                  onClick={e => onOpenQuickCreate(e.currentTarget, 'room')}
                  onDragOver={e => {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    if (!roomDropOver) setRoomDropOver(true)
                  }}
                  onDragLeave={() => setRoomDropOver(false)}
                  onDrop={e => {
                    e.preventDefault()
                    setRoomDropOver(false)
                    const draggedId = e.dataTransfer.getData('application/x-exodus-bot-id')
                      || e.dataTransfer.getData('text/plain')
                    const validBotId = draggedId && activeBots.some(b => b.botId === draggedId) ? draggedId : undefined
                    onOpenQuickCreate(e.currentTarget, 'room', validBotId)
                  }}
                >
                  将 Bot 拖到这里，或点击新建群聊
                </button>
              </div>
            ) : null}
          </section>
        )}

        {botFlip.orderedItems.length > 0 && (
          <section aria-label="Bot">
            <div className="ex-rail__section-head">
              <span className={collapsed ? 'ex-sr-only' : undefined}>成员</span>
            </div>
            <div
              className="ex-rail__list"
              data-rail-section="bots"
              data-reorder-frozen={botFlip.isFrozen ? 'true' : 'false'}
              onPointerEnter={botFlip.onInteractionEnter}
              onPointerLeave={botFlip.onInteractionLeave}
              onFocus={botFlip.onInteractionEnter}
              onBlur={botFlip.onInteractionLeave}
            >
              {botFlip.orderedItems.map(item => {
                const status = botActivity?.[item.bot.botId]
                const isUnready = item.bot.readinessState !== 'ready'
                return (
                  <RailRow
                    key={item.key}
                    itemKey={`bot:${item.key}`}
                    dragBotId={item.bot.botId}
                    rowRef={botFlip.registerRowRef(item.key)}
                    name={item.bot.name}
                    excerpt={item.excerpt}
                    unready={isUnready}
                    updatedAt={item.previewTime}
                    runtimeStatus={status}
                    avatar={(
                      <BotOrb
                        botId={item.bot.botId}
                        name={item.bot.name}
                        avatarSpec={item.bot.avatarSpec}
                        lifecycle={item.bot.lifecycleState}
                        readiness={item.bot.readinessState}
                        activity={status?.activity}
                        attention={status?.attention}
                        size={rowAvatarSize}
                      />
                    )}
                    alerts={item.alerts}
                    selected={activeRoute === 'bot' && activeTargetId === item.bot.botId}
                    collapsed={collapsed}
                    onSelect={() => onSelectBot(item.bot.botId)}
                    onTipEnter={showFluidTip}
                    onTipLeave={hideFluidTip}
                  />
                )
              })}
            </div>
          </section>
        )}
      </div>

      <RailFooter
        activeRoute={activeRoute}
        collapsed={collapsed}
        displayName={userDisplayName?.trim() || '使用者'}
        userAvatarSpec={userAvatarSpec ?? null}
        onSelectProfile={onSelectProfile}
        onSelectSettings={onSelectSettings}
        onTipEnter={showFluidTip}
        onTipLeave={hideFluidTip}
      />

      {collapsed && <RailFluidTooltip state={tip.state} />}
    </aside>
  )
}
