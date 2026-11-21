import { useState } from 'react'
import { FileKey2, Upload } from 'lucide-react'
import type { ModelConnectionsSurfacePort } from '@exodus/protocol'

export function CredentialImportPanel({
  port,
  providerId,
  disabled = false,
  onImported,
}: {
  readonly port: ModelConnectionsSurfacePort
  readonly providerId: string
  readonly disabled?: boolean | undefined
  readonly onImported: () => Promise<void>
}) {
  const [expanded, setExpanded] = useState(false)
  const [filePath, setFilePath] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ readonly tone: 'ok' | 'error'; readonly text: string } | null>(null)

  if (typeof port.importCredentialFile !== 'function') return null

  const handleImport = async () => {
    const trimmed = filePath.trim()
    if (!trimmed) {
      setFeedback({ tone: 'error', text: '请输入本机凭据文件的绝对路径' })
      return
    }
    setBusy(true)
    setFeedback(null)
    try {
      const res = await port.importCredentialFile!({ providerId, filePath: trimmed })
      if (res.status !== 'ok') {
        setFeedback({ tone: 'error', text: res.status === 'denied' ? res.reason : '凭据导入服务暂不可用' })
        return
      }
      setFilePath('')
      setFeedback({ tone: 'ok', text: '已从本机凭据文件安全导入密钥并刷新模型目录' })
      await onImported()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ex-cred-import" data-credential-import={providerId}>
      <button
        type="button"
        className="ex-cred-import__toggle"
        data-action="import-credential-file"
        aria-expanded={expanded}
        disabled={disabled}
        onClick={() => {
          setExpanded(prev => !prev)
          setFeedback(null)
        }}
      >
        <FileKey2 size={13} strokeWidth={1.5} aria-hidden="true" />
        <span>从本机凭据文件导入</span>
      </button>

      {expanded && (
        <div className="ex-cred-import__box">
          <div className="ex-conn-inline-row">
            <input
              type="text"
              className="ex-input ex-conn-input ex-mono"
              aria-label={`${providerId} 本机凭据文件路径`}
              placeholder="输入绝对路径（支持 JSON / .env / 纯文本密钥文件）"
              value={filePath}
              disabled={disabled || busy}
              onChange={e => setFilePath(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleImport()
                }
              }}
            />
            <button
              type="button"
              className="ex-btn ex-btn--secondary ex-conn-compact-btn"
              data-action="submit-credential-import"
              disabled={disabled || busy || !filePath.trim()}
              onClick={() => { void handleImport() }}
            >
              <Upload size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>{busy ? '导入中…' : '导入密钥'}</span>
            </button>
          </div>
          {feedback && (
            <p
              className={feedback.tone === 'error' ? 'ex-profile-editor__error' : 'ex-conn-feedback'}
              role={feedback.tone === 'error' ? 'alert' : 'status'}
            >
              {feedback.text}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
