import { useCallback, useEffect, useState } from 'react'
import { Plus, ShieldCheck } from 'lucide-react'
import type {
  BotRecord,
  ExodusHostPort,
  ModelEntry,
  ModelProviderConnectionView,
} from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { useSurfaces } from '../data/surfaces.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { formatCatalogModelLabel, formatProviderDisplayName } from '../shell/model-label.ts'
import { CustomGatewayForm } from './custom-gateway-form.tsx'
import { DeepSeekAccountCard } from './deepseek-account-card.tsx'
import { ProfileConnectionCard } from './profile-connection-card.tsx'
import { compareConnections } from './provider-directory-model.ts'
import { useUsageLedger } from './use-usage-ledger.ts'

const noSuccesses: Readonly<Record<string, number>> = {}

export function ProfileConnections({ bots, catalog, hostPort, onRefreshHost }: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly catalog: readonly ModelEntry[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const { modelConnectionsPort } = useSurfaces()
  const [connections, setConnections] = useState<readonly ModelProviderConnectionView[]>()
  const [loadError, setLoadError] = useState<string>()
  const [addingGateway, setAddingGateway] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const { ledger } = useUsageLedger(hostPort, 'all')

  const loadConnections = useCallback(async () => {
    if (!modelConnectionsPort) {
      setLoadError('模型连接服务未挂载')
      return
    }
    const res = await modelConnectionsPort.listConnections()
    if (res.status === 'ok') {
      setConnections([...res.value].sort(compareConnections))
      setLoadError(undefined)
    } else {
      setLoadError(res.status === 'denied' ? res.reason : '模型连接服务暂不可用')
    }
  }, [modelConnectionsPort])

  useEffect(() => {
    void loadConnections()
  }, [loadConnections])

  const handleMutated = useCallback(async () => {
    await loadConnections()
    await onRefreshHost()
  }, [loadConnections, onRefreshHost])

  const unreadyBots = bots.filter(bot => bot.lifecycleState === 'active' && bot.readinessState !== 'ready')
  const registeredProviderIds = new Set(
    connections?.filter(conn => conn.registered).map(conn => conn.providerId),
  )
  const availableModels = connections
    ? catalog.filter(entry => registeredProviderIds.has(entry.providerId))
    : catalog

  return (
    <div className="ex-profile-stack">
      {modelConnectionsPort && (
        <DeepSeekAccountCard port={modelConnectionsPort} onAuthChanged={handleMutated} />
      )}

      <section className="ex-profile-section" aria-label="模型服务商目录">
        <div className="ex-profile-section__head">
          <div className="ex-conn-head-title">
            <h3 className="ex-profile-section__title">模型服务商</h3>
            <ProvenanceRibbon dataSource={modelConnectionsPort?.dataSource ?? hostPort.dataSource} label="模型连接预览" />
          </div>
          {modelConnectionsPort && (
            <button
              type="button"
              className="ex-btn ex-btn--soft-accent ex-conn-compact-btn"
              data-action="add-custom-gateway"
              onClick={() => setAddingGateway(prev => !prev)}
            >
              <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>添加自定义网关</span>
            </button>
          )}
        </div>

        {addingGateway && modelConnectionsPort && (
          <CustomGatewayForm
            port={modelConnectionsPort}
            onSaved={async created => {
              setAddingGateway(false)
              setExpandedId(created.providerId)
              await handleMutated()
            }}
            onCancel={() => setAddingGateway(false)}
          />
        )}

        {loadError && <p className="ex-profile-editor__error" role="alert">无法读取服务商目录 · {loadError}</p>}
        {!connections && !loadError && <p className="ex-meta-text ex-conn-note" role="status">正在读取服务商目录</p>}
        {connections?.length === 0 && <p className="ex-meta-text ex-conn-note">暂无服务商记录</p>}

        {connections && modelConnectionsPort && (
          <div className="ex-conn-list">
            {connections.map(conn => (
              <ProfileConnectionCard
                key={conn.providerId}
                connection={conn}
                port={modelConnectionsPort}
                successes={ledger?.lastKnownSuccessByProvider ?? noSuccesses}
                defaultOpen={expandedId === conn.providerId}
                onMutated={handleMutated}
              />
            ))}
          </div>
        )}

        <div className="ex-conn-info-strip" role="status" aria-label="凭据安全说明">
          <ShieldCheck size={15} strokeWidth={1.5} className="ex-conn-info-strip__icon" aria-hidden="true" />
          <p className="ex-conn-info-strip__text">
            所有 API Key 仅写入本机 0600 凭据存储，绝不进入工作区数据库或日志，也不向界面回传明文；保存后立即热更新可用模型并重算 Bot 就绪态。
          </p>
        </div>
      </section>

      {unreadyBots.length > 0 && (
        <section className="ex-profile-section" aria-label="未就绪 Bot 快速绑定">
          <div className="ex-profile-section__lead">
            <h3 className="ex-profile-section__title">待绑定模型的 Bot</h3>
            <p className="ex-profile-section__sub">为尚未绑定默认模型的 Bot 指定可用模型后，即可直接开始对话。</p>
          </div>
          <div className="ex-conn-unready-list">
            {unreadyBots.map(bot => (
              <QuickBind key={bot.botId} bot={bot} catalog={availableModels} hostPort={hostPort} onRefreshHost={onRefreshHost} />
            ))}
          </div>
        </section>
      )}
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
    <div className="ex-conn-quick-bind" data-quick-bind-bot={bot.botId}>
      <div className="ex-conn-quick-bind__lead">
        <BotOrb
          botId={bot.botId}
          name={bot.name}
          avatarSpec={bot.avatarSpec}
          lifecycle={bot.lifecycleState}
          readiness={bot.readinessState}
          size={36}
        />
        <div className="ex-conn-quick-bind__info">
          <div className="ex-conn-quick-bind__title">{bot.name} 尚未就绪</div>
          <span className="ex-conn-quick-bind__sub">
            {catalog.length === 0 ? '配置任一服务商密钥或免密网关后即可绑定' : '选择一个已就绪模型即可立即激活'}
          </span>
        </div>
      </div>
      {catalog.length > 0 && (
        <div className="ex-conn-quick-bind__controls">
          <select
            className="ex-conn-select ex-select-quiet"
            aria-label={`为 ${bot.name} 选择模型`}
            value={choice}
            disabled={busy}
            onChange={event => setChoice(event.target.value)}
          >
            <option value="">选择模型</option>
            {catalog.map(entry => (
              <option key={key(entry)} value={key(entry)}>
                {formatProviderDisplayName(entry.providerId)} · {formatCatalogModelLabel(entry)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ex-btn ex-btn--primary ex-conn-bind-btn"
            disabled={busy || !selected}
            onClick={() => { if (selected) void bind(selected) }}
          >
            {busy ? '绑定中…' : '绑定模型'}
          </button>
        </div>
      )}
      {error && <p className="ex-profile-editor__error ex-conn-quick-bind__error" role="alert">{error}</p>}
    </div>
  )
}
