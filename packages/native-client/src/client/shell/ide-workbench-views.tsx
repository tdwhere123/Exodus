import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, ExternalLink,
  Eye, FileBraces, FileCode2, FileText, Folder, FolderGit2, FolderOpen, GitCompare, Search, X,
} from 'lucide-react'
import type { DataSource } from '@exodus/protocol'
import {
  buildIdeBreadcrumb, filterIdeTreeNodes, flattenIdeTree, getPreviewDocument,
  MOCK_IDE_DIFFS, MOCK_IDE_TREE, MOCK_IDE_WORKSPACE,
  type ExternalPreviewPayload, type IdeDiffFile, type IdeTreeNode,
} from './ide-preview-fixtures.ts'
import type { PreviewTabs } from './preview-resource-key.ts'
import type { IdePanelTab } from './route-state.ts'

export interface IdeContextBarProps {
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
  readonly externalPreviews: ReadonlyMap<string, ExternalPreviewPayload>
  readonly activePreviewPath: string | null
  readonly onToggleAllDiffs: () => void
  readonly onChangeFilter: (value: string) => void
  readonly onSelectPreviewKey: (key: string) => void
  readonly onClosePreviewTab: (key: string) => void
}

export function IdeContextBar({
  activeTab, isMock, subjectName, workspaceLabel, resourceOrigin, totalAdded, totalDeleted,
  allDiffsExpanded, fileFilter, previewTabs, externalPreviews, activePreviewPath,
  onToggleAllDiffs, onChangeFilter, onSelectPreviewKey, onClosePreviewTab,
}: IdeContextBarProps) {
  if (activeTab === 'terminal' || activeTab === 'pr') return null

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
            data-ide-file-filter="true" disabled={!isMock}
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

  const hasOpenTabs = previewTabs.resources.size > 0 && (isMock || externalPreviews.size > 0)
  return (
    <div className="ex-ide-context-bar ex-ide-context-bar--preview" data-ide-context-bar="preview">
      {hasOpenTabs ? (
        <div className="ex-ide-preview-tabs" role="tablist" aria-label="已打开的预览项">
          {[...previewTabs.resources].map(([key, resource]) => {
            const external = externalPreviews.get(key)
            if (!isMock && !external) return null
            const name = external?.title ?? resource.resourceId.split('/').pop() ?? resource.resourceId
            const isCurrent = key === previewTabs.activeKey
            const source = external
              ? (external.subtitle ? `${external.title} · ${external.subtitle}` : external.title)
              : `${resource.workspace}/${resource.resourceId} · ${resource.version}`
            return (
              <span key={key} data-preview-tab={key} className={`ex-ide-preview-tab${isCurrent ? ' ex-ide-preview-tab--active' : ''}`}>
                <button
                  type="button" role="tab" aria-selected={isCurrent} className="ex-ide-preview-tab__btn"
                  data-preview-key={key} data-resource-origin={resource.origin} title={source}
                  onClick={() => onSelectPreviewKey(key)}
                >
                  {name}
                </button>
                <button
                  type="button" className="ex-ide-preview-tab__close" aria-label={`关闭 ${name}`}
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
      <div className="ex-ide-ctx-right">
        {origin}
        <span className="ex-ide-readonly-pill">只读快照</span>
      </div>
    </div>
  )
}

function IdeUnwiredNotice({ icon: Icon, title, description }: {
  readonly icon: typeof Folder
  readonly title: string
  readonly description: string
}) {
  return (
    <div className="ex-ide-pane" data-ide-unwired="true">
      <div className="ex-ide-empty">
        <div className="ex-ide-empty__icon" aria-hidden="true"><Icon size={18} strokeWidth={1.5} /></div>
        <p className="ex-ui-label ex-ide-empty__title">{title}</p>
        <p className="ex-meta-text ex-ide-empty__desc">{description}</p>
      </div>
    </div>
  )
}

export function IdeChangesView({ dataSource, expandedPaths, onToggleFile, onOpenPreview }: {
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
                  <button
                    type="button" className="ex-diff-card__open-btn"
                    title={`在预览中打开 ${file.filename}`} aria-label={`打开预览 ${file.filename}`}
                    data-action="diff-open-preview" onClick={() => onOpenPreview(file.path)}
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
  if (node.kind === 'dir') return isOpen ? <FolderOpen size={13.5} strokeWidth={1.5} /> : <Folder size={13.5} strokeWidth={1.5} />
  if (node.kind === 'json') return <FileBraces size={13.5} strokeWidth={1.5} />
  if (node.kind === 'text') return <FileText size={13.5} strokeWidth={1.5} />
  return <FileCode2 size={13.5} strokeWidth={1.5} />
}

export function IdeFilesView({ dataSource, filterQuery, openDirs, selectedFilePath, onToggleDir, onSelectFile }: {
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
        <span className="ex-ide-footer__left">只读工作区树 · 点击查看预览</span>
        <span className="ex-ide-branch-pill">{MOCK_IDE_WORKSPACE.branch}</span>
      </footer>
    </div>
  )
}

function parsePipeRow(line: string): readonly string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function isTableRule(line: string): boolean {
  const cells = parsePipeRow(line)
  return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c))
}

function renderProseContent(content: string) {
  const lines = content.split('\n')
  const nodes: ReactNode[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trimEnd()
    const next = (lines[i + 1] ?? '').trimEnd()
    if (line.includes('|') && next.includes('|') && isTableRule(next)) {
      const headers = parsePipeRow(line)
      const bodyRows: (readonly string[])[] = []
      let j = i + 2
      while (j < lines.length && (lines[j] ?? '').includes('|') && (lines[j] ?? '').trim().length > 0) {
        bodyRows.push(parsePipeRow(lines[j] ?? ''))
        j += 1
      }
      nodes.push(
        <div key={`tbl-${i}`} className="ex-rich-table-wrap">
          <table className="ex-rich-table">
            <thead><tr>{headers.map((h, ci) => <th key={ci}>{h}</th>)}</tr></thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>{headers.map((_, ci) => <td key={ci}>{row[ci] ?? ''}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      i = j - 1
      continue
    }
    if (!line.trim()) { nodes.push(<div key={i} className="ex-ide-preview-prose__gap" aria-hidden="true" />); continue }
    if (line.startsWith('### ')) { nodes.push(<h4 key={i} className="ex-ide-preview-prose__h3">{line.slice(4)}</h4>); continue }
    if (line.startsWith('## ')) { nodes.push(<h3 key={i} className="ex-ide-preview-prose__h2">{line.slice(3)}</h3>); continue }
    if (line.startsWith('# ')) { nodes.push(<h2 key={i} className="ex-ide-preview-prose__h1">{line.slice(2)}</h2>); continue }
    if (line.startsWith('- ') || line.startsWith('* ')) { nodes.push(<p key={i} className="ex-ide-preview-prose__li">{line.slice(2)}</p>); continue }
    nodes.push(<p key={i} className="ex-ide-preview-prose__p">{line}</p>)
  }
  return <div className="ex-ide-preview-prose">{nodes}</div>
}

export function IdePreviewView({ dataSource, activeFilePath, externalPreview }: {
  readonly dataSource: DataSource
  readonly activeFilePath: string | null
  readonly externalPreview?: ExternalPreviewPayload | null | undefined
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { setCopied(false) }, [activeFilePath, externalPreview?.key])

  const doc = !externalPreview && dataSource === 'mock_unwired' && activeFilePath
    ? getPreviewDocument(activeFilePath)
    : null

  if (!externalPreview && dataSource !== 'mock_unwired') {
    return (
      <IdeUnwiredNotice
        icon={Eye}
        title="当前未接入实时工作区文件/Diff 投影"
        description="点击消息中的真实文件或产物引用后，将在此安全渲染 Markdown 或只读代码快照。"
      />
    )
  }

  if (!externalPreview && !doc) {
    return (
      <IdeUnwiredNotice
        icon={Eye}
        title="尚未选中预览文件"
        description="在「文件」树、「更改」列表或对话产物中打开任意项，即可在此以轻盈画布查看。"
      />
    )
  }

  const isProse = externalPreview
    ? externalPreview.kind === 'markdown' || externalPreview.kind === 'rich_ui'
    : doc?.language === 'markdown'
  const rawText = externalPreview ? externalPreview.content : (doc?.lines.join('\n') ?? '')
  const codeLines = externalPreview ? externalPreview.content.split('\n') : (doc?.lines ?? [])
  const title = externalPreview ? externalPreview.title : (doc?.path ?? '')
  const subtitle = externalPreview
    ? (externalPreview.subtitle ?? (externalPreview.kind === 'rich_ui' ? '会话卡片预览' : externalPreview.kind === 'markdown' ? 'Markdown 阅读' : '代码快照'))
    : (doc?.meta ?? '')
  const footerLeft = externalPreview ? externalPreview.title : (doc?.filename ?? '')
  const footerRight = externalPreview
    ? (dataSource === 'mock_unwired' ? '模拟预览 · 会话画布' : '会话预览 · 只读快照')
    : '模拟预览 · 只读快照'

  const handleCopy = () => {
    void navigator.clipboard?.writeText(rawText)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div
      className="ex-ide-view ex-ide-view--preview"
      data-ide-pane="preview"
      data-preview-path={externalPreview?.key ?? doc?.path ?? ''}
      data-preview-kind={externalPreview?.kind ?? (isProse ? 'markdown' : 'code')}
    >
      <div className="ex-ide-preview-canvas">
        <header className="ex-ide-preview-head">
          <div className="ex-ide-preview-head__copy">
            <span className={`ex-ide-preview-head__title${isProse ? '' : ' ex-mono'}`} title={title}>{title}</span>
            {subtitle && <span className="ex-ide-preview-head__meta">{subtitle}</span>}
          </div>
          <button
            type="button" className="ex-ide-preview-copy"
            aria-label={copied ? '已复制预览内容' : '复制预览内容'}
            data-action="copy-preview" onClick={handleCopy}
          >
            {copied ? <Check size={13} strokeWidth={1.5} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.5} aria-hidden="true" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </header>

        <div className="ex-ide-preview-reading" role="region" aria-label={`${footerLeft} 只读内容`}>
          {isProse ? renderProseContent(rawText) : (
            <div className="ex-ide-preview-code">
              {codeLines.map((line, idx) => (
                <div key={idx} className="ex-ide-preview-line">
                  <span className="ex-ide-preview-ln ex-tabular" aria-hidden="true">{idx + 1}</span>
                  <span className="ex-ide-preview-text">{line || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-mono">{footerLeft}</span>
        <span className="ex-ide-footer__right">{footerRight}</span>
      </footer>
    </div>
  )
}
