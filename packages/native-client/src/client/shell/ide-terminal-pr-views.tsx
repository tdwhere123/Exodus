import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  GitBranch,
  GitPullRequest,
  MessageSquare,
  Plus,
  Terminal,
  X,
} from 'lucide-react'
import type { DataSource } from '@exodus/protocol'

export const MAX_TERMINAL_TABS = 6

export interface TerminalTranscriptLine {
  readonly kind: 'prompt' | 'stdout' | 'success' | 'muted' | 'warn'
  readonly text: string
}

export interface TerminalSessionTab {
  readonly id: string
  readonly label: string
  readonly cwd: string
  readonly status: 'running' | 'idle'
  readonly shell: string
  readonly lines: readonly TerminalTranscriptLine[]
}

export interface IdePrCheck {
  readonly id: string
  readonly name: string
  readonly status: 'passed' | 'running' | 'failed'
  readonly duration: string
  readonly detail: string
}

export interface IdePrComment {
  readonly id: string
  readonly author: string
  readonly role: string
  readonly timestamp: string
  readonly file?: string | undefined
  readonly body: string
}

export interface IdePullRequestFixture {
  readonly number: number
  readonly title: string
  readonly state: 'Open' | 'Draft'
  readonly headBranch: string
  readonly baseBranch: string
  readonly added: number
  readonly deleted: number
  readonly changedFiles: number
  readonly author: string
  readonly updatedAt: string
  readonly checks: readonly IdePrCheck[]
  readonly comments: readonly IdePrComment[]
}

export function createInitialTerminals(isMock: boolean, cwd: string): readonly TerminalSessionTab[] {
  if (!isMock) {
    return [
      {
        id: 'term-1',
        label: '终端 1',
        cwd,
        status: 'idle',
        shell: 'unwired',
        lines: [],
      },
    ]
  }
  return [
    {
      id: 'term-1',
      label: '终端 1',
      cwd,
      status: 'running',
      shell: 'zsh · vitest',
      lines: [
        { kind: 'prompt', text: `${cwd} (mint-mist-ui) $ pnpm typecheck` },
        { kind: 'success', text: 'PASS  tsc --noEmit (0 errors, 1.42s)' },
        { kind: 'prompt', text: `${cwd} (mint-mist-ui) $ vitest run packages/native-client/tests/` },
        { kind: 'stdout', text: 'RUN   v4.1.12 /workspace/Exodus' },
        { kind: 'success', text: 'PASS  panel-resize-detents.spec.ts (6 tests) 14ms' },
        { kind: 'success', text: 'PASS  preview-resource-key.spec.ts (4 tests) 9ms' },
        { kind: 'muted', text: 'Watching workspace files (read-only mock transcript)...' },
      ],
    },
    {
      id: 'term-2',
      label: '终端 2',
      cwd,
      status: 'idle',
      shell: 'zsh',
      lines: [
        { kind: 'prompt', text: `${cwd} (mint-mist-ui) $ git status -sb` },
        { kind: 'stdout', text: '## mint-mist-ui...origin/main' },
        { kind: 'warn', text: ' M packages/native-client/src/client/shell/connector-dock.css' },
        { kind: 'warn', text: ' M packages/native-client/src/client/shell/session-branch-card.tsx' },
        { kind: 'success', text: ' A packages/native-client/src/client/shell/connector-dock.tsx' },
        { kind: 'muted', text: 'Session idle · awaiting Host PTY attachment' },
      ],
    },
  ]
}

export function createTerminalTab(index: number, isMock: boolean, cwd: string): TerminalSessionTab {
  if (!isMock) {
    return {
      id: `term-${index}`,
      label: `终端 ${index}`,
      cwd,
      status: 'idle',
      shell: 'unwired',
      lines: [],
    }
  }
  return {
    id: `term-${index}`,
    label: `终端 ${index}`,
    cwd,
    status: 'idle',
    shell: 'zsh',
    lines: [
      { kind: 'muted', text: `Read-only mock terminal #${index} · cwd ${cwd}` },
      { kind: 'prompt', text: `${cwd} (mint-mist-ui) $` },
    ],
  }
}

export const MOCK_IDE_PR: IdePullRequestFixture = {
  number: 142,
  title: 'Refine right workbench tabs, anti-squish resize & preview reading surface',
  state: 'Open',
  headBranch: 'mint-mist-ui',
  baseBranch: 'main',
  added: 128,
  deleted: 46,
  changedFiles: 3,
  author: 'Linus',
  updatedAt: '12 分钟前',
  checks: [
    { id: 'chk-tc', name: 'Typecheck & Structure', status: 'passed', duration: '11.4s', detail: '0 errors across client & host' },
    { id: 'chk-unit', name: 'Native Client Unit Suite', status: 'passed', duration: '18.7s', detail: '20 specs passed' },
    { id: 'chk-e2e', name: 'Chromium Workspace Shell', status: 'running', duration: '24.3s', detail: 'Verifying responsive split & preview' },
  ],
  comments: [
    {
      id: 'pr-c1',
      author: 'Moss',
      role: '评审',
      timestamp: '18 分钟前',
      file: 'shell/panel-resize.ts',
      body: '已核对 1280px 与 1440px 分栏宽度上限，中间阅读区始终保留至少 440px，最大化改为覆盖主工作区后不再挤压对话栏。',
    },
    {
      id: 'pr-c2',
      author: 'Hannah Lin',
      role: '协作者',
      timestamp: '7 分钟前',
      file: 'shell/right-panel.tsx',
      body: '预览页签改用浅色阅读留白后，长文 Markdown 和代码片段的扫读压力明显减轻，复制反馈也很克制。',
    },
  ],
}

