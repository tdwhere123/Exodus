import { useMemo } from 'react'
import {
  ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, ExternalLink,
  FileBraces, FileCode2, FileText, Folder, FolderGit2, FolderOpen, GitCompare, Search, X,
} from 'lucide-react'
import type {
  DataSource,
  SurfaceResult,
  WorkspaceDiffFile,
  WorkspaceGitDiffView,
  WorkspaceTreeNode,
  WorkspaceTreeView,
} from '@exodus/protocol'
import { buildIdeBreadcrumb } from './ide-preview-fixtures.ts'
import type { IdePanelTab } from './route-state.ts'
import {
  describeWorkspaceDenial,
  filterWorkspaceTreeNodes,
  flattenWorkspaceTree,
} from './use-workspace-ide.ts'

export interface IdeContextBarProps {
  readonly activeTab: IdePanelTab
  readonly subjectName: string
  readonly workspaceLabel: string
  readonly resourceOrigin: 'composer' | 'branch'
  readonly branch: string | null
  readonly compareRef: string | null
  readonly isGitRepo: boolean
  readonly hasDiffFiles: boolean
  readonly treeAvailable: boolean
  readonly totalAdded: number
  readonly totalDeleted: number
  readonly allDiffsExpanded: boolean
  readonly fileFilter: string
  readonly activePreviewPath: string | null
  readonly onToggleAllDiffs: () => void
  readonly onChangeFilter: (value: string) => void
}

