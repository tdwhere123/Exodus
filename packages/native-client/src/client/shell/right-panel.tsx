import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Eye, Folder, GitCompare, GitPullRequest, Maximize2, Minimize2, RefreshCw, Terminal, X } from 'lucide-react'
import type { BotRecord, DataSource, RoomRecord } from '@exodus/protocol'
import { useSlidingIndicator } from '../theme/use-sliding-indicator.ts'
import type { ActiveBranchView } from './branch-view-types.ts'
import { MOCK_IDE_WORKSPACE } from './ide-preview-fixtures.ts'
import { IdePreviewView } from './ide-preview-view.tsx'
import {
  createInitialTerminals, createTerminalTab, IdePrView, IdeTerminalView, MAX_TERMINAL_TABS,
  type TerminalSessionTab,
} from './ide-terminal-pr-views.tsx'
import { IdeChangesView, IdeContextBar, IdeFilesView } from './ide-workbench-views.tsx'
import {
  clampRightPanelWidth, getDefaultRightPanelWidth, getRightPanelMaxWidth, readRailCollapsedFromDom,
  RIGHT_PANEL_DEFAULT, RIGHT_PANEL_MIN, useElasticOvershoot,
} from './panel-resize.ts'
import {
  closePreview, emptyPreviewTabs, openPreview, previewResourceKey,
  type PreviewRegistry, type PreviewResource, type PreviewTabs,
} from './preview-resource-key.ts'
import {
  isRightPreviewRequest, publishVisibleRightPreview, RIGHT_PREVIEW_CLOSE_EVENT, RIGHT_PREVIEW_OPEN_EVENT,
  type RightPreviewRequest,
} from './right-preview-channel.ts'
import type { IdePanelTab, RightPanelTab } from './route-state.ts'
import { collectDefaultOpenWorkspaceDirs, useWorkspaceIde } from './use-workspace-ide.ts'

const IDE_TABS: readonly {
  readonly id: IdePanelTab
  readonly label: string
  readonly shortcut: string
  readonly icon: typeof Folder
}[] = [
  { id: 'files', label: '文件', shortcut: 'F', icon: Folder },
  { id: 'preview', label: '预览', shortcut: 'V', icon: Eye },
  { id: 'changes', label: '更改', shortcut: 'D', icon: GitCompare },
  { id: 'terminal', label: '命令记录', shortcut: 'T', icon: Terminal },
  { id: 'pr', label: 'Git 分支', shortcut: 'P', icon: GitPullRequest },
]

export interface RightPanelProps {
  readonly open: boolean
  readonly width: number
  readonly activeTab: RightPanelTab
  readonly dragging: boolean
  readonly hasOverlayOpen?: boolean | undefined
  readonly dataSource: DataSource
  readonly subjectKey?: string | undefined
  readonly resourceOrigin?: 'composer' | 'branch' | undefined
  readonly workspaceCwd?: string | null | undefined
  readonly activeBot?: BotRecord | null | undefined
  readonly activeRoom?: RoomRecord | null | undefined
  readonly activeBranchView?: ActiveBranchView | undefined
  readonly onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void
  readonly onResizeWidth?: ((width: number) => void) | undefined
  readonly onSelectTab: (tab: RightPanelTab) => void
  readonly onClose: () => void
}

