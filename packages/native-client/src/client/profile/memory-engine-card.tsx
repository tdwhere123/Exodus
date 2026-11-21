import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  GitBranch,
  Radar,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import type { MemoryEngineStatusView, MemorySurfacePort } from '@exodus/protocol'

function formatVersionBadge(engine: MemoryEngineStatusView): string | null {
  if (engine.daemonVersion && engine.protocolVersion) {
    return `Alaya ${engine.daemonVersion} · Protocol ${engine.protocolVersion}`
  }
  if (engine.daemonVersion) return `Alaya ${engine.daemonVersion}`
  if (engine.protocolVersion) return `Protocol ${engine.protocolVersion}`
  return null
}

function formatCompactVersion(engine: MemoryEngineStatusView): string {
  if (engine.daemonVersion && engine.protocolVersion) {
    return `v${engine.daemonVersion} (Protocol ${engine.protocolVersion})`
  }
  if (engine.daemonVersion) return `v${engine.daemonVersion}`
  return '本地守护进程就绪'
}

const ZEN_PILLARS: readonly {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly icon: 'acl' | 'graph' | 'gov'
}[] = [
  {
    id: 'acl',
    title: '私密与共享交集门禁',
    description: '隔离主会话私库与 Room 共享边界，临时 Worker 默认不装载长期记忆。',
    icon: 'acl',
  },
  {
    id: 'graph',
    title: '一跳来源溯源图谱',
    description: '按需展开有界邻域关系，点击直达原对话消息锚点或只读外部来源摘录。',
    icon: 'graph',
  },
  {
    id: 'gov',
    title: '纠错与软移除治理',
    description: '经幂等回执交由 Alaya 异步处理更正与冷存软移除，原始来源保持只读。',
    icon: 'gov',
  },
]

function PillarIcon({ kind }: { readonly kind: 'acl' | 'graph' | 'gov' }) {
  if (kind === 'acl') return <ShieldCheck size={15} strokeWidth={1.5} aria-hidden="true" />
  if (kind === 'graph') return <GitBranch size={15} strokeWidth={1.5} aria-hidden="true" />
  return <SlidersHorizontal size={15} strokeWidth={1.5} aria-hidden="true" />
}

