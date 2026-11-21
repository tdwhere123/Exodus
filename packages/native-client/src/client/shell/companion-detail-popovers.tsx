import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Compass, Sparkles, UserMinus, UserPlus, Users, X } from 'lucide-react'
import type { BotRecord, BotSkillsView, ExodusHostPort, RoomMember, RoomRecord } from '@exodus/protocol'

const MOCK_SKILLS = [
  { id: 'design-taste', name: 'Mint Mist 视觉规范', scope: '项目级' },
  { id: 'architecture-audit', name: '边界与权限核查', scope: '项目级' },
  { id: 'reading-notes', name: '长文摘录与索引', scope: '全局' },
] as const

function formatSkillSource(source: string): string {
  const lower = source.toLowerCase()
  if (lower.includes('project') || lower.includes('cwd') || lower.includes('workspace')) return '项目级'
  if (lower.includes('global') || lower.includes('user')) return '全局'
  return source
}

export function CompanionDetailPopovers({
  hostPort, activeBot, activeRoom, bots, roomMembers, focusedRoomBotId,
  onFocusRoomBot, onRefreshHost, onPopoverOpenChange, isMock, subjectName,
}: {
  readonly hostPort: ExodusHostPort
  readonly activeBot: BotRecord | null
  readonly activeRoom: RoomRecord | null
  readonly bots: readonly BotRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly focusedRoomBotId: string | null
  readonly onFocusRoomBot: (botId: string | null) => void
  readonly onRefreshHost?: (() => Promise<void>) | undefined
  readonly onPopoverOpenChange: (open: boolean) => void
  readonly isMock: boolean
  readonly subjectName: string
}) {
  const [detailPopover, setDetailPopover] = useState<'skills' | 'members' | null>(null)
  const [detailPos, setDetailPos] = useState<{ top: number; right: number }>({ top: 320, right: 296 })
  const [skillsView, setSkillsView] = useState<BotSkillsView | null>(null)
  const [skillsLoading, setSkillsLoading] = useState(false)
  const [skillsError, setSkillsError] = useState<string | null>(null)
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null)
  const [memberError, setMemberError] = useState<string | null>(null)
  const detailPopoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    onPopoverOpenChange(detailPopover !== null)
    return () => onPopoverOpenChange(false)
  }, [detailPopover, onPopoverOpenChange])

  useEffect(() => {
    if (isMock || !activeBot || activeRoom) {
      setSkillsView(null)
      setSkillsError(null)
      setSkillsLoading(false)
      return
    }
    let active = true
    setSkillsLoading(true)
    setSkillsError(null)
    void hostPort.request('botSkills', { botId: activeBot.botId }).then(
      view => {
        if (!active) return
        setSkillsView(view)
        setSkillsLoading(false)
      },
      reason => {
        if (!active) return
        setSkillsView(null)
        setSkillsError(reason instanceof Error ? reason.message : String(reason))
        setSkillsLoading(false)
      },
    )
    return () => { active = false }
  }, [hostPort, isMock, activeBot?.botId, activeBot?.version, activeRoom])

  useEffect(() => {
    if (!detailPopover) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDetailPopover(null)
      }
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (detailPopoverRef.current?.contains(target)) return
      if (target.closest('[data-action="open-skills-popover"], [data-action="open-members-popover"]')) return
      setDetailPopover(null)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [detailPopover])

  const activeRoomMembersList = useMemo(() => {
    if (!activeRoom) return []
    const botMap = new Map(bots.map(b => [b.botId, b]))
    return roomMembers
      .filter(m => m.roomId === activeRoom.roomId && m.status === 'active')
      .map(m => botMap.get(m.botId))
      .filter((b): b is BotRecord => Boolean(b))
  }, [activeRoom, bots, roomMembers])

  const invitableBots = useMemo(() => {
    if (!activeRoom) return []
    const memberIds = new Set(activeRoomMembersList.map(b => b.botId))
    return bots.filter(b => b.lifecycleState === 'active' && !memberIds.has(b.botId))
  }, [activeRoom, bots, activeRoomMembersList])

  const coordinatorBot = useMemo(() => {
    if (!activeRoom) return null
    return activeRoomMembersList.find(b => b.botId === activeRoom.coordinatorBotId)
      ?? activeRoomMembersList[0]
      ?? null
  }, [activeRoom, activeRoomMembersList])

  const enabledLiveSkills = useMemo(() => {
    if (!skillsView) return []
    if (skillsView.policy.mode === 'all') return skillsView.available
    const allowed = new Set(skillsView.policy.skills)
    return skillsView.available.filter(skill => allowed.has(skill.name))
  }, [skillsView])

  const handleAddMember = async (botId: string) => {
    if (!activeRoom || memberBusyId) return
    setMemberBusyId(botId)
    setMemberError(null)
    try {
      await hostPort.request('addRoomMember', {
        roomId: activeRoom.roomId,
        botId,
        expectedVersion: activeRoom.version,
      })
      await onRefreshHost?.()
    } catch (reason) {
      setMemberError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setMemberBusyId(null)
    }
  }

  const handleRemoveMember = async (botId: string) => {
    if (!activeRoom || memberBusyId) return
    setMemberBusyId(botId)
    setMemberError(null)
    try {
      await hostPort.request('removeRoomMember', {
        roomId: activeRoom.roomId,
        botId,
        expectedVersion: activeRoom.version,
      })
      if (focusedRoomBotId === botId) onFocusRoomBot(null)
      await onRefreshHost?.()
    } catch (reason) {
      setMemberError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setMemberBusyId(null)
    }
  }

  const toggleDetailPopover = (kind: 'skills' | 'members', triggerEl: HTMLElement) => {
    if (detailPopover === kind) {
      setDetailPopover(null)
      return
    }
    setMemberError(null)
    const rect = triggerEl.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const cardRect = triggerEl.closest('aside')?.getBoundingClientRect()
      const right = Math.max(12, window.innerWidth - (cardRect?.left ?? rect.left) + 10)
      const top = Math.max(16, Math.min(window.innerHeight - 280, rect.top - 48))
      setDetailPos({ top, right })
    }
    setDetailPopover(kind)
  }

  const skillsSummaryVal = isMock
    ? `${MOCK_SKILLS.length} 项已启用`
    : skillsLoading
      ? '读取中…'
      : skillsError
        ? '读取失败'
        : enabledLiveSkills.length > 0
          ? `${enabledLiveSkills.length} 项已启用`
          : '暂无可用'

  return (
    <>
      <section className="ex-companion-section ex-companion-section--compact" aria-label="能力与成员">
        {activeRoom ? (
          <>
            <button
              type="button"
              className="ex-companion-row"
              data-action="focus-room-coordinator"
              onClick={() => onFocusRoomBot(null)}
            >
              <span className="ex-companion-row__left">
                <span className="ex-companion-row__icon" aria-hidden="true">
                  <Compass size={13.5} strokeWidth={1.5} />
                </span>
                <span className="ex-companion-row__label">协调者</span>
              </span>
              <span className="ex-companion-row__right">
                <span className="ex-companion-row__val">{coordinatorBot?.name ?? '未指定'}</span>
              </span>
            </button>
            <button
              type="button"
              className="ex-companion-row"
              data-action="open-members-popover"
              aria-expanded={detailPopover === 'members'}
              onClick={e => toggleDetailPopover('members', e.currentTarget)}
            >
              <span className="ex-companion-row__left">
                <span className="ex-companion-row__icon" aria-hidden="true">
                  <Users size={13.5} strokeWidth={1.5} />
                </span>
                <span className="ex-companion-row__label">成员</span>
              </span>
              <span className="ex-companion-row__right">
                <span className="ex-companion-row__val ex-tabular">{activeRoomMembersList.length} 位</span>
                <ChevronRight size={12} strokeWidth={1.5} className="ex-companion-row__chevron" aria-hidden="true" />
              </span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="ex-companion-row"
            data-action="open-skills-popover"
            aria-expanded={detailPopover === 'skills'}
            onClick={e => toggleDetailPopover('skills', e.currentTarget)}
          >
            <span className="ex-companion-row__left">
              <span className="ex-companion-row__icon" aria-hidden="true">
                <Sparkles size={13.5} strokeWidth={1.5} />
              </span>
              <span className="ex-companion-row__label">技能权限</span>
            </span>
            <span className="ex-companion-row__right">
              <span className="ex-companion-row__val ex-tabular">{skillsSummaryVal}</span>
              <ChevronRight size={12} strokeWidth={1.5} className="ex-companion-row__chevron" aria-hidden="true" />
            </span>
          </button>
        )}
      </section>

      {detailPopover === 'skills' && (
        <div
          ref={detailPopoverRef}
          className="ex-companion-popover"
          role="dialog"
          aria-label="已启用技能"
          data-skills-popover="true"
          style={{ top: detailPos.top, right: detailPos.right }}
        >
          <div className="ex-companion-popover__head">
            <div className="ex-companion-popover__titles">
              <span className="ex-companion-popover__title">{subjectName} · 技能</span>
              <span className="ex-companion-popover__badge">
                {isMock
                  ? '模拟预览'
                  : skillsView?.policy.mode === 'allow'
                    ? `仅启用 ${enabledLiveSkills.length} 项`
                    : `全部可用（共 ${enabledLiveSkills.length} 项）`}
              </span>
            </div>
            <button
              type="button"
              className="ex-companion-popover__close"
              aria-label="关闭技能列表"
              onClick={() => setDetailPopover(null)}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          {isMock ? (
            <div className="ex-companion-popover__list">
              {MOCK_SKILLS.map(skill => (
                <div key={skill.id} className="ex-companion-popover__item">
                  <span className="ex-companion-popover__item-name">{skill.name}</span>
                  <span className="ex-companion-popover__item-meta">{skill.scope}</span>
                </div>
              ))}
            </div>
          ) : skillsLoading ? (
            <p className="ex-companion-popover__empty">正在读取可用技能…</p>
          ) : skillsError ? (
            <p className="ex-companion-popover__error" role="alert">{skillsError}</p>
          ) : enabledLiveSkills.length > 0 ? (
            <div className="ex-companion-popover__list" data-live-skills-list="true">
              {enabledLiveSkills.map(skill => (
                <div key={skill.name} className="ex-companion-popover__item" title={skill.description || undefined}>
                  <span className="ex-companion-popover__item-name">{skill.name}</span>
                  <span className="ex-companion-popover__item-meta">{formatSkillSource(skill.source)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="ex-companion-popover__empty">
              当前工作目录与全局目录尚未发现已启用技能。可在个人中心配置技能筛选策略。
            </p>
          )}
        </div>
      )}

      {detailPopover === 'members' && activeRoom && (
        <div
          ref={detailPopoverRef}
          className="ex-companion-popover"
          role="dialog"
          aria-label={`${activeRoom.name} 成员列表`}
          data-members-popover="true"
          style={{ top: detailPos.top, right: detailPos.right }}
        >
          <div className="ex-companion-popover__head">
            <div className="ex-companion-popover__titles">
              <span className="ex-companion-popover__title">{activeRoom.name} · 成员</span>
              <span className="ex-companion-popover__badge ex-tabular">
                共 {activeRoomMembersList.length} 位活跃成员
              </span>
            </div>
            <button
              type="button"
              className="ex-companion-popover__close"
              aria-label="关闭成员列表"
              onClick={() => setDetailPopover(null)}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="ex-companion-popover__list">
            {activeRoomMembersList.map(member => {
              const isCoord = member.botId === activeRoom.coordinatorBotId
              const isFocused = focusedRoomBotId === member.botId
              const busy = memberBusyId === member.botId
              return (
                <div key={member.botId} className="ex-companion-popover__member-row">
                  <button
                    type="button"
                    className="ex-companion-popover__member-btn"
                    data-selected={isFocused ? 'true' : 'false'}
                    onClick={() => {
                      onFocusRoomBot(isFocused || isCoord ? null : member.botId)
                      setDetailPopover(null)
                    }}
                  >
                    <span className="ex-companion-popover__item-name">{member.name}</span>
                    <span className="ex-companion-popover__item-meta">
                      {isCoord ? '协调者' : '成员'}
                    </span>
                  </button>
                  {!isCoord && (
                    <button
                      type="button"
                      className="ex-companion-popover__member-action"
                      data-action="remove-room-member"
                      data-bot-id={member.botId}
                      aria-label={`移出成员 ${member.name}`}
                      title="移出群聊"
                      disabled={Boolean(memberBusyId)}
                      onClick={() => { void handleRemoveMember(member.botId) }}
                    >
                      <UserMinus size={13} strokeWidth={1.5} aria-hidden="true" />
                      <span className="ex-sr-only">{busy ? '移除中' : '移除'}</span>
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          {invitableBots.length > 0 && (
            <div className="ex-companion-popover__invite">
              <div className="ex-companion-popover__subhead">邀请成员加入</div>
              <div className="ex-companion-popover__list">
                {invitableBots.map(bot => (
                  <button
                    key={bot.botId}
                    type="button"
                    className="ex-companion-popover__member-btn"
                    data-action="invite-room-member"
                    data-bot-id={bot.botId}
                    disabled={Boolean(memberBusyId)}
                    onClick={() => { void handleAddMember(bot.botId) }}
                  >
                    <span className="ex-companion-popover__item-name">{bot.name}</span>
                    <span className="ex-companion-popover__invite-tag">
                      <UserPlus size={12} strokeWidth={1.5} aria-hidden="true" />
                      <span>{memberBusyId === bot.botId ? '邀请中…' : '邀请'}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {memberError && <p className="ex-companion-popover__error" role="alert">{memberError}</p>}
        </div>
      )}
    </>
  )
}
