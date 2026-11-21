import { useState } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import { botId, type AvatarSpec, type BotRecord, type ExodusHostPort, type RoomRecord, type UsageTokenField } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { AvatarPicker } from '../onboarding/avatar-picker.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import {
  formatEffortLabel,
  formatModelDisplayName,
  formatProviderDisplayName,
} from '../shell/model-label.ts'
import { BotSkillFilter } from './bot-skill-filter.tsx'
import { UsageHeatmap } from './usage-heatmap.tsx'
import { formatReportedTokens, NO_USAGE_FILTERS } from './usage-ledger-model.ts'
import { useUsageLedger } from './use-usage-ledger.ts'

const READINESS_LABELS: Record<BotRecord['readinessState'], string> = {
  ready: '已就绪',
  credentials_configured: '已配置凭据',
  identity_created: '仅建身份',
  model_unavailable: '模型未就绪',
}

function formatBotModelSubtitle(bot: BotRecord): string {
  if (!bot.defaultModelId) return READINESS_LABELS[bot.readinessState]
  const provider = formatProviderDisplayName(bot.defaultProviderId)
  const model = formatModelDisplayName(bot.defaultModelId)
  const effort = formatEffortLabel(bot.defaultEffort)
  return effort ? `${provider} · ${model} · ${effort}` : `${provider} · ${model}`
}

function formatKpiTokens(field: UsageTokenField): { readonly text: string; readonly title: string | undefined } {
  if (field.reportedRequests === 0) return { text: '—', title: '未上报' }
  const exact = formatReportedTokens(field)
  if (field.sum >= 10_000_000) {
    const compact = field.sum >= 1_000_000_000
      ? `${(field.sum / 1_000_000_000).toFixed(2)}B`
      : `${(field.sum / 1_000_000).toFixed(1)}M`
    return { text: compact, title: exact }
  }
  return { text: exact, title: undefined }
}

