import { Settings, User } from 'lucide-react'
import type { RouteKind } from '../shell/route-state.ts'

export function RailFooter({
  activeRoute,
  collapsed,
  onSelectProfile,
  onSelectSettings,
  onTipEnter,
  onTipLeave,
}: {
  readonly activeRoute: RouteKind
  readonly collapsed: boolean
  readonly onSelectProfile: () => void
  readonly onSelectSettings: () => void
  readonly onTipEnter: (el: HTMLElement, label: string, meta?: string) => void
  readonly onTipLeave: () => void
}) {
  return (
    <div className="ex-rail__footer" role="toolbar" aria-label="工作区快捷入口">
      <button
        type="button"
        className="ex-rail__profile-btn"
        aria-current={activeRoute === 'profile' ? 'page' : undefined}
        aria-label="个人中心"
        onClick={onSelectProfile}
        onPointerEnter={collapsed ? e => onTipEnter(e.currentTarget, '个人中心') : undefined}
        onPointerLeave={collapsed ? onTipLeave : undefined}
        onFocus={collapsed ? e => onTipEnter(e.currentTarget, '个人中心') : undefined}
        onBlur={collapsed ? onTipLeave : undefined}
      >
        <span className="ex-rail__user-avatar" aria-hidden="true">
          <User size={14} strokeWidth={1.5} />
        </span>
        {!collapsed && <span className="ex-rail__profile-label">个人中心</span>}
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
        <Settings size={17} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  )
}
