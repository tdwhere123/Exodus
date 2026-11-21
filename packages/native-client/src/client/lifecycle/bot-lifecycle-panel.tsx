import { useEffect, useRef, useState } from 'react'
import type { BotRecord, ExodusHostPort, LifecycleOp, LifecycleOpKind } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { formatModelDisplayName } from '../shell/model-label.ts'
import { usePresence } from '../shell/use-presence.ts'
import { ArchiveHandoverWizard } from './archive-handover-wizard.tsx'
import { lifecycleOpStatus, restoreNotice } from './lifecycle-impact-model.ts'
import { LifecycleOpProgress } from './lifecycle-op-progress.tsx'
import { PermanentDeleteDialog } from './permanent-delete-dialog.tsx'
import { useLifecycleFinalizations, useLifecycleOp } from './use-lifecycle-op.ts'

const progressLabels = {
  pending: '清理中', retry: '部分失败', unwired: '部分未接线', completed: '清理完成',
} as const

type RowProps = {
  readonly bot: BotRecord
  readonly primary: boolean
  readonly focused: boolean
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
  readonly finalizedSeq: number
}

export function BotLifecyclePanel({ bots, primaryBotId, hostPort, lifecycleFocusBotId, onRefreshHost }: {
  readonly bots: readonly BotRecord[]
  readonly primaryBotId: string | null
  readonly hostPort: ExodusHostPort
  readonly lifecycleFocusBotId: string | null
  readonly onRefreshHost: () => Promise<void>
}) {
  const finalized = useLifecycleFinalizations(hostPort, bots.length > 0)
  return (
    <section className="ex-view-section">
      <div className="ex-view-section__head">
        <h2 className="ex-section-title">Bot 生命周期管理</h2>
        <ProvenanceRibbon dataSource={hostPort.dataSource} label="生命周期预览" />
      </div>
      <div className="ex-editorial-list">
        {bots.map(bot => (
          <LifecycleRow key={bot.botId} bot={bot} primary={bot.botId === primaryBotId}
            focused={bot.botId === lifecycleFocusBotId} hostPort={hostPort} onRefreshHost={onRefreshHost}
            finalizedSeq={finalized.get(bot.botId) ?? 0} />
        ))}
      </div>
    </section>
  )
}

