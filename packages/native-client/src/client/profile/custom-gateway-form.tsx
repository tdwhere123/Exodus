import { useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import {
  CUSTOM_GATEWAY_PRESETS,
  type CustomGatewayPreset,
  type ModelConnectionsSurfacePort,
  type ModelProviderConnectionView,
  type ModelProviderProtocol,
} from '@exodus/protocol'
import { buildInferredModelSpec } from './connection-models-section.tsx'

function deriveCredentialRef(providerId: string): string {
  const token = providerId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return `EXODUS_CUSTOM_${token || 'GATEWAY'}_API_KEY`
}

export function CustomGatewayForm({
  port,
  onSaved,
  onCancel,
}: {
  readonly port: ModelConnectionsSurfacePort
  readonly onSaved: (created: ModelProviderConnectionView) => Promise<void>
  readonly onCancel: () => void
}) {
  const [providerId, setProviderId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [protocol, setProtocol] = useState<ModelProviderProtocol>('openai_compatible')
  const [baseURL, setBaseURL] = useState('')
  const [keylessAllowed, setKeylessAllowed] = useState(false)
  const [credentialRef, setCredentialRef] = useState('')
  const [initialApiKey, setInitialApiKey] = useState('')
  const [modelsInput, setModelsInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const applyPreset = (preset: CustomGatewayPreset) => {
    setProviderId(preset.providerId)
    setDisplayName(preset.displayName)
    setProtocol(preset.protocol)
    setBaseURL(preset.baseURL)
    setKeylessAllowed(preset.keylessAllowed)
    setCredentialRef(preset.credentialRef ?? '')
    setModelsInput(preset.models.map(m => m.id).join(', '))
    setError(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const cleanId = providerId.trim().toLowerCase()
    const cleanName = displayName.trim() || cleanId
    const cleanUrl = baseURL.trim()
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleanId)) {
      setError('服务商 ID 须以小写字母或数字开头，仅含小写字母、数字、点、下划线或连字符。')
      return
    }
    if (!/^https?:\/\/.+/.test(cleanUrl)) {
      setError('请输入以 http:// 或 https:// 开头的有效 Base URL。')
      return
    }
    const trimmedRef = credentialRef.trim()
    const effectiveRef = trimmedRef || (keylessAllowed ? null : deriveCredentialRef(cleanId))
    if (effectiveRef !== null && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(effectiveRef)) {
      setError('凭据环境变量名仅支持字母、数字与下划线，且不能以数字开头。')
      return
    }
    const modelIds = [...new Set(modelsInput.split(/[,\n]+/).map(s => s.trim()).filter(Boolean))]
    setBusy(true)
    setError(null)
    try {
      const saved = await port.saveRoute({
        providerId: cleanId,
        displayName: cleanName,
        protocol,
        baseURL: cleanUrl,
        credentialRef: effectiveRef,
        keylessAllowed,
        enabled: true,
        models: modelIds.map(id => buildInferredModelSpec(id, protocol)),
      })
      if (saved.status !== 'ok') {
        setError(saved.status === 'denied' ? saved.reason : '模型配置服务暂不可用')
        return
      }
      let latest = saved.value
      const trimmedKey = initialApiKey.trim()
      if (trimmedKey) {
        const keyed = await port.setApiKey({ providerId: cleanId, apiKey: trimmedKey })
        if (keyed.status !== 'ok') {
          setError(keyed.status === 'denied' ? keyed.reason : '网关已保存，但 API Key 写入失败')
          return
        }
        latest = keyed.value
      }
      setInitialApiKey('')
      await onSaved(latest)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="ex-conn-gateway-form" data-custom-gateway-form="true" onSubmit={handleSubmit}>
      <div className="ex-conn-gateway-form__head">
        <div>
          <h4 className="ex-conn-gateway-form__title">添加自定义网关</h4>
          <p className="ex-conn-gateway-form__sub">接入本地 Ollama、vLLM 或私有 OpenAI / Anthropic / Gemini 兼容代理。</p>
        </div>
        <button type="button" className="ex-btn ex-btn--ghost ex-conn-icon-btn" aria-label="关闭新增网关表单" onClick={onCancel}>
          <X size={15} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      <div className="ex-conn-presets" role="group" aria-label="常用网关模板">
        {CUSTOM_GATEWAY_PRESETS.map(preset => (
          <button
            key={preset.presetId}
            type="button"
            className="ex-conn-preset-chip"
            data-gateway-preset={preset.presetId}
            onClick={() => applyPreset(preset)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="ex-conn-form-grid">
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">服务商 ID</span>
          <input
            type="text"
            className="ex-input ex-conn-input ex-mono"
            placeholder="例如：ollama 或 local-gateway"
            value={providerId}
            onChange={e => setProviderId(e.target.value)}
            required
          />
        </label>
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">显示名称</span>
          <input
            type="text"
            className="ex-input ex-conn-input"
            placeholder="例如：本地 Ollama"
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            required
          />
        </label>
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">协议类型</span>
          <select
            className="ex-conn-select ex-select-quiet"
            value={protocol}
            onChange={e => setProtocol(e.target.value as ModelProviderProtocol)}
          >
            <option value="openai_compatible">OpenAI 兼容（/chat/completions）</option>
            <option value="anthropic_messages">Anthropic Messages（/v1/messages）</option>
            <option value="gemini">Google Gemini（streamGenerateContent）</option>
          </select>
        </label>
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">Base URL</span>
          <input
            type="url"
            className="ex-input ex-conn-input ex-mono"
            placeholder="http://127.0.0.1:11434/v1"
            value={baseURL}
            onChange={e => setBaseURL(e.target.value)}
            required
          />
        </label>
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">凭据键名（可选）</span>
          <input
            type="text"
            className="ex-input ex-conn-input ex-mono"
            placeholder={providerId.trim() ? deriveCredentialRef(providerId) : 'EXODUS_CUSTOM_API_KEY'}
            value={credentialRef}
            onChange={e => setCredentialRef(e.target.value)}
          />
        </label>
        <label className="ex-conn-field">
          <span className="ex-conn-field__label">初始 API Key（可选，仅写入本地安全存储）</span>
          <input
            type="password"
            autoComplete="new-password"
            className="ex-input ex-conn-input ex-mono"
            placeholder={keylessAllowed ? '本地免密可留空' : 'sk-...'}
            value={initialApiKey}
            onChange={e => setInitialApiKey(e.target.value)}
          />
        </label>
      </div>

      <label className="ex-conn-field">
        <span className="ex-conn-field__label">初始模型 ID（多个用逗号分隔，也可保存后自动拉取）</span>
        <input
          type="text"
          className="ex-input ex-conn-input ex-mono"
          placeholder="例如：qwen2.5:14b, llama3.3"
          value={modelsInput}
          onChange={e => setModelsInput(e.target.value)}
        />
      </label>

      <label className="ex-conn-checkbox-row">
        <input
          type="checkbox"
          checked={keylessAllowed}
          onChange={e => setKeylessAllowed(e.target.checked)}
        />
        <span>允许免密本地调用（适用于本地 Ollama / vLLM 等无需密钥的服务）</span>
      </label>

      {error && <p className="ex-profile-editor__error" role="alert">{error}</p>}

      <div className="ex-conn-gateway-form__actions">
        <button type="submit" className="ex-btn ex-btn--primary" disabled={busy}>
          <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>{busy ? '正在保存…' : '保存并接入网关'}</span>
        </button>
        <button type="button" className="ex-btn ex-btn--ghost" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  )
}
