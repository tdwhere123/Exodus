import { useMemo, useState } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import { botId, type AvatarSpec, type BotRecord, type ExodusHostPort } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { AvatarPicker } from '../onboarding/avatar-picker.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import {
  formatEffortLabel,
  formatModelDisplayName,
  formatProviderDisplayName,
} from '../shell/model-label.ts'
import { buildMockHeatmapCells, MOCK_OVERVIEW_KPIS } from './profile-preview-fixtures.ts'

const READINESS_LABELS: Record<BotRecord['readinessState'], string> = {
  ready: '已就绪',
  credentials_configured: '已配置凭据',
  identity_created: '仅建身份',
  model_unavailable: '模型未就绪',
}

function formatTokenCount(value: number): string {
  return value.toLocaleString('en-US')
}

function formatBotModelSubtitle(bot: BotRecord): string {
  if (!bot.defaultModelId) return READINESS_LABELS[bot.readinessState]
  const provider = formatProviderDisplayName(bot.defaultProviderId)
  const model = formatModelDisplayName(bot.defaultModelId)
  const effort = formatEffortLabel(bot.defaultEffort)
  return effort ? `${provider} · ${model} · ${effort}` : `${provider} · ${model}`
}

export function ProfileOverview({
  mode,
  bots,
  hostPort,
  onRefreshHost,
}: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftAvatar, setDraftAvatar] = useState<AvatarSpec>({ kind: 'hue', hueIndex: 0 })
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [savedBotId, setSavedBotId] = useState<string | null>(null)

  const heatmapCells = useMemo(
    () => (mode === 'mock' ? buildMockHeatmapCells() : []),
    [mode],
  )

  const editableBots = bots.filter(b => b.lifecycleState !== 'deleted_tombstone')
  const activeBots = editableBots.filter(b => b.lifecycleState === 'active')
  const readyBotsCount = activeBots.filter(b => b.readinessState === 'ready').length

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

  const isMock = mode === 'mock'

  return (
    <div className="ex-profile-stack">
      <section className="ex-profile-section" aria-label="关键指标">
        <div className="ex-profile-kpi" role="group" aria-label="用量与活跃统计">
          <div className="ex-profile-kpi__cell">
            <span className="ex-profile-kpi__label">累计 Token</span>
            {isMock ? (
              <span className="ex-profile-kpi__value">{formatTokenCount(MOCK_OVERVIEW_KPIS.totalTokens)}</span>
            ) : (
              <span className="ex-profile-kpi__empty">暂无记录</span>
            )}
          </div>
          <div className="ex-profile-kpi__cell">
            <span className="ex-profile-kpi__label">本周</span>
            {isMock ? (
              <span className="ex-profile-kpi__value">{formatTokenCount(MOCK_OVERVIEW_KPIS.weekTokens)}</span>
            ) : (
              <span className="ex-profile-kpi__empty">暂无记录</span>
            )}
          </div>
          <div className="ex-profile-kpi__cell">
            <span className="ex-profile-kpi__label">本月</span>
            {isMock ? (
              <span className="ex-profile-kpi__value">{formatTokenCount(MOCK_OVERVIEW_KPIS.monthTokens)}</span>
            ) : (
              <span className="ex-profile-kpi__empty">暂无记录</span>
            )}
          </div>
          <div className="ex-profile-kpi__cell">
            <span className="ex-profile-kpi__label">活跃 Bot</span>
            <span className="ex-profile-kpi__value">
              <span>{readyBotsCount}</span>
              <span className="ex-profile-kpi__suffix"> / {activeBots.length}</span>
            </span>
          </div>
        </div>
      </section>

      <section className="ex-profile-section" aria-label="活动热力图">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">活动热力图</h3>
          <div className="ex-profile-section__head-right">
            {isMock && <ProvenanceRibbon dataSource="mock_unwired" label="热力图预览" />}
            {isMock && (
              <div className="ex-heatmap-legend" aria-hidden="true">
                <span>少</span>
                <span className="ex-heatmap-cell" data-level="0" />
                <span className="ex-heatmap-cell" data-level="1" />
                <span className="ex-heatmap-cell" data-level="2" />
                <span className="ex-heatmap-cell" data-level="3" />
                <span className="ex-heatmap-cell" data-level="4" />
                <span>多</span>
              </div>
            )}
          </div>
        </div>

        {isMock ? (
          <div className="ex-profile-heatmap-wrap">
            <div className="ex-profile-heatmap" role="img" aria-label="近 53 周活动热力图预览">
              {heatmapCells.map(cell => (
                <span
                  key={cell.key}
                  className="ex-heatmap-cell"
                  data-level={String(cell.level)}
                  title={`${cell.dateLabel} · ${cell.requestCount} 次请求`}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="ex-profile-heatmap-empty" role="status">
            暂无活动记录 · 用量事件接通后按真实请求绘制
          </div>
        )}
      </section>

      <section className="ex-profile-section" aria-label="我的 Bot">
        <div className="ex-profile-section__head">
          <div className="ex-profile-section__lead">
            <h3 className="ex-profile-section__title">我的 Bot</h3>
            <p className="ex-profile-section__sub">修改名称、身份光球色相或上传圆形照片，改动将同步更新至所有会话视图。</p>
          </div>
        </div>

        <div className="ex-editorial-list">
          {editableBots.map(bot => {
            const isEditing = editingBotId === bot.botId
            return (
              <div key={bot.botId} className="ex-editorial-row" data-profile-bot={bot.botId}>
                <div className="ex-editorial-row__bar">
                  <div className="ex-editorial-row__lead">
                    <BotOrb
                      botId={bot.botId}
                      name={isEditing ? (draftName.trim() || bot.name) : bot.name}
                      avatarSpec={isEditing ? draftAvatar : bot.avatarSpec}
                      lifecycle={bot.lifecycleState}
                      readiness={bot.readinessState}
                      size={28}
                    />
                    <div className="ex-editorial-row__text">
                      <div className="ex-editorial-row__title-line">
                        <span className="ex-ui-label">{bot.name}</span>
                        {bot.lifecycleState === 'archived' && (
                          <span className="ex-editorial-row__tag ex-editorial-row__tag--muted">已归档</span>
                        )}
                        {savedBotId === bot.botId && !isEditing && (
                          <span className="ex-editorial-row__tag">已保存</span>
                        )}
                      </div>
                      <span className="ex-meta-text">{formatBotModelSubtitle(bot)}</span>
                    </div>
                  </div>
                  <div className="ex-editorial-row__actions">
                    {isEditing ? (
                      <button type="button" className="ex-btn ex-btn--ghost" onClick={cancelEditProfile}>
                        <X size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>收起</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ex-btn ex-btn--ghost"
                        data-action={`edit-profile-${bot.botId}`}
                        onClick={() => beginEditProfile(bot)}
                      >
                        <Pencil size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>编辑形象</span>
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="ex-profile-editor">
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
                          <Check size={16} strokeWidth={1.5} aria-hidden="true" />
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