function LifecycleRow({ bot, primary, focused, hostPort, onRefreshHost, finalizedSeq }: RowProps) {
  const row = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState<{ kind: 'archive' | 'permanent_delete', bot: BotRecord } | null>(null)
  const lastSelectedRef = useRef<{ kind: 'archive' | 'permanent_delete', bot: BotRecord } | null>(null)
  if (selected) lastSelectedRef.current = selected
  const dialogPresence = usePresence(Boolean(selected), 150)
  const renderedDialog = selected ?? lastSelectedRef.current
  const [running, setRunning] = useState<LifecycleOpKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const deleted = bot.lifecycleState === 'deleted_tombstone'
  const archiving = bot.lifecycleState === 'archiving_pending'
  const archived = bot.lifecycleState === 'archived'
  const opKind = running ?? (deleted ? 'permanent_delete' : archiving || archived ? 'archive' : null)
  const { op, error: receiptError, publish } = useLifecycleOp(hostPort, bot.botId, opKind, running !== null, bot.version, finalizedSeq)
  const status = lifecycleOpStatus(op)
  const showProgress = deleted || archiving || (archived && status === 'retry') || running === 'permanent_delete' || running === 'archive'

  useEffect(() => { if (focused) row.current?.focus() }, [focused])
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (selected && !el.open) el.showModal()
  }, [selected, dialogPresence.mounted])
  useEffect(() => {
    if (!dialogPresence.mounted && dialog.current?.open) {
      dialog.current.close()
    }
  }, [dialogPresence.mounted])

  function close() {
    setSelected(null)
    if (document.activeElement === document.body) row.current?.focus()
  }

  async function execute(kind: LifecycleOpKind, action: () => Promise<LifecycleOp>) {
    setRunning(kind)
    setError(null)
    try {
      const receipt = await action()
      publish(receipt)
      return receipt
    } finally {
      try { await onRefreshHost() } finally { setRunning(null) }
    }
  }

  function retry() {
    if (!op || op.kind === 'restore') return
    const command = { botId: bot.botId, successorPrimaryBotId: null, expectedVersion: bot.version }
    const action = op.kind === 'permanent_delete'
      ? () => hostPort.request('permanentlyDelete', { ...command, confirmed: true })
      : () => hostPort.request('archive', command)
    void execute(op.kind, action).catch(reason => setError(String(reason?.message ?? reason)))
  }

  function restore() {
    void execute('restore', () => hostPort.request('restore', { botId: bot.botId, expectedVersion: bot.version }))
      .catch(reason => setError(String(reason?.message ?? reason)))
  }

  const subtitle = deleted
    ? '独占私有数据已进入清理流程，Room 共享发言保留为「已删除」'
    : archiving
      ? '正在移交职责并冻结新任务派发'
      : archived
        ? '已归档 · 保留历史记录，随时可恢复'
        : bot.defaultModelId
          ? formatModelDisplayName(bot.defaultModelId)
          : '未连接默认模型'

  const progress = showProgress && <LifecycleOpProgress op={op} error={receiptError} busy={running !== null} onRetry={retry} />
  return (
    <div className="ex-editorial-row ex-lifecycle-row" ref={row} tabIndex={-1} data-lifecycle-bot={bot.botId}>
      <div className="ex-editorial-row__bar ex-lifecycle-row__bar">
        <div className="ex-editorial-row__lead">
          <BotOrb botId={bot.botId} name={deleted ? '已删除' : bot.name} avatarSpec={bot.avatarSpec}
            lifecycle={bot.lifecycleState} readiness={bot.readinessState} size={36} />
          <div className="ex-editorial-row__text">
            <div className="ex-editorial-row__title-line">
              <span className="ex-ui-label">{deleted ? `已删除 · ${receiptError && !op ? '进度暂不可读' : progressLabels[status]}` : bot.name}</span>
              {primary && <span className="ex-editorial-row__tag">主 Bot</span>}
              {archived && <span className="ex-editorial-row__tag ex-editorial-row__tag--muted">已归档</span>}
              {archiving && <span className="ex-editorial-row__tag ex-editorial-row__tag--muted">归档中</span>}
            </div>
            <span className="ex-meta-text ex-lifecycle-row__sub">{subtitle}</span>
          </div>
        </div>
        {!deleted && !archiving && (
          <div className="ex-editorial-row__actions">
            {archived ? (
              <button type="button" className="ex-btn ex-btn--secondary" disabled={running !== null} onClick={restore}>恢复</button>
            ) : (
              <button type="button" className="ex-btn ex-btn--secondary" disabled={running !== null}
                onClick={() => setSelected({ kind: 'archive', bot })}>归档</button>
            )}
            <button type="button" className="ex-btn ex-btn--ghost ex-lifecycle-delete" disabled={running !== null}
              onClick={() => setSelected({ kind: 'permanent_delete', bot })}>永久删除</button>
          </div>
        )}
      </div>
      {archived && <p className="ex-meta-text ex-lifecycle-row__note">{restoreNotice}</p>}
      {error && <p className="ex-profile-editor__error ex-lifecycle-row__note" role="alert">{error}</p>}
      {!selected && progress}
      {dialogPresence.mounted && renderedDialog && (
        <dialog
          className="ex-lifecycle-dialog ex-morph ex-presence ex-presence--dialog"
          ref={dialog}
          aria-labelledby="ex-lifecycle-title"
          data-presence={dialogPresence.phase}
          onCancel={event => {
            event.preventDefault()
            if (!event.currentTarget.querySelector('[data-lifecycle-submitting]')) close()
          }}
        >
          {renderedDialog.kind === 'archive' ? (
            <ArchiveHandoverWizard bot={renderedDialog.bot} hostPort={hostPort} onClose={close} progress={progress}
              onArchive={request => execute('archive', () => hostPort.request('archive', request))} />
          ) : (
            <PermanentDeleteDialog bot={renderedDialog.bot} hostPort={hostPort} onClose={close} progress={progress}
              onDelete={request => execute('permanent_delete', () => hostPort.request('permanentlyDelete', request))} />
          )}
        </dialog>
      )}
    </div>
  )
}
