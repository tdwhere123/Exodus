import { useMemo, useState } from 'react'
import { AlertCircle, ChevronRight } from 'lucide-react'
import type { BotRecord, ExodusHostPort, ModelEntry } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import {
  formatCatalogModelLabel,
  formatEffortLabel,
  formatProviderDisplayName,
} from '../shell/model-label.ts'

type ProviderStatusTone = 'available' | 'configured' | 'unverified' | 'unavailable'

type ProviderGroup = {
  readonly providerId: string
  readonly displayName: string
  readonly monogram: string
  readonly authLabel: string
  readonly statusLabel: string
  readonly statusTone: ProviderStatusTone
  readonly models: readonly ModelEntry[]
}

const PROVIDER_ORDER: Readonly<Record<string, number>> = {
  deepseek: 0,
  openai: 1,
  anthropic: 2,
  google: 3,
  gemini: 3,
}

const PROVIDER_MONOGRAMS: Readonly<Record<string, string>> = {
  deepseek: 'DS',
  openai: 'OA',
  anthropic: 'AN',
  google: 'GG',
  gemini: 'GG',
  xai: 'XA',
  mistral: 'MS',
  ollama: 'OL',
  openrouter: 'OR',
}

function getProviderMonogram(providerId: string, displayName: string): string {
  const key = providerId.trim().toLowerCase()
  const mapped = PROVIDER_MONOGRAMS[key]
  if (mapped) return mapped
  const clean = displayName.replace(/[^A-Za-z0-9]/g, '')
  return (clean.slice(0, 2) || providerId.slice(0, 2)).toUpperCase()
}

function getProviderRank(providerId: string): number {
  const key = providerId.trim().toLowerCase()
  return key in PROVIDER_ORDER ? PROVIDER_ORDER[key]! : 100
}

