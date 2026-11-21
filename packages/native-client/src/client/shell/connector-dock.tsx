import { useEffect, useMemo, useRef, useState } from 'react'
import { Plug, Wrench, X } from 'lucide-react'
import type { DataSource, TranscriptConnectorActivity } from '@exodus/protocol'
import { useLiveConnectorActivity } from './live-transcript-source.tsx'

export type ConnectorId = 'gmail' | 'github' | 'notion' | 'calendar'

export interface ConnectorItem {
  readonly id: ConnectorId
  readonly name: string
  readonly activeVerb: string
  readonly summary: string
  readonly enabled: boolean
  readonly status: 'idle' | 'active'
}

interface ConnectorSpec {
  readonly id: ConnectorId
  readonly name: string
  readonly activeVerb: string
  readonly summary: string
}

const CONNECTOR_CATALOG: readonly ConnectorSpec[] = [
  { id: 'gmail', name: 'Gmail', activeVerb: '读取中', summary: '邮件线程与评审回执检索' },
  { id: 'github', name: 'GitHub', activeVerb: '检索中', summary: '仓库议题、提交与代码审阅' },
  { id: 'notion', name: 'Notion', activeVerb: '同步中', summary: '文档摘录与阅读笔记同步' },
  { id: 'calendar', name: 'Calendar', activeVerb: '查询中', summary: '日程空档与会议背景核对' },
]

function ConnectorGlyph({ id }: { readonly id: ConnectorId }) {
  switch (id) {
    case 'gmail':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect
            x="2.5" y="4.5" width="19" height="15" rx="2.6"
            fill="var(--ex-connector-gmail-bg)" stroke="var(--ex-connector-gmail-ink)" strokeWidth="1.5"
          />
          <path
            d="M3.5 6.8 12 13l8.5-6.2"
            stroke="var(--ex-connector-gmail-ink)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
          />
        </svg>
      )
    case 'github':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fillRule="evenodd" clipRule="evenodd"
            d="M12 2.75a9.25 9.25 0 0 0-2.92 18.03c.46.08.63-.2.63-.44v-1.56c-2.57.56-3.11-1.24-3.11-1.24-.42-1.07-1.03-1.35-1.03-1.35-.84-.57.06-.56.06-.56.93.07 1.42.96 1.42.96.83 1.42 2.17 1.01 2.7.77.08-.6.32-1.01.59-1.24-2.05-.23-4.21-1.03-4.21-4.57 0-1.01.36-1.83.95-2.48-.1-.23-.41-1.18.09-2.45 0 0 .78-.25 2.55.95a8.85 8.85 0 0 1 4.64 0c1.77-1.2 2.55-.95 2.55-.95.5 1.27.19 2.22.09 2.45.59.65.95 1.47.95 2.48 0 3.55-2.16 4.34-4.22 4.56.33.29.63.85.63 1.72v2.55c0 .25.17.53.64.44A9.25 9.25 0 0 0 12 2.75Z"
            fill="var(--ex-connector-github-ink)" fillOpacity="0.82"
          />
        </svg>
      )
    case 'notion':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4.8 5.8 15.8 4.4c.7-.1 1.4.1 1.9.5l1.6 1.2c.4.3.7.8.7 1.3v11.1c0 .9-.7 1.6-1.6 1.7l-11.2.8c-.7 0-1.4-.2-1.9-.7l-1.1-1.1c-.3-.3-.5-.8-.5-1.3V7.3c0-.8.5-1.4 1.1-1.5Z"
            fill="var(--ex-surface-raised)" stroke="var(--ex-connector-notion-ink)" strokeWidth="1.5" strokeLinejoin="round"
          />
          <path
            d="M9 16.5V9.6l4.6 6.6V9.3"
            stroke="var(--ex-ink)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
          />
        </svg>
      )
    case 'calendar':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect
            x="3.5" y="5" width="17" height="15.5" rx="2.6"
            stroke="var(--ex-connector-calendar-ink)" strokeWidth="1.5"
          />
          <path d="M3.5 9.8h17" stroke="var(--ex-connector-calendar-ink)" strokeWidth="1.4" />
          <path
            d="M8 3.2v3.2M16 3.2v3.2"
            stroke="var(--ex-connector-calendar-ink)" strokeWidth="1.5" strokeLinecap="round"
          />
          <rect x="8" y="12.6" width="3.2" height="3.2" rx="0.8" fill="var(--ex-accent)" fillOpacity="0.85" />
        </svg>
      )
  }
}

function buildDefaultState(subjectKey: string): {
  readonly enabled: Readonly<Record<ConnectorId, boolean>>
  readonly activeId: ConnectorId | null
} {
  return {
    enabled: { gmail: true, github: true, notion: true, calendar: true },
    activeId: subjectKey === 'bot:bot-moss' ? 'gmail' : null,
  }
}

