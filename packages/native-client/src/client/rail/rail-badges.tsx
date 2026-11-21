import type { AlertCounts } from '@exodus/protocol'
import { RollingNumber } from '../theme/rolling-number.tsx'

export function RailBadges({
  alerts,
  compact = false,
}: {
  readonly alerts: AlertCounts
  readonly compact?: boolean
}) {
  const unread = alerts.unreadMessageState
  const hasAny = unread > 0 || alerts.actionRequiredCount > 0 || alerts.workPendingReview > 0
  if (!hasAny) return null

  return (
    <span className="ex-rail__badges" data-compact={compact ? 'true' : 'false'}>
      {unread > 0 && (
        <span
          className="ex-badge-unread"
          data-badge="unread"
          aria-label={`未读正式消息 ${unread} 条`}
        >
          <RollingNumber value={unread} maxDisplay={99} className="ex-badge-unread__digit" />
        </span>
      )}
      {alerts.actionRequiredCount > 0 && (
        <span
          className="ex-badge-action"
          data-badge="action-required"
          role="img"
          aria-label="待确认"
          title="待确认"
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