export function IdeContextBar({
  activeTab, subjectName, workspaceLabel, resourceOrigin, branch, compareRef, isGitRepo,
  hasDiffFiles, treeAvailable, totalAdded, totalDeleted, allDiffsExpanded, fileFilter,
  activePreviewPath, onToggleAllDiffs, onChangeFilter,
}: IdeContextBarProps) {
  // Terminal/PR own their sub-bars; Preview renders its single tab bar itself.
  if (activeTab === 'terminal' || activeTab === 'pr' || activeTab === 'preview') return null

  const origin = (
    <span className="ex-ide-resource-origin" title={workspaceLabel}>
      {resourceOrigin === 'branch' ? '历史分支' : '当前会话'}
    </span>
  )

  if (activeTab === 'changes') {
    return (
      <div className="ex-ide-context-bar" data-ide-context-bar="changes">
        <div className="ex-ide-scope">
          <span className="ex-ide-scope__icon" aria-hidden="true"><FolderGit2 size={13} strokeWidth={1.5} /></span>
          <span className="ex-ide-scope__bot">{subjectName}</span>
          <span className="ex-ide-scope__sep" aria-hidden="true">·</span>
          <span className="ex-ide-scope__path" title={workspaceLabel}>{workspaceLabel}</span>
          {origin}
          {branch && <span className="ex-ide-branch-pill">{branch}</span>}
        </div>
        {isGitRepo && hasDiffFiles && (
          <div className="ex-ide-ctx-right">
            {compareRef && (
              <span className="ex-ide-compare">
                对比 <span className="ex-ide-compare__ref">{compareRef}</span>
              </span>
            )}
            <span className="ex-diff-counts ex-tabular">
              <span className="ex-count-add">+{totalAdded}</span>
              <span className="ex-count-del">-{totalDeleted}</span>
            </span>
            <button
              type="button" className="ex-ide-mini-btn"
              aria-label={allDiffsExpanded ? '折叠全部文件' : '展开全部文件'}
              title={allDiffsExpanded ? '折叠全部' : '展开全部'}
              data-action="toggle-all-diffs" onClick={onToggleAllDiffs}
            >
              {allDiffsExpanded
                ? <ChevronsDownUp size={13} strokeWidth={1.5} aria-hidden="true" />
                : <ChevronsUpDown size={13} strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>
    )
  }

  if (activeTab === 'files') {
    const breadcrumbSegments = buildIdeBreadcrumb(activePreviewPath ?? '', workspaceLabel)
    return (
      <div className="ex-ide-context-bar" data-ide-context-bar="files">
        <label className="ex-ide-filter-box">
          <span className="ex-ide-filter-box__icon" aria-hidden="true"><Search size={12} strokeWidth={1.5} /></span>
          <input
            type="search" className="ex-ide-filter-box__input" value={fileFilter}
            placeholder="搜索文件..." aria-label="筛选工作区文件"
            data-ide-file-filter="true" disabled={!treeAvailable}
            onChange={e => onChangeFilter(e.target.value)}
          />
          {fileFilter ? (
            <button type="button" className="ex-ide-filter-box__clear" aria-label="清空搜索" onClick={() => onChangeFilter('')}>
              <X size={11} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : (
            <span className="ex-ide-filter-box__kbd" aria-hidden="true">⌘P</span>
          )}
        </label>
        <div className="ex-ide-breadcrumb" title={activePreviewPath ?? workspaceLabel}>
          {breadcrumbSegments.map((seg, idx) => (
            <span key={`${seg}-${idx}`} className="ex-ide-breadcrumb__seg">
              {idx > 0 && <span aria-hidden="true">/</span>}
              <span className={idx === breadcrumbSegments.length - 1 ? 'ex-ide-breadcrumb__cur' : undefined}>{seg}</span>
            </span>
          ))}
        </div>
        {origin}
      </div>
    )
  }

  return null
}

function IdeStatusNotice({ icon: Icon, title, description, pane, state }: {
  readonly icon: typeof Folder
  readonly title: string
  readonly description: string
  readonly pane: string
  readonly state: string
}) {
  return (
    <div className="ex-ide-pane" data-ide-pane={pane} data-ide-state={state}>
      <div className="ex-ide-empty">
        <div className="ex-ide-empty__icon" aria-hidden="true"><Icon size={18} strokeWidth={1.5} /></div>
        <p className="ex-ui-label ex-ide-empty__title">{title}</p>
        <p className="ex-meta-text ex-ide-empty__desc">{description}</p>
      </div>
    </div>
  )
}

export function IdeChangesView({
  dataSource, diffResult, loading, expandedPaths, onToggleFile, onOpenPreview,
}: {
  readonly dataSource: DataSource
  readonly diffResult: SurfaceResult<WorkspaceGitDiffView> | null
  readonly loading: boolean
  readonly expandedPaths: ReadonlySet<string>
  readonly onToggleFile: (path: string) => void
  readonly onOpenPreview: (path: string) => void
}) {
  const isMock = dataSource === 'mock_unwired'

  if (loading && diffResult === null) {
    return (
      <IdeStatusNotice
        icon={GitCompare}
        pane="changes"
        state="loading"
        title="正在读取工作区更改…"
        description="正在通过受控宿主只读检索 Git 差异。"
      />
    )
  }

  if (diffResult === null || diffResult.status !== 'ok') {
    const reason = diffResult ? diffResult.reason : 'service_unavailable'
    return (
      <IdeStatusNotice
        icon={GitCompare}
        pane="changes"
        state={diffResult?.status ?? 'unavailable'}
        title="暂无法读取工作区更改"
        description={describeWorkspaceDenial(reason)}
      />
    )
  }

  const diff = diffResult.value
  if (!diff.isGitRepo) {
    return (
      <IdeStatusNotice
        icon={GitCompare}
        pane="changes"
        state="not-git-repo"
        title="当前目录不是 Git 仓库"
        description="初始化或切换到 Git 仓库后，将在此展示只读未提交差异与行号 Hunk。"
      />
    )
  }

  if (diff.files.length === 0) {
    return (
      <div className="ex-ide-view" data-ide-pane="changes" data-ide-state="clean">
        <div className="ex-ide-pane">
          <div className="ex-ide-empty">
            <div className="ex-ide-empty__icon" aria-hidden="true"><GitCompare size={18} strokeWidth={1.5} /></div>
            <p className="ex-ui-label ex-ide-empty__title">工作区干净，暂无未提交更改</p>
            <p className="ex-meta-text ex-ide-empty__desc">
              {diff.branch ? `当前分支 ${diff.branch} 与基准提交一致。` : '当前工作树与基准提交一致。'}
            </p>
          </div>
        </div>
        <footer className="ex-ide-footer">
          <span className="ex-ide-footer__left">0 个变更文件</span>
          <span className="ex-ide-footer__right">{isMock ? '模拟预览 · 只读 Diff · 无伪回滚' : '只读 Diff · 无伪回滚'}</span>
        </footer>
      </div>
    )
  }

  return (
    <div className="ex-ide-view" data-ide-pane="changes">
      <div className="ex-ide-diff-scroll">
        {diff.files.map((file: WorkspaceDiffFile) => {
          const expanded = expandedPaths.has(file.path)
          return (
            <section
              key={file.path}
              className={`ex-diff-card${expanded ? ' ex-diff-card--expanded' : ''}`}
              data-diff-file={file.path} data-expanded={expanded ? 'true' : 'false'}
            >
              <div className="ex-diff-card__head">
                <button type="button" className="ex-diff-card__toggle" aria-expanded={expanded} onClick={() => onToggleFile(file.path)}>
                  <span className="ex-diff-card__chevron" aria-hidden="true">
                    {expanded ? <ChevronDown size={12} strokeWidth={1.5} /> : <ChevronRight size={12} strokeWidth={1.5} />}
                  </span>
                  <span className={`ex-git-badge ex-git-badge--${file.status.toLowerCase()}`}>{file.status}</span>
                  <span className="ex-diff-card__filename">{file.filename}</span>
                  <span className="ex-diff-card__dir">{file.dir}</span>
                </button>
                <div className="ex-diff-card__right">
                  <span className="ex-diff-counts ex-tabular">
                    <span className="ex-count-add">+{file.added}</span>
                    <span className={file.deleted === 0 ? 'ex-diff-stat-zero' : 'ex-count-del'}>-{file.deleted}</span>
                  </span>
                  {file.status !== 'D' && (
                    <button
                      type="button" className="ex-diff-card__open-btn"
                      title={`在预览中打开 ${file.filename}`} aria-label={`打开预览 ${file.filename}`}
                      data-action="diff-open-preview" onClick={() => onOpenPreview(file.path)}
                    >
                      <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {expanded && (
                <div className="ex-diff-card__body" role="region" aria-label={`${file.filename} 差异`}>
                  {file.hunks.length === 0 ? (
                    <div className="ex-diff-hunk-bar">无可展示的文本行差异</div>
                  ) : file.hunks.map(hunk => (
                    <div key={hunk.header}>
                      <div className="ex-diff-hunk-bar">{hunk.header}</div>
                      {hunk.lines.map((line, idx) => (
                        <div
                          key={`${hunk.header}-${idx}`}
                          className={`ex-diff-row${line.type === 'add' ? ' ex-diff-row--add' : line.type === 'del' ? ' ex-diff-row--del' : ''}`}
                        >
                          <span className="ex-diff-gutter ex-tabular" aria-hidden="true">
                            <span className="ex-diff-ln">{line.oldLn}</span>
                            <span className="ex-diff-ln">{line.newLn}</span>
                          </span>
                          <span className="ex-diff-sign" aria-hidden="true">
                            {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                          </span>
                          <span className="ex-diff-code">{line.code}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-tabular">
          {diff.files.length} 个变更文件 · {diff.totalAdded} 行新增 · {diff.totalDeleted} 行删除
        </span>
        <span className="ex-ide-footer__right">
          {isMock ? '模拟预览 · 只读 Diff · 无伪回滚' : '只读 Diff · 无伪回滚'}
        </span>
      </footer>
    </div>
  )
}

function TreeKindIcon({ node, isOpen }: { readonly node: WorkspaceTreeNode; readonly isOpen: boolean }) {
  if (node.kind === 'dir') return isOpen ? <FolderOpen size={13.5} strokeWidth={1.5} /> : <Folder size={13.5} strokeWidth={1.5} />
  if (node.kind === 'json') return <FileBraces size={13.5} strokeWidth={1.5} />
  if (node.kind === 'text' || node.kind === 'markdown') return <FileText size={13.5} strokeWidth={1.5} />
  return <FileCode2 size={13.5} strokeWidth={1.5} />
}

export function IdeFilesView({
  dataSource, treeResult, loading, filterQuery, openDirs, selectedFilePath, onToggleDir, onSelectFile,
}: {
  readonly dataSource: DataSource
  readonly treeResult: SurfaceResult<WorkspaceTreeView> | null
  readonly loading: boolean
  readonly filterQuery: string
  readonly openDirs: ReadonlySet<string>
  readonly selectedFilePath: string
  readonly onToggleDir: (path: string) => void
  readonly onSelectFile: (path: string) => void
}) {
  const isMock = dataSource === 'mock_unwired'
  const tree = treeResult?.status === 'ok' ? treeResult.value : null

  const rows = useMemo(() => {
    if (!tree) return []
    return flattenWorkspaceTree(filterWorkspaceTreeNodes(tree.nodes, filterQuery), openDirs, filterQuery.trim().length > 0)
  }, [tree, filterQuery, openDirs])

  if (loading && treeResult === null) {
    return (
      <IdeStatusNotice
        icon={Folder}
        pane="files"
        state="loading"
        title="正在读取工作区目录…"
        description="正在通过受控宿主扫描只读文件树。"
      />
    )
  }

  if (treeResult === null || treeResult.status !== 'ok') {
    const reason = treeResult ? treeResult.reason : 'service_unavailable'
    return (
      <IdeStatusNotice
        icon={Folder}
        pane="files"
        state={treeResult?.status ?? 'unavailable'}
        title="工作区目录暂不可读"
        description={describeWorkspaceDenial(reason)}
      />
    )
  }

  return (
    <div className="ex-ide-view" data-ide-pane="files">
      <div className="ex-ide-tree-scroll" role="tree" aria-label="工作区文件树">
        {rows.length === 0 ? (
          <div className="ex-ide-tree-empty">
            {filterQuery.trim() ? `未找到匹配「${filterQuery.trim()}」的文件` : '当前工作区目录为空'}
          </div>
        ) : (
          rows.map(({ node, depth, isOpen }) => {
            const isDir = node.kind === 'dir'
            const isSelected = !isDir && node.path === selectedFilePath
            const iconModifier = isDir ? 'folder' : node.kind
            return (
              <button
                key={node.path} type="button" role="treeitem"
                aria-expanded={isDir ? isOpen : undefined} aria-selected={isSelected}
                className={`ex-tree-row${isDir ? ' ex-tree-row--dir' : ''}${isSelected ? ' ex-tree-row--selected' : ''}`}
                data-tree-path={node.path} data-tree-kind={node.kind}
                onClick={() => (isDir ? onToggleDir(node.path) : onSelectFile(node.path))}
              >
                <span className="ex-tree-left">
                  {Array.from({ length: depth }, (_, i) => <span key={i} className="ex-tree-indent" aria-hidden="true" />)}
                  <span className="ex-tree-chevron" aria-hidden="true">
                    {isDir && (isOpen ? <ChevronDown size={11.5} strokeWidth={1.5} /> : <ChevronRight size={11.5} strokeWidth={1.5} />)}
                  </span>
                  <span className={`ex-tree-icon ex-tree-icon--${iconModifier}`} aria-hidden="true">
                    <TreeKindIcon node={node} isOpen={isOpen} />
                  </span>
                  <span className="ex-tree-name">{node.name}</span>
                </span>
                <span className="ex-tree-right">
                  {node.meta && <span className="ex-tree-meta ex-tabular">{node.meta}</span>}
                  {node.git ? (
                    <span className={`ex-tree-git ex-tree-git--${node.git.toLowerCase()}`}>
                      <span className="ex-tree-git__dot" aria-hidden="true" />{node.git}
                    </span>
                  ) : (
                    <span className="ex-tree-git" aria-hidden="true" />
                  )}
                </span>
              </button>
            )
          })
        )}
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left">
          {isMock ? '模拟预览 · 只读工作区树 · 点击查看预览' : '只读工作区树 · 点击查看预览'}
          {treeResult.value.truncated ? '（已达 500 项上限）' : ''}
        </span>
        {treeResult.value.branch && <span className="ex-ide-branch-pill">{treeResult.value.branch}</span>}
      </footer>
    </div>
  )
}
