import { Plus, Terminal, X } from 'lucide-react'
import type { DataSource, WorkspaceIdeContextView, WorkspaceTerminalEntry } from '@exodus/protocol'
import { describeWorkspaceDenial } from './use-workspace-ide.ts'

export {
  IdePrView,
  MOCK_IDE_PR,
  type IdePrCheck,
  type IdePrComment,
  type IdePullRequestFixture,
} from './ide-pr-view.tsx'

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

export function createInitialTerminals(isMock: boolean, cwd: string): readonly TerminalSessionTab[] {
  if (!isMock) {
    return [{
      id: 'session-log',
      label: '会话日志',
      cwd,
      status: 'idle',
      shell: 'readonly-log',
      lines: [],
    }]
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
      label: `日志 ${index}`,
      cwd,
      status: 'idle',
      shell: 'readonly-log',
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

function buildLiveTerminalLines(
  cwdLabel: string,
  entries: readonly WorkspaceTerminalEntry[],
): readonly TerminalTranscriptLine[] {
  const lines: TerminalTranscriptLine[] = []
  for (const entry of entries) {
    lines.push({ kind: 'prompt', text: `${cwdLabel} $ ${entry.command}` })
    if (entry.output) {
      for (const row of entry.output.split(/\r\n?|\n/)) {
        lines.push({ kind: entry.status === 'failed' ? 'warn' : 'stdout', text: row })
      }
    }
    lines.push({
      kind: entry.status === 'failed' ? 'warn' : entry.status === 'running' ? 'muted' : 'success',
      text: entry.status === 'failed'
        ? `[${entry.toolName}] 执行失败`
        : entry.status === 'running'
          ? `[${entry.toolName}] 执行中…`
          : `[${entry.toolName}] 已完成`,
    })
  }
  return lines
}

export function IdeTerminalView({
  dataSource,
  workspaceLabel,
  ideContext,
  loading = false,
  errorReason = null,
  tabs,
  activeTabId,
  onSelectTab,
  onCreateTab,
  onCloseTab,
}: {
  readonly dataSource: DataSource
  readonly workspaceLabel: string
  readonly ideContext: WorkspaceIdeContextView | null
  readonly loading?: boolean | undefined
  readonly errorReason?: string | null | undefined
  readonly tabs: readonly TerminalSessionTab[]
  readonly activeTabId: string | null
  readonly onSelectTab: (id: string) => void
  readonly onCreateTab: () => void
  readonly onCloseTab: (id: string) => void
}) {
  const isMock = dataSource === 'mock_unwired'
  const effectiveCwd = ideContext?.cwdLabel ?? workspaceLabel
  const sandboxMode = ideContext?.sandboxMode ?? 'Workspace Write · ask'

  if (!isMock) {
    const entries = ideContext?.terminalLogs ?? []
    const hasRunning = entries.some(entry => entry.status === 'running')
    const liveLines = buildLiveTerminalLines(effectiveCwd, entries)
    return (
      <div className="ex-ide-view" data-ide-pane="terminal">
        <div className="ex-ide-term-strip">
          <div className="ex-ide-term-tabs" role="tablist" aria-label="会话只读执行日志">
            <span className="ex-ide-term-tab ex-ide-term-tab--active" data-terminal-tab="session-log">
              <button type="button" role="tab" aria-selected="true" className="ex-ide-term-tab__btn">
                <span className={`ex-ide-term-dot${hasRunning ? ' ex-ide-term-dot--running' : ''}`} aria-hidden="true" />
                <span>会话执行日志</span>
              </button>
            </span>
          </div>
          <span className="ex-ide-readonly-pill">只读执行日志 · {sandboxMode}</span>
        </div>

        <div className="ex-ide-term-canvas" role="region" aria-label="会话只读命令与工具输出">
          {loading && !ideContext ? (
            <div className="ex-ide-term-empty" data-ide-state="loading">
              <div className="ex-ide-empty__icon" aria-hidden="true"><Terminal size={17} strokeWidth={1.5} /></div>
              <p className="ex-ui-label ex-ide-empty__title">正在读取会话执行日志…</p>
              <p className="ex-meta-text ex-ide-empty__desc">正在从当前绑定会话检索已记录的命令与工具调用。</p>
            </div>
          ) : errorReason ? (
            <div className="ex-ide-term-empty" data-ide-state="error">
              <div className="ex-ide-empty__icon" aria-hidden="true"><Terminal size={17} strokeWidth={1.5} /></div>
              <p className="ex-ui-label ex-ide-empty__title">暂无法读取工作区执行日志</p>
              <p className="ex-meta-text ex-ide-empty__desc">{describeWorkspaceDenial(errorReason)}</p>
            </div>
          ) : liveLines.length === 0 ? (
            <div className="ex-ide-term-empty" data-terminal-empty="true">
              <div className="ex-ide-empty__icon" aria-hidden="true"><Terminal size={17} strokeWidth={1.5} /></div>
              <p className="ex-ui-label ex-ide-empty__title">当前会话暂无命令或工具执行记录</p>
              <p className="ex-meta-text ex-ide-empty__desc">
                工作目录：{effectiveCwd} · 沙箱策略：{sandboxMode}。此视图以只读方式展示当前会话内真实记录的命令与工具输出，不伪造交互式 PTY。
              </p>
            </div>
          ) : (
            <div className="ex-ide-term-log" data-terminal-id="session-log">
              {liveLines.map((line, idx) => (
                <div key={idx} className={`ex-ide-term-line ex-ide-term-line--${line.kind}`}>{line.text}</div>
              ))}
            </div>
          )}
        </div>

        <footer className="ex-ide-footer">
          <span className="ex-ide-footer__left ex-mono">{effectiveCwd}</span>
          <span className="ex-ide-footer__right">只读会话执行日志 · {entries.length} 条记录</span>
        </footer>
      </div>
    )
  }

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
                  type="button" role="tab" aria-selected={selected}
                  className="ex-ide-term-tab__btn" onClick={() => onSelectTab(tab.id)}
                >
                  <span
                    className={`ex-ide-term-dot${tab.status === 'running' ? ' ex-ide-term-dot--running' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{tab.label}</span>
                </button>
                <button
                  type="button" className="ex-ide-term-tab__close"
                  aria-label={`关闭 ${tab.label}`} data-action="close-terminal-tab"
                  onClick={() => onCloseTab(tab.id)}
                >
                  <X size={10} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </span>
            )
          })}
          <button
            type="button" className="ex-ide-term-add" aria-label="新建终端实例"
            title={canCreate ? '新建终端' : `最多同时打开 ${MAX_TERMINAL_TABS} 个终端`}
            disabled={!canCreate} data-action="new-terminal-tab" onClick={onCreateTab}
          >
            <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        <span className="ex-ide-readonly-pill">模拟预览 · 只读终端</span>
      </div>

      <div className="ex-ide-term-canvas" role="region" aria-label={activeTab ? `${activeTab.label} 输出` : '终端工作区'}>
        {!activeTab ? (
          <div className="ex-ide-term-empty" data-terminal-empty="true">
            <div className="ex-ide-empty__icon" aria-hidden="true"><Terminal size={17} strokeWidth={1.5} /></div>
            <p className="ex-ui-label ex-ide-empty__title">当前没有打开的终端实例</p>
            <p className="ex-meta-text ex-ide-empty__desc">可随时新建只读模拟终端查看工作区命令记录，最多同时保留 6 个实例。</p>
            <button type="button" className="ex-ide-term-launch-btn" data-action="new-terminal-tab" onClick={onCreateTab}>
              <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>新建终端</span>
            </button>
          </div>
        ) : (
          <div className="ex-ide-term-log" data-terminal-id={activeTab.id}>
            {activeTab.lines.map((line, idx) => (
              <div key={idx} className={`ex-ide-term-line ex-ide-term-line--${line.kind}`}>{line.text}</div>
            ))}
          </div>
        )}
      </div>

      <footer className="ex-ide-footer">
        <span className="ex-ide-footer__left ex-mono">
          {activeTab ? `${activeTab.label} · ${activeTab.cwd}` : workspaceLabel}
        </span>
        <span className="ex-ide-footer__right">模拟预览 · 只读终端</span>
      </footer>
    </div>
  )
}