export function IdeTerminalView({
  dataSource,
  workspaceLabel,
  tabs,
  activeTabId,
  onSelectTab,
  onCreateTab,
  onCloseTab,
}: {
  readonly dataSource: DataSource
  readonly workspaceLabel: string
  readonly tabs: readonly TerminalSessionTab[]
  readonly activeTabId: string | null
  readonly onSelectTab: (id: string) => void
  readonly onCreateTab: () => void
  readonly onCloseTab: (id: string) => void
}) {
  const isMock = dataSource === 'mock_unwired'
  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? tabs[0] ?? null
  const canCreate = tabs.length < MAX_TERMINAL_TABS

  return (
    <div className="ex-ide-view" data-ide-pane="terminal">
      <div className="ex-ide-term-strip">
        <div className="ex-ide-term-tabs" role="tablist" aria-label="终端实例列表">
          {tabs.map(tab => {
            const selected = activeTab?.id === tab.id
            return (
              <span
                key={tab.id}
                className={`ex-ide-term-tab${selected ? ' ex-ide-term-tab--active' : ''}`}
                data-terminal-tab={tab.id}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="ex-ide-term-tab__btn"
                  onClick={() => onSelectTab(tab.id)}
                >
                  <span
                    className={`ex-ide-term-dot${tab.status === 'running' && isMock ? ' ex-ide-term-dot--running' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{tab.label}</span>
                </button>
                <button
                  type="button"
                  className="ex-ide-term-tab__close"
                  aria-label={`关闭 ${tab.label}`}
                  data-action="close-terminal-tab"
                  onClick={() => onCloseTab(tab.id)}
                >
                  <X size={10} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </span>
            )
          })}
          <button
            type="button"
            className="ex-ide-term-add"
            aria-label="新建终端实例"
            title={canCreate ? '新建终端' : `最多同时打开 ${MAX_TERMINAL_TABS} 个终端`}
            disabled={!canCreate}
            data-action="new-terminal-tab"
            onClick={onCreateTab}
          >
            <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <span className="ex-ide-readonly-pill">
          {isMock ? '模拟预览 · 只读终端' : '只读终端'}
        </span>
      </div>

      <div className="ex-ide-term-canvas" role="region" aria-label={activeTab ? `${activeTab.label} 输出` : '终端工作区'}>
        {!activeTab ? (
          <div className="ex-ide-term-empty" data-terminal-empty="true">
            <div className="ex-ide-empty__icon" aria-hidden="true">
              <Terminal size={17} strokeWidth={1.5} />
            </div>
            <p className="ex-ui-label ex-ide-empty__title">当前没有打开的终端实例</p>
            <p className="ex-meta-text ex-ide-empty__desc">
              {isMock
                ? '可随时新建只读模拟终端查看工作区命令记录，最多同时保留 6 个实例。'
                : '本地终端尚未接线（等待 Host PTY 绑定）。'}
            </p>
            <button
              type="button"
              className="ex-ide-term-launch-btn"
              data-action="new-terminal-tab"
              onClick={onCreateTab}
            >
              <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>新建终端</span>
            </button>
          </div>
        ) : !isMock ? (
          <div className="ex-ide-term-empty" data-ide-unwired="true">
            <div className="ex-ide-empty__icon" aria-hidden="true">
              <Terminal size={17} strokeWidth={1.5} />
            </div>
            <p className="ex-ui-label ex-ide-empty__title">本地终端尚未接线（等待 Host PTY 绑定）</p>
            <p className="ex-meta-text ex-ide-empty__desc">
              当前工作区（{workspaceLabel}）尚未绑定实时 PTY 会话，界面不会伪造本地命令执行或进程状态。
            </p>
          </div>
        ) : (
          <div className="ex-ide-term-log" data-terminal-id={activeTab.id}>
            {activeTab.lines.map((line, idx) => (
              <div key={idx} className={`ex-ide-term-line ex-ide-term-line--${line.kind}`}>
                {line.text}
              </div>
            ))}
          </div>
        )}
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-mono">
          {activeTab ? `${activeTab.label} · ${activeTab.cwd}` : workspaceLabel}
        </span>
        <span className="ex-ide-footer__right">
          {isMock ? '模拟预览 · 只读终端' : '等待 Host PTY 绑定'}
        </span>
      </footer>
    </div>
  )
}

function PrCheckIcon({ status }: { readonly status: IdePrCheck['status'] }) {
  if (status === 'passed') {
    return <CheckCircle2 size={14} strokeWidth={1.5} className="ex-pr-check__icon ex-pr-check__icon--passed" aria-hidden="true" />
  }
  if (status === 'failed') {
    return <AlertCircle size={14} strokeWidth={1.5} className="ex-pr-check__icon ex-pr-check__icon--failed" aria-hidden="true" />
  }
  return <Clock size={14} strokeWidth={1.5} className="ex-pr-check__icon ex-pr-check__icon--running" aria-hidden="true" />
}

export function IdePrView({
  dataSource,
  workspaceLabel,
}: {
  readonly dataSource: DataSource
  readonly workspaceLabel: string
}) {
  if (dataSource !== 'mock_unwired') {
    return (
      <div className="ex-ide-pane" data-ide-pane="pr" data-ide-unwired="true">
        <div className="ex-ide-empty">
          <div className="ex-ide-empty__icon" aria-hidden="true">
            <GitPullRequest size={18} strokeWidth={1.5} />
          </div>
          <p className="ex-ui-label ex-ide-empty__title">当前工作区未检测到关联 PR（等待远程追踪接线）</p>
          <p className="ex-meta-text ex-ide-empty__desc">
            工作区（{workspaceLabel}）接入真实仓库远程追踪后将在此展示拉取请求状态、CI 检查与评审讨论。
          </p>
        </div>
      </div>
    )
  }

  const pr = MOCK_IDE_PR
  const passedCount = pr.checks.filter(item => item.status === 'passed').length

  return (
    <div className="ex-ide-view" data-ide-pane="pr">
      <div className="ex-ide-pr-scroll">
        <header className="ex-pr-head">
          <div className="ex-pr-head__meta">
            <span className={`ex-pr-state ex-pr-state--${pr.state.toLowerCase()}`}>
              <GitPullRequest size={12} strokeWidth={1.5} aria-hidden="true" />
              <span>{pr.state}</span>
            </span>
            <span className="ex-pr-number ex-mono ex-tabular">#{pr.number}</span>
            <span className="ex-ide-readonly-pill">模拟预览 · 只读 PR</span>
          </div>
          <h3 className="ex-pr-title">{pr.title}</h3>
          <div className="ex-pr-branch-row">
            <span className="ex-pr-branch">
              <GitBranch size={12} strokeWidth={1.5} aria-hidden="true" />
              <span className="ex-mono">{pr.headBranch}</span>
              <ArrowRight size={11} strokeWidth={1.5} className="ex-pr-branch__arrow" aria-hidden="true" />
              <span className="ex-mono">{pr.baseBranch}</span>
            </span>
            <span className="ex-diff-counts ex-tabular">
              <span className="ex-count-add">+{pr.added}</span>
              <span className="ex-count-del">-{pr.deleted}</span>
              <span className="ex-pr-files-count">· {pr.changedFiles} 个文件</span>
            </span>
          </div>
        </header>

        <section className="ex-pr-section" aria-label="检查项">
          <div className="ex-pr-section__head">
            <span className="ex-pr-section__title">检查项</span>
            <span className="ex-pr-section__meta ex-tabular">{passedCount}/{pr.checks.length} 通过</span>
          </div>
          <div className="ex-pr-list">
            {pr.checks.map(check => (
              <div key={check.id} className="ex-pr-check" data-pr-check={check.status}>
                <div className="ex-pr-check__lead">
                  <PrCheckIcon status={check.status} />
                  <div className="ex-pr-check__copy">
                    <span className="ex-pr-check__name">{check.name}</span>
                    <span className="ex-pr-check__detail">{check.detail}</span>
                  </div>
                </div>
                <span className="ex-pr-check__dur ex-mono ex-tabular">{check.duration}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="ex-pr-section" aria-label="评审与讨论">
          <div className="ex-pr-section__head">
            <span className="ex-pr-section__title">
              <MessageSquare size={12.5} strokeWidth={1.5} aria-hidden="true" />
              <span>评审讨论</span>
            </span>
            <span className="ex-pr-section__meta ex-tabular">{pr.comments.length} 条</span>
          </div>
          <div className="ex-pr-list">
            {pr.comments.map(comment => (
              <article key={comment.id} className="ex-pr-comment">
                <div className="ex-pr-comment__head">
                  <span className="ex-pr-comment__author">{comment.author}</span>
                  <span className="ex-pr-comment__role">{comment.role}</span>
                  <span className="ex-pr-comment__time">{comment.timestamp}</span>
                </div>
                {comment.file && <div className="ex-pr-comment__file ex-mono">{comment.file}</div>}
                <p className="ex-pr-comment__body">{comment.body}</p>
              </article>
            ))}
          </div>
        </section>
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-mono">
          PR #{pr.number} · {pr.headBranch} → {pr.baseBranch}
        </span>
        <span className="ex-ide-footer__right">模拟预览 · 只读 PR</span>
      </footer>
    </div>
  )
}
