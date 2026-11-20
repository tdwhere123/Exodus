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
      <legend className="ex-ui-label">Bot Skills</legend>
      {view ? (
        <>
          <label className="ex-form-field">
            <span className="ex-meta-text">筛选方式</span>
            <select className="ex-input" value={policy.mode} onChange={event =>
              change(event.target.value === 'all' ? { mode: 'all' } : { mode: 'allow', skills: [] })}>
              <option value="all">全部可用 Skills</option>
              <option value="allow">仅选中的 Skills</option>
            </select>
          </label>
          {policy.mode === 'allow' && (
            <div className="ex-skill-filter__options">
              {view.available.map(skill => (
                <label key={skill.name} className="ex-checkbox-row" title={skill.description}>
                  <span>{skill.name} <span className="ex-meta-text">· {skill.source}</span></span>
                  <input type="checkbox" checked={policy.skills.includes(skill.name)} onChange={event => toggle(skill.name, event.target.checked)} />
                </label>
              ))}
              {view.missing.filter(name => policy.skills.includes(name)).map(name => (
                <label key={name} className="ex-checkbox-row">
                  <span>{name} · 缺失或不可用</span>
                  <input type="checkbox" checked onChange={() => toggle(name, false)} />
                </label>
              ))}
              {view.available.length === 0 && <p className="ex-meta-text">当前目录没有可用 Skills。</p>}
            </div>
          )}
          <p className="ex-meta-text" role="status">
            {saved ? '已保存；运行时生效尚未接通' : '筛选可保存，运行时生效尚未接通。公共 Worker 使用其工作目录的 Skills。'}
          </p>
          <button type="button" className="ex-btn ex-btn--secondary" onClick={() => void save()}>
            {busy ? '保存中…' : '保存 Skill 筛选'}
          </button>
        </>
      ) : !error && <p role="status" className="ex-meta-text">正在读取 Skills</p>}
      {error && <p role="alert" className="ex-profile-editor__error">{error}</p>}
    </fieldset>
  )
}
