import { Settings, User } from 'lucide-react'
import type { RouteKind } from '../shell/route-state.ts'

export function RailFooter({
  activeRoute,
  collapsed,
  displayName = '个人中心',
  onSelectProfile,
  onSelectSettings,
  onTipEnter,
  onTipLeave,
}: {
  readonly activeRoute: RouteKind
  readonly collapsed: boolean
  readonly displayName?: string
  readonly onSelectProfile: () => void
  readonly onSelectSettings: () => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  const monogram = displayName !== '个人中心' ? displayName.trim().slice(0, 1).toUpperCase() : ''

  return (
    <div className="ex-rail__footer" role="toolbar" aria-label="工作区快捷入口">
      <button
        type="button"
        className="ex-rail__profile-btn"
        aria-current={activeRoute === 'profile' ? 'page' : undefined}
        aria-label="个人中心"
        onClick={onSelectProfile}
        onPointerEnter={collapsed ? e => onTipEnter(e.currentTarget, displayName) : undefined}
        onPointerLeave={collapsed ? onTipLeave : undefined}
        onFocus={collapsed ? e => onTipEnter(e.currentTarget, displayName) : undefined}
        onBlur={collapsed ? onTipLeave : undefined}
      >
        <span className="ex-rail__user-avatar" aria-hidden="true">
          {monogram
            ? <span className="ex-rail__user-monogram">{monogram}</span>
            : <User size={14} strokeWidth={1.6} />}
        </span>
        {!collapsed && <span className="ex-rail__profile-label">{displayName}</span>}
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
        <Settings size={15} strokeWidth={1.6} aria-hidden="true" />
      </button>
    </div>
  )
}
