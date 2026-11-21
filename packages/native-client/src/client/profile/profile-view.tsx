import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowLeft, User } from 'lucide-react'
import type {
  BotRecord, ExodusHostPort, ExodusMessageSourceView, MemorySurfacePort, ModelEntry, RoomRecord, WorkspaceSettings,
} from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { useSurfaces } from '../data/surfaces.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { MemoryFocus, ProfileTabTarget, ReturnContext } from '../shell/route-state.ts'
import { ProfileConnections } from './profile-connections.tsx'
import { ProfileMemory } from './profile-memory.tsx'
import { ProfileOverview } from './profile-overview.tsx'
import { ProfileUsage } from './profile-usage.tsx'

type ProfileTabId = ProfileTabTarget

export type ProfileRoute = {
  readonly memoryFocus: MemoryFocus | undefined
  readonly initialTab?: ProfileTabId | undefined
  readonly rooms: readonly RoomRecord[]
  readonly returnContext: ReturnContext | undefined
  readonly memoryEngineEpoch?: number | undefined
  readonly onReturn: () => void
  readonly onJumpToMessage: (location: ExodusMessageSourceView['location'], messageId: string) => void
}

const PROFILE_TABS: readonly { readonly id: ProfileTabId; readonly label: string }[] = [
  { id: 'overview', label: '总览' },
  { id: 'usage', label: '用量分析' },
  { id: 'memory', label: '记忆' },
  { id: 'connections', label: '模型连接' },
]

export function ProfileView({
  bots,
  settings,
  catalog,
  hostPort,
  memoryPort,
  profileRoute,
  onRefreshHost,
}: {
  readonly bots: readonly BotRecord[]
  readonly settings: WorkspaceSettings
  readonly catalog: readonly ModelEntry[]
  readonly hostPort: ExodusHostPort
  readonly memoryPort: MemorySurfacePort
  readonly profileRoute: ProfileRoute
  readonly onRefreshHost: () => Promise<void>
}) {
  const { mode } = useSurfaces()
  const { memoryFocus, initialTab, rooms, returnContext, memoryEngineEpoch, onReturn, onJumpToMessage } = profileRoute
  const [activeTab, setActiveTab] = useState<ProfileTabId>(memoryFocus ? 'memory' : (initialTab ?? 'overview'))
  const tabListRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Partial<Record<ProfileTabId, HTMLButtonElement | null>>>({})
  const [indicator, setIndicator] = useState<{ readonly x: number; readonly width: number }>({
    x: 0,
    width: 0,
  })

  useLayoutEffect(() => {
    const updateIndicator = () => {
      const listEl = tabListRef.current
      const btnEl = tabRefs.current[activeTab]
      if (!listEl || !btnEl) return
      const listRect = listEl.getBoundingClientRect()
      const btnRect = btnEl.getBoundingClientRect()
      setIndicator({
        x: Math.round(btnRect.left - listRect.left + listEl.scrollLeft),
        width: Math.round(btnRect.width),
      })
    }
    updateIndicator()
    if (typeof ResizeObserver === 'undefined' || !tabListRef.current) return
    const observer = new ResizeObserver(updateIndicator)
    observer.observe(tabListRef.current)
    return () => observer.disconnect()
  }, [activeTab])

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % PROFILE_TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + PROFILE_TABS.length) % PROFILE_TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = PROFILE_TABS.length - 1

    if (nextIndex === null) return
    event.preventDefault()
    const nextTab = PROFILE_TABS[nextIndex]!
    setActiveTab(nextTab.id)
    tabRefs.current[nextTab.id]?.focus()
  }

  return (
    <div className="ex-profile" data-profile-view="true">
      <header className="ex-profile__masthead">
        {returnContext && (
          <div className="ex-profile__nav-row">
            <button type="button" className="ex-profile__back" onClick={onReturn}>
              <ArrowLeft size={15} strokeWidth={1.5} className="ex-profile__back-icon" aria-hidden="true" />
              <span>返回会话</span>
            </button>
          </div>
        )}
        <div className="ex-profile__header">
          <div className="ex-profile__identity">
            {settings.userAvatarSpec ? (
              <BotOrb
                botId="user-profile-self"
                name={settings.userDisplayName?.trim() || '使用者'}
                avatarSpec={settings.userAvatarSpec}
                size={56}
                decorative
              />
            ) : (
              <span className="ex-profile__avatar" aria-hidden="true">
                <User size={24} strokeWidth={1.5} />
              </span>
            )}
            <div className="ex-profile__identity-text">
              <h2 className="ex-profile__name">{settings.userDisplayName?.trim() || '使用者'}</h2>
              <p className="ex-profile__sub">本地工作区 · 数据仅存本机</p>
            </div>
          </div>
          <div className="ex-profile__header-actions">
            <ProvenanceRibbon
              dataSource={mode === 'mock' ? 'mock_unwired' : memoryPort.dataSource}
              {...(mode === 'mock' ? { label: '个人中心预览' } : {})}
            />
          </div>
        </div>
      </header>

      <div
        ref={tabListRef}
        className="ex-profile__tabs"
        role="tablist"
        aria-label="个人中心分区"
      >
        {PROFILE_TABS.map((tab, index) => {
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              ref={el => { tabRefs.current[tab.id] = el }}
              id={`ex-profile-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`ex-profile-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              data-profile-tab={tab.id}
              className="ex-profile__tab"
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={e => handleTabKeyDown(e, index)}
            >
              {tab.label}
            </button>
          )
        })}
        <span
          className="ex-profile__tab-indicator"
          aria-hidden="true"
          style={{
            '--ex-tab-x': `${indicator.x}px`,
            '--ex-tab-w': `${indicator.width}px`,
          } as CSSProperties}
        />
      </div>

      <div
        key={activeTab}
        id={`ex-profile-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`ex-profile-tab-${activeTab}`}
        className="ex-profile__panel"
      >
        {activeTab === 'overview' && (
          <ProfileOverview
            mode={mode}
            bots={bots}
            settings={settings}
            rooms={rooms}
            hostPort={hostPort}
            onRefreshHost={onRefreshHost}
          />
        )}
        {activeTab === 'usage' && <ProfileUsage mode={mode} hostPort={hostPort} bots={bots} rooms={rooms} />}
        {activeTab === 'memory' && (
          <ProfileMemory
            mode={mode}
            bots={bots}
            rooms={rooms}
            hostPort={hostPort}
            memoryPort={memoryPort}
            focus={memoryFocus}
            memoryEngineEpoch={memoryEngineEpoch}
            onJumpToMessage={onJumpToMessage}
          />
        )}
        {activeTab === 'connections' && (
          <ProfileConnections
            mode={mode}
            bots={bots}
            catalog={catalog}
            hostPort={hostPort}
            onRefreshHost={onRefreshHost}
          />
        )}
      </div>
    </div>
  )
}
