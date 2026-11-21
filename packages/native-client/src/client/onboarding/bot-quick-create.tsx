import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import {
  pickIdentityHue,
  type AvatarSpec,
  type BotRecord,
  type ExodusHostPort,
  type RoomRecord,
} from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { bindCreatedBotCwd, DirectoryPickerField } from '../shell/directory-picker-popover.tsx'
import { AvatarPicker, toHostAvatarSpec } from './avatar-picker.tsx'

export function BotQuickCreateModal({
  open,
  initialKind = 'bot',
  initialRoomBotId = null,
  hostPort,
  bots,
  primaryBot,
  restoreFocusTo,
  onClose,
  onBotCreated,
  onRoomCreated,
}: {
  readonly open: boolean
  readonly initialKind?: 'bot' | 'room'
  readonly initialRoomBotId?: string | null
  readonly hostPort: ExodusHostPort
  readonly bots: readonly BotRecord[]
  readonly primaryBot: BotRecord | null
  readonly restoreFocusTo: HTMLElement | null
  readonly onClose: () => void
  readonly onBotCreated: (bot: BotRecord) => void
  readonly onRoomCreated: (room: RoomRecord) => void
}) {
  const [kind, setKind] = useState<'bot' | 'room'>(initialKind)
  const [name, setName] = useState('')
  const activeBots = useMemo(() => bots.filter(b => b.lifecycleState === 'active'), [bots])

  const defaultHueIndex = useMemo(() => {
    const used = activeBots
      .filter(b => b.avatarSpec.kind === 'hue')
      .map(b => (b.avatarSpec.kind === 'hue' ? b.avatarSpec.hueIndex : 0))
    return pickIdentityHue(used)
  }, [activeBots])

  const [avatar, setAvatar] = useState<AvatarSpec>({ kind: 'hue', hueIndex: defaultHueIndex })
  const [pickedCwd, setPickedCwd] = useState<string | null>(null)
  const [selectedMembers, setSelectedMembers] = useState<string[]>([])
  const [coordinatorId, setCoordinatorId] = useState<string>('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setKind(initialKind)
    setName('')
    setPickedCwd(null)
    setError(null)
    setAvatar({ kind: 'hue', hueIndex: defaultHueIndex })
    const draggedValid = initialRoomBotId && activeBots.some(b => b.botId === initialRoomBotId)
    const initialIds = draggedValid
      ? [initialRoomBotId, ...(primaryBot && primaryBot.botId !== initialRoomBotId ? [primaryBot.botId] : [])]
      : primaryBot
        ? [primaryBot.botId]
        : activeBots.slice(0, 2).map(b => b.botId)
    setSelectedMembers(initialIds)
    setCoordinatorId(initialIds[0] ?? '')
    const frame = requestAnimationFrame(() => nameInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, initialKind, initialRoomBotId, defaultHueIndex, primaryBot, activeBots])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        restoreFocusTo?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, restoreFocusTo])

  if (!open) return null

  const closeModal = () => {
    onClose()
    restoreFocusTo?.focus()
  }

  const toggleMember = (botId: string) => {
    setSelectedMembers(prev => {
      const next = prev.includes(botId) ? prev.filter(id => id !== botId) : [...prev, botId]
      if (!next.includes(coordinatorId)) {
        setCoordinatorId(next[0] ?? '')
      }
      return next
    })
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError(kind === 'bot' ? '请输入 Bot 名称' : '请输入 Room 名称')
      return
    }
    setSubmitting(true)
    setError(null)
    const requestId = `quick-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    try {
      if (kind === 'bot') {
        const inheritedReady = primaryBot?.readinessState === 'ready'
        const created = await hostPort.request('createBot', {
          requestId,
          name: trimmed,
          cwd: null,
          avatarSpec: toHostAvatarSpec(avatar, hostPort.dataSource),
          defaultProviderId: inheritedReady ? primaryBot.defaultProviderId : null,
          defaultModelId: inheritedReady ? primaryBot.defaultModelId : null,
          defaultEffort: inheritedReady ? primaryBot.defaultEffort : null,
        })
        const finalBot = await bindCreatedBotCwd(hostPort, created, pickedCwd)
        onBotCreated(finalBot)
        onClose()
      } else {
        const detail = await hostPort.request('createRoom', {
          requestId,
          name: trimmed,
          initialBotIds: selectedMembers,
          ...(coordinatorId && selectedMembers.includes(coordinatorId) ? { coordinatorBotId: coordinatorId } : {}),
        })
        onRoomCreated(detail.room)
        onClose()
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="ex-modal-backdrop"
      role="presentation"
      onClick={e => { if (e.target === e.currentTarget) closeModal() }}
    >
      <div
        className="ex-modal ex-morph"
        role="dialog"
        aria-modal="true"
        aria-label="新建对话对象"
        data-quick-create-modal="true"
      >
        <div className="ex-modal__head">
          <div className="ex-modal__title-group">
            <h2 className="ex-section-title">新建</h2>
            <p className="ex-meta-text ex-modal__subtitle">
              {kind === 'bot' ? '持久关系，拥有独立对话与长期记忆' : '多 Bot 共享时间线与协作空间'}
            </p>
          </div>
          <button type="button" className="ex-rail__icon-btn" aria-label="关闭" onClick={closeModal}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <div
          className="ex-segmented ex-segmented--sliding"
          role="tablist"
          aria-label="创建类型"
          data-active-index={kind === 'bot' ? '0' : '1'}
        >
          <span className="ex-segmented__slider" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'bot'}
            className="ex-segmented__item"
            onClick={() => setKind('bot')}
          >
            持久 Bot
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'room'}
            className="ex-segmented__item"
            onClick={() => setKind('room')}
          >
            协作 Room
          </button>
        </div>

        <form className="ex-modal__form" onSubmit={handleSubmit}>
          <div className="ex-modal__body">
            <div className="ex-form-field">
              <label className="ex-ui-label" htmlFor="ex-quick-name">
                {kind === 'bot' ? 'Bot 名称' : 'Room 名称'}
              </label>
              <input
                ref={nameInputRef}
                id="ex-quick-name"
                className="ex-input"
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={kind === 'bot' ? '例如：Linus、砚台' : '例如：秋日论文精读'}
              />
            </div>

            {kind === 'bot' ? (
              <>
                <div className="ex-form-field">
                  <AvatarPicker
                    value={avatar}
                    botName={name}
                    previewBotId="quick-create-preview"
                    onChange={setAvatar}
                  />
                </div>
                <DirectoryPickerField
                  value={pickedCwd}
                  label="工作目录（可选，默认纯对话）"
                  onChange={setPickedCwd}
                />
                <p className="ex-meta-text ex-modal__hint">
                  {primaryBot?.readinessState === 'ready'
                    ? `未单独指定时，默认沿用主 Bot「${primaryBot.name}」的 ${primaryBot.defaultProviderId}/${primaryBot.defaultModelId}。`
                    : '当前主 Bot 尚未连接可用模型，新建后将保留为未就绪配置。'}
                </p>
              </>
            ) : (
              <div className="ex-form-field">
                <div className="ex-modal__field-head">
                  <span className="ex-ui-label">初始成员与 Coordinator</span>
                  <span className="ex-meta-text ex-tabular">已选 {selectedMembers.length} 位</span>
                </div>
                {activeBots.length === 0 ? (
                  <p className="ex-meta-text ex-modal__hint">暂无可加入的活跃 Bot，可先创建空 Room 稍后邀请。</p>
                ) : (
                  <div className="ex-member-check-list">
                    {activeBots.map(bot => {
                      const checked = selectedMembers.includes(bot.botId)
                      return (
                        <label
                          key={bot.botId}
                          className="ex-member-check"
                          data-checked={checked ? 'true' : 'false'}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMember(bot.botId)}
                          />
                          <BotOrb
                            botId={bot.botId}
                            name={bot.name}
                            avatarSpec={bot.avatarSpec}
                            lifecycle={bot.lifecycleState}
                            readiness={bot.readinessState}
                            size={24}
                          />
                          <span className="ex-ui-text ex-member-check__name">{bot.name}</span>
                          {checked && (
                            <button
                              type="button"
                              className="ex-btn ex-btn--ghost ex-member-check__coord"
                              data-active={coordinatorId === bot.botId ? 'true' : 'false'}
                              onClick={e => { e.preventDefault(); setCoordinatorId(bot.botId) }}
                            >
                              {coordinatorId === bot.botId ? '当前 Coordinator' : '设为 Coordinator'}
                            </button>
                          )}
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {error && (
              <p className="ex-meta-text ex-error-text" role="alert">
                {error}
              </p>
            )}
          </div>

          <hr className="ex-ink-divider" />

          <div className="ex-modal__foot">
            <button type="button" className="ex-btn ex-btn--ghost" onClick={closeModal}>
              取消
            </button>
            <button type="submit" className="ex-btn ex-btn--primary" disabled={submitting}>
              {submitting ? '正在创建…' : '确认创建'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
