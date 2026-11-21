import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  Home,
  MessageSquare,
  X,
} from 'lucide-react'
import type { BindingId, WorkspaceDirectoryListView } from '@exodus/protocol'
import { useOptionalSurfaces } from '../data/surfaces.tsx'
import { bindCreatedBotCwd, formatDisplayCwd } from './model-label.ts'

export { bindCreatedBotCwd, formatDisplayCwd }

export function useWorkspaceGitBranch(params: {
  readonly dataSource: 'live' | 'mock_unwired'
  readonly bindingId?: string | null | undefined
  readonly cwd?: string | null | undefined
  readonly refreshNonce?: number | undefined
}): string | null {
  const surfaces = useOptionalSurfaces()
  const workspacePort = surfaces?.workspacePort ?? null
  const [branch, setBranch] = useState<string | null>(params.dataSource === 'mock_unwired' ? 'main' : null)

  useEffect(() => {
    if (params.dataSource === 'mock_unwired') {
      setBranch(params.cwd ? 'main' : null)
      return
    }
    if (!workspacePort || !params.cwd) {
      setBranch(null)
      return
    }
    let active = true
    void workspacePort.ideContext({
      ...(params.bindingId ? { bindingId: params.bindingId as BindingId } : {}),
      cwd: params.cwd,
    }).then(res => {
      if (!active) return
      setBranch(res.status === 'ok' && res.value.git.isGitRepo ? res.value.git.branch : null)
    }).catch(() => {
      if (active) setBranch(null)
    })
    return () => { active = false }
  }, [params.dataSource, params.bindingId, params.cwd, params.refreshNonce, workspacePort])

  return branch
}

export interface DirectoryPickerPopoverProps {
  readonly open: boolean
  readonly currentCwd: string | null
  readonly placement?: 'above' | 'below' | undefined
  readonly busy?: boolean | undefined
  readonly onSelect: (cwd: string | null) => Promise<void> | void
  readonly onClose: () => void
}

export function DirectoryPickerPopover({
  open,
  currentCwd,
  placement = 'above',
  busy = false,
  onSelect,
  onClose,
}: DirectoryPickerPopoverProps) {
  const surfaces = useOptionalSurfaces()
  const workspacePort = surfaces?.workspacePort ?? null
  const popoverRef = useRef<HTMLDivElement>(null)
  const [listing, setListing] = useState<WorkspaceDirectoryListView | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [manualPath, setManualPath] = useState(currentCwd ?? '')
  const [submitting, setSubmitting] = useState(false)

  const browse = useCallback(async (targetPath: string | null) => {
    if (!workspacePort?.listDirectories) {
      setError('当前工作区不支持浏览本机目录，可直接输入绝对路径。')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await workspacePort.listDirectories(targetPath ? { path: targetPath } : {})
      if (res.status === 'ok') {
        setListing(res.value)
        setManualPath(res.value.currentPath)
      } else if (res.status === 'denied') {
        setError(`无法打开目录（${res.reason}）`)
      } else {
        setError('目录浏览服务暂不可用')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [workspacePort])

  useEffect(() => {
    if (!open) return
    setManualPath(currentCwd ?? '')
    void browse(currentCwd)
  }, [open, currentCwd, browse])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (popoverRef.current?.contains(target)) return
      if (target.closest('[data-composer-cwd], [data-dir-picker-trigger]')) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onClose])

  if (!open) return null

  const commit = async (nextCwd: string | null) => {
    setSubmitting(true)
    setError(null)
    try {
      await onSelect(nextCwd)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSubmitting(false)
    }
  }

  const disabled = busy || submitting
  const activePath = listing?.currentPath ?? (manualPath.trim() || null)

  return (
    <div
      ref={popoverRef}
      className={`ex-dir-picker ex-dir-picker--${placement} ex-morph`}
      role="dialog"
      aria-label="选择工作目录"
      data-directory-picker="true"
    >
      <div className="ex-dir-picker__head">
        <div className="ex-dir-picker__title-group">
          <FolderOpen size={14} strokeWidth={1.5} className="ex-dir-picker__icon" aria-hidden="true" />
          <span className="ex-dir-picker__title">选择工作目录</span>
        </div>
        <div className="ex-dir-picker__nav-btns">
          {listing?.defaultRoot && (
            <button
              type="button"
              className="ex-dir-picker__nav-btn"
              title={`跳转到默认目录 ${listing.defaultRoot}`}
              disabled={loading || disabled}
              onClick={() => { void browse(listing.defaultRoot) }}
            >
              <Home size={12.5} strokeWidth={1.5} aria-hidden="true" />
              <span>默认目录</span>
            </button>
          )}
          {listing?.parentPath && (
            <button
              type="button"
              className="ex-dir-picker__nav-btn"
              data-action="directory-parent"
              disabled={loading || disabled}
              onClick={() => { void browse(listing.parentPath) }}
            >
              <ArrowUp size={12.5} strokeWidth={1.5} aria-hidden="true" />
              <span>上一级</span>
            </button>
          )}
          <button type="button" className="ex-dir-picker__close" aria-label="关闭目录选择器" onClick={onClose}>
            <X size={13.5} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>

      {listing && listing.ancestors.length > 0 && (
        <div className="ex-dir-picker__crumbs" aria-label="目录层级">
          {listing.ancestors.slice(-4).map((ancestor, idx, arr) => (
            <span key={ancestor.path} className="ex-dir-picker__crumb-wrap">
              <button
                type="button"
                className="ex-dir-picker__crumb ex-mono"
                disabled={loading || disabled}
                onClick={() => { void browse(ancestor.path) }}
              >
                {ancestor.name}
              </button>
              {idx < arr.length - 1 && <ChevronRight size={11} strokeWidth={1.5} aria-hidden="true" />}
            </span>
          ))}
        </div>
      )}

      <div className="ex-dir-picker__list" role="listbox" aria-label="子目录列表">
        {loading ? (
          <div className="ex-dir-picker__empty" role="status">正在读取目录…</div>
        ) : listing && listing.entries.length > 0 ? (
          listing.entries.map(entry => (
            <button
              key={entry.path}
              type="button"
              className="ex-dir-picker__entry"
              data-directory-entry={entry.path}
              disabled={disabled}
              onClick={() => { void browse(entry.path) }}
            >
              <Folder size={13.5} strokeWidth={1.5} className="ex-dir-picker__entry-icon" aria-hidden="true" />
              <span className="ex-dir-picker__entry-name">{entry.name}</span>
              <ChevronRight size={12} strokeWidth={1.5} className="ex-dir-picker__entry-arrow" aria-hidden="true" />
            </button>
          ))
        ) : (
          <div className="ex-dir-picker__empty">当前目录下无子文件夹，可直接绑定此目录。</div>
        )}
        {listing?.truncated && (
          <div className="ex-dir-picker__truncated">仅显示前 200 项子目录，可直接输入完整路径定位。</div>
        )}
      </div>

      <div className="ex-dir-picker__manual">
        <input
          type="text"
          className="ex-input ex-dir-picker__input ex-mono"
          aria-label="工作目录路径"
          placeholder="/绝对路径/到/项目目录"
          value={manualPath}
          disabled={disabled}
          onChange={e => setManualPath(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && manualPath.trim()) {
              e.preventDefault()
              void commit(manualPath.trim())
            }
          }}
        />
        <button
          type="button"
          className="ex-btn ex-btn--primary ex-dir-picker__confirm"
          data-action="confirm-directory-path"
          disabled={disabled || !manualPath.trim()}
          onClick={() => { void commit(manualPath.trim()) }}
        >
          <Check size={13} strokeWidth={1.5} aria-hidden="true" />
          <span>绑定目录</span>
        </button>
      </div>

      {error && <p className="ex-dir-picker__error" role="alert">{error}</p>}

      <div className="ex-dir-picker__foot">
        <button
          type="button"
          className="ex-btn ex-btn--ghost ex-dir-picker__clear"
          data-action="clear-directory-cwd"
          disabled={disabled}
          onClick={() => { void commit(null) }}
        >
          <MessageSquare size={12.5} strokeWidth={1.5} aria-hidden="true" />
          <span>切换为纯对话（不绑定目录）</span>
        </button>
        {activePath && activePath !== manualPath.trim() && (
          <button
            type="button"
            className="ex-btn ex-btn--secondary ex-dir-picker__select-cur"
            disabled={disabled}
            onClick={() => { void commit(activePath) }}
          >
            选择此目录
          </button>
        )}
      </div>
    </div>
  )
}

