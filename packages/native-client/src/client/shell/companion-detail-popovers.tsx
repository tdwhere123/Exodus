import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Compass, Sparkles, Users, X } from 'lucide-react'
import type { BotRecord, RoomMember, RoomRecord } from '@exodus/protocol'

const MOCK_SKILLS = [
  { id: 'design-taste', name: 'Mint Mist 视觉规范', scope: '项目级' },
  { id: 'architecture-audit', name: '边界与权限核查', scope: '项目级' },
  { id: 'reading-notes', name: '长文摘录与索引', scope: '全局' },
] as const

export function CompanionDetailPopovers({
  activeRoom, bots, roomMembers, focusedRoomBotId, onFocusRoomBot, onPopoverOpenChange, isMock, subjectName,
}: {
  readonly activeRoom: RoomRecord | null
  readonly bots: readonly BotRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly focusedRoomBotId: string | null
  readonly onFocusRoomBot: (botId: string | null) => void
  readonly onPopoverOpenChange: (open: boolean) => void
  readonly isMock: boolean
  readonly subjectName: string
}) {
  const [detailPopover, setDetailPopover] = useState<'skills' | 'members' | null>(null)
  const [detailPos, setDetailPos] = useState<{ top: number; right: number }>({ top: 320, right: 296 })
  const detailPopoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    onPopoverOpenChange(detailPopover !== null)
    return () => onPopoverOpenChange(false)
  }, [detailPopover, onPopoverOpenChange])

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

  const coordinatorBot = useMemo(() => {
    if (!activeRoom) return null
    return activeRoomMembersList.find(b => b.botId === activeRoom.coordinatorBotId)
      ?? activeRoomMembersList[0]
      ?? null
  }, [activeRoom, activeRoomMembersList])

  const toggleDetailPopover = (kind: 'skills' | 'members', triggerEl: HTMLElement) => {
    if (detailPopover === kind) {
      setDetailPopover(null)
      return
    }
    const rect = triggerEl.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      const cardRect = triggerEl.closest('aside')?.getBoundingClientRect()
      const right = Math.max(12, window.innerWidth - (cardRect?.left ?? rect.left) + 10)
      const top = Math.max(16, Math.min(window.innerHeight - 220, rect.top - 48))
      setDetailPos({ top, right })
    }
    setDetailPopover(kind)
  }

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
              <span className="ex-companion-row__label">Skills</span>
            </span>
            <span className="ex-companion-row__right">
              <span className="ex-companion-row__val ex-tabular">
                {isMock ? `${MOCK_SKILLS.length} 项已启用` : '暂未接入'}
              </span>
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
          aria-label="已启用 Skills"
          data-skills-popover="true"
          style={{ top: detailPos.top, right: detailPos.right }}
        >
          <div className="ex-companion-popover__head">
            <div className="ex-companion-popover__titles">
              <span className="ex-companion-popover__title">{subjectName} · Skills</span>
              <span className="ex-companion-popover__badge">
                {isMock ? '模拟预览 · 待接 DSH Skills' : '暂未接入 DSH Skills 列表'}
              </span>
            </div>
            <button
              type="button"
              className="ex-companion-popover__close"
              aria-label="关闭 Skills 列表"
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
          ) : (
            <p className="ex-companion-popover__empty">
              实时模式尚未接入 DSH Skill 发现投影，接入后将自动列出当前 Bot 可用的全局与项目级 Skills。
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
              return (
                <button
                  key={member.botId}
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
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}
