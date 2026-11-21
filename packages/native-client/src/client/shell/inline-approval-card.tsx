import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { ActionRequiredItem } from '@exodus/protocol'
import {
  ActionRequiredList,
  formatActionSummary,
  type RespondActionInput,
} from './action-required-list.tsx'

export function InlineApprovalStack({
  items,
  pendingIds,
  onRespond,
}: {
  readonly items: readonly ActionRequiredItem[]
  readonly pendingIds: ReadonlySet<string>
  readonly onRespond?: ((input: RespondActionInput) => Promise<void>) | undefined
}) {
  const pendingItems = items.filter(item => item.status === 'pending')
  if (!onRespond || pendingItems.length === 0) return null

  return (
    <div className="ex-inline-approval-stack" data-inline-approvals="true">
      {pendingItems.map(item => (
        <InlineApprovalCard
          key={item.actionId}
          item={item}
          processing={pendingIds.has(item.actionId)}
          pendingIds={pendingIds}
          onRespond={onRespond}
        />
      ))}
    </div>
  )
}

function InlineApprovalCard({
  item,
  processing,
  pendingIds,
  onRespond,
}: {
  readonly item: ActionRequiredItem
  readonly processing: boolean
  readonly pendingIds: ReadonlySet<string>
  readonly onRespond: (input: RespondActionInput) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)

  const handleDecision = (decision: 'allow' | 'deny') => {
    setError(null)
    void onRespond({
      actionId: item.actionId,
      expectedVersion: item.version,
      expectedAttemptEpoch: item.attemptEpoch,
      decision,
    }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
  }

  return (
    <section
      className="ex-inline-approval"
      data-inline-approval={item.actionId}
      data-action-status={item.status}
      aria-label="工具执行确认"
      role="region"
    >
      <div className="ex-inline-approval__head">
        <ShieldAlert size={16} strokeWidth={1.5} className="ex-inline-approval__icon" aria-hidden="true" />
        <div className="ex-inline-approval__body">
          <span className="ex-inline-approval__eyebrow">等待确认</span>
          <span className="ex-inline-approval__summary">{formatActionSummary(item.summary)}</span>
        </div>
      </div>

      {item.kind === 'native_approval' ? (
        <div className="ex-inline-approval__actions">
          <button
            type="button"
            className="ex-btn ex-btn--primary"
            data-action="inline-approve"
            data-decision="allow"
            disabled={processing}
            onClick={() => handleDecision('allow')}
          >
            {processing ? '处理中…' : '允许执行'}
          </button>
          <button
            type="button"
            className="ex-btn ex-btn--secondary"
            data-action="inline-deny"
            data-decision="deny"
            disabled={processing}
            onClick={() => handleDecision('deny')}
          >
            拒绝
          </button>
        </div>
      ) : (
        <ActionRequiredList
          scope={{}}
          items={[item]}
          pendingIds={pendingIds}
          onRespond={onRespond}
        />
      )}

      {error && <p className="ex-inline-approval__error" role="alert">{error}</p>}
    </section>
  )
}
