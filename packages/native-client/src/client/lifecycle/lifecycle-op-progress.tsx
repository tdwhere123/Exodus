import type { CleanupItemKind, CleanupItemState, LifecycleOp } from '@exodus/protocol'
import { AlertCircle, Check, CircleHelp, Clock3, Unplug } from 'lucide-react'
import { lifecycleOpStatus } from './lifecycle-impact-model.ts'

const layers: Record<CleanupItemKind, string> = {
  dispatch_barrier: '新任务派发',
  claim_barrier: '会话执行接收',
  dsh_private_session: 'DSH 私有会话',
  dsh_private_attachment: 'DSH 私有附件',
  exodus_private_snapshot: 'Exodus 私有快照',
  exodus_event_redaction: 'Exodus 事件记录',
  alaya_grants: 'Alaya 授权',
  alaya_private_memory: 'Alaya 私有记忆',
  room_coordinator: 'Room 成员与 Coordinator',
  room_pending_delivery: 'Room 待处理投递',
  room_shared_tombstone: 'Room 共享消息 · 已删除',
  running_work: '运行中的工作',
}

const statuses: Record<CleanupItemState, string> = {
  pending: '处理中', completed: '已处理', failed: '失败',
  unwired: '未接线（待后续记忆接入）', unknown_pending_reconcile: '结果待核对',
}

const statusIcons = { pending: Clock3, completed: Check, failed: AlertCircle, unwired: Unplug, unknown_pending_reconcile: CircleHelp }

export function LifecycleOpProgress({ op, error, busy, onRetry }: {
  readonly op: LifecycleOp | null
  readonly error: string | null
  readonly busy: boolean
  readonly onRetry: () => void
}) {
  const status = lifecycleOpStatus(op)
  return (
    <div className="ex-lifecycle-progress" aria-label="分项处理进度" aria-busy={busy || (status === 'pending' && !error)}>
      {error && <p role="alert" className="ex-profile-editor__error">无法读取进度 · {error}</p>}
      {op ? (
        <dl className="ex-lifecycle-progress__items" aria-live="polite">
          {op.items.map(({ kind, state }) => {
            const Icon = statusIcons[state]
            return (
              <div key={kind} data-cleanup-kind={kind} data-cleanup-state={state}>
                <dt>{op.kind === 'archive' && kind === 'room_shared_tombstone' ? 'Room 共享消息' : layers[kind]}</dt>
                <dd><Icon size={14} strokeWidth={1.5} aria-hidden="true" /><span>{statuses[state]}</span></dd>
              </div>
            )
          })}
        </dl>
      ) : !error && <p className="ex-meta-text" role="status">{busy ? '正在等待处理回执' : '正在读取处理进度'}</p>}
      {status === 'retry' && (
        <button type="button" className="ex-btn ex-btn--secondary" disabled={busy} onClick={onRetry}>
          {op?.kind === 'archive' ? '重试归档' : '重试清理'}
        </button>
      )}
    </div>
  )
}
