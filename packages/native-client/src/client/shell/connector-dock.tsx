import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus, X } from 'lucide-react'
import type { DataSource } from '@exodus/protocol'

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
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect
            x="2.5"
            y="4.5"
            width="19"
            height="15"
            rx="2.6"
            fill="var(--ex-connector-gmail-bg)"
            stroke="var(--ex-connector-gmail-ink)"
            strokeWidth="1.5"
          />
          <path
            d="M3.5 6.8 12 13l8.5-6.2"
            stroke="var(--ex-connector-gmail-ink)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M6.2 19V10.4L12 14.6l5.8-4.2V19"
            stroke="var(--ex-connector-gmail-ink)"
            strokeOpacity="0.34"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'github':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.75a9.25 9.25 0 0 0-2.92 18.03c.46.08.63-.2.63-.44v-1.56c-2.57.56-3.11-1.24-3.11-1.24-.42-1.07-1.03-1.35-1.03-1.35-.84-.57.06-.56.06-.56.93.07 1.42.96 1.42.96.83 1.42 2.17 1.01 2.7.77.08-.6.32-1.01.59-1.24-2.05-.23-4.21-1.03-4.21-4.57 0-1.01.36-1.83.95-2.48-.1-.23-.41-1.18.09-2.45 0 0 .78-.25 2.55.95a8.85 8.85 0 0 1 4.64 0c1.77-1.2 2.55-.95 2.55-.95.5 1.27.19 2.22.09 2.45.59.65.95 1.47.95 2.48 0 3.55-2.16 4.34-4.22 4.56.33.29.63.85.63 1.72v2.55c0 .25.17.53.64.44A9.25 9.25 0 0 0 12 2.75Z"
            fill="var(--ex-connector-github-ink)"
            fillOpacity="0.82"
          />
        </svg>
      )
    case 'notion':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4.8 5.8 15.8 4.4c.7-.1 1.4.1 1.9.5l1.6 1.2c.4.3.7.8.7 1.3v11.1c0 .9-.7 1.6-1.6 1.7l-11.2.8c-.7 0-1.4-.2-1.9-.7l-1.1-1.1c-.3-.3-.5-.8-.5-1.3V7.3c0-.8.5-1.4 1.1-1.5Z"
            fill="var(--ex-surface-raised)"
            stroke="var(--ex-connector-notion-ink)"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <path
            d="M9 16.5V9.6l4.6 6.6V9.3"
            stroke="var(--ex-ink)"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'calendar':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect
            x="3.5"
            y="5"
            width="17"
            height="15.5"
            rx="2.6"
            stroke="var(--ex-connector-calendar-ink)"
            strokeWidth="1.5"
          />
          <path d="M3.5 9.8h17" stroke="var(--ex-connector-calendar-ink)" strokeWidth="1.4" />
          <path
            d="M8 3.2v3.2M16 3.2v3.2"
            stroke="var(--ex-connector-calendar-ink)"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
          <rect x="8" y="12.6" width="3.2" height="3.2" rx="0.8" fill="var(--ex-accent)" fillOpacity="0.85" />
          <rect
            x="13"
            y="12.6"
            width="3"
            height="3"
            rx="0.8"
            fill="var(--ex-connector-calendar-ink)"
            fillOpacity="0.24"
          />
        </svg>
      )
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
  const sectionRef = useRef<HTMLElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Partial<Record<ConnectorId, HTMLButtonElement | null>>>({})
  const prevLeftRef = useRef<Partial<Record<ConnectorId, number>>>({})

  const currentConfig = configBySubject[subjectKey] ?? buildDefaultState(subjectKey)

  const items = useMemo<readonly ConnectorItem[]>(() => {
    if (!isMock) return []
    const list = CONNECTOR_CATALOG.map(spec => ({
      ...spec,
      enabled: Boolean(currentConfig.enabled[spec.id]),
      status: currentConfig.activeId === spec.id && currentConfig.enabled[spec.id]
        ? ('active' as const)
        : ('idle' as const),
    }))
    return list
  }, [isMock, currentConfig])

  // Signature active-left ordering: active connector slides automatically to Slot 0 (far-left)
  const orderedEnabled = useMemo<readonly ConnectorItem[]>(() => {
    const enabled = items.filter(item => item.enabled)
    const active = enabled.filter(item => item.status === 'active')
    const idle = enabled.filter(item => item.status !== 'active')
    return [...active, ...idle]
  }, [items])

  const orderSignature = orderedEnabled.map(item => `${item.id}:${item.status}`).join('|')

  useLayoutEffect(() => {
    const nextLefts: Partial<Record<ConnectorId, number>> = {}
    for (const item of orderedEnabled) {
      const el = itemRefs.current[item.id]
      if (el) nextLefts[item.id] = el.getBoundingClientRect().left
    }

    if (!prefersReducedMotion()) {
      for (const item of orderedEnabled) {
        const el = itemRefs.current[item.id]
        const prev = prevLeftRef.current[item.id]
        const next = nextLefts[item.id]
        if (!el || prev === undefined || next === undefined) continue
        const dx = prev - next
        if (Math.abs(dx) < 1) continue
        el.animate(
          [
            { transform: `translateX(${dx}px)` },
            { transform: 'translateX(0)' },
          ],
          { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
      }
    }
    prevLeftRef.current = nextLefts
  }, [orderSignature, orderedEnabled])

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

  const handleOpenPopover = () => {
    if (popoverOpen) {
      setPopoverOpen(false)
      return
    }
    const rect = sectionRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const right = Math.max(12, window.innerWidth - rect.left + 10)
      const top = Math.max(16, Math.min(window.innerHeight - 280, rect.top - 8))
      setPopoverPos({ top, right })
    }
    setPopoverOpen(true)
  }

  return (
    <section
      ref={sectionRef}
      className="ex-companion-section ex-connector-section"
      aria-label="连接器"
      data-connector-dock-section="true"
    >
      <div className="ex-companion-section__head">
        <span className="ex-companion-section__label">连接器</span>
        <button
          type="button"
          className="ex-companion-section__action"
          data-action="open-connector-config"
          aria-expanded={popoverOpen}
          onClick={handleOpenPopover}
        >
          <span>配置</span>
          <ChevronRight size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      {isMock ? (
        <div className="ex-connector-dock" role="group" aria-label={`${subjectName} 已授权连接器`} data-connector-dock="true">
          {orderedEnabled.map(item => {
            const isActive = item.status === 'active'
            if (isActive) {
              return (
                <button
                  key={item.id}
                  ref={el => { itemRefs.current[item.id] = el }}
                  type="button"
                  className="ex-connector-active-pill"
                  data-connector-id={item.id}
                  data-connector-active="true"
                  title={`${subjectName} 正在使用 ${item.name}（点击结束模拟调用）`}
                  aria-pressed="true"
                  onClick={() => handleToggleActive(item.id)}
                >
                  <span className="ex-connector-active-pill__icon">
                    <ConnectorGlyph id={item.id} />
                  </span>
                  <span className="ex-connector-active-pill__copy">
                    <span className="ex-connector-active-pill__name">{item.name}</span>
                    <span className="ex-connector-active-pill__sep" aria-hidden="true">·</span>
                    <span className="ex-connector-active-pill__status">{item.activeVerb}</span>
                  </span>
                  <span className="ex-connector-active-pill__dot" aria-hidden="true" />
                </button>
              )
            }
            return (
              <button
                key={item.id}
                ref={el => { itemRefs.current[item.id] = el }}
                type="button"
                className="ex-connector-tile"
                data-connector-id={item.id}
                data-connector-active="false"
                title={`${item.name} · 已授权（点击预览活跃左移）`}
                aria-label={`${item.name}，已授权`}
                aria-pressed="false"
                onClick={() => handleToggleActive(item.id)}
              >
                <ConnectorGlyph id={item.id} />
              </button>
            )
          })}
          <button
            type="button"
            className="ex-connector-add"
            data-action="open-connector-config"
            title="配置或切换连接器"
            aria-label="配置或切换连接器"
            onClick={handleOpenPopover}
          >
            <Plus size={12} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="ex-connector-empty" data-connector-unwired="true">
          <span>暂未接入 DSH 连接器</span>
        </div>
      )}

      {popoverOpen && (
        <div
          ref={popoverRef}
          className="ex-connector-popover"
          role="dialog"
          aria-label={`${subjectName} 连接器配置`}
          data-connector-popover="true"
          style={{ top: popoverPos.top, right: popoverPos.right }}
        >
          <div className="ex-connector-popover__head">
            <div className="ex-connector-popover__titles">
              <span className="ex-connector-popover__title">{subjectName} · 连接器</span>
              <span className="ex-connector-popover__badge">
                {isMock ? '模拟预览 · 待接 DSH MCP' : '暂未接入 DSH 连接器'}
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
          ) : (
            <p className="ex-connector-popover__unwired-copy">
              当前处于实时连接模式，DSH MCP 连接器注册表尚未接入，此处不会伪造已授权工具或活跃状态。
            </p>
          )}
        </div>
      )}
    </section>
  )
}
