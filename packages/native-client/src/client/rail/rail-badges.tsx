import { useEffect, useRef, useState } from 'react'
import type { AlertCounts } from '@exodus/protocol'

export function RailBadges({
  alerts,
  compact = false,
}: {
  readonly alerts: AlertCounts
  readonly compact?: boolean
}) {
  const unread = alerts.unreadMessageState
  const prevUnreadRef = useRef(unread)
  const [roll, setRoll] = useState<{
    readonly dir: 'init' | 'up' | 'down'
    readonly pulse: number
  }>({ dir: 'init', pulse: 0 })

  useEffect(() => {
    const prev = prevUnreadRef.current
    if (prev === unread) return
    prevUnreadRef.current = unread
    if (unread <= 0) return
    setRoll(current => ({
      dir: prev <= 0 ? 'init' : unread > prev ? 'up' : 'down',
      pulse: current.pulse + 1,
    }))
  }, [unread])

  const hasAny = unread > 0 || alerts.actionRequiredCount > 0 || alerts.workPendingReview > 0
  if (!hasAny) return null

  const displayUnread = unread > 99 ? '99+' : String(unread)

  return (
    <span className="ex-rail__badges" data-compact={compact ? 'true' : 'false'}>
      {unread > 0 && (
        <span
          key={roll.pulse}
          className="ex-badge-unread"
          data-badge="unread"
          data-roll={roll.dir}
          aria-label={`未读正式消息 ${unread} 条`}
        >
          <span className="ex-badge-unread__digit">{displayUnread}</span>
        </span>
      )}
      {alerts.actionRequiredCount > 0 && (
        <span
          className="ex-badge-action"
          data-badge="action-required"
          role="img"
          aria-label={`待你处理 ${alerts.actionRequiredCount} 项`}
          title={`待你处理 ${alerts.actionRequiredCount} 项`}
        />
      )}
      {alerts.workPendingReview > 0 && (
        <span
          className="ex-badge-work"
          data-badge="work-pending"
          role="img"
          aria-label={`工作结果待查看 ${alerts.workPendingReview} 项`}
          title={`工作结果待查看 ${alerts.workPendingReview} 项`}
        />
      )}
    </span>
  )
}
