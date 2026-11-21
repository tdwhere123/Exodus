import type { ReactNode } from 'react'
import type { AlertCounts } from '@exodus/protocol'
import type { RailRuntimeStatus } from './left-rail.tsx'
import { RailBadges } from './rail-badges.tsx'

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function formatRelativeTime(timestampMs: number | null | undefined): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return ''
  const date = new Date(timestampMs)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000)

  if (diffDays === 0) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  }
  if (diffDays === 1) return '昨天'
  if (diffDays > 1 && diffDays < 7) {
    return WEEKDAY_LABELS[date.getDay()] ?? ''
  }
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`
}

function resolveRowMeta(
  updatedAt: number | null | undefined,
  runtimeStatus: RailRuntimeStatus | undefined,
): { readonly label: string; readonly tone: 'default' | 'running' | 'thinking' } {
  if (runtimeStatus?.activity === 'thinking') {
    return { label: '思考中', tone: 'thinking' }
  }
  if (runtimeStatus?.activity === 'running') {
    return { label: '运行中', tone: 'running' }
  }
  return { label: formatRelativeTime(updatedAt), tone: 'default' }
}

function summarizeAlerts(alerts: AlertCounts): string | undefined {
  if (alerts.unreadMessageState > 0) {
    return `${alerts.unreadMessageState > 99 ? '99+' : alerts.unreadMessageState} 未读`
  }
  if (alerts.actionRequiredCount > 0) return '待确认'
  if (alerts.workPendingReview > 0) return '待查看'
  return undefined
}

export function RailRow({
  itemKey,
  name,
  excerpt,
  unready = false,
  dragBotId,
  updatedAt,
  runtimeStatus,
  avatar,
  alerts,
  selected,
  collapsed,
  onSelect,
  rowRef,
  onTipEnter,
  onTipLeave,
}: {
  readonly itemKey: string
  readonly name: string
  readonly excerpt: string
  readonly unready?: boolean | undefined
  readonly dragBotId?: string | undefined
  readonly updatedAt?: number | null
  readonly runtimeStatus?: RailRuntimeStatus | undefined
  readonly avatar: ReactNode
  readonly alerts: AlertCounts
  readonly selected: boolean
  readonly collapsed: boolean
  readonly onSelect: () => void
  readonly rowRef?: (el: HTMLElement | null) => void
  readonly onTipEnter?: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave?: () => void
}) {
  const tipMeta = summarizeAlerts(alerts)
  const hasUnread = alerts.unreadMessageState > 0
  const meta = resolveRowMeta(updatedAt, runtimeStatus)

  return (
    <button
      ref={rowRef}
      type="button"
      className="ex-rail__row"
      aria-current={selected ? 'page' : undefined}
      aria-label={collapsed ? name : undefined}
      data-rail-item={itemKey}
      data-unread={hasUnread ? 'true' : 'false'}
      draggable={!collapsed && Boolean(dragBotId)}
      onDragStart={!collapsed && dragBotId ? event => {
        event.dataTransfer.setData('application/x-exodus-bot-id', dragBotId)
        event.dataTransfer.setData('text/plain', dragBotId)
        event.dataTransfer.effectAllowed = 'copy'
      } : undefined}
      onClick={onSelect}
      onPointerEnter={collapsed ? e => onTipEnter?.(e.currentTarget, name, tipMeta) : undefined}
      onPointerLeave={collapsed ? () => onTipLeave?.() : undefined}
      onFocus={collapsed ? e => onTipEnter?.(e.currentTarget, name, tipMeta) : undefined}
      onBlur={collapsed ? () => onTipLeave?.() : undefined}
    >
      <span className="ex-rail__avatar-slot">
        {avatar}
        {collapsed && hasUnread && (
          <span className="ex-rail__collapsed-pip" aria-hidden="true" />
        )}
      </span>
      {!collapsed && (
        <div className="ex-rail__row-body">
          <div className="ex-rail__row-top">
            <span className="ex-rail__row-name">{name}</span>
            {meta.label && (
              <span className="ex-rail__row-meta" data-tone={meta.tone}>
                {meta.label}
              </span>
            )}
          </div>
          <div className="ex-rail__row-bottom">
            <span className="ex-rail__row-excerpt" data-unready={unready ? 'true' : undefined}>
              {unready ? (
                <>
                  <span className="ex-rail__unready-dot" aria-hidden="true" />
                  <span>待连接模型</span>
                </>
              ) : (excerpt || '轻点开始对话')}
            </span>
            <span className="ex-rail__badge-slot">
              <RailBadges alerts={alerts} />
            </span>
          </div>
        </div>
      )}
    </button>
  )
}
