import { Star } from 'lucide-react'
import type { AlertCounts, BotRecord } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { RailRuntimeStatus } from './left-rail.tsx'
import { RailBadges } from './rail-badges.tsx'

export function RailHero({
  bot,
  status,
  alerts,
  selected,
  collapsed,
  onSelect,
  onTipEnter,
  onTipLeave,
}: {
  readonly bot: BotRecord
  readonly status?: RailRuntimeStatus | undefined
  readonly alerts: AlertCounts
  readonly selected: boolean
  readonly collapsed: boolean
  readonly onSelect: () => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  const hasUnread = alerts.unreadMessageState > 0
  const hasAnyBadge = hasUnread || alerts.actionRequiredCount > 0 || alerts.workPendingReview > 0
  const tipMeta = hasUnread ? `${alerts.unreadMessageState > 99 ? '99+' : alerts.unreadMessageState} 未读` : '主 Bot'

  return (
    <div className="ex-rail-hero" data-primary-pin="true" data-collapsed={collapsed ? 'true' : 'false'}>
      <button
        type="button"
        className="ex-rail-hero__btn"
        data-rail-item={`bot:${bot.botId}`}
        aria-current={selected ? 'page' : undefined}
        aria-label={`${bot.name} · 主 Bot`}
        draggable={!collapsed}
        onDragStart={!collapsed ? event => {
          event.dataTransfer.setData('application/x-exodus-bot-id', bot.botId)
          event.dataTransfer.setData('text/plain', bot.botId)
          event.dataTransfer.effectAllowed = 'copy'
        } : undefined}
        onClick={onSelect}
        onPointerEnter={collapsed ? e => onTipEnter(e.currentTarget, bot.name, tipMeta) : undefined}
        onPointerLeave={collapsed ? onTipLeave : undefined}
        onFocus={collapsed ? e => onTipEnter(e.currentTarget, bot.name, tipMeta) : undefined}
        onBlur={collapsed ? onTipLeave : undefined}
      >
        <span className="ex-rail-hero__orb-wrap">
          <BotOrb
            botId={bot.botId}
            name={bot.name}
            avatarSpec={bot.avatarSpec}
            lifecycle={bot.lifecycleState}
            readiness={bot.readinessState}
            activity={status?.activity}
            attention={status?.attention}
            size={collapsed ? 36 : 48}
          />
          <span className="ex-rail-hero__star" aria-hidden="true">
            <Star size={collapsed ? 7 : 8} strokeWidth={1.75} fill="currentColor" />
          </span>
          {!collapsed && hasAnyBadge && (
            <span className="ex-rail-hero__badges">
              <RailBadges alerts={alerts} compact />
            </span>
          )}
          {collapsed && hasUnread && (
            <span className="ex-rail__collapsed-pip" aria-hidden="true" />
          )}
        </span>

        {!collapsed && (
          <span className="ex-rail-hero__label">
            <span className="ex-rail-hero__name">{bot.name}</span>
            {bot.readinessState !== 'ready' && (
              <span className="ex-rail-hero__unready">
                <span className="ex-rail__unready-dot" aria-hidden="true" />
                <span>待连接模型</span>
              </span>
            )}
          </span>
        )}
      </button>
    </div>
  )
}