export interface ConnectorDockProps {
  readonly subjectKey: string
  readonly subjectName: string
  readonly dataSource: DataSource
  readonly onPopoverOpenChange?: ((open: boolean) => void) | undefined
}

export function ConnectorDock({
  subjectKey,
  subjectName,
  dataSource,
  onPopoverOpenChange,
}: ConnectorDockProps) {
  const isMock = dataSource === 'mock_unwired'
  const [configBySubject, setConfigBySubject] = useState<
    Readonly<Record<string, { readonly enabled: Readonly<Record<ConnectorId, boolean>>; readonly activeId: ConnectorId | null }>>
  >({})
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number }>({ top: 120, right: 296 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  const currentConfig = configBySubject[subjectKey] ?? buildDefaultState(subjectKey)

  const liveActivity = useLiveConnectorActivity()
  const activeLiveConnector = useMemo<TranscriptConnectorActivity | null>(
    () => (isMock ? null : (liveActivity.find(item => item.status === 'active') ?? null)),
    [isMock, liveActivity],
  )
  const latestLiveConnector = !isMock ? (activeLiveConnector ?? liveActivity[0] ?? null) : null

  const items = useMemo<readonly ConnectorItem[]>(() => {
    if (!isMock) return []
    return CONNECTOR_CATALOG.map(spec => ({
      ...spec,
      enabled: Boolean(currentConfig.enabled[spec.id]),
      status: currentConfig.activeId === spec.id && currentConfig.enabled[spec.id]
        ? ('active' as const)
        : ('idle' as const),
    }))
  }, [isMock, currentConfig])

  const activeConnector = useMemo(
    () => items.find(item => item.enabled && item.status === 'active') ?? null,
    [items],
  )

  useEffect(() => {
    onPopoverOpenChange?.(popoverOpen)
  }, [popoverOpen, onPopoverOpenChange])

  useEffect(() => {
    if (!popoverOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPopoverOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (popoverRef.current?.contains(target)) return
      if (target.closest('[data-action="open-connector-config"]')) return
      setPopoverOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [popoverOpen])

  const updateConfig = (
    updater: (prev: {
      readonly enabled: Readonly<Record<ConnectorId, boolean>>
      readonly activeId: ConnectorId | null
    }) => {
      readonly enabled: Readonly<Record<ConnectorId, boolean>>
      readonly activeId: ConnectorId | null
    },
  ) => {
    setConfigBySubject(prev => ({
      ...prev,
      [subjectKey]: updater(prev[subjectKey] ?? buildDefaultState(subjectKey)),
    }))
  }

  const handleToggleEnabled = (id: ConnectorId) => {
    updateConfig(prev => {
      const nextEnabled = !prev.enabled[id]
      return {
        enabled: { ...prev.enabled, [id]: nextEnabled },
        activeId: !nextEnabled && prev.activeId === id ? null : prev.activeId,
      }
    })
  }

  const handleToggleActive = (id: ConnectorId) => {
    updateConfig(prev => {
      if (!prev.enabled[id]) return prev
      return {
        ...prev,
        activeId: prev.activeId === id ? null : id,
      }
    })
  }

  const handleTogglePopover = () => {
    if (popoverOpen) {
      setPopoverOpen(false)
      return
    }
    const triggerEl = triggerRef.current
    const cardRect = triggerEl?.closest('aside')?.getBoundingClientRect()
    const rect = triggerEl?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const right = Math.max(12, window.innerWidth - (cardRect?.left ?? rect.left) + 10)
      const top = Math.max(16, Math.min(window.innerHeight - 280, rect.top - 8))
      setPopoverPos({ top, right })
    }
    setPopoverOpen(true)
  }

  const pillLive = isMock ? Boolean(activeConnector) : Boolean(activeLiveConnector)
  const pillConnectorId = isMock ? activeConnector?.id : latestLiveConnector?.toolName
  const liveStatusLabel = (status: TranscriptConnectorActivity['status']) => (
    status === 'active' ? '执行中' : status === 'error' ? '异常' : '已调用'
  )

  if (!isMock && liveActivity.length === 0) return null

  return (
    <div className="ex-connector-slot" data-connector-dock-section="true">
      <button
        ref={triggerRef}
        type="button"
        className={
          pillLive
            ? 'ex-companion-pill ex-companion-pill--live'
            : 'ex-companion-pill'
        }
        data-action="open-connector-config"
        data-connector-id={pillConnectorId}
        data-connector-active={pillLive ? 'true' : 'false'}
        aria-expanded={popoverOpen}
        aria-label={
          isMock
            ? (activeConnector
              ? `${activeConnector.name} · ${activeConnector.activeVerb}，点击配置连接器`
              : `${subjectName} 连接器配置`)
            : (activeLiveConnector
              ? `${activeLiveConnector.toolName} · 执行中，点击查看连接器与工具状态`
              : `${subjectName} 连接器与工具状态`)
        }
        onClick={handleTogglePopover}
      >
        {isMock ? (
          activeConnector ? (
            <>
              <span className="ex-connector-pill__icon">
                <ConnectorGlyph id={activeConnector.id} />
              </span>
              <span className="ex-connector-pill__label">
                {activeConnector.name} · {activeConnector.activeVerb}
              </span>
              <span className="ex-connector-pill__dot" aria-hidden="true" />
            </>
          ) : (
            <>
              <Plug size={13.5} strokeWidth={1.5} aria-hidden="true" />
              <span>连接器</span>
            </>
          )
        ) : activeLiveConnector ? (
          <>
            <span className="ex-connector-pill__icon">
              <Wrench size={13.5} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span className="ex-connector-pill__label">
              {activeLiveConnector.toolName} · 执行中
            </span>
            <span className="ex-connector-pill__dot" aria-hidden="true" />
          </>
        ) : latestLiveConnector ? (
          <>
            <Plug size={13.5} strokeWidth={1.5} aria-hidden="true" />
            <span>工具 · {liveActivity.length}</span>
          </>
        ) : (
          <>
            <Plug size={13.5} strokeWidth={1.5} aria-hidden="true" />
            <span>连接器</span>
          </>
        )}
      </button>

      {popoverOpen && (
        <div
          ref={popoverRef}
          className="ex-connector-popover ex-morph"
          role="dialog"
          aria-label={`${subjectName} 连接器配置`}
          data-connector-popover="true"
          style={{ top: popoverPos.top, right: popoverPos.right }}
        >
          <div className="ex-connector-popover__head">
            <div className="ex-connector-popover__titles">
              <span className="ex-connector-popover__title">{subjectName} · 连接器</span>
              <span className="ex-connector-popover__badge">
                {isMock
                  ? '模拟预览 · 待接 DSH MCP'
                  : liveActivity.length > 0
                    ? '实时工具遥测'
                    : '实时会话 · 暂无工具调用'}
              </span>
            </div>
            <button
              type="button"
              className="ex-connector-popover__close"
              aria-label="关闭连接器配置"
              onClick={() => setPopoverOpen(false)}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>

          {isMock ? (
            <div className="ex-connector-popover__list">
              {items.map(item => (
                <div key={item.id} className="ex-connector-popover__row" data-connector-config-row={item.id}>
                  <span className="ex-connector-popover__glyph">
                    <ConnectorGlyph id={item.id} />
                  </span>
                  <div className="ex-connector-popover__info">
                    <span className="ex-connector-popover__name">{item.name}</span>
                    <span className="ex-connector-popover__summary">{item.summary}</span>
                  </div>
                  <div className="ex-connector-popover__controls">
                    {item.enabled && (
                      <button
                        type="button"
                        className="ex-connector-popover__sim-btn"
                        data-active={item.status === 'active' ? 'true' : 'false'}
                        data-action={`toggle-connector-active-${item.id}`}
                        onClick={() => handleToggleActive(item.id)}
                      >
                        {item.status === 'active' ? item.activeVerb : '模拟调用'}
                      </button>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.enabled}
                      aria-label={`启用 ${item.name}`}
                      className="ex-connector-switch"
                      data-checked={item.enabled ? 'true' : 'false'}
                      onClick={() => handleToggleEnabled(item.id)}
                    >
                      <span className="ex-connector-switch__thumb" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : liveActivity.length > 0 ? (
            <div className="ex-connector-popover__list" data-live-connector-list="true">
              {liveActivity.map(item => (
                <div
                  key={item.toolName}
                  className="ex-connector-popover__row"
                  data-live-connector-row={item.toolName}
                  data-connector-status={item.status}
                >
                  <span className="ex-connector-popover__glyph">
                    <Wrench size={14} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                  <div className="ex-connector-popover__info">
                    <span className="ex-connector-popover__name">{item.toolName}</span>
                    <span className="ex-connector-popover__summary">
                      {item.lastDetail ? `${item.callCount} 次调用 · ${item.lastDetail}` : `已调用 ${item.callCount} 次`}
                    </span>
                  </div>
                  <div className="ex-connector-popover__controls">
                    <span className="ex-connector-popover__badge" data-active={item.status === 'active' ? 'true' : 'false'}>
                      {liveStatusLabel(item.status)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ex-connector-popover__unwired-copy" data-connector-unwired="true">
              当前处于实时连接模式，本会话尚未观测到工具调用，此处不会伪造已授权连接器或活跃状态。
            </p>
          )}
        </div>
      )}
    </div>
  )
}