export function ProfileConnections({
  bots,
  catalog,
  hostPort,
  onRefreshHost,
}: {
  readonly bots: readonly BotRecord[]
  readonly catalog: readonly ModelEntry[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [expandedProviders, setExpandedProviders] = useState<Readonly<Record<string, boolean>>>(() => {
    const first = catalog[0]?.providerId
    return first ? { [first]: true } : {}
  })
  const [connectingBotId, setConnectingBotId] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const providerGroups = useMemo<readonly ProviderGroup[]>(() => {
    const map = new Map<string, ModelEntry[]>()
    for (const entry of catalog) {
      const list = map.get(entry.providerId) ?? []
      list.push(entry)
      map.set(entry.providerId, list)
    }
    return [...map.entries()]
      .sort(([a], [b]) => {
        const diff = getProviderRank(a) - getProviderRank(b)
        return diff !== 0 ? diff : a.localeCompare(b)
      })
      .map(([providerId, models]) => {
        const displayName = formatProviderDisplayName(providerId)
        return {
          providerId,
          displayName,
          monogram: getProviderMonogram(providerId, displayName),
          authLabel: '宿主托管凭据',
          statusLabel: '模型可用',
          statusTone: 'available' as const,
          models,
        }
      })
  }, [catalog])

  const unreadyBots = useMemo(
    () => bots.filter(b => b.lifecycleState === 'active' && b.readinessState !== 'ready'),
    [bots],
  )
  const firstCatalogModel = catalog[0] ?? null

  const toggleProvider = (providerId: string) => {
    setExpandedProviders(prev => ({ ...prev, [providerId]: !prev[providerId] }))
  }

  const handleConnectDefaultModel = async (bot: BotRecord) => {
    if (!firstCatalogModel) return
    setConnectingBotId(bot.botId)
    try {
      await hostPort.request('updateDefaults', {
        botId: bot.botId,
        expectedVersion: bot.version,
        defaultProviderId: firstCatalogModel.providerId,
        defaultModelId: firstCatalogModel.modelId,
        defaultEffort: firstCatalogModel.defaultEffort,
      })
      await onRefreshHost()
    } finally {
      setConnectingBotId(null)
    }
  }

  return (
    <div className="ex-profile-stack">
      <section className="ex-profile-section" aria-label="模型服务商目录">
        <div className="ex-profile-section__head">
          <div className="ex-profile-section__lead">
            <h3 className="ex-profile-section__title">已注册服务商</h3>
            <p className="ex-profile-section__sub">
              仅展示本地 DSH 目录中真实可用的模型服务商，不静默回退或切换其他 Provider。
            </p>
          </div>
        </div>

        {providerGroups.length === 0 ? (
          <div className="ex-status-banner ex-status-banner--unknown">
            <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>当前尚未检测到可用模型目录。</span>
          </div>
        ) : (
          <div className="ex-conn-list">
            {providerGroups.map(group => {
              const expanded = Boolean(expandedProviders[group.providerId])
              return (
                <div key={group.providerId} className="ex-conn-item" data-expanded={expanded ? 'true' : 'false'}>
                  <button
                    type="button"
                    className="ex-conn-row"
                    aria-expanded={expanded}
                    onClick={() => toggleProvider(group.providerId)}
                  >
                    <span className="ex-conn-tile" aria-hidden="true">{group.monogram}</span>
                    <span className="ex-conn-meta">
                      <span className="ex-conn-name">{group.displayName}</span>
                      <span className="ex-conn-auth">{group.authLabel}</span>
                    </span>
                    <span className="ex-conn-right">
                      <span className="ex-conn-pill" data-tone={group.statusTone}>
                        {group.statusLabel}
                      </span>
                      <ChevronRight
                        size={16}
                        strokeWidth={1.5}
                        className="ex-conn-chevron"
                        aria-hidden="true"
                      />
                    </span>
                  </button>

                  {expanded && (
                    <div className="ex-conn-models">
                      {group.models.map(entry => (
                        <div key={`${entry.providerId}:${entry.modelId}`} className="ex-conn-model-row">
                          <div className="ex-conn-model-name">
                            <span className="ex-ui-label">{formatCatalogModelLabel(entry)}</span>
                            <span className="ex-mono ex-conn-model-id">{entry.modelId}</span>
                          </div>
                          <div className="ex-conn-efforts" aria-label="支持的推理档位">
                            {entry.efforts.length === 0 ? (
                              <span className="ex-conn-effort-chip">默认</span>
                            ) : (
                              entry.efforts.map(effort => {
                                const isDefault = entry.defaultEffort === effort
                                return (
                                  <span
                                    key={effort}
                                    className="ex-conn-effort-chip"
                                    data-default={isDefault ? 'true' : 'false'}
                                  >
                                    {formatEffortLabel(effort) ?? effort}
                                    {isDefault ? ' · 默认' : ''}
                                  </span>
                                )
                              })
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {unreadyBots.length > 0 && (
        <section className="ex-profile-section" aria-label="未就绪 Bot 快速绑定">
          <div className="ex-profile-section__head">
            <h3 className="ex-profile-section__title">待绑定模型的 Bot</h3>
          </div>
          <div className="ex-conn-unready-list">
            {unreadyBots.map(bot => (
              <div key={bot.botId} className="ex-status-banner ex-status-banner--unknown">
                <BotOrb
                  botId={bot.botId}
                  name={bot.name}
                  avatarSpec={bot.avatarSpec}
                  lifecycle={bot.lifecycleState}
                  readiness={bot.readinessState}
                  size={28}
                />
                <div className="ex-status-banner__body">
                  <div className="ex-ui-label">{bot.name} 尚未就绪</div>
                  <p className="ex-meta-text ex-status-banner__desc">
                    需要绑定可用模型后才可发送消息，未就绪期间保持只读门禁。
                  </p>
                </div>
                {firstCatalogModel && (
                  <button
                    type="button"
                    className="ex-btn ex-btn--primary"
                    disabled={connectingBotId === bot.botId}
                    onClick={() => void handleConnectDefaultModel(bot)}
                  >
                    绑定 {formatCatalogModelLabel(firstCatalogModel)}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="ex-conn-advanced">
        <button
          type="button"
          className="ex-conn-advanced__link"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen(prev => !prev)}
        >
          <span>自定义接口 / 高级连接</span>
          <ChevronRight
            size={14}
            strokeWidth={1.5}
            className="ex-conn-chevron"
            data-open={advancedOpen ? 'true' : 'false'}
            aria-hidden="true"
          />
        </button>
        {advancedOpen && (
          <p className="ex-conn-advanced__note">
            自定义兼容端点与 CLIProxyAPI（CPA）由本地 DSH 宿主配置管理；API Key 仅单向写入宿主凭据仓，不在前端界面回显明文。
          </p>
        )}
      </div>
    </div>
  )
}
