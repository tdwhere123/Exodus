import { useMemo } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  Eye,
  FileBraces,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitCompare,
  Search,
  X,
} from 'lucide-react'
import type { DataSource } from '@exodus/protocol'
import {
  buildIdeBreadcrumb,
  filterIdeTreeNodes,
  flattenIdeTree,
  getPreviewDocument,
  MOCK_IDE_DIFFS,
  MOCK_IDE_TREE,
  MOCK_IDE_WORKSPACE,
  type IdeDiffFile,
  type IdeTreeNode,
} from './ide-preview-fixtures.ts'
import type { PreviewTabs } from './preview-resource-key.ts'
import type { IdePanelTab } from './route-state.ts'

export function IdeContextBar({
  activeTab,
  isMock,
  subjectName,
  workspaceLabel,
  resourceOrigin,
  totalAdded,
  totalDeleted,
  allDiffsExpanded,
  fileFilter,
  previewTabs,
  activePreviewPath,
  onToggleAllDiffs,
  onChangeFilter,
  onSelectPreviewKey,
  onClosePreviewTab,
}: {
  readonly activeTab: IdePanelTab
  readonly isMock: boolean
  readonly subjectName: string
  readonly workspaceLabel: string
  readonly resourceOrigin: 'composer' | 'branch'
  readonly totalAdded: number
  readonly totalDeleted: number
  readonly allDiffsExpanded: boolean
  readonly fileFilter: string
  readonly previewTabs: PreviewTabs
  readonly activePreviewPath: string | null
  readonly onToggleAllDiffs: () => void
  readonly onChangeFilter: (value: string) => void
  readonly onSelectPreviewKey: (key: string) => void
  readonly onClosePreviewTab: (key: string) => void
}) {
  const origin = (
    <span className="ex-ide-resource-origin" title={workspaceLabel}>
      {resourceOrigin === 'branch' ? '历史分支' : '当前会话'}
    </span>
  )
  if (activeTab === 'changes') {
    return (
      <div className="ex-ide-context-bar" data-ide-context-bar="changes">
        <div className="ex-ide-scope">
          <span className="ex-ide-scope__icon" aria-hidden="true">
            <FolderGit2 size={13} strokeWidth={1.5} />
          </span>
          <span className="ex-ide-scope__bot">{subjectName}</span>
          <span className="ex-ide-scope__sep" aria-hidden="true">·</span>
          <span className="ex-ide-scope__path" title={workspaceLabel}>{workspaceLabel}</span>
          {origin}
          {isMock && <span className="ex-ide-branch-pill">{MOCK_IDE_WORKSPACE.branch}</span>}
        </div>
        {isMock && (
          <div className="ex-ide-ctx-right">
            <span className="ex-ide-compare">
              对比 <span className="ex-ide-compare__ref">{MOCK_IDE_WORKSPACE.compareRef}</span>
            </span>
            <span className="ex-diff-counts ex-tabular">
              <span className="ex-count-add">+{totalAdded}</span>
              <span className="ex-count-del">-{totalDeleted}</span>
            </span>
            <button
              type="button"
              className="ex-ide-mini-btn"
              aria-label={allDiffsExpanded ? '折叠全部文件' : '展开全部文件'}
              title={allDiffsExpanded ? '折叠全部' : '展开全部'}
              data-action="toggle-all-diffs"
              onClick={onToggleAllDiffs}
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
          <span className="ex-ide-filter-box__icon" aria-hidden="true">
            <Search size={12} strokeWidth={1.5} />
          </span>
          <input
            type="search"
            className="ex-ide-filter-box__input"
            value={fileFilter}
            placeholder="搜索文件..."
            aria-label="筛选工作区文件"
            data-ide-file-filter="true"
            disabled={!isMock}
            onChange={e => onChangeFilter(e.target.value)}
          />
          {fileFilter ? (
            <button
              type="button"
              className="ex-ide-filter-box__clear"
              aria-label="清空搜索"
              onClick={() => onChangeFilter('')}
            >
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
              <span className={idx === breadcrumbSegments.length - 1 ? 'ex-ide-breadcrumb__cur' : undefined}>
                {seg}
              </span>
            </span>
          ))}
        </div>
        {origin}
      </div>
    )
  }

  return (
    <div className="ex-ide-context-bar" data-ide-context-bar="preview">
      {isMock && previewTabs.resources.size > 0 ? (
        <div className="ex-ide-preview-tabs" role="tablist" aria-label="已打开的预览文件">
          {[...previewTabs.resources].map(([key, resource]) => {
            const name = resource.resourceId.split('/').pop() ?? resource.resourceId
            const isCurrent = key === previewTabs.activeKey
            const source = `${resource.workspace}/${resource.resourceId} · ${resource.version}`
            return (
              <span key={key} className={`ex-ide-preview-tab${isCurrent ? ' ex-ide-preview-tab--active' : ''}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  className="ex-ide-preview-tab__btn"
                  data-preview-key={key}
                  data-resource-origin={resource.origin}
                  title={source}
                  onClick={() => onSelectPreviewKey(key)}
                >
                  {name}
                </button>
                <button
                  type="button"
                  className="ex-ide-preview-tab__close"
                  aria-label={`关闭 ${name}`}
                  onClick={() => onClosePreviewTab(key)}
                >
                  <X size={10} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </span>
            )
          })}
        </div>
      ) : (
        <span className="ex-ide-scope__path">
          {isMock ? (activePreviewPath ?? '未选择文件') : `${subjectName} · ${workspaceLabel}`}
        </span>
      )}
      {origin}
      <span className="ex-ide-readonly-pill">只读快照</span>
    </div>
  )
}

function IdeUnwiredNotice({
  icon: Icon,
  title,
  description,
}: {
  readonly icon: typeof Folder
  readonly title: string
  readonly description: string
}) {
  return (
    <div className="ex-ide-pane" data-ide-unwired="true">
      <div className="ex-ide-empty">
        <div className="ex-ide-empty__icon" aria-hidden="true">
          <Icon size={18} strokeWidth={1.5} />
        </div>
        <p className="ex-ui-label ex-ide-empty__title">{title}</p>
        <p className="ex-meta-text ex-ide-empty__desc">{description}</p>
      </div>
    </div>
  )
}

export function IdeChangesView({
  dataSource,
  expandedPaths,
  onToggleFile,
  onOpenPreview,
}: {
  readonly dataSource: DataSource
  readonly expandedPaths: ReadonlySet<string>
  readonly onToggleFile: (path: string) => void
  readonly onOpenPreview: (path: string) => void
}) {
  if (dataSource !== 'mock_unwired') {
    return (
      <IdeUnwiredNotice
        icon={GitCompare}
        title="当前未接入实时工作区文件/Diff 投影"
        description="仅在接入真实 Workspace 变更投影后展示修改列表与只读 Diff，绝不伪造实时变更或假回滚按钮。"
      />
    )
  }

  const totalAdded = MOCK_IDE_DIFFS.reduce((sum, f) => sum + f.added, 0)
  const totalDeleted = MOCK_IDE_DIFFS.reduce((sum, f) => sum + f.deleted, 0)

  return (
    <div className="ex-ide-view" data-ide-pane="changes">
      <div className="ex-ide-diff-scroll">
        {MOCK_IDE_DIFFS.map((file: IdeDiffFile) => {
          const expanded = expandedPaths.has(file.path)
          return (
            <section
              key={file.path}
              className={`ex-diff-card${expanded ? ' ex-diff-card--expanded' : ''}`}
              data-diff-file={file.path}
              data-expanded={expanded ? 'true' : 'false'}
            >
              <div className="ex-diff-card__head">
                <button
                  type="button"
                  className="ex-diff-card__toggle"
                  aria-expanded={expanded}
                  onClick={() => onToggleFile(file.path)}
                >
                  <span className="ex-diff-card__chevron" aria-hidden="true">
                    {expanded
                      ? <ChevronDown size={12} strokeWidth={1.5} />
                      : <ChevronRight size={12} strokeWidth={1.5} />}
                  </span>
                  <span className={`ex-git-badge ex-git-badge--${file.status.toLowerCase()}`}>
                    {file.status}
                  </span>
                  <span className="ex-diff-card__filename">{file.filename}</span>
                  <span className="ex-diff-card__dir">{file.dir}</span>
                </button>
                <div className="ex-diff-card__right">
                  <span className="ex-diff-counts ex-tabular">
                    <span className="ex-count-add">+{file.added}</span>
                    <span className={file.deleted === 0 ? 'ex-diff-stat-zero' : 'ex-count-del'}>
                      -{file.deleted}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="ex-diff-card__open-btn"
                    title={`在预览中打开 ${file.filename}`}
                    aria-label={`打开预览 ${file.filename}`}
                    data-action="diff-open-preview"
                    onClick={() => onOpenPreview(file.path)}
                  >
                    <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {expanded && (
                <div className="ex-diff-card__body" role="region" aria-label={`${file.filename} 差异`}>
                  {file.hunks.map(hunk => (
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
          {MOCK_IDE_DIFFS.length} 个变更文件 · {totalAdded} 行新增 · {totalDeleted} 行删除
        </span>
        <span className="ex-ide-footer__right">模拟预览 · 只读 Diff · 无伪回滚</span>
      </footer>
    </div>
  )
}

function TreeKindIcon({ node, isOpen }: { readonly node: IdeTreeNode; readonly isOpen: boolean }) {
  if (node.kind === 'dir') {
    return isOpen ? <FolderOpen size={13.5} strokeWidth={1.5} /> : <Folder size={13.5} strokeWidth={1.5} />
  }
  if (node.kind === 'json') return <FileBraces size={13.5} strokeWidth={1.5} />
  if (node.kind === 'text') return <FileText size={13.5} strokeWidth={1.5} />
  return <FileCode2 size={13.5} strokeWidth={1.5} />
}

export function IdeFilesView({
  dataSource,
  filterQuery,
  openDirs,
  selectedFilePath,
  onToggleDir,
  onSelectFile,
}: {
  readonly dataSource: DataSource
  readonly filterQuery: string
  readonly openDirs: ReadonlySet<string>
  readonly selectedFilePath: string
  readonly onToggleDir: (path: string) => void
  readonly onSelectFile: (path: string) => void
}) {
  const rows = useMemo(() => {
    if (dataSource !== 'mock_unwired') return []
    return flattenIdeTree(filterIdeTreeNodes(MOCK_IDE_TREE, filterQuery), openDirs, filterQuery.trim().length > 0)
  }, [dataSource, filterQuery, openDirs])

  if (dataSource !== 'mock_unwired') {
    return (
      <IdeUnwiredNotice
        icon={Folder}
        title="当前未接入实时工作区文件/Diff 投影"
        description="已授权 Workspace 的真实目录与只读文件树接入后将在此浏览，不影响下方输入框的工作目录。"
      />
    )
  }

  return (
    <div className="ex-ide-view" data-ide-pane="files">
      <div className="ex-ide-tree-scroll" role="tree" aria-label="工作区文件树">
        {rows.length === 0 ? (
          <div className="ex-ide-tree-empty">未找到匹配「{filterQuery.trim()}」的文件</div>
        ) : (
          rows.map(({ node, depth, isOpen }) => {
            const isDir = node.kind === 'dir'
            const isSelected = !isDir && node.path === selectedFilePath
            const iconModifier = isDir ? 'folder' : node.kind
            return (
              <button
                key={node.path}
                type="button"
                role="treeitem"
                aria-expanded={isDir ? isOpen : undefined}
                aria-selected={isSelected}
                className={`ex-tree-row${isDir ? ' ex-tree-row--dir' : ''}${isSelected ? ' ex-tree-row--selected' : ''}`}
                data-tree-path={node.path}
                data-tree-kind={node.kind}
                onClick={() => (isDir ? onToggleDir(node.path) : onSelectFile(node.path))}
              >
                <span className="ex-tree-left">
                  {Array.from({ length: depth }, (_, i) => (
                    <span key={i} className="ex-tree-indent" aria-hidden="true" />
                  ))}
                  <span className="ex-tree-chevron" aria-hidden="true">
                    {isDir && (isOpen
                      ? <ChevronDown size={11.5} strokeWidth={1.5} />
                      : <ChevronRight size={11.5} strokeWidth={1.5} />)}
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
                      <span className="ex-tree-git__dot" aria-hidden="true" />
                      {node.git}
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
        <span className="ex-ide-footer__left">只读工作区树 · 点击查看预览</span>
        <span className="ex-ide-branch-pill">{MOCK_IDE_WORKSPACE.branch}</span>
      </footer>
    </div>
  )
}

export function IdePreviewView({
  dataSource,
  activeFilePath,
}: {
  readonly dataSource: DataSource
  readonly activeFilePath: string | null
}) {
  if (dataSource !== 'mock_unwired') {
    return (
      <IdeUnwiredNotice
        icon={Eye}
        title="当前未接入实时工作区文件/Diff 投影"
        description="点击消息中的真实文件或产物引用后，将在此安全渲染 Markdown 或只读代码快照。"
      />
    )
  }
  if (!activeFilePath) {
    return (
      <IdeUnwiredNotice
        icon={Eye}
        title="尚未选中预览文件"
        description="在「文件」树或「更改」列表中点击任意文件，即可在此查看只读快照。"
      />
    )
  }

  const doc = getPreviewDocument(activeFilePath)
  return (
    <div className="ex-ide-view" data-ide-pane="preview" data-preview-path={doc.path}>
      <div className="ex-ide-preview-scroll">
        <div className="ex-ide-preview-card">
          <div className="ex-ide-preview-card__head">
            <span className="ex-ide-preview-card__path ex-mono">{doc.path}</span>
            <span className="ex-ide-preview-card__meta">{doc.meta}</span>
          </div>
          <div className="ex-ide-preview-code" role="region" aria-label={`${doc.filename} 只读内容`}>
            {doc.lines.map((line, idx) => (
              <div key={idx} className="ex-ide-preview-line">
                <span className="ex-ide-preview-ln ex-tabular" aria-hidden="true">{idx + 1}</span>
                <span className="ex-ide-preview-text">{line || ' '}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-mono">{doc.filename}</span>
        <span className="ex-ide-footer__right">模拟预览 · 只读快照</span>
      </footer>
    </div>
  )
}
