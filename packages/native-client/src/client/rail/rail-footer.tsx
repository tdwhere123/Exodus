import { Settings, User } from 'lucide-react'
import type { AvatarSpec } from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { RouteKind } from '../shell/route-state.ts'

export function RailFooter({
  activeRoute,
  collapsed,
  displayName = '使用者',
  userAvatarSpec = null,
  onSelectProfile,
  onSelectSettings,
  onTipEnter,
  onTipLeave,
}: {
  readonly activeRoute: RouteKind
  readonly collapsed: boolean
  readonly displayName?: string
  readonly userAvatarSpec?: AvatarSpec | null | undefined
  readonly onSelectProfile: () => void
  readonly onSelectSettings: () => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  const shownName = displayName.trim() || '使用者'
  const monogram = shownName !== '个人中心' && shownName !== '使用者'
    ? shownName.slice(0, 1).toUpperCase()
    : ''

  return (
    <div className="ex-rail__footer" role="toolbar" aria-label="工作区快捷入口">
      <button
        type="button"
        className="ex-rail__profile-btn"
        aria-current={activeRoute === 'profile' ? 'page' : undefined}
        aria-label="个人中心"
        onClick={onSelectProfile}
        onPointerEnter={collapsed ? e => onTipEnter(e.currentTarget, shownName) : undefined}
        onPointerLeave={collapsed ? onTipLeave : undefined}
        onFocus={collapsed ? e => onTipEnter(e.currentTarget, shownName) : undefined}
        onBlur={collapsed ? onTipLeave : undefined}
      >
        {userAvatarSpec ? (
          <BotOrb
            botId="user-profile-self"
            name={shownName}
            avatarSpec={userAvatarSpec}
            size={24}
            decorative
          />
        ) : (
          <span className="ex-rail__user-avatar" aria-hidden="true">
            {monogram
              ? <span className="ex-rail__user-monogram">{monogram}</span>
              : <User size={14} strokeWidth={1.5} />}
          </span>
        )}
        {!collapsed && <span className="ex-rail__profile-label">{shownName}</span>}
      </button>

      <button
        type="button"
        className="ex-rail__settings-btn"
        aria-current={activeRoute === 'settings' ? 'page' : undefined}
        aria-label="设置"
        onClick={onSelectSettings}
        onPointerEnter={collapsed ? e => onTipEnter(e.currentTarget, '设置') : undefined}
        onPointerLeave={collapsed ? onTipLeave : undefined}
        onFocus={collapsed ? e => onTipEnter(e.currentTarget, '设置') : undefined}
        onBlur={collapsed ? onTipLeave : undefined}
      >
        <Settings size={15} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  )
}
