import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  GitBranch,
  GitPullRequest,
  MessageSquare,
} from 'lucide-react'
import type { DataSource, WorkspaceIdeContextView } from '@exodus/protocol'
import { describeWorkspaceDenial } from './use-workspace-ide.ts'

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
  ideContext,
  loading = false,
  errorReason = null,
}: {
  readonly dataSource: DataSource
  readonly workspaceLabel: string
  readonly ideContext: WorkspaceIdeContextView | null
  readonly loading?: boolean | undefined
  readonly errorReason?: string | null | undefined
}) {
  if (dataSource !== 'mock_unwired') {
    if (loading && !ideContext) {
      return (
        <div className="ex-ide-pane" data-ide-pane="pr" data-ide-state="loading">
          <div className="ex-ide-empty">
            <div className="ex-ide-empty__icon" aria-hidden="true"><GitPullRequest size={18} strokeWidth={1.5} /></div>
            <p className="ex-ui-label ex-ide-empty__title">正在读取分支与远端追踪状态…</p>
            <p className="ex-meta-text ex-ide-empty__desc">正在通过受控宿主只读检索本地 Git 分支元数据。</p>
          </div>
        </div>
      )
    }

    if (errorReason || !ideContext) {
      return (
        <div className="ex-ide-pane" data-ide-pane="pr" data-ide-state="error">
          <div className="ex-ide-empty">
            <div className="ex-ide-empty__icon" aria-hidden="true"><GitPullRequest size={18} strokeWidth={1.5} /></div>
            <p className="ex-ui-label ex-ide-empty__title">暂无法读取仓库分支信息</p>
            <p className="ex-meta-text ex-ide-empty__desc">{describeWorkspaceDenial(errorReason ?? 'service_unavailable')}</p>
          </div>
        </div>
      )
    }

    const { git } = ideContext
    if (!git.isGitRepo) {
      return (
        <div className="ex-ide-pane" data-ide-pane="pr" data-ide-state="not-git-repo">
          <div className="ex-ide-empty">
            <div className="ex-ide-empty__icon" aria-hidden="true"><GitPullRequest size={18} strokeWidth={1.5} /></div>
            <p className="ex-ui-label ex-ide-empty__title">当前目录不是 Git 仓库</p>
            <p className="ex-meta-text ex-ide-empty__desc">
              工作区（{ideContext.cwdLabel || workspaceLabel}）未检测到 Git 版本库，无分支或拉取请求状态。
            </p>
          </div>
        </div>
      )
    }

    return (
      <div className="ex-ide-view" data-ide-pane="pr" data-has-pr={git.hasPullRequest ? 'true' : 'false'}>
        <div className="ex-ide-pr-scroll">
          <header className="ex-pr-head">
            <div className="ex-pr-head__meta">
              <span className="ex-pr-state ex-pr-state--draft">
                <GitBranch size={12} strokeWidth={1.5} aria-hidden="true" />
                <span>本地分支追踪</span>
              </span>
              <span className="ex-ide-readonly-pill ex-pr-provenance">只读 Git 摘要</span>
            </div>
            <h3 className="ex-pr-title">{git.branch ?? '未命名分支'}</h3>
            <div className="ex-pr-branch-row">
              <span className="ex-pr-branch">
                <GitBranch size={12} strokeWidth={1.5} aria-hidden="true" />
                <span className="ex-mono">{git.branch ?? 'HEAD'}</span>
                {git.upstream && (
                  <>
                    <ArrowRight size={11} strokeWidth={1.5} className="ex-pr-branch__arrow" aria-hidden="true" />
                    <span className="ex-mono">{git.upstream}</span>
                  </>
                )}
              </span>
              <span className="ex-diff-counts ex-tabular">
                <span className="ex-count-add">+{git.totalAdded}</span>
                <span className="ex-count-del">-{git.totalDeleted}</span>
                <span className="ex-pr-files-count">· {git.changedFiles} 个变更文件</span>
              </span>
            </div>
          </header>

          <section className="ex-pr-section" aria-label="分支与远端追踪">
            <div className="ex-pr-section__head">
              <span className="ex-pr-section__title">远端与同步状态</span>
              <span className="ex-pr-section__meta ex-tabular">
                {git.ahead !== null && git.behind !== null
                  ? `领先 ${git.ahead} · 落后 ${git.behind}`
                  : '无上游对比'}
              </span>
            </div>
            <div className="ex-pr-list">
              <div className="ex-pr-check">
                <div className="ex-pr-check__copy">
                  <span className="ex-pr-check__name">上游追踪分支</span>
                  <span className="ex-pr-check__detail ex-mono">{git.upstream ?? '当前分支尚未配置 upstream 远端追踪'}</span>
                </div>
              </div>
              <div className="ex-pr-check">
                <div className="ex-pr-check__copy">
                  <span className="ex-pr-check__name">Origin 仓库地址</span>
                  <span className="ex-pr-check__detail ex-mono">{git.remoteUrl ?? '未配置 origin 远端'}</span>
                </div>
              </div>
            </div>
          </section>

          <section className="ex-pr-section" aria-label="关联 Pull Request">
            <div className="ex-pr-section__head">
              <span className="ex-pr-section__title">
                <GitPullRequest size={12.5} strokeWidth={1.5} aria-hidden="true" />
                <span>关联 Pull Request</span>
              </span>
              <span className="ex-pr-section__meta">未关联</span>
            </div>
            <div className="ex-ide-term-empty" data-pr-empty="true">
              <p className="ex-ui-label ex-ide-empty__title">当前分支未检测到关联 Pull Request</p>
              <p className="ex-meta-text ex-ide-empty__desc">
                当前仅读取本地 Git 分支与未提交差异元数据，未接入远端 PR 托管服务，不会伪造 PR 编号、CI 状态或评审评论。
              </p>
            </div>
          </section>
        </div>

        <footer className="ex-ide-footer">
          <span className="ex-ide-footer__left ex-mono">{ideContext.cwdLabel}</span>
          <span className="ex-ide-footer__right">只读本地 Git 摘要</span>
        </footer>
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
            <span className="ex-pr-author-meta">{pr.author} · {pr.updatedAt}</span>
            <span className="ex-ide-readonly-pill ex-pr-provenance">模拟预览 · 只读 PR</span>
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
    </div>
  )
}
