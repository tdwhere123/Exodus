import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, KeyRound, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type {
  ModelConnectionsSurfacePort,
  ModelProviderConnectionView,
  ModelProviderProtocol,
  ModelRouteModelSpec,
  TestModelConnectionResult,
} from '@exodus/protocol'
import { formatEffortLabel } from '../shell/model-label.ts'
import {
  connectionStatus,
  formatCredentialSourceLabel,
  formatProtocolLabel,
} from './provider-directory-model.ts'

export function ProfileConnectionCard({
  connection,
  port,
  successes,
  defaultOpen = false,
  onMutated,
}: {
  readonly connection: ModelProviderConnectionView
  readonly port: ModelConnectionsSurfacePort
  readonly successes: Readonly<Record<string, number>>
  readonly defaultOpen?: boolean
  readonly onMutated: () => Promise<void>
}) {
  const status = connectionStatus(connection, successes)
  const monogram = connection.providerId.slice(0, 2).toUpperCase()

  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [baseURLDraft, setBaseURLDraft] = useState(connection.baseURL ?? '')
  const [displayNameDraft, setDisplayNameDraft] = useState(connection.displayName)
  const [protocolDraft, setProtocolDraft] = useState<ModelProviderProtocol>(connection.protocol ?? 'openai_compatible')
  const [keylessDraft, setKeylessDraft] = useState(connection.keylessAllowed)
  const [enabledDraft, setEnabledDraft] = useState(connection.enabled)
  const [newModelId, setNewModelId] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ readonly tone: 'ok' | 'error'; readonly text: string } | null>(null)
  const [probe, setProbe] = useState<TestModelConnectionResult | null>(null)
  const openedByKeyboardRef = useRef(false)

  useEffect(() => {
    setBaseURLDraft(connection.baseURL ?? '')
    setDisplayNameDraft(connection.displayName)
    setProtocolDraft(connection.protocol ?? 'openai_compatible')
    setKeylessDraft(connection.keylessAllowed)
    setEnabledDraft(connection.enabled)
  }, [connection.baseURL, connection.displayName, connection.protocol, connection.keylessAllowed, connection.enabled])

  const persistRoute = async (
    nextModels: readonly ModelRouteModelSpec[],
    overrides?: {
      readonly displayName?: string
      readonly baseURL?: string
      readonly protocol?: ModelProviderProtocol
      readonly keylessAllowed?: boolean
      readonly enabled?: boolean
    },
    action = 'saveRoute',
    successMessage = '路由配置已保存并热更新',
  ) => {
    const url = (overrides?.baseURL ?? baseURLDraft).trim()
    if (!/^https?:\/\/.+/.test(url)) {
      setFeedback({ tone: 'error', text: '请输入有效的 http:// 或 https:// Base URL' })
      return
    }
    setBusyAction(action)
    setFeedback(null)
    try {
      const res = await port.saveRoute({
        providerId: connection.providerId,
        displayName: (overrides?.displayName ?? displayNameDraft).trim() || connection.providerId,
        protocol: overrides?.protocol ?? protocolDraft,
        baseURL: url,
        credentialRef: connection.credential.ref,
        keylessAllowed: overrides?.keylessAllowed ?? keylessDraft,
        enabled: overrides?.enabled ?? enabledDraft,
        models: nextModels,
      })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '模型配置服务暂不可用' })
        return
      }
      setFeedback({ tone: 'ok', text: successMessage })
      await onMutated()
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveKey = async () => {
    const key = apiKeyDraft.trim()
    if (!key) {
      setFeedback({ tone: 'error', text: '请输入 API Key 后再保存' })
      return
    }
    setBusyAction('setApiKey')
    setFeedback(null)
    try {
      const res = await port.setApiKey({ providerId: connection.providerId, apiKey: key })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '本地凭据存储暂不可用' })
        return
      }
      setApiKeyDraft('')
      setFeedback({ tone: 'ok', text: 'API Key 已写入本地 0600 安全存储，服务商目录已热更新' })
      await onMutated()
    } finally {
      setBusyAction(null)
    }
  }

  const handleClearKey = async () => {
    setBusyAction('clearApiKey')
    setFeedback(null)
    try {
      const res = await port.clearApiKey({ providerId: connection.providerId })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '清除凭据失败' })
        return
      }
      setApiKeyDraft('')
      setFeedback({ tone: 'ok', text: '已从本地安全存储移除 API Key' })
      await onMutated()
    } finally {
      setBusyAction(null)
    }
  }

  const handleTest = async () => {
    setBusyAction('test')
    setFeedback(null)
    try {
      const res = await port.testConnection({ providerId: connection.providerId })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '测试服务暂不可用' })
        return
      }
      setProbe(res.value)
    } finally {
      setBusyAction(null)
    }
  }

  const handleAddModel = async (rawId: string) => {
    const id = rawId.trim()
    if (!id) return
    if (connection.models.some(m => m.id === id)) {
      setFeedback({ tone: 'ok', text: `模型 ${id} 已在列表中` })
      return
    }
    const next: ModelRouteModelSpec[] = [
      ...connection.models,
      { id, name: id, contextWindow: null, efforts: [], defaultEffort: null },
    ]
    await persistRoute(next, undefined, 'addModel', `已添加模型 ${id}`)
    if (rawId === newModelId) setNewModelId('')
  }

  const handleRemoveModel = async (id: string) => {
    const next = connection.models.filter(m => m.id !== id)
    await persistRoute(next, undefined, `rm:${id}`, `已移除模型 ${id}`)
  }

  const handleDeleteCustom = async () => {
    setBusyAction('delete')
    setFeedback(null)
    try {
      const res = await port.deleteCustomRoute({ providerId: connection.providerId })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '删除失败' })
        return
      }
      await onMutated()
    } finally {
      setBusyAction(null)
    }
  }

  const existingIds = new Set(connection.models.map(m => m.id))
  const needsBaseUrl = connection.managedByExodus && connection.registered && !connection.baseURL
  const sourceLabel = formatCredentialSourceLabel(connection.credential.source)
  const maskedLabel = connection.credential.masked ?? '已配置'
  const credentialSummary = connection.credential.configured
    ? (maskedLabel === sourceLabel ? maskedLabel : `${maskedLabel} · ${sourceLabel}`)
    : connection.keylessAllowed
      ? '本地免密'
      : (connection.credential.ref ?? '未配置密钥')
  const protocolLabel = formatProtocolLabel(connection.protocol)
  const showProtocolLabel = !(
    protocolLabel === '宿主原生'
    && (!connection.managedByExodus || credentialSummary.includes('宿主原生'))
  )

  return (
    <details
      className="ex-conn-item"
      data-provider-card={connection.providerId}
      open={defaultOpen || undefined}
    >
      <summary
        className="ex-conn-row"
        onPointerDown={() => { openedByKeyboardRef.current = false }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') openedByKeyboardRef.current = true
        }}
        onClick={e => {
          if (!openedByKeyboardRef.current) e.currentTarget.blur()
        }}
      >
        <span className="ex-conn-tile" aria-hidden="true">{monogram}</span>
        <span className="ex-conn-meta">
          <span className="ex-conn-name-row">
            <span className="ex-conn-name">{connection.displayName}</span>
            {connection.isCustom && <span className="ex-conn-origin-tag">自定义网关</span>}
            {!connection.managedByExodus && <span className="ex-conn-origin-tag">宿主原生</span>}
            {needsBaseUrl && <span className="ex-conn-url-hint" data-missing-base-url="true">待填写接口地址</span>}
          </span>
          <span className="ex-conn-auth">
            <span className="ex-mono ex-conn-env">{credentialSummary}</span>
            {showProtocolLabel && (
              <>
                <span className="ex-conn-auth-sep" aria-hidden="true">·</span>
                <span>{protocolLabel}</span>
              </>
            )}
            {connection.models.length > 0 && (
              <>
                <span className="ex-conn-auth-sep" aria-hidden="true">·</span>
                <span>{connection.models.length} 个模型</span>
              </>
            )}
          </span>
        </span>
        <span className="ex-conn-right">
          <span className="ex-conn-status" data-tone={status.tone}>
            <span className="ex-conn-status__dot" aria-hidden="true" />
            <span className="ex-conn-status__label">{status.label}</span>
          </span>
          <ChevronRight size={15} strokeWidth={1.5} className="ex-conn-chevron" aria-hidden="true" />
        </span>
      </summary>

      <div className="ex-conn-models">
        {connection.configError && <p className="ex-profile-editor__error">{connection.configError}</p>}
        {status.lastSuccessAt !== undefined && (
          <p className="ex-conn-last-ok">
            最近一次调用成功：<time>{new Date(status.lastSuccessAt).toLocaleString()}</time>
          </p>
        )}

        {connection.managedByExodus ? (
          <>
            <div className="ex-conn-block">
              <div className="ex-conn-block__head">
                <span className="ex-conn-block__label">
                  <KeyRound size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>API 密钥</span>
                  {connection.credential.ref && (
                    <span className="ex-mono ex-conn-ref-tag">{connection.credential.ref}</span>
                  )}
                </span>
                {connection.credential.configured && (
                  <span className="ex-conn-cred-badge ex-mono" data-credential-masked="true">
                    {connection.credential.masked ?? '已配置'} · {formatCredentialSourceLabel(connection.credential.source)}
                  </span>
                )}
              </div>
              <div className="ex-conn-inline-row">
                <input
                  type="password"
                  autoComplete="new-password"
                  className="ex-input ex-conn-input ex-mono"
                  aria-label={`${connection.displayName} API Key`}
                  placeholder={connection.credential.configured ? '输入新密钥以覆盖（仅写入本地安全存储）' : '粘贴 API Key（仅写入本地 0600 存储，绝不回传）'}
                  value={apiKeyDraft}
                  disabled={busyAction !== null || !connection.credential.writable}
                  onChange={e => setApiKeyDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="ex-btn ex-btn--primary ex-conn-compact-btn"
                  data-action="save-api-key"
                  disabled={busyAction !== null || !apiKeyDraft.trim() || !connection.credential.writable}
                  onClick={() => void handleSaveKey()}
                >
                  {busyAction === 'setApiKey' ? '保存中…' : '保存密钥'}
                </button>
                {connection.credential.configured && connection.credential.writable && (
                  <button
                    type="button"
                    className="ex-btn ex-btn--ghost ex-conn-compact-btn"
                    data-action="clear-api-key"
                    disabled={busyAction !== null}
                    onClick={() => void handleClearKey()}
                  >
                    {busyAction === 'clearApiKey' ? '清除中…' : '清除密钥'}
                  </button>
                )}
              </div>
            </div>

            <div className="ex-conn-block">
              <div className="ex-conn-block__head">
                <span className="ex-conn-block__label">
                  <span>接口地址与连接</span>
                  {!baseURLDraft.trim() && (
                    <span className="ex-conn-url-hint" data-missing-base-url="true">待填写接口地址</span>
                  )}
                </span>
                <div className="ex-conn-toggles">
                  <label className="ex-conn-inline-check">
                    <input
                      type="checkbox"
                      checked={keylessDraft}
                      disabled={busyAction !== null}
                      onChange={e => setKeylessDraft(e.target.checked)}
                    />
                    <span>免密调用</span>
                  </label>
                  <label className="ex-conn-inline-check">
                    <input
                      type="checkbox"
                      checked={enabledDraft}
                      disabled={busyAction !== null}
                      onChange={e => setEnabledDraft(e.target.checked)}
                    />
                    <span>已启用</span>
                  </label>
                </div>
              </div>
              <div className="ex-conn-inline-row">
                <input
                  type="url"
                  className="ex-input ex-conn-input ex-mono"
                  aria-label={`${connection.displayName} Base URL`}
                  placeholder={`请输入 ${connection.displayName} 接口地址（如 https://api.example.com/v1）`}
                  value={baseURLDraft}
                  disabled={busyAction !== null}
                  onChange={e => setBaseURLDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="ex-btn ex-btn--secondary ex-conn-compact-btn"
                  data-action="save-route"
                  disabled={busyAction !== null}
                  onClick={() => void persistRoute(connection.models)}
                >
                  {busyAction === 'saveRoute' ? '保存中…' : '保存配置'}
                </button>
                <button
                  type="button"
                  className="ex-btn ex-btn--secondary ex-conn-compact-btn"
                  data-action="test-connection"
                  disabled={busyAction !== null}
                  onClick={() => void handleTest()}
                >
                  <RefreshCw size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>{busyAction === 'test' ? '测试中…' : '测试连接 / 拉取模型'}</span>
                </button>
              </div>
            </div>

            {probe && (
              <div className="ex-conn-probe" data-probe-ok={probe.ok} role="status">
                <div className="ex-conn-probe__head">
                  <span>{probe.message}</span>
                  <span className="ex-mono ex-conn-probe__latency">{probe.latencyMs} ms</span>
                </div>
                {probe.discoveredModels.length > 0 && (
                  <div className="ex-conn-discovered" aria-label="探测到的模型候选">
                    {probe.discoveredModels.slice(0, 24).map(modelId => {
                      const alreadyAdded = existingIds.has(modelId)
                      return (
                        <button
                          key={modelId}
                          type="button"
                          className="ex-conn-discovered-chip ex-mono"
                          data-discovered-model={modelId}
                          data-added={alreadyAdded}
                          disabled={alreadyAdded || busyAction !== null}
                          onClick={() => void handleAddModel(modelId)}
                        >
                          {alreadyAdded
                            ? <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                            : <Plus size={11} strokeWidth={1.75} aria-hidden="true" />}
                          <span>{modelId}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {feedback && (
              <p
                className={feedback.tone === 'error' ? 'ex-profile-editor__error' : 'ex-conn-feedback'}
                role={feedback.tone === 'error' ? 'alert' : 'status'}
              >
                {feedback.text}
              </p>
            )}
          </>
        ) : (
          <p className="ex-meta-text ex-conn-note">此服务商由宿主原生插件注册，此处提供只读状态与已注册模型目录。</p>
        )}

        <div className="ex-conn-block">
          <div className="ex-conn-block__head">
            <span className="ex-conn-block__label">已配置模型</span>
          </div>
          {connection.models.length === 0 && <p className="ex-meta-text ex-conn-note">暂无模型，可点击「测试连接 / 拉取模型」或手动添加。</p>}
          {connection.models.map(entry => (
            <div key={entry.id} className="ex-conn-model-row">
              <div className="ex-conn-model-name">
                <span className="ex-ui-label">{entry.name}</span>
                <span className="ex-mono ex-conn-model-id">{entry.id}</span>
              </div>
              <div className="ex-conn-model-actions">
                <div className="ex-conn-efforts" aria-label="支持的推理档位">
                  {entry.efforts.length === 0 ? <span className="ex-conn-effort-chip">默认</span> :
                    entry.efforts.map(effort => (
                      <span key={effort} className="ex-conn-effort-chip" data-default={entry.defaultEffort === effort}>
                        {formatEffortLabel(effort) ?? effort}{entry.defaultEffort === effort ? ' · 默认' : ''}
                      </span>
                    ))}
                </div>
                {connection.managedByExodus && (
                  <button
                    type="button"
                    className="ex-conn-model-rm"
                    aria-label={`移除模型 ${entry.id}`}
                    disabled={busyAction !== null}
                    onClick={() => void handleRemoveModel(entry.id)}
                  >
                    <X size={13} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          ))}

          {connection.managedByExodus && (
            <div className="ex-conn-inline-row ex-conn-add-model-row">
              <input
                type="text"
                className="ex-input ex-conn-input ex-mono"
                aria-label={`为 ${connection.displayName} 添加模型 ID`}
                placeholder="输入模型 ID（例如 deepseek-chat）"
                value={newModelId}
                disabled={busyAction !== null}
                onChange={e => setNewModelId(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleAddModel(newModelId) } }}
              />
              <button
                type="button"
                className="ex-btn ex-btn--secondary ex-conn-compact-btn"
                data-action="add-model-id"
                disabled={busyAction !== null || !newModelId.trim()}
                onClick={() => void handleAddModel(newModelId)}
              >
                <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>添加模型 ID</span>
              </button>
            </div>
          )}
        </div>

        {connection.managedByExodus && connection.isCustom && (
          <div className="ex-conn-danger-row">
            <button
              type="button"
              className="ex-btn ex-btn--ghost ex-conn-delete-btn"
              data-action="delete-custom-route"
              disabled={busyAction !== null}
              onClick={() => void handleDeleteCustom()}
            >
              <Trash2 size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>删除自定义网关</span>
            </button>
          </div>
        )}
      </div>
    </details>
  )
}
