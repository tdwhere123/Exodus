import { useCallback, useEffect, useState } from 'react'
import { Check, FileText, RefreshCw } from 'lucide-react'
import { botId as toBotId, type CharterDocumentView, type ExodusHostPort } from '@exodus/protocol'

export interface CharterEditorPanelProps {
  readonly hostPort: ExodusHostPort
  readonly botId: string | null
  readonly botName?: string | undefined
  readonly allowScopeSwitch?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly onSaved?: ((doc: CharterDocumentView) => void) | undefined
}

const CHARTER_PLACEHOLDER = [
  '记录长期有效的协作约定，例如：',
  '- 回复语言、语气与篇幅偏好',
  '- 项目目录结构、代码风格与禁止事项',
  '- 每次对话始终自动注入上下文，无需开启 Alaya',
].join('\n')

export function CharterEditorPanel({
  hostPort,
  botId,
  botName,
  allowScopeSwitch = false,
  compact = false,
  onSaved,
}: CharterEditorPanelProps) {
  const [scopeMode, setScopeMode] = useState<'bot' | 'shared'>(() => (botId ? 'bot' : 'shared'))
  const effectiveScope: 'bot' | 'shared' = botId && allowScopeSwitch ? scopeMode : (botId ? 'bot' : 'shared')
  const targetBotId = effectiveScope === 'bot' && botId ? toBotId(botId) : null

  const [doc, setDoc] = useState<CharterDocumentView | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)

  useEffect(() => {
    setScopeMode(botId ? 'bot' : 'shared')
  }, [botId])

  const loadCharter = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const loaded = await hostPort.request('readCharter', { botId: targetBotId })
      setDoc(loaded)
      setDraft(loaded.content)
      setJustSaved(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [hostPort, targetBotId])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void hostPort.request('readCharter', { botId: targetBotId }).then(
      loaded => {
        if (!active) return
        setDoc(loaded)
        setDraft(loaded.content)
        setJustSaved(false)
        setLoading(false)
      },
      reason => {
        if (!active) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      },
    )
    return () => { active = false }
  }, [hostPort, targetBotId])

  const dirty = doc !== null && draft !== doc.content
  const scopePath = targetBotId ? `bots/${targetBotId}/AGENTS.md` : 'charters/AGENTS.md'

  const handleSave = async () => {
    if (saving || loading) return
    setSaving(true)
    setError(null)
    setJustSaved(false)
    try {
      const saved = await hostPort.request('saveCharter', {
        botId: targetBotId,
        content: draft,
        expectedVersion: doc?.version ?? null,
      })
      setDoc(saved)
      setDraft(saved.content)
      setJustSaved(true)
      onSaved?.(saved)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={compact ? 'ex-charter-panel ex-charter-panel--compact' : 'ex-charter-panel'}
      data-charter-editor="true"
      data-charter-scope={effectiveScope}
    >
      {allowScopeSwitch && botId && (
        <div className="ex-charter-panel__scopes" role="tablist" aria-label="约定作用域">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveScope === 'bot'}
            className="ex-charter-panel__scope-btn"
            data-charter-scope-tab="bot"
            onClick={() => setScopeMode('bot')}
          >
            {botName ? `${botName} 专属约定` : '伙伴专属约定'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveScope === 'shared'}
            className="ex-charter-panel__scope-btn"
            data-charter-scope-tab="shared"
            onClick={() => setScopeMode('shared')}
          >
            全局共用约定
          </button>
        </div>
      )}

      <div className="ex-charter-panel__meta">
        <span className="ex-charter-panel__path ex-mono" title={scopePath}>
          <FileText size={12.5} strokeWidth={1.5} aria-hidden="true" />
          <span>{scopePath}</span>
        </span>
        <div className="ex-charter-panel__badges">
          {doc !== null && (
            <span className="ex-charter-panel__version ex-mono ex-tabular" data-charter-version={doc.version}>
              v{doc.version}
            </span>
          )}
          {dirty && <span className="ex-charter-panel__dirty" data-charter-dirty="true">未保存修改</span>}
          {!dirty && justSaved && (
            <span className="ex-charter-panel__saved" role="status">
              <Check size={11.5} strokeWidth={1.5} aria-hidden="true" />
              <span>已保存</span>
            </span>
          )}
        </div>
      </div>

      {loading ? (
        <div className="ex-skeleton-group" role="status" aria-label="正在读取 AGENTS.md 约定">
          <span className="ex-meta-text">正在读取约定文档…</span>
          <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
          <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
        </div>
      ) : (
        <textarea
          className="ex-charter-panel__textarea"
          aria-label={targetBotId ? `${botName ?? targetBotId} 专属约定 AGENTS.md` : '全局共用约定 AGENTS.md'}
          rows={compact ? 6 : 8}
          placeholder={CHARTER_PLACEHOLDER}
          value={draft}
          disabled={saving}
          onChange={e => {
            setDraft(e.target.value)
            if (justSaved) setJustSaved(false)
          }}
        />
      )}

      {error && (
        <div className="ex-charter-panel__error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ex-btn ex-btn--ghost ex-charter-panel__reload"
            onClick={() => { void loadCharter() }}
          >
            <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
            <span>重新加载</span>
          </button>
        </div>
      )}

      <div className="ex-charter-panel__foot">
        <span className="ex-meta-text">
          {targetBotId ? '仅注入当前伙伴的对话上下文' : '注入所有活跃伙伴的共享协作规范'}
        </span>
        <button
          type="button"
          className="ex-btn ex-btn--primary ex-charter-panel__save"
          data-action="save-charter"
          disabled={loading || saving || !dirty}
          onClick={() => { void handleSave() }}
        >
          <Check size={13.5} strokeWidth={1.5} aria-hidden="true" />
          <span>{saving ? '保存中…' : '保存约定'}</span>
        </button>
      </div>
    </div>
  )
}
