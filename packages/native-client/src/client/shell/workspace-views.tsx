import { useEffect, useState } from 'react'
import { AlertCircle, Upload } from 'lucide-react'
import {
  type BotRecord, type ExodusHostPort,
  type ImportBatchItemView, type ImportBatchSummary, type ImportBatchView,
  type ImportSurfacePort,
} from '@exodus/protocol'
import { UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { ImportBatchDetail } from '../import/import-batch-detail.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'

const LIFECYCLE_LABELS: Record<BotRecord['lifecycleState'], string> = {
  active: '活跃', archiving_pending: '归档中', archived: '已归档', deleted_tombstone: '已删除',
}

const READINESS_LABELS: Record<BotRecord['readinessState'], string> = {
  ready: '已就绪', credentials_configured: '已配置凭据', identity_created: '仅建身份', model_unavailable: '模型未就绪',
}

export function StatStrip({
  ariaLabel, items,
}: {
  readonly ariaLabel: string
  readonly items: readonly { readonly label: string; readonly value: string | number; readonly suffix?: string }[]
}) {
  return (
    <div className="ex-stat-strip" aria-label={ariaLabel}>
      {items.map(item => (
        <div key={item.label} className="ex-stat-item">
          <span className="ex-meta-text">{item.label}</span>
          <span className="ex-stat-item__value">
            <span className="ex-stat-number">{item.value}</span>
            {item.suffix && <span className="ex-meta-text ex-tabular">{item.suffix}</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

export function SettingsView({
  bots, primaryBotId, wenkaiEnabled, fallbackNotice, hostPort, importPort,
  onToggleWenkai, onOpenImport, onRefreshHost,
}: {
  readonly bots: readonly BotRecord[]
  readonly primaryBotId: string | null
  readonly wenkaiEnabled: boolean
  readonly fallbackNotice: string | null
  readonly hostPort: ExodusHostPort
  readonly importPort: ImportSurfacePort
  readonly onToggleWenkai: (enabled: boolean) => void
  readonly onOpenImport: (trigger: HTMLElement | null) => void
  readonly onRefreshHost: () => Promise<void>
}) {
  const [batches, setBatches] = useState<readonly ImportBatchSummary[]>([])
  const [selectedBatch, setSelectedBatch] = useState<ImportBatchView | null>(null)
  const [selectedBatchItems, setSelectedBatchItems] = useState<readonly ImportBatchItemView[]>([])
  const [importUnavailable, setImportUnavailable] = useState<string | null>(null)
  const [busyBotId, setBusyBotId] = useState<string | null>(null)
  const [lifecycleError, setLifecycleError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void importPort.listBatches().then(async res => {
      if (!active) return
      if (res.status === 'unavailable') {
        setImportUnavailable(res.reason)
        setBatches([])
      } else if (res.status === 'ok') {
        setImportUnavailable(null)
        setBatches(res.value)
        if (res.value[0]) {
          const [detail, items] = await Promise.all([
            importPort.getBatch(res.value[0].batchId),
            importPort.listBatchItems(res.value[0].batchId, null),
          ])
          if (!active) return
          if (detail.status === 'ok') setSelectedBatch(detail.value)
          if (items.status === 'ok') setSelectedBatchItems(items.value.items)
        }
      }
    })
    return () => { active = false }
  }, [importPort])

  const runBotLifecycle = async (bot: BotRecord, action: () => Promise<unknown>) => {
    setBusyBotId(bot.botId)
    setLifecycleError(null)
    try {
      await action()
      await onRefreshHost()
    } catch (reason) {
      setLifecycleError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyBotId(null)
    }
  }

  const handleArchiveBot = (bot: BotRecord) => {
    const nextPrimary = bots.find(b => b.botId !== bot.botId && b.lifecycleState === 'active')?.botId ?? null
    return runBotLifecycle(bot, () => hostPort.request('archive', {
      botId: bot.botId,
      successorPrimaryBotId: bot.botId === primaryBotId ? nextPrimary : null,
      expectedVersion: bot.version,
    }))
  }

  const handleRestoreBot = (bot: BotRecord) =>
    runBotLifecycle(bot, () => hostPort.request('restore', { botId: bot.botId, expectedVersion: bot.version }))

  const managedBots = bots.filter(b => b.lifecycleState !== 'deleted_tombstone')
  const activeCount = managedBots.filter(b => b.lifecycleState === 'active').length
  const archivedCount = managedBots.filter(b => b.lifecycleState === 'archived').length

  return (
    <div className="ex-reading-lane ex-reading-lane--view">
      {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}

      <section className="ex-view-section">
        <div className="ex-view-section__lead">
          <p className="ex-eyebrow">工作区概览</p>
          <h2 className="ex-page-title">排版、导入与生命周期</h2>
        </div>
        <StatStrip
          ariaLabel="工作区计数"
          items={[
            { label: '活跃 Bot', value: activeCount },
            { label: '已归档', value: archivedCount },
            { label: '后台导入批次', value: importUnavailable ? '—' : batches.length },
          ]}
        />
      </section>

      <hr className="ex-ink-divider" />

      <section className="ex-view-section">
        <div className="ex-view-section__head">
          <div className="ex-view-section__lead">
            <h2 className="ex-section-title">历史会话导入与后台批次</h2>
            <p className="ex-meta-text ex-view-section__sub">本地历史记录经审查脱敏后交由 Alaya 独立沉淀，始终保留来源边界。</p>
          </div>
          {importPort.dataSource === 'mock_unwired' && (
            <button type="button" className="ex-btn ex-btn--primary" data-action="settings-open-import" onClick={e => onOpenImport(e.currentTarget)}>
              <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>导入历史会话</span>
            </button>
          )}
        </div>
        {importUnavailable ? (
          <UnwiredNotice
            reason={importUnavailable}
            title="历史导入与批次状态暂未接线"
            detail="当前 Alaya 导入适配层未连接（not_wired）。待接入后可在此扫描、审查并查看后台批次。"
          />
        ) : batches.length > 0 && selectedBatch ? (
          <ImportBatchDetail batch={selectedBatch} items={selectedBatchItems} />
        ) : (
          <p className="ex-meta-text ex-view-section__sub">暂无后台导入批次记录。</p>
        )}
      </section>

      <hr className="ex-ink-divider" />

      <section className="ex-view-section">
        <div className="ex-view-section__lead">
          <h2 className="ex-section-title">排版与阅读</h2>
          <p className="ex-meta-text ex-view-section__sub">所有字体均随本地应用离线打包，正文采用思源黑体与 Inter，数字使用等宽对齐。</p>
        </div>
        <label className="ex-checkbox-row">
          <span className="ex-editorial-row__text">
            <span className="ex-ui-label">启用霞鹜文楷（LXGW WenKai）渲染正文引用块</span>
            <span className="ex-meta-text">将原文摘录与解释评注在视觉上自然区分，关闭后回落为正文黑体。</span>
          </span>
          <input type="checkbox" checked={wenkaiEnabled} onChange={e => onToggleWenkai(e.target.checked)} />
        </label>
        {wenkaiEnabled && (
          <blockquote className="ex-wenkai-quote">「万物静观皆自得。」—— 正文引用块将以霞鹜文楷呈现。</blockquote>
        )}
      </section>

      <hr className="ex-ink-divider" />

      <section className="ex-view-section">
        <div className="ex-view-section__lead">
          <h2 className="ex-section-title">Bot 生命周期管理</h2>
          <p className="ex-meta-text ex-view-section__sub">归档会保留历史对话并可随时恢复，不会删除已归属用户的共享记录。</p>
        </div>
        {lifecycleError && (
          <div className="ex-status-banner ex-status-banner--failed" role="alert">
            <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>{lifecycleError}</span>
          </div>
        )}
        <div className="ex-editorial-list">
          {managedBots.map(bot => (
            <div key={bot.botId} className="ex-editorial-row">
              <div className="ex-editorial-row__bar">
                <div className="ex-editorial-row__lead">
                  <BotOrb botId={bot.botId} name={bot.name} avatarSpec={bot.avatarSpec} lifecycle={bot.lifecycleState} readiness={bot.readinessState} size={28} />
                  <div className="ex-editorial-row__text">
                    <div className="ex-editorial-row__title-line">
                      <span className="ex-ui-label">{bot.name}</span>
                      {bot.botId === primaryBotId && <span className="ex-editorial-row__tag">主 Bot</span>}
                      {bot.lifecycleState === 'archived' && <span className="ex-editorial-row__tag ex-editorial-row__tag--muted">已归档</span>}
                    </div>
                    <span className="ex-mono ex-meta-text">
                      {LIFECYCLE_LABELS[bot.lifecycleState]} · {READINESS_LABELS[bot.readinessState]}
                    </span>
                  </div>
                </div>
                <div className="ex-editorial-row__actions">
                  {bot.lifecycleState === 'archived' ? (
                    <button type="button" className="ex-btn ex-btn--secondary" disabled={busyBotId === bot.botId} onClick={() => void handleRestoreBot(bot)}>恢复</button>
                  ) : (
                    <button type="button" className="ex-btn ex-btn--ghost" disabled={busyBotId === bot.botId} onClick={() => void handleArchiveBot(bot)}>归档</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
