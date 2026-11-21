import { useEffect, useState } from 'react'
import { botId, type BotRecord, type BotSkillsView, type ExodusHostPort, type SkillFilterPolicy } from '@exodus/protocol'

export function BotSkillFilter({ bot, hostPort, onRefreshHost }: {
  readonly bot: BotRecord
  readonly hostPort: ExodusHostPort
  readonly onRefreshHost: () => Promise<void>
}) {
  const [view, setView] = useState<BotSkillsView>()
  const [policy, setPolicy] = useState<SkillFilterPolicy>({ mode: 'all' })
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let active = true
    void hostPort.request('botSkills', { botId: bot.botId }).then(result => {
      if (active) { setView(result); setPolicy(result.policy) }
    }, reason => { if (active) setError(String(reason?.message ?? reason)) })
    return () => { active = false }
  }, [hostPort, bot.botId, bot.version])

  function change(next: SkillFilterPolicy) {
    setPolicy(next)
    setSaved(false)
    setError(undefined)
  }

  async function save() {
    setBusy(true)
    setError(undefined)
    try {
      await hostPort.request('updateBotProfile', {
        botId: botId(bot.botId), expectedVersion: bot.version, skillFilterPolicy: JSON.stringify(policy),
      })
      setSaved(true)
      await onRefreshHost()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  function toggle(name: string, checked: boolean) {
    if (policy.mode !== 'allow') return
    change({ mode: 'allow', skills: checked ? [...policy.skills, name] : policy.skills.filter(skill => skill !== name) })
  }

  return (
    <fieldset className="ex-skill-filter" disabled={busy}>
      <legend className="ex-skill-filter__legend">Bot Skills</legend>
      {view ? (
        <>
          <div className="ex-skill-filter__row">
            <label className="ex-skill-filter__mode">
              <span className="ex-meta-text">筛选方式</span>
              <select
                className="ex-skill-filter__select ex-select-quiet"
                value={policy.mode}
                onChange={event =>
                  change(event.target.value === 'all' ? { mode: 'all' } : { mode: 'allow', skills: [] })}
              >
                <option value="all">全部可用 Skills</option>
                <option value="allow">仅选中的 Skills</option>
              </select>
            </label>
            <button type="button" className="ex-btn ex-btn--secondary ex-skill-filter__save" onClick={() => void save()}>
              {busy ? '保存中…' : '保存 Skill 筛选'}
            </button>
          </div>
          {policy.mode === 'allow' && (
            <div className="ex-skill-filter__options">
              {view.available.map(skill => {
                const checked = policy.skills.includes(skill.name)
                return (
                  <label
                    key={skill.name}
                    className="ex-skill-chip"
                    data-checked={checked ? 'true' : 'false'}
                    title={skill.description}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={event => toggle(skill.name, event.target.checked)}
                    />
                    <span className="ex-skill-chip__name">{skill.name}</span>
                    <span className="ex-skill-chip__source">{skill.source}</span>
                  </label>
                )
              })}
              {view.missing.filter(name => policy.skills.includes(name)).map(name => (
                <label key={name} className="ex-skill-chip ex-skill-chip--missing" data-checked="true">
                  <input type="checkbox" checked onChange={() => toggle(name, false)} />
                  <span className="ex-skill-chip__name">{name}</span>
                  <span className="ex-skill-chip__source">缺失或不可用</span>
                </label>
              ))}
              {view.available.length === 0 && <p className="ex-meta-text ex-skill-filter__note">当前目录没有可用 Skills。</p>}
            </div>
          )}
          <p className="ex-meta-text ex-skill-filter__note" role="status">
            {saved
              ? '已保存；已在当前 Bot 的 Main / Room / Fork 运行时生效（公共 Worker 保持独立发现全局与工作目录 Skills）。'
              : '保存后在当前 Bot 的 Main / Room / Fork 对话运行时生效；公共 Worker 独立发现其工作目录与全局 Skills。'}
          </p>
        </>
      ) : !error && <p role="status" className="ex-meta-text ex-skill-filter__note">正在读取 Skills</p>}
      {error && <p role="alert" className="ex-profile-editor__error">{error}</p>}
    </fieldset>
  )
}
