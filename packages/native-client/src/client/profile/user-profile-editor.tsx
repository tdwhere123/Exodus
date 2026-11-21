import { useEffect, useState } from 'react'
import { Check, Pencil, User, X } from 'lucide-react'
import type { AvatarSpec, ExodusHostPort, WorkspaceSettings } from '@exodus/protocol'
import { AvatarPicker, toHostAvatarSpec } from '../onboarding/avatar-picker.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'

export function UserProfileEditor({
  settings,
  hostPort,
  onRefreshHost,
}: {
  readonly settings: WorkspaceSettings
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [displayName, setDisplayName] = useState(settings.userDisplayName ?? '')
  const [avatar, setAvatar] = useState<AvatarSpec>(settings.userAvatarSpec ?? { kind: 'hue', hueIndex: 2 })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (editing) return
    setDisplayName(settings.userDisplayName ?? '')
    setAvatar(settings.userAvatarSpec ?? { kind: 'hue', hueIndex: 2 })
  }, [editing, settings.userDisplayName, settings.userAvatarSpec])

  const shownName = settings.userDisplayName?.trim() || '使用者'

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      const trimmed = displayName.trim()
      await hostPort.request('updateUserProfile', {
        expectedVersion: settings.version,
        userDisplayName: trimmed || null,
        userAvatarSpec: toHostAvatarSpec(avatar, hostPort.dataSource),
      })
      await onRefreshHost()
      setEditing(false)
      setSaved(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="ex-profile-section" aria-label="我的资料">
      <div className="ex-user-profile-card" data-user-profile-card="true">
        <div className="ex-user-profile-card__bar">
          <div className="ex-user-profile-card__lead">
            {settings.userAvatarSpec ? (
              <BotOrb
                botId="user-profile-self"
                name={shownName}
                avatarSpec={editing ? avatar : settings.userAvatarSpec}
                size={40}
                decorative
              />
            ) : (
              <span className="ex-profile__avatar" style={{ width: 40, height: 40 }} aria-hidden="true">
                <User size={18} strokeWidth={1.5} />
              </span>
            )}
            <div className="ex-profile-bot__text">
              <div className="ex-editorial-row__title-line">
                <span className="ex-profile-bot__name" data-user-display-name="true">{shownName}</span>
                {saved && !editing && <span className="ex-editorial-row__tag">已保存</span>}
              </div>
              <span className="ex-profile-bot__meta">本机使用者称呼与头像，将显示在左下角入口与对话上下文中</span>
            </div>
          </div>

          {editing ? (
            <button type="button" className="ex-profile-bot__action" onClick={() => { setEditing(false); setError(null) }}>
              <X size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>收起</span>
            </button>
          ) : (
            <button
              type="button"
              className="ex-profile-bot__action"
              data-action="edit-user-profile"
              onClick={() => { setEditing(true); setSaved(false); setError(null) }}
            >
              <Pencil size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>编辑个人资料</span>
            </button>
          )}
        </div>

        {editing && (
          <div className="ex-user-profile-card__form" data-user-profile-form="true">
            <label className="ex-form-field">
              <span className="ex-ui-label">使用者昵称</span>
              <input
                type="text"
                className="ex-input"
                aria-label="使用者昵称"
                placeholder="例如：阿青、林深（留空显示“使用者”）"
                value={displayName}
                disabled={saving}
                onChange={e => setDisplayName(e.target.value)}
              />
            </label>
            <AvatarPicker
              value={avatar}
              botName={displayName.trim() || '使用者'}
              previewBotId="user-profile-self"
              onChange={setAvatar}
            />
            {error && <p className="ex-profile-editor__error" role="alert">{error}</p>}
            <div className="ex-profile-editor__foot">
              <div className="ex-profile-editor__btns">
                <button type="button" className="ex-btn ex-btn--ghost" disabled={saving} onClick={() => setEditing(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="ex-btn ex-btn--primary"
                  data-action="save-user-profile"
                  disabled={saving}
                  onClick={() => { void handleSave() }}
                >
                  <Check size={15} strokeWidth={1.5} aria-hidden="true" />
                  <span>{saving ? '保存中…' : '保存个人资料'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