export function ComposerCwdBar({
  cwd,
  gitBranch,
  onChangeCwd,
}: {
  readonly cwd: string | null | undefined
  readonly gitBranch: string | null | undefined
  readonly onChangeCwd?: ((nextCwd: string | null) => Promise<void> | void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const interactive = Boolean(onChangeCwd)

  return (
    <div className="ex-composer-cwd-anchor">
      {interactive && onChangeCwd && (
        <DirectoryPickerPopover
          open={open}
          currentCwd={cwd ?? null}
          placement="above"
          onSelect={onChangeCwd}
          onClose={() => setOpen(false)}
        />
      )}
      <div className="ex-composer-cwd" data-composer-cwd="true">
        {interactive ? (
          <button
            type="button"
            className="ex-composer-cwd__trigger"
            data-dir-picker-trigger="true"
            aria-expanded={open}
            title={cwd ? `工作目录：${cwd}（点击切换）` : '纯对话模式（点击选择项目目录）'}
            onClick={() => setOpen(prev => !prev)}
          >
            <Folder size={13} strokeWidth={1.5} aria-hidden="true" />
            <span className="ex-composer-cwd__path">{formatDisplayCwd(cwd)}</span>
          </button>
        ) : (
          <span className="ex-composer-cwd__item" title={cwd ?? '纯对话模式'}>
            <Folder size={13} strokeWidth={1.5} aria-hidden="true" />
            <span className="ex-composer-cwd__path">{formatDisplayCwd(cwd)}</span>
          </span>
        )}
        {gitBranch && (
          <span className="ex-composer-cwd__item ex-composer-cwd__branch" title={`当前分支：${gitBranch}`}>
            <GitBranch size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>{gitBranch}</span>
          </span>
        )}
      </div>
    </div>
  )
}

export function DirectoryPickerField({
  value,
  label = '默认工作目录（可选）',
  onChange,
}: {
  readonly value: string | null
  readonly label?: string | undefined
  readonly onChange: (nextCwd: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="ex-dir-field">
      <span className="ex-ui-label">{label}</span>
      <div className="ex-dir-field__anchor">
        <button
          type="button"
          className="ex-dir-field__btn"
          data-dir-picker-trigger="true"
          aria-expanded={open}
          onClick={() => setOpen(prev => !prev)}
        >
          <Folder size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="ex-dir-field__path ex-mono">{formatDisplayCwd(value)}</span>
        </button>
        <DirectoryPickerPopover
          open={open}
          currentCwd={value}
          placement="below"
          onSelect={next => onChange(next)}
          onClose={() => setOpen(false)}
        />
      </div>
    </div>
  )
}