export function MemoryEngineCard({
  engine,
  memoryPort,
  onEngineChanged,
}: {
  readonly engine: MemoryEngineStatusView
  readonly memoryPort: MemorySurfacePort
  readonly onEngineChanged: (next: MemoryEngineStatusView) => void
}) {
  const [binaryPath, setBinaryPath] = useState(engine.binaryPath ?? engine.detectedBinaryPath ?? '')
  const [dataDir, setDataDir] = useState(engine.dataDir)
  const [busyAction, setBusyAction] = useState<'detect' | 'enable' | 'disable' | null>(null)
  const actionPending = useRef(false)
  const [feedback, setFeedback] = useState<{ readonly tone: 'ok' | 'muted' | 'error'; readonly text: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => {
    setBinaryPath(engine.binaryPath ?? engine.detectedBinaryPath ?? '')
    setDataDir(engine.dataDir)
  }, [engine.binaryPath, engine.detectedBinaryPath, engine.dataDir])

  const canConfigure = Boolean(memoryPort.saveEngineConfig)
  const canDetect = Boolean(memoryPort.detectEngine)
  const versionBadge = formatVersionBadge(engine)

  const handleDetect = async () => {
    if (!memoryPort.detectEngine || actionPending.current) return
    actionPending.current = true
    setBusyAction('detect')
    setFeedback(null)
    try {
      const res = await memoryPort.detectEngine()
      if (res.status !== 'ok') {
        setFeedback({
          tone: 'muted',
          text: res.status === 'denied' ? res.reason : '本机 Alaya 检测服务暂不可用。',
        })
        return
      }
      onEngineChanged(res.value)
      if (res.value.message !== null) {
        setFeedback({ tone: 'error', text: res.value.message })
      } else if (res.value.detectedBinaryPath) {
        setBinaryPath(res.value.detectedBinaryPath)
        setFeedback({
          tone: 'ok',
          text: `已检测到本机 Alaya 入口${res.value.daemonVersion ? `（v${res.value.daemonVersion}）` : ''}。`,
        })
      } else {
        setFeedback({
          tone: 'muted',
          text: '未找到本机 Alaya。安装后可重新检测，自定义安装由宿主的 EXODUS_ALAYA_BIN 指定。',
        })
      }
    } catch {
      setFeedback({ tone: 'error', text: '未能完成本机 Alaya 检测。' })
    } finally {
      actionPending.current = false
      setBusyAction(null)
    }
  }

  const handleSave = async (enabled: boolean) => {
    if (!memoryPort.saveEngineConfig || actionPending.current) return
    const trimmedBinary = binaryPath.trim()
    const trimmedDataDir = dataDir.trim()
    if (enabled && !trimmedBinary) {
      setFeedback({ tone: 'error', text: '请先检测本机 Alaya。' })
      return
    }
    actionPending.current = true
    setBusyAction(enabled ? 'enable' : 'disable')
    setFeedback(null)
    try {
      const res = await memoryPort.saveEngineConfig({
        enabled,
        binaryPath: enabled ? trimmedBinary : null,
        ...(trimmedDataDir ? { dataDir: trimmedDataDir } : {}),
      })
      if (res.status !== 'ok') {
        setFeedback({
          tone: 'error',
          text: res.status === 'denied' ? res.reason : '长期记忆引擎配置服务暂不可用，稍后再试。',
        })
        return
      }
      onEngineChanged(res.value)
      if (!enabled) {
        setSettingsOpen(false)
        setFeedback({ tone: 'muted', text: '已停用长期记忆引擎，日常多 Bot 对话与工具协作不受影响。' })
      } else if (res.value.state === 'connected') {
        setSettingsOpen(false)
        setFeedback({ tone: 'ok', text: '长期记忆引擎已连接，跨会话图谱与溯源已启用。' })
      } else {
        setFeedback({
          tone: 'error',
          text: res.value.message ?? '已保存配置，但本机 Alaya 连接未就绪，请检查路径后重试。',
        })
      }
    } catch {
      setFeedback({ tone: 'error', text: '未能确认长期记忆引擎的配置结果。' })
    } finally {
      actionPending.current = false
      setBusyAction(null)
    }
  }

  if (engine.state === 'connected') {
    return (
      <section
        className="ex-mem-engine ex-mem-engine--compact"
        data-memory-engine-card="true"
        data-engine-state="connected"
        aria-label="长期记忆引擎状态"
      >
        <div className="ex-mem-engine__compact-bar">
          <div className="ex-mem-engine__compact-lead">
            <span className="ex-mem-engine__dot ex-mem-engine__dot--connected" aria-hidden="true" />
            <span className="ex-mem-engine__compact-title">Alaya 已连接</span>
            <span className="ex-mem-engine__compact-sep" aria-hidden="true">·</span>
            <span className="ex-mem-engine__compact-ver ex-mono ex-tabular">{formatCompactVersion(engine)}</span>
          </div>
          <button
            type="button"
            className="ex-mem-engine__settings-toggle"
            aria-expanded={settingsOpen}
            data-action="toggle-engine-settings"
            onClick={() => setSettingsOpen(open => !open)}
          >
            <span>引擎设置</span>
            <ChevronDown
              size={14}
              strokeWidth={1.5}
              className="ex-mem-engine__chevron"
              data-open={settingsOpen ? 'true' : 'false'}
              aria-hidden="true"
            />
          </button>
        </div>

        {settingsOpen && (
          <div className="ex-mem-engine__drawer ex-morph" data-engine-settings-panel="true">
            <div className="ex-mem-engine__fields ex-mem-engine__fields--compact">
              <label className="ex-form-field">
                <span className="ex-mem-engine__label">Alaya 可执行入口 (alaya.mjs)</span>
                <input
                  type="text"
                  className="ex-input ex-mono"
                  aria-label="Alaya 可执行文件路径"
                  placeholder="/path/to/Do-SOUL-Alaya/bin/alaya.mjs"
                  value={binaryPath}
                  disabled={busyAction !== null || !canConfigure}
                  onChange={e => setBinaryPath(e.target.value)}
                />
              </label>
              <label className="ex-form-field">
                <span className="ex-mem-engine__label">隔离数据目录</span>
                <input
                  type="text"
                  className="ex-input ex-mono"
                  aria-label="Alaya 数据目录"
                  value={dataDir}
                  disabled={busyAction !== null || !canConfigure}
                  onChange={e => setDataDir(e.target.value)}
                />
              </label>
            </div>

            {feedback && (
              <p
                className="ex-mem-engine__feedback"
                data-tone={feedback.tone}
                role={feedback.tone === 'error' ? 'alert' : 'status'}
              >
                {feedback.text}
              </p>
            )}

            <div className="ex-mem-engine__drawer-actions">
              <button
                type="button"
                className="ex-btn ex-btn--ghost ex-mem-engine__disable-btn"
                data-action="disable-alaya-engine"
                disabled={busyAction !== null || !canConfigure}
                onClick={() => { void handleSave(false) }}
              >
                {busyAction === 'disable' ? '停用中…' : '停用长期记忆'}
              </button>
              <div className="ex-mem-engine__action-group">
                <button
                  type="button"
                  className="ex-btn ex-btn--secondary"
                  data-action="detect-alaya-engine"
                  disabled={busyAction !== null || !canDetect}
                  onClick={() => { void handleDetect() }}
                >
                  <Radar size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>{busyAction === 'detect' ? '检测中…' : '重新检测'}</span>
                </button>
                <button
                  type="button"
                  className={`ex-btn ex-btn--primary${busyAction === 'enable' ? ' ex-btn-pending-glow' : ''}`}
                  data-action="enable-alaya-engine"
                  disabled={busyAction !== null || !canConfigure}
                  onClick={() => { void handleSave(true) }}
                >
                  {busyAction === 'enable' ? '保存中…' : '保存配置'}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    )
  }

  const isDegraded = engine.state === 'degraded'

  return (
    <div className="ex-mem-engine-stage">
      <section
        className={`ex-mem-engine ex-mem-engine--bezel${isDegraded ? ' ex-mem-engine--degraded' : ' ex-mem-engine--setup'}`}
        data-memory-engine-card="true"
        data-engine-state={engine.state}
        aria-label={isDegraded ? '长期记忆引擎诊断' : '长期记忆引擎设置'}
      >
        <div className="ex-mem-engine__core">
          <header className="ex-mem-engine__head">
            <div className="ex-mem-engine__title-group">
              <span className="ex-mem-engine__emblem" aria-hidden="true">
                {isDegraded
                  ? <AlertTriangle size={17} strokeWidth={1.5} />
                  : <Database size={17} strokeWidth={1.5} />}
              </span>
              <div className="ex-mem-engine__titles">
                <h3 className="ex-mem-engine__title">长期记忆引擎 · Alaya</h3>
                <span className="ex-mem-engine__subtitle">本地独立子进程 · 多主体 ACL 门禁</span>
              </div>
            </div>

            <span className="ex-mem-engine__pill" data-engine-pill={engine.state}>
              <span className="ex-mem-engine__dot" aria-hidden="true" />
              <span>{isDegraded ? '连接异常 · 对话仍正常可用' : '未开启 · 对话正常可用'}</span>
            </span>
          </header>

          {isDegraded ? (
            <div className="ex-status-banner ex-status-banner--waiting ex-mem-engine__diag" role="status">
              <AlertTriangle size={15} strokeWidth={1.5} aria-hidden="true" />
              <div className="ex-status-banner__body">
                <strong>Alaya 守护进程暂不可达</strong>
                <p className="ex-meta-text ex-status-banner__desc">
                  {engine.message ?? '无法连接到本机 Alaya 子进程，普通多 Bot 对话与工具协作仍完整可用。请检查入口路径或暂时停用。'}
                </p>
              </div>
            </div>
          ) : (
            <p className="ex-mem-engine__copy">
              Exodus 在未开启长期记忆时即可完整进行多 Bot 对话、代码工作台与多智能体协作。接入本机 Do-SOUL-Alaya 后，将按独立子进程与多主体 ACL 开启跨会话记忆沉淀、一跳溯源图谱与历史导入提炼。
            </p>
          )}

          {versionBadge && (
            <div className="ex-mem-engine__detected" data-engine-version="true">
              <CheckCircle2 size={13} strokeWidth={1.5} aria-hidden="true" />
              <span className="ex-mono ex-tabular">{versionBadge}</span>
            </div>
          )}

          <div className="ex-mem-engine__fields">
            <label className="ex-form-field">
              <span className="ex-mem-engine__label">Alaya 可执行入口 (alaya.mjs)</span>
              <input
                type="text"
                className="ex-input ex-mono"
                aria-label="Alaya 可执行文件路径"
                placeholder="/path/to/Do-SOUL-Alaya/bin/alaya.mjs"
                value={binaryPath}
                disabled={busyAction !== null || !canConfigure}
                onChange={e => setBinaryPath(e.target.value)}
              />
            </label>
            <label className="ex-form-field">
              <span className="ex-mem-engine__label">隔离数据目录</span>
              <input
                type="text"
                className="ex-input ex-mono"
                aria-label="Alaya 数据目录"
                placeholder="~/.exodus/alaya"
                value={dataDir}
                disabled={busyAction !== null || !canConfigure}
                onChange={e => setDataDir(e.target.value)}
              />
            </label>
          </div>

          {feedback && (
            <p
              className="ex-mem-engine__feedback"
              data-tone={feedback.tone}
              role={feedback.tone === 'error' ? 'alert' : 'status'}
            >
              {feedback.text}
            </p>
          )}

          <div className="ex-mem-engine__actions">
            <button
              type="button"
              className="ex-btn ex-btn--secondary"
              data-action="detect-alaya-engine"
              disabled={busyAction !== null || !canDetect}
              onClick={() => { void handleDetect() }}
            >
              <Radar size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{busyAction === 'detect' ? '检测中…' : isDegraded ? '重新检测' : '自动检测本机 Alaya'}</span>
            </button>

            <div className="ex-mem-engine__action-group">
              {isDegraded && (
                <button
                  type="button"
                  className="ex-btn ex-btn--ghost"
                  data-action="disable-alaya-engine"
                  disabled={busyAction !== null || !canConfigure}
                  onClick={() => { void handleSave(false) }}
                >
                  {busyAction === 'disable' ? '停用中…' : '暂时停用'}
                </button>
              )}
              <button
                type="button"
                className={`ex-btn ex-btn--primary${busyAction === 'enable' ? ' ex-btn-pending-glow' : ''}`}
                data-action="enable-alaya-engine"
                disabled={busyAction !== null || !canConfigure}
                onClick={() => { void handleSave(true) }}
              >
                {busyAction === 'enable'
                  ? (isDegraded ? '重连中…' : '启用中…')
                  : (isDegraded ? '保存并重连' : '启用长期记忆')}
              </button>
            </div>
          </div>
        </div>
      </section>

      {!isDegraded && (
        <section
          className="ex-mem-pillars"
          data-memory-pillars="true"
          aria-label="长期记忆能力预览"
        >
          {ZEN_PILLARS.map(pillar => (
            <div key={pillar.id} className="ex-mem-pillar">
              <div className="ex-mem-pillar__head">
                <span className="ex-mem-pillar__icon"><PillarIcon kind={pillar.icon} /></span>
                <h4 className="ex-mem-pillar__title">{pillar.title}</h4>
              </div>
              <p className="ex-mem-pillar__desc">{pillar.description}</p>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
