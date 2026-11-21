import { useEffect, useState } from 'react'
import { ArrowLeft, OctagonAlert, ShieldCheck, Upload } from 'lucide-react'
import {
  type BotRecord, type ExodusHostPort,
  type ImportBatchItemView, type ImportBatchSummary, type ImportBatchView,
  type ImportSurfacePort, type WorkspaceSettings,
} from '@exodus/protocol'
import { UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { ImportBatchDetail } from '../import/import-batch-detail.tsx'
import { BotLifecyclePanel } from '../lifecycle/bot-lifecycle-panel.tsx'
import type { ReturnContext } from './route-state.ts'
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

export type SettingsRoute = {
  readonly lifecycleFocusBotId: string | null
  readonly returnContext: ReturnContext | undefined
  readonly onReturn: () => void
}

export function SettingsView({
  bots, primaryBotId, wenkaiEnabled, fallbackNotice, hostPort, importPort,
  settingsRoute, onToggleWenkai, onOpenImport, onRefreshHost,
}: {
  readonly bots: readonly BotRecord[]
  readonly primaryBotId: string | null
  readonly wenkaiEnabled: boolean
  readonly fallbackNotice: string | null
  readonly hostPort: ExodusHostPort
  readonly importPort: ImportSurfacePort
  readonly settingsRoute: SettingsRoute
  readonly onToggleWenkai: (enabled: boolean) => void
  readonly onOpenImport: (trigger: HTMLElement | null) => void
  readonly onRefreshHost: () => Promise<void>
}) {
  const [batches, setBatches] = useState<readonly ImportBatchSummary[]>([])
  const [selectedBatch, setSelectedBatch] = useState<ImportBatchView | null>(null)
  const [selectedBatchItems, setSelectedBatchItems] = useState<readonly ImportBatchItemView[]>([])
  const [importUnavailable, setImportUnavailable] = useState<string | null>(null)
  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettings | null>(null)
  const [permissionError, setPermissionError] = useState(false)
  const [emergencyBusy, setEmergencyBusy] = useState(false)
  const [emergencyError, setEmergencyError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void hostPort.request('settings', {}).then(
      settings => { if (active) setWorkspaceSettings(settings) },
      () => { if (active) setPermissionError(true) },
    )
    return () => { active = false }
  }, [hostPort])

  const handleToggleEmergencyStop = async (nextActive: boolean) => {
    if (emergencyBusy) return
    setEmergencyBusy(true)
    setEmergencyError(null)
    try {
      const latest = workspaceSettings ?? await hostPort.request('settings', {})
      await hostPort.request('emergencyStop', { active: nextActive, expectedVersion: latest.version })
      const refreshed = await hostPort.request('settings', {})
      setWorkspaceSettings(refreshed)
      await onRefreshHost()
    } catch (reason) {
      setEmergencyError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setEmergencyBusy(false)
    }
  }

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
  const activeCount = bots.filter(b => b.lifecycleState === 'active').length
  const archivedCount = bots.filter(b => b.lifecycleState === 'archived').length

  return (
    <div className="ex-reading-lane ex-reading-lane--view">
      {fallbackNotice && <div className="ex-status-banner ex-status-banner--unknown" role="status">{fallbackNotice}</div>}
      {settingsRoute.returnContext && (
        <div className="ex-settings-back">
          <button type="button" className="ex-back-link" onClick={settingsRoute.onReturn}>
            <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>返回会话</span>
          </button>
        </div>
      )}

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
          <button type="button" className="ex-btn ex-btn--soft-accent" data-action="settings-open-import" onClick={e => onOpenImport(e.currentTarget)}>
            <Upload size={15} strokeWidth={1.5} aria-hidden="true" />
            <span>打开历史会话导入向导</span>
          </button>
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
        <label className="ex-switch-row">
          <span className="ex-editorial-row__text">
            <span className="ex-ui-label">启用霞鹜文楷（LXGW WenKai）渲染正文引用块</span>
            <span className="ex-meta-text">将原文摘录与解释评注在视觉上自然区分，关闭后回落为正文黑体。</span>
          </span>
          <span className="ex-switch">
            <input
              type="checkbox"
              role="switch"
              className="ex-switch__input"
              checked={wenkaiEnabled}
              onChange={e => onToggleWenkai(e.target.checked)}
            />
            <span className="ex-switch__track" aria-hidden="true">
              <span className="ex-switch__thumb" />
            </span>
          </span>
        </label>
        {wenkaiEnabled && (
          <blockquote className="ex-wenkai-quote">「万物静观皆自得。」—— 正文引用块将以霞鹜文楷呈现。</blockquote>
        )}
      </section>

      <hr className="ex-ink-divider" />

      <section className="ex-view-section" aria-label="默认执行权限与全局紧急停止">
        <div className="ex-settings-kv">
          <div className="ex-view-section__lead">
            <h2 className="ex-section-title">默认执行权限</h2>
            <p className="ex-meta-text ex-view-section__sub">写入工作区或越权操作前始终请求确认，由宿主权限网关统一裁决。</p>
          </div>
          <span className="ex-settings-preset-pill" role="status">
            <ShieldCheck size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>
              {workspaceSettings?.permissionPresetRef === 'workspace-write-ask'
                ? '工作区内读写 · 敏感操作需确认'
                : workspaceSettings?.permissionPresetRef ?? (permissionError ? '暂不可读' : '正在读取')}
            </span>
          </span>
        </div>

        <label className="ex-switch-row" data-emergency-stop={workspaceSettings?.globalEmergencyStop ? 'true' : 'false'}>
          <span className="ex-editorial-row__text">
            <span className="ex-ui-label">全局紧急停止</span>
            <span className="ex-meta-text">开启后立即中止所有进行中的自动调度与后台运行，恢复前暂停新建自动执行。</span>
          </span>
          <span className="ex-switch">
            <input
              type="checkbox"
              role="switch"
              className="ex-switch__input"
              aria-label="全局紧急停止"
              checked={Boolean(workspaceSettings?.globalEmergencyStop)}
              disabled={emergencyBusy || (!workspaceSettings && !permissionError)}
              onChange={e => { void handleToggleEmergencyStop(e.target.checked) }}
            />
            <span className="ex-switch__track" aria-hidden="true">
              <span className="ex-switch__thumb" />
            </span>
          </span>
        </label>

        {workspaceSettings?.globalEmergencyStop && (
          <div className="ex-status-banner ex-status-banner--failed" role="status" data-emergency-stop-active="true">
            <OctagonAlert size={16} strokeWidth={1.5} aria-hidden="true" />
            <div className="ex-status-banner__body">
              <div className="ex-ui-label">全局紧急停止已生效</div>
              <p className="ex-meta-text ex-status-banner__desc">所有自动任务与后台调度已暂停；关闭开关后即可恢复正常运行。</p>
            </div>
          </div>
        )}
        {emergencyError && <p className="ex-profile-editor__error" role="alert">{emergencyError}</p>}
      </section>

      <hr className="ex-ink-divider" />

      <BotLifecyclePanel bots={bots} primaryBotId={primaryBotId} hostPort={hostPort}
        lifecycleFocusBotId={settingsRoute.lifecycleFocusBotId} onRefreshHost={onRefreshHost} />
    </div>
  )
}