export function RightPanel({
  open, width, activeTab, dragging, hasOverlayOpen = false, dataSource,
  subjectKey = '', resourceOrigin = 'composer', workspaceCwd, activeBot, activeRoom, activeBranchView,
  onResizeStart, onResizeWidth, onSelectTab, onClose,
}: RightPanelProps) {
  const isMock = dataSource === 'mock_unwired'
  const ide = useWorkspaceIde({
    open,
    dataSource,
    workspaceCwd,
    resourceOrigin,
    activeBotId: activeBot?.botId ?? null,
    activeRoomId: activeRoom?.roomId ?? null,
    activeBranchView,
  })

  const treeView = ide.treeResult?.status === 'ok' ? ide.treeResult.value : null
  const diffView = ide.diffResult?.status === 'ok' ? ide.diffResult.value : null
  const contextView = ide.contextResult?.status === 'ok' ? ide.contextResult.value : null
  const contextError = ide.contextResult && ide.contextResult.status !== 'ok' ? ide.contextResult.reason : null
  const workspaceLabel = treeView?.rootLabel ?? contextView?.cwdLabel ?? workspaceCwd ?? (isMock ? MOCK_IDE_WORKSPACE.rootLabel : '未绑定工作区')

  const { overshootPx, boundary, activeDetent, trackOvershoot } = useElasticOvershoot(width)
  const [maximized, setMaximized] = useState(false)
  const [fileFilter, setFileFilter] = useState('')
  const [expandedDiffs, setExpandedDiffs] = useState<ReadonlySet<string>>(() => new Set())
  const [openDirs, setOpenDirs] = useState<ReadonlySet<string>>(() => new Set())
  const [previewRegistry, setPreviewRegistry] = useState<PreviewRegistry>(() => new Map())
  const [externalPreviews, setExternalPreviews] = useState<ReadonlyMap<string, RightPreviewRequest>>(() => new Map())
  const [terminals, setTerminals] = useState<readonly TerminalSessionTab[]>(() => createInitialTerminals(isMock, workspaceLabel))
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(isMock ? 'term-1' : 'session-log')
  const nextTerminalSeqRef = useRef(isMock ? 3 : 2)
  const launcherItemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const initializedTreeScopeRef = useRef<string | null>(null)
  const initializedDiffScopeRef = useRef<string | null>(null)
  const tabListRef = useRef<HTMLDivElement>(null)
  const { rect: tabIndicator, registerItem: registerTabBtn } = useSlidingIndicator(tabListRef, open ? activeTab : null)

  useEffect(() => {
    if (!treeView || initializedTreeScopeRef.current === ide.scopeKey) return
    initializedTreeScopeRef.current = ide.scopeKey
    setOpenDirs(collectDefaultOpenWorkspaceDirs(treeView.nodes))
  }, [treeView, ide.scopeKey])

  useEffect(() => {
    if (!diffView || initializedDiffScopeRef.current === ide.scopeKey) return
    initializedDiffScopeRef.current = ide.scopeKey
    setExpandedDiffs(new Set(diffView.files.slice(0, 2).map(f => f.path)))
  }, [diffView, ide.scopeKey])

  const previewTabs = previewRegistry.get(subjectKey) ?? emptyPreviewTabs
  const activeResource = previewTabs.activeKey ? previewTabs.resources.get(previewTabs.activeKey) : undefined
  const activeExternalPreview = previewTabs.activeKey ? externalPreviews.get(previewTabs.activeKey) ?? null : null
  const changeCount = diffView?.files.length ?? 0
  const runningTerminalCount = isMock
    ? terminals.filter(t => t.status === 'running').length
    : (contextView?.terminalLogs.filter(entry => entry.status === 'running').length ?? 0)
  const allDiffsExpanded = Boolean(diffView && diffView.files.length > 0 && expandedDiffs.size >= diffView.files.length)

  useEffect(() => {
    if (!open && maximized) setMaximized(false)
  }, [open, maximized])

  // Subscribe even while closed so ChatGPT/Cursor-style preview triggers can open and focus immediately.
  useEffect(() => {
    const onOpenRightPreview = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      if (!isRightPreviewRequest(detail)) return
      const resource: PreviewResource = {
        executionTarget: detail.kind,
        workspace: workspaceLabel,
        resourceId: detail.key,
        viewKind: detail.kind,
        version: 'preview-inline',
        origin: resourceOrigin,
      }
      const key = previewResourceKey(resource)
      setExternalPreviews(prev => new Map(prev).set(key, detail))
      setPreviewRegistry(prev => new Map(prev).set(
        subjectKey,
        openPreview(prev.get(subjectKey) ?? emptyPreviewTabs, resource),
      ))
      onSelectTab('preview')
      if (!open) {
        const toggle = document.querySelector<HTMLButtonElement>('[data-action="open-right-panel"]')
        if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click()
      }
    }
    window.addEventListener(RIGHT_PREVIEW_OPEN_EVENT, onOpenRightPreview)
    return () => window.removeEventListener(RIGHT_PREVIEW_OPEN_EVENT, onOpenRightPreview)
  }, [open, subjectKey, workspaceLabel, resourceOrigin, onSelectTab])

  // Inline cards may ask to fold their own preview back into the conversation.
  useEffect(() => {
    const onCloseRightPreview = (event: Event) => {
      const requested = (event as CustomEvent<{ readonly key?: unknown }>).detail?.key
      if (typeof requested !== 'string') return
      const registryKey = [...externalPreviews].find(([, payload]) => payload.key === requested)?.[0]
      if (!registryKey) return
      setPreviewRegistry(prev => new Map(prev).set(subjectKey, closePreview(prev.get(subjectKey) ?? emptyPreviewTabs, registryKey)))
      setExternalPreviews(prev => {
        const next = new Map(prev)
        next.delete(registryKey)
        return next
      })
    }
    window.addEventListener(RIGHT_PREVIEW_CLOSE_EVENT, onCloseRightPreview)
    return () => window.removeEventListener(RIGHT_PREVIEW_CLOSE_EVENT, onCloseRightPreview)
  }, [externalPreviews, subjectKey])

  // Publish only what is genuinely visible so inline cards never claim a hidden preview.
  const visibleExternalKey = open && activeTab === 'preview' ? activeExternalPreview?.key ?? null : null
  useEffect(() => {
    publishVisibleRightPreview(visibleExternalKey)
  }, [visibleExternalKey])
  useEffect(() => () => publishVisibleRightPreview(null), [])

  useEffect(() => {
    if (!open || hasOverlayOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (maximized) setMaximized(false)
      else onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, hasOverlayOpen, maximized, onClose])

  if (!open) return null

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440
  const railCollapsed = readRailCollapsedFromDom()
  const maxW = getRightPanelMaxWidth(viewportW, railCollapsed)
  const effectiveWidth = clampRightPanelWidth(width, viewportW, railCollapsed)
  const panelStyle = { '--ex-right-width': `${effectiveWidth}px` } as CSSProperties
  const resizerStyle = { '--ex-resizer-overshoot': `${overshootPx}px` } as CSSProperties
  const subjectName = activeRoom?.name ?? activeBot?.name ?? '当前会话'
  const fileFromCurrentScope = activeResource && !activeExternalPreview ? activeResource.resourceId : null
  const contextOrigin = activeTab === 'preview' ? activeResource?.origin ?? resourceOrigin : resourceOrigin
  const contextWorkspace = activeTab === 'preview' ? activeResource?.workspace ?? workspaceLabel : workspaceLabel

  const handleToggleMaximize = () => setMaximized(prev => !prev)
  const handleResetWidth = () => {
    if (!onResizeWidth) return
    setMaximized(false)
    onResizeWidth(getDefaultRightPanelWidth(viewportW, railCollapsed))
  }
  const handleToggleDiffFile = (path: string) => {
    setExpandedDiffs(prev => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }
  const handleToggleAllDiffs = () => {
    const paths = diffView?.files.map(f => f.path) ?? []
    setExpandedDiffs(allDiffsExpanded ? new Set() : new Set(paths))
  }
  const handleToggleDir = (path: string) => {
    setOpenDirs(prev => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }
  const updatePreview = (update: (tabs: PreviewTabs) => PreviewTabs) => {
    setPreviewRegistry(previous => new Map(previous).set(subjectKey, update(previous.get(subjectKey) ?? emptyPreviewTabs)))
  }
  const handleClosePreviewTab = (key: string) => {
    updatePreview(tabs => closePreview(tabs, key))
    setExternalPreviews(prev => {
      if (!prev.has(key)) return prev
      const next = new Map(prev)
      next.delete(key)
      return next
    })
  }
  const handleOpenFileInPreview = (path: string) => {
    ide.clearPreviewError()
    onSelectTab('preview')
    void ide.openFile(path).then(outcome => {
      if (!outcome.ok) return
      updatePreview(tabs => openPreview(tabs, outcome.resource))
    })
  }
  const handleCreateTerminal = () => {
    if (terminals.length >= MAX_TERMINAL_TABS) return
    const created = createTerminalTab(nextTerminalSeqRef.current++, isMock, workspaceLabel)
    setTerminals(prev => [...prev, created])
    setActiveTerminalId(created.id)
  }
  const handleCloseTerminal = (id: string) => {
    setTerminals(prev => {
      const next = prev.filter(tab => tab.id !== id)
      setActiveTerminalId(curr => (curr === id ? (next.at(-1)?.id ?? null) : curr))
      return next
    })
  }

  const handleResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!onResizeWidth) return
    if (event.key === 'ArrowLeft') { event.preventDefault(); onResizeWidth(Math.min(maxW, effectiveWidth + 24)) }
    else if (event.key === 'ArrowRight') { event.preventDefault(); onResizeWidth(Math.max(RIGHT_PANEL_MIN, effectiveWidth - 24)) }
    else if (event.key === 'Home') { event.preventDefault(); onResizeWidth(RIGHT_PANEL_MIN) }
    else if (event.key === 'End') { event.preventDefault(); onResizeWidth(clampRightPanelWidth(RIGHT_PANEL_DEFAULT, viewportW, railCollapsed)) }
  }

  const handleLauncherKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key.toLowerCase()
    const matched = IDE_TABS.find(tab => tab.shortcut.toLowerCase() === key)
    if (matched) { event.preventDefault(); onSelectTab(matched.id); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const currentIdx = launcherItemRefs.current.findIndex(el => el === document.activeElement)
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + delta + IDE_TABS.length) % IDE_TABS.length
      launcherItemRefs.current[nextIdx]?.focus()
    }
  }

  return (
    <>
      <div
        className="ex-right-overlay-backdrop" data-maximized={maximized ? 'true' : 'false'}
        aria-hidden="true" onClick={maximized ? () => setMaximized(false) : onClose}
      />
      {!maximized && (
        <div
          className="ex-right-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
          aria-label="调整右栏宽度（双击恢复默认）" aria-valuemin={RIGHT_PANEL_MIN} aria-valuemax={maxW}
          aria-valuenow={Math.round(effectiveWidth)} data-dragging={dragging ? 'true' : 'false'}
          data-overshoot={boundary ?? 'none'} data-detent={activeDetent !== null ? 'true' : 'false'}
          style={resizerStyle}
          onPointerDown={event => { trackOvershoot(event); onResizeStart(event) }}
          onDoubleClick={handleResetWidth} onKeyDown={handleResizerKeyDown}
        >
          <span className="ex-right-resizer__tension" aria-hidden="true" />
          <span className="ex-right-resizer__line" aria-hidden="true" />
          <span className="ex-right-resizer__grip" aria-hidden="true" />
        </div>
      )}
      <aside
        className="ex-right-panel" style={panelStyle} data-overlay="true" data-right-panel="true"
        data-maximized={maximized ? 'true' : 'false'} data-resource-origin={contextOrigin}
        data-panel-view={activeTab ?? 'launcher'} aria-label="右侧工作区面板"
      >
        <header className="ex-right-panel__head">
          <div
            ref={tabListRef}
            className="ex-right-panel__tabs"
            data-indicator-ready={tabIndicator.ready ? 'true' : 'false'}
            role="tablist"
            aria-label="工作区视图"
          >
            {tabIndicator.ready && (
              <span
                className="ex-right-panel__tab-pill"
                aria-hidden="true"
                style={{
                  '--ex-rtab-x': `${tabIndicator.x}px`,
                  '--ex-rtab-w': `${tabIndicator.width}px`,
                } as CSSProperties}
              />
            )}
            {IDE_TABS.map(tab => {
              const Icon = tab.icon
              const count = tab.id === 'changes' ? changeCount : tab.id === 'terminal' ? runningTerminalCount : 0
              return (
                <button
                  key={tab.id} ref={registerTabBtn(tab.id)} type="button" role="tab" aria-selected={activeTab === tab.id}
                  className="ex-right-panel__tab" data-right-tab={tab.id} data-ide-tab={tab.id}
                  onClick={() => onSelectTab(tab.id)}
                >
                  <span className="ex-right-panel__tab-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.5} /></span>
                  <span>{tab.label}</span>
                  {count > 0 && <span className="ex-right-panel__tab-count ex-tabular">{count}</span>}
                </button>
              )
            })}
          </div>

          <div className="ex-right-panel__head-right">
            {activeTab !== null && (
              <button
                type="button" className="ex-right-panel__head-btn" aria-label="刷新工作区视图" title="刷新"
                data-action="refresh-right-panel" data-refreshing={ide.refreshing ? 'true' : 'false'} onClick={ide.refresh}
              >
                <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
            <button
              type="button" className="ex-right-panel__head-btn"
              aria-label={maximized ? '恢复分栏宽度' : '最大化右侧面板'} aria-pressed={maximized}
              title={maximized ? '退出最大化（Esc）' : '展开覆盖主工作区'}
              data-action="toggle-right-panel-maximize" onClick={handleToggleMaximize}
            >
              {maximized ? <Minimize2 size={14} strokeWidth={1.5} aria-hidden="true" /> : <Maximize2 size={14} strokeWidth={1.5} aria-hidden="true" />}
            </button>
            <button
              type="button" className="ex-right-panel__head-btn" aria-label="关闭右侧工作区面板"
              title="关闭右侧面板" data-action="close-right-panel" onClick={onClose}
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </header>

        {activeTab !== null && (
          <IdeContextBar
            activeTab={activeTab} subjectName={subjectName} workspaceLabel={contextWorkspace}
            resourceOrigin={contextOrigin} branch={diffView?.branch ?? treeView?.branch ?? null}
            compareRef={diffView?.compareRef ?? null} isGitRepo={diffView?.isGitRepo ?? false}
            hasDiffFiles={(diffView?.files.length ?? 0) > 0} treeAvailable={treeView !== null}
            totalAdded={diffView?.totalAdded ?? 0} totalDeleted={diffView?.totalDeleted ?? 0}
            allDiffsExpanded={allDiffsExpanded} fileFilter={fileFilter}
            activePreviewPath={activeTab === 'files' ? fileFromCurrentScope : activeResource?.resourceId ?? null}
            onToggleAllDiffs={handleToggleAllDiffs} onChangeFilter={setFileFilter}
          />
        )}

        <div className="ex-right-panel__body">
          {activeTab === null ? (
            <div className="ex-ide-launcher" data-ide-launcher="true" onKeyDown={handleLauncherKeyDown}>
              <p className="ex-ide-launcher__heading">打开面板</p>
              <div className="ex-ide-launcher__list" role="menu" aria-label="工作区面板启动器">
                {IDE_TABS.map((tab, idx) => {
                  const Icon = tab.icon
                  return (
                    <button
                      key={tab.id} ref={el => { launcherItemRefs.current[idx] = el }} type="button" role="menuitem"
                      className="ex-ide-launcher__item" data-launcher-item={tab.id} onClick={() => onSelectTab(tab.id)}
                    >
                      <span className="ex-ide-launcher__lead">
                        <Icon size={16} strokeWidth={1.5} className="ex-ide-launcher__icon" aria-hidden="true" />
                        <span className="ex-ide-launcher__label">{tab.label}</span>
                      </span>
                      <kbd className="ex-ide-launcher__key ex-mono">{tab.shortcut}</kbd>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : activeTab === 'changes' ? (
            <IdeChangesView
              dataSource={dataSource} diffResult={ide.diffResult} loading={ide.loading}
              expandedPaths={expandedDiffs} onToggleFile={handleToggleDiffFile}
              onOpenPreview={handleOpenFileInPreview}
            />
          ) : activeTab === 'files' ? (
            <IdeFilesView
              dataSource={dataSource} treeResult={ide.treeResult} loading={ide.loading}
              filterQuery={fileFilter} openDirs={openDirs}
              selectedFilePath={fileFromCurrentScope ?? ''} onToggleDir={handleToggleDir}
              onSelectFile={handleOpenFileInPreview}
            />
          ) : activeTab === 'terminal' ? (
            <IdeTerminalView
              dataSource={dataSource} workspaceLabel={workspaceLabel}
              ideContext={contextView} loading={ide.loading} errorReason={contextError}
              tabs={terminals} activeTabId={activeTerminalId} onSelectTab={setActiveTerminalId}
              onCreateTab={handleCreateTerminal} onCloseTab={handleCloseTerminal}
            />
          ) : activeTab === 'pr' ? (
            <IdePrView
              dataSource={dataSource} workspaceLabel={workspaceLabel}
              ideContext={contextView} loading={ide.loading} errorReason={contextError}
            />
          ) : (
            <IdePreviewView
              dataSource={dataSource} previewTabs={previewTabs}
              documents={ide.documentsByKey} externalPreviews={externalPreviews}
              loading={ide.previewLoading} errorMessage={ide.previewError}
              onSelectKey={key => { ide.clearPreviewError(); updatePreview(tabs => ({ ...tabs, activeKey: key })) }}
              onCloseKey={handleClosePreviewTab}
            />
          )}
        </div>
      </aside>
    </>
  )
}
