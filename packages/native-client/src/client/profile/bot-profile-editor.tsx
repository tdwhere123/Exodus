import { Check } from 'lucide-react'
import type { AvatarSpec, BotRecord, ExodusHostPort } from '@exodus/protocol'
import { AvatarPicker } from '../onboarding/avatar-picker.tsx'
import { CharterEditorPanel } from '../shell/charter-editor-panel.tsx'
import { DirectoryPickerField } from '../shell/directory-picker-popover.tsx'
import { BotSkillFilter } from './bot-skill-filter.tsx'

export function BotProfileEditor({
  bot,
  draftName,
  draftAvatar,
  draftSystemPrompt,
  draftDefaultCwd,
  savingProfile,
  profileError,
  hostPort,
  onChangeName,
  onChangeAvatar,
  onChangeSystemPrompt,
  onChangeDefaultCwd,
  onCancel,
  onSave,
  onRefreshHost,
}: {
  readonly bot: BotRecord
  readonly draftName: string
  readonly draftAvatar: AvatarSpec
  readonly draftSystemPrompt: string
  readonly draftDefaultCwd: string | null
  readonly savingProfile: boolean
  readonly profileError: string | null
  readonly hostPort: ExodusHostPort
  readonly onChangeName: (value: string) => void
  readonly onChangeAvatar: (value: AvatarSpec) => void
  readonly onChangeSystemPrompt: (value: string) => void
  readonly onChangeDefaultCwd: (value: string | null) => void
  readonly onCancel: () => void
  readonly onSave: () => Promise<void>
  readonly onRefreshHost: () => Promise<void>
}) {
  return (
    <div className="ex-profile-bot__editor">
      <label className="ex-form-field">
        <span className="ex-ui-label">Bot 名称</span>
        <input
          type="text"
          className="ex-input"
          value={draftName}
          onChange={e => onChangeName(e.target.value)}
          aria-label="编辑 Bot 名称"
        />
      </label>

      <AvatarPicker
        value={draftAvatar}
        botName={draftName}
        previewBotId={bot.botId}
        onChange={onChangeAvatar}
      />

      <label className="ex-form-field">
        <span className="ex-ui-label">角色人设提示词（System Prompt）</span>
        <textarea
          className="ex-charter-panel__textarea"
          rows={4}
          aria-label="角色人设提示词"
          placeholder="可选：描述该伙伴的角色定位、思考习惯与表达风格；留空则保持自然对话。"
          value={draftSystemPrompt}
          disabled={savingProfile}
          onChange={e => onChangeSystemPrompt(e.target.value)}
        />
      </label>

      <DirectoryPickerField
        value={draftDefaultCwd}
        label="默认工作目录（Default CWD）"
        onChange={onChangeDefaultCwd}
      />

      <div className="ex-profile-bot__skills">
        <BotSkillFilter bot={bot} hostPort={hostPort} onRefreshHost={onRefreshHost} />
      </div>

      <div className="ex-profile-bot__skills">
        <span className="ex-ui-label" style={{ display: 'block', marginBottom: 8 }}>
          伙伴专属约定（AGENTS.md）
        </span>
        <CharterEditorPanel hostPort={hostPort} botId={bot.botId} botName={bot.name} compact />
      </div>

      <div className="ex-profile-editor__foot">
        {profileError && <p className="ex-profile-editor__error" role="alert">{profileError}</p>}
        <div className="ex-profile-editor__btns">
          <button type="button" className="ex-btn ex-btn--ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="ex-btn ex-btn--primary"
            disabled={savingProfile || !draftName.trim()}
            onClick={() => { void onSave() }}
          >
            <Check size={15} strokeWidth={1.5} aria-hidden="true" />
            <span>{savingProfile ? '保存中…' : '保存修改'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
