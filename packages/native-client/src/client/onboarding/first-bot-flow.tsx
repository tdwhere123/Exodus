import { useState } from 'react'
import { AlertCircle, ArrowRight, Check, ChevronDown, Upload } from 'lucide-react'
import type { AvatarSpec, BotRecord, ExodusHostPort, ModelEntry } from '@exodus/protocol'
import { useOptionalSurfaces } from '../data/surfaces.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { DeepSeekAccountCard } from '../profile/deepseek-account-card.tsx'
import { bindCreatedBotCwd, DirectoryPickerField } from '../shell/directory-picker-popover.tsx'
import { AvatarPicker, toHostAvatarSpec } from './avatar-picker.tsx'

export function FirstBotFlow({
  hostPort,
  catalog,
  createdBot,
  onCreated,
  onStartChat,
  onOpenModelSetup,
  onOpenImport,
  onRefreshHost,
}: {
  readonly hostPort: ExodusHostPort
  readonly catalog: readonly ModelEntry[]
  readonly createdBot: BotRecord | null
  readonly onCreated: (bot: BotRecord) => void
  readonly onStartChat: (botId: string) => void
  readonly onOpenModelSetup: () => void
  readonly onOpenImport: () => void
  readonly onRefreshHost?: (() => Promise<void>) | undefined
}) {
  const surfaces = useOptionalSurfaces()
  const modelConnectionsPort = surfaces?.modelConnectionsPort ?? null
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState<AvatarSpec>({ kind: 'hue', hueIndex: 0 })
  const [pickedCwd, setPickedCwd] = useState<string | null>(null)
  const [selectedModelIndex, setSelectedModelIndex] = useState<number>(catalog.length > 0 ? 0 : -1)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [requestId] = useState(() => `first-bot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

  const chosenModel = selectedModelIndex >= 0 ? catalog[selectedModelIndex] : undefined

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError('请填写 Bot 名称')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const bot = await hostPort.request('createBot', {
        requestId,
        name: trimmed,
        cwd: null,
        avatarSpec: toHostAvatarSpec(avatar, hostPort.dataSource),
        defaultProviderId: chosenModel?.providerId ?? null,
        defaultModelId: chosenModel?.modelId ?? null,
        defaultEffort: chosenModel?.defaultEffort ?? null,
      })
      const finalBot = await bindCreatedBotCwd(hostPort, bot, pickedCwd)
      onCreated(finalBot)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSubmitting(false)
    }
  }

  if (createdBot) {
    const isReady = createdBot.readinessState === 'ready'
    return (
      <div className="ex-onboarding" data-onboarding="created">
        <div className="ex-onboarding__card ex-onboarding__card--entered ex-morph">
          <div className="ex-onboarding__hero">
            <div className="ex-onboarding__orb-stage">
              <BotOrb
                botId={createdBot.botId}
                name={createdBot.name}
                avatarSpec={createdBot.avatarSpec}
                lifecycle={createdBot.lifecycleState}
                readiness={createdBot.readinessState}
                size={72}
              />
            </div>
            <div className="ex-onboarding__hero-copy">
              <span className="ex-onboarding__eyebrow">已落位 · 持久身份</span>
              <h1 className="ex-wenkai-greeting">万物静观皆自得，{createdBot.name} 已落位。</h1>
              <p className="ex-meta-text ex-onboarding__sub">
                {isReady
                  ? `已连接 ${createdBot.defaultProviderId} / ${createdBot.defaultModelId}`
                  : '身份已保存，但当前尚无可用模型连接。'}
              </p>
            </div>
          </div>

          <hr className="ex-ink-divider" />

          {isReady ? (
            <div className="ex-onboarding__footer">
              <button
                type="button"
                className="ex-btn ex-btn--primary"
                data-action="start-chat"
                onClick={() => onStartChat(createdBot.botId)}
              >
                <Check size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>开始对话</span>
              </button>
              <button
                type="button"
                className="ex-btn ex-btn--secondary"
                onClick={onOpenImport}
              >
                <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>导入历史会话</span>
              </button>
              <button
                type="button"
                className="ex-btn ex-btn--ghost"
                onClick={() => onStartChat(createdBot.botId)}
              >
                <span>稍后再说</span>
              </button>
            </div>
          ) : (
            <div className="ex-status-banner ex-status-banner--unknown ex-onboarding__banner">
              <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" className="ex-onboarding__banner-icon" />
              <div className="ex-onboarding__banner-body">
                <div className="ex-ui-label">模型暂不可调用</div>
                <p className="ex-meta-text ex-onboarding__banner-desc">
                  完成供应商连接后才可发起对话；当前配置已安全保存，不会重复创建。
                </p>
              </div>
              <button
                type="button"
                className="ex-btn ex-btn--primary"
                data-action="connect-model"
                onClick={onOpenModelSetup}
              >
                <span>继续连接模型</span>
                <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="ex-onboarding" data-onboarding="first-bot">
      <form className="ex-onboarding__card" onSubmit={handleSubmit}>
        <div className="ex-onboarding__hero">
          <div className="ex-onboarding__hero-copy">
            <span className="ex-onboarding__eyebrow">第一位 Bot</span>
            <h1 className="ex-wenkai-greeting">择一位长期同行者，从安静的对话开始。</h1>
            <p className="ex-meta-text ex-onboarding__sub">
              只需名称与外观，不必预设职业模板或固定提示词。
            </p>
          </div>
        </div>

        <hr className="ex-ink-divider" />

        <div className="ex-onboarding__body">
          <div className="ex-form-field">
            <label className="ex-ui-label" htmlFor="ex-first-bot-name">
              Bot 名称
            </label>
            <input
              id="ex-first-bot-name"
              className="ex-input ex-onboarding__input"
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="例如：Moss、青岚或你的长期研究伙伴"
              autoFocus
            />
          </div>

          <div className="ex-form-field">
            <AvatarPicker
              value={avatar}
              botName={name}
              previewBotId="first-bot-preview"
              onChange={setAvatar}
            />
          </div>

          <div className="ex-form-field">
            <DirectoryPickerField
              value={pickedCwd}
              label="工作目录（可选，默认纯对话）"
              onChange={setPickedCwd}
            />
          </div>

          <div className="ex-form-field">
            <label className="ex-ui-label" htmlFor="ex-first-bot-model">
              可用模型连接
            </label>
            {catalog.length > 0 ? (
              <div className="ex-select-wrap">
                <select
                  id="ex-first-bot-model"
                  className="ex-input ex-select"
                  value={selectedModelIndex}
                  onChange={e => setSelectedModelIndex(Number(e.target.value))}
                >
                  {catalog.map((entry, idx) => (
                    <option key={`${entry.providerId}:${entry.modelId}`} value={idx}>
                      {entry.providerId} / {entry.modelId}
                    </option>
                  ))}
                  <option value={-1}>暂不连接模型（保存为未就绪配置）</option>
                </select>
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" className="ex-select-wrap__icon" />
              </div>
            ) : (
              <>
                {modelConnectionsPort && (
                  <DeepSeekAccountCard port={modelConnectionsPort} compact onAuthChanged={onRefreshHost} />
                )}
                <div className="ex-status-banner ex-status-banner--unknown" data-readiness-empty="true">
                  <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" className="ex-onboarding__banner-icon" />
                  <div className="ex-onboarding__banner-body">
                    <div className="ex-ui-label">尚未检测到可用模型连接</div>
                    <p className="ex-meta-text ex-onboarding__banner-desc">
                      你仍可保存未就绪 Bot 配置，随后在个人中心完成模型连接。
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>

          {error && (
            <p className="ex-meta-text ex-error-text" role="alert">
              {error}
            </p>
          )}
        </div>

        <hr className="ex-ink-divider" />

        <div className="ex-onboarding__footer">
          <button
            type="submit"
            className="ex-btn ex-btn--primary"
            disabled={submitting}
            data-action={chosenModel ? 'create-ready-bot' : 'save-unready-bot'}
          >
            {submitting ? '正在保存…' : chosenModel ? '创建并开始对话' : '保存未就绪配置'}
          </button>
          {!chosenModel && (
            <button
              type="button"
              className="ex-btn ex-btn--secondary"
              data-action="continue-connect-model"
              onClick={onOpenModelSetup}
            >
              <span>先配置模型服务商与 API Key</span>
              <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