export function ProfileOverview({
  bots,
  hostPort,
  onRefreshHost,
}: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftAvatar, setDraftAvatar] = useState<AvatarSpec>({ kind: 'hue', hueIndex: 0 })
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [savedBotId, setSavedBotId] = useState<string | null>(null)

  const total = useUsageLedger(hostPort, 'all', NO_USAGE_FILTERS, true)
  const week = useUsageLedger(hostPort, 'week')
  const month = useUsageLedger(hostPort, 'month')
  const editableBots = bots.filter(bot => bot.lifecycleState !== 'deleted_tombstone')
  const activeBots = editableBots.filter(bot => bot.lifecycleState === 'active')
  const usingBots = new Set(total.ledger?.rows.map(row => row.botId))
  const activeWithUsage = activeBots.filter(bot => usingBots.has(botId(bot.botId))).length
  const hasIncompleteStats = [total, week, month].some(
    read => read.ledger && read.ledger.completeness !== 'complete',
  )

  const beginEditProfile = (bot: BotRecord) => {
    setEditingBotId(bot.botId)
    setDraftName(bot.name)
    setDraftAvatar(bot.avatarSpec)
    setProfileError(null)
    setSavedBotId(null)
  }

  const cancelEditProfile = () => {
    setEditingBotId(null)
    setProfileError(null)
  }

  const handleSaveProfile = async (bot: BotRecord) => {
    const trimmed = draftName.trim()
    if (!trimmed) {
      setProfileError('名称不能为空。')
      return
    }
    setSavingProfile(true)
    setProfileError(null)
    try {
      await hostPort.request('updateBotProfile', {
        botId: botId(bot.botId),
        expectedVersion: bot.version,
        name: trimmed,
        avatarSpec: draftAvatar,
      })
      await onRefreshHost()
      setEditingBotId(null)
      setSavedBotId(bot.botId)
    } catch (reason) {
      setProfileError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSavingProfile(false)
    }
  }

  return (
    <div className="ex-profile-stack">
      <section className="ex-profile-section" aria-label="关键指标">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">用量概览</h3>
          {hasIncompleteStats && (
            <span className="ex-profile-kpi-note" role="status">
              <span className="ex-profile-kpi-note__dot" aria-hidden="true" />
              部分时段统计不完整
            </span>
          )}
        </div>
        <div className="ex-profile-kpi-wrap">
          <div className="ex-profile-kpi" role="group" aria-label="用量与活跃统计">
            {([['累计 Token', total], ['本周', week], ['本月', month]] as const).map(([label, read]) => {
              const counts = read.ledger?.totals
              const value = counts?.total
              const unavailable = read.error || read.ledger?.completeness === 'unavailable'
              const formatted = value ? formatKpiTokens(value) : null
              return (
                <div key={label} className="ex-profile-kpi__cell">
                  <span className="ex-profile-kpi__label">{label}</span>
                  {counts && counts.requestCount > 0 && formatted ? (
                    <span className="ex-profile-kpi__value" title={formatted.title}>
                      {formatted.text}
                    </span>
                  ) : (
                    <span className="ex-profile-kpi__empty">
                      {unavailable ? '暂不可读' : read.ledger ? '暂无记录' : '读取中'}
                    </span>
                  )}
                </div>
              )
            })}
            <div className="ex-profile-kpi__cell">
              <span className="ex-profile-kpi__label" title="有请求记录的活跃 Bot">活跃 Bot</span>
              {total.ledger && total.ledger.totals.requestCount > 0 ? (
                <span className="ex-profile-kpi__value">
                  {activeWithUsage}
                  <span className="ex-profile-kpi__suffix"> / {activeBots.length}</span>
                </span>
              ) : (
                <span className="ex-profile-kpi__empty">
                  {total.error || total.ledger?.completeness === 'unavailable' ? '暂不可读' : total.ledger ? '暂无记录' : '读取中'}
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="ex-profile-section" aria-label="活动热力图">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">活动热力图</h3>
          <ProvenanceRibbon dataSource={hostPort.dataSource} label="热力图预览" />
        </div>
        {total.error || total.ledger?.completeness === 'unavailable' ? (
          <p className="ex-profile-heatmap-empty" role="status">活动记录暂不可读</p>
        ) : total.ledger ? <UsageHeatmap activity={total.ledger.activity} /> : (
          <p className="ex-profile-heatmap-empty" role="status">正在读取活动记录</p>
        )}
      </section>

      <section className="ex-profile-section" aria-label="我的 Bot">
        <div className="ex-profile-section__head">
          <div className="ex-profile-section__lead">
            <h3 className="ex-profile-section__title">我的 Bot</h3>
            <p className="ex-profile-section__sub">修改名称、身份光球色相或上传圆形照片，改动将同步更新至所有会话视图。</p>
          </div>
        </div>

        <div className="ex-profile-bots">
          {editableBots.map(bot => {
            const isEditing = editingBotId === bot.botId
            return (
              <div key={bot.botId} className="ex-profile-bot" data-profile-bot={bot.botId}>
                <div className="ex-profile-bot__bar">
                  <div className="ex-profile-bot__lead">
                    <BotOrb
                      botId={bot.botId}
                      name={isEditing ? (draftName.trim() || bot.name) : bot.name}
                      avatarSpec={isEditing ? draftAvatar : bot.avatarSpec}
                      lifecycle={bot.lifecycleState}
                      readiness={bot.readinessState}
                      size={40}
                    />
                    <div className="ex-profile-bot__text">
                      <div className="ex-editorial-row__title-line">
                        <span className="ex-profile-bot__name">{bot.name}</span>
                        {bot.lifecycleState === 'archived' && (
                          <span className="ex-editorial-row__tag ex-editorial-row__tag--muted">已归档</span>
                        )}
                        {savedBotId === bot.botId && !isEditing && (
                          <span className="ex-editorial-row__tag">已保存</span>
                        )}
                      </div>
                      <span className="ex-profile-bot__meta">{formatBotModelSubtitle(bot)}</span>
                    </div>
                  </div>
                  <div className="ex-editorial-row__actions">
                    {isEditing ? (
                      <button type="button" className="ex-profile-bot__action" onClick={cancelEditProfile}>
                        <X size={15} strokeWidth={1.5} aria-hidden="true" />
                        <span>收起</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ex-profile-bot__action"
                        data-action={`edit-profile-${bot.botId}`}
                        onClick={() => beginEditProfile(bot)}
                      >
                        <Pencil size={15} strokeWidth={1.5} aria-hidden="true" />
                        <span>编辑形象</span>
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="ex-profile-bot__editor">
                    <label className="ex-form-field">
                      <span className="ex-ui-label">Bot 名称</span>
                      <input
                        type="text"
                        className="ex-input"
                        value={draftName}
                        onChange={e => setDraftName(e.target.value)}
                        aria-label="编辑 Bot 名称"
                      />
                    </label>
                    <AvatarPicker
                      value={draftAvatar}
                      botName={draftName}
                      previewBotId={bot.botId}
                      onChange={setDraftAvatar}
                    />
                    <div className="ex-profile-bot__skills">
                      <BotSkillFilter bot={bot} hostPort={hostPort} onRefreshHost={onRefreshHost} />
                    </div>
                    <div className="ex-profile-editor__foot">
                      {profileError && <p className="ex-profile-editor__error" role="alert">{profileError}</p>}
                      <div className="ex-profile-editor__btns">
                        <button type="button" className="ex-btn ex-btn--ghost" onClick={cancelEditProfile}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="ex-btn ex-btn--primary"
                          disabled={savingProfile || !draftName.trim()}
                          onClick={() => void handleSaveProfile(bot)}
                        >
                          <Check size={15} strokeWidth={1.5} aria-hidden="true" />
                          <span>{savingProfile ? '保存中…' : '保存修改'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
