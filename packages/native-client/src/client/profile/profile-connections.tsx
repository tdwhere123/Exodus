import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { BotRecord, ExodusHostPort, ModelEntry, ProviderDirectoryEntry } from '@exodus/protocol'
import { UnwiredNotice, ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { formatCatalogModelLabel, formatEffortLabel, formatProviderDisplayName } from '../shell/model-label.ts'
import { compareProviders, providerAuthLabel, providerStatus } from './provider-directory-model.ts'
import { useUsageLedger } from './use-usage-ledger.ts'

const noSuccesses: Readonly<Record<string, number>> = {}

export function ProfileConnections({ bots, catalog, hostPort, onRefreshHost }: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly catalog: readonly ModelEntry[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [directory, setDirectory] = useState<readonly ProviderDirectoryEntry[]>()
  const [directoryError, setDirectoryError] = useState<string>()
  const { ledger } = useUsageLedger(hostPort, 'all')

  useEffect(() => {
    let active = true
    void hostPort.request('providerDirectory', {}).then(providers => {
      if (active) setDirectory([...providers].sort(compareProviders))
    }, reason => { if (active) setDirectoryError(String(reason?.message ?? reason)) })
    return () => { active = false }
  }, [hostPort])

  const unreadyBots = bots.filter(bot => bot.lifecycleState === 'active' && bot.readinessState !== 'ready')
  const usableRoutes = new Set(directory?.filter(provider => provider.registered)
    .map(provider => provider.providerId))
  const availableModels = catalog.filter(entry => usableRoutes.has(entry.providerId))
  const declaredRoutes = directory?.filter(provider => provider.declared) ?? []

  return (
    <div className="ex-profile-stack">
      <section className="ex-profile-section" aria-label="模型服务商目录">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">模型服务商</h3>
          <ProvenanceRibbon dataSource={hostPort.dataSource} label="服务商预览" />
        </div>
        {directoryError && <p role="alert">无法读取服务商目录 · {directoryError}</p>}
        {!directory && !directoryError && <p className="ex-meta-text" role="status">正在读取服务商目录</p>}
        {directory?.length === 0 && <p className="ex-meta-text">暂无服务商记录</p>}
        {directory && (
          <div className="ex-conn-list">
            {directory.map(provider => {
              const status = providerStatus(provider, ledger?.lastKnownSuccessByProvider ?? noSuccesses)
              const auth = providerAuthLabel(provider)
              const models = catalog.filter(entry => entry.providerId === provider.providerId)
              const monogram = provider.providerId.slice(0, 2).toUpperCase()
              return (
                <details key={provider.providerId} className="ex-conn-item">
                  <summary className="ex-conn-row">
                    <span className="ex-conn-tile" aria-hidden="true">{monogram}</span>
                    <span className="ex-conn-meta">
                      <span className="ex-conn-name">{provider.displayName}</span>
                      {auth && <span className="ex-conn-auth">{auth}</span>}
                    </span>
                    <span className="ex-conn-right">
                      <span className="ex-conn-pill" data-tone={status.tone}>{status.label}</span>
                      <ChevronRight size={16} strokeWidth={1.5} className="ex-conn-chevron" aria-hidden="true" />
                    </span>
                  </summary>
                  <div className="ex-conn-models">
                    {provider.configError && <p className="ex-meta-text">{provider.configError}</p>}
                    {status.lastSuccessAt !== undefined && (
                      <time className="ex-meta-text">{new Date(status.lastSuccessAt).toLocaleString()}</time>
                    )}
                    {models.length === 0 && <p className="ex-meta-text">暂无已注册模型</p>}
                    {models.map(entry => (
                      <div key={entry.modelId} className="ex-conn-model-row">
                        <div className="ex-conn-model-name">
                          <span className="ex-ui-label">{formatCatalogModelLabel(entry)}</span>
                          <span className="ex-mono ex-conn-model-id">{entry.modelId}</span>
                        </div>
                        <div className="ex-conn-efforts" aria-label="支持的推理档位">
                          {entry.efforts.length === 0 ? <span className="ex-conn-effort-chip">默认</span> :
                            entry.efforts.map(effort => (
                              <span key={effort} className="ex-conn-effort-chip" data-default={entry.defaultEffort === effort}>
                                {formatEffortLabel(effort) ?? effort}{entry.defaultEffort === effort ? ' · 默认' : ''}
                              </span>
                            ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </details>
              )
            })}
          </div>
        )}
        <UnwiredNotice reason="dsh_key_write_not_wired" title="API Key"
          detail="密钥写入经 DSH 设置管理，Exodus 暂未接线。" />
      </section>

      {unreadyBots.length > 0 && (
        <section className="ex-profile-section" aria-label="未就绪 Bot 快速绑定">
          <h3 className="ex-profile-section__title">待绑定模型的 Bot</h3>
          <div className="ex-conn-unready-list">
            {unreadyBots.map(bot => (
              <QuickBind key={bot.botId} bot={bot} catalog={availableModels} hostPort={hostPort} onRefreshHost={onRefreshHost} />
            ))}
          </div>
        </section>
      )}

      <details className="ex-conn-advanced">
        <summary className="ex-conn-advanced__link">
          自定义接口 / 高级连接
          <ChevronRight size={14} strokeWidth={1.5} className="ex-conn-chevron" aria-hidden="true" />
        </summary>
        {declaredRoutes.length === 0 ? <p className="ex-conn-advanced__note">暂无已声明自定义接口。</p> : (
          <dl className="ex-conn-routes">
            {declaredRoutes.map(route => (
              <div key={route.providerId}>
                <dt>{route.displayName} · {route.providerId}</dt>
                <dd className="ex-mono">{route.defaultBaseURL ?? '未声明默认地址'}</dd>
              </div>
            ))}
          </dl>
        )}
      </details>
    </div>
  )
}

function QuickBind({ bot, catalog, hostPort, onRefreshHost }: {
  readonly bot: BotRecord
  readonly catalog: readonly ModelEntry[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const key = (entry: ModelEntry) => JSON.stringify([entry.providerId, entry.modelId])
  const selected = catalog.find(entry => key(entry) === choice)

  async function bind(entry: ModelEntry) {
    setError(undefined)
    setBusy(true)
    try {
      await hostPort.request('updateDefaults', {
        botId: bot.botId, expectedVersion: bot.version, defaultProviderId: entry.providerId,
        defaultModelId: entry.modelId, defaultEffort: entry.defaultEffort,
      })
      await onRefreshHost()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally { setBusy(false) }
  }

  return (
    <div className="ex-status-banner ex-status-banner--unknown ex-conn-quick-bind">
      <BotOrb botId={bot.botId} name={bot.name} avatarSpec={bot.avatarSpec}
        lifecycle={bot.lifecycleState} readiness={bot.readinessState} size={28} />
      <div className="ex-status-banner__body">
        <div className="ex-ui-label">{bot.name} 尚未就绪</div>
        {catalog.length === 0 ? <span className="ex-meta-text">暂无可绑定模型</span> : (
          <div className="ex-conn-quick-bind__controls">
            <select className="ex-ghost-select" aria-label={`为 ${bot.name} 选择模型`} value={choice} disabled={busy}
              onChange={event => setChoice(event.target.value)}>
              <option value="">选择模型</option>
              {catalog.map(entry => (
                <option key={key(entry)} value={key(entry)}>
                  {formatProviderDisplayName(entry.providerId)} · {formatCatalogModelLabel(entry)}
                </option>
              ))}
            </select>
            <button type="button" className="ex-btn ex-btn--primary" disabled={busy || !selected}
              onClick={() => { if (selected) void bind(selected) }}>
              {busy ? '绑定中…' : '绑定模型'}
            </button>
          </div>
        )}
        {error && <p className="ex-profile-editor__error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
