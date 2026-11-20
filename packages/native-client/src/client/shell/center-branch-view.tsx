import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  Eye,
  GitBranch,
  LoaderCircle,
  MessageSquarePlus,
  Wrench,
} from 'lucide-react'
import {
  botId as toBotId,
  type BotRecord,
  type ExodusHostPort,
  type MemorySurfacePort,
  type ModelEntry,
} from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import { MOCK_CONTEXT_USAGE_BY_TARGET, MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import {
  describeWorkStatus,
  type ActiveBranchView,
  type WorkerStepView,
} from './branch-view-models.ts'
import {
  buildComposerModelOptions,
  formatModelSpec,
  truncateTurnSnippet,
  type ChatMessageView,
  type SpineTurnItem,
} from './center-stream-model.ts'
import { BotChatStream } from './center-stream.tsx'
import {
  Composer,
  normalizeComposerEffort,
  type ComposerEffort,
  type ComposerSubmitPayload,
} from './composer.tsx'
import { formatModelDisplayName } from './model-label.ts'

export function BranchContextBanner({
  view,
  callerBot,
  originLabel,
  onReturnToOrigin,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>
  readonly callerBot?: BotRecord | undefined
  readonly originLabel: string
  readonly onReturnToOrigin: () => void
}) {
  if (view.kind === 'fork') {
    return (
      <div className="ex-branch-banner" data-center-view="fork" data-branch-id={view.branchId}>
        <div className="ex-branch-banner__lead">
          <span className="ex-branch-banner__icon" aria-hidden="true">
            <GitBranch size={15} strokeWidth={1.5} />
          </span>
          <span className="ex-branch-banner__kind">Fork 分支</span>
          <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
          <span className="ex-branch-banner__title">{view.title}</span>
          <span className="ex-branch-banner__cut">切点：{view.cutPointTitle}</span>
        </div>
        <button
          type="button"
          className="ex-branch-banner__back"
          data-action="return-to-origin"
          onClick={onReturnToOrigin}
        >
          <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>返回原对话</span>
        </button>
      </div>
    )
  }

  const statusInfo = describeWorkStatus(view.status)

  return (
    <div
      className="ex-branch-banner ex-branch-banner--worker"
      data-center-view="worker"
      data-work-item-id={view.workItemId}
    >
      <div className="ex-branch-banner__lead">
        <WorkerOrb
          {...(callerBot ? { callerAvatarSpec: callerBot.avatarSpec } : {})}
          running={view.status === 'running'}
          size={20}
          decorative
        />
        <span className="ex-branch-banner__kind">临时 Worker</span>
        <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
        <span className="ex-branch-banner__title">{view.title}</span>
        <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>
          {statusInfo.label}
        </span>
      </div>
      <button
        type="button"
        className="ex-branch-banner__back"
        data-action="return-to-origin"
        title={`返回 ${originLabel}`}
        onClick={onReturnToOrigin}
      >
        <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
        <span>返回原对话</span>
      </button>
    </div>
  )
}

function StepIcon({ kind }: { readonly kind: WorkerStepView['kind'] }) {
  switch (kind) {
    case 'tool': return <Wrench size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'progress': return <LoaderCircle size={14} strokeWidth={1.5} className="ex-topo__glyph-spin" aria-hidden="true" />
    case 'waiting': return <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'error': return <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
    case 'result': return <Check size={14} strokeWidth={1.5} aria-hidden="true" />
  }
}

function WorkerReadonlyLane({
  view,
  callerBot,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'worker' }>
  readonly callerBot?: BotRecord | undefined
}) {
  const statusInfo = describeWorkStatus(view.status)

  return (
    <div className="ex-reading-lane ex-worker-view" data-worker-readonly-view={view.workItemId}>
      <section className="ex-worker-brief" aria-label="任务简报">
        <div className="ex-worker-brief__head">
          <div className="ex-worker-brief__caller">
            {callerBot && (
              <BotOrb
                botId={callerBot.botId}
                name={callerBot.name}
                avatarSpec={callerBot.avatarSpec}
                lifecycle={callerBot.lifecycleState}
                readiness={callerBot.readinessState}
                size={20}
                decorative
              />
            )}
            <span className="ex-ui-label">由 {callerBot?.name ?? view.callerBotId} 委派</span>
            <span className="ex-worker-brief__scope">临时独立会话 · 不挂载长期记忆</span>
          </div>
          <span className="ex-mono ex-meta-text ex-tabular">{view.retryMeta}</span>
        </div>

        <h2 className="ex-worker-brief__title">{view.title}</h2>

        <dl className="ex-worker-brief__meta">
          <div className="ex-worker-brief__field">
            <dt className="ex-meta-text">任务目标</dt>
            <dd className="ex-ui-text">{view.goal}</dd>
          </div>
          <div className="ex-worker-brief__field">
            <dt className="ex-meta-text">验收标准</dt>
            <dd className="ex-ui-text">{view.acceptanceCriteria}</dd>
          </div>
        </dl>
      </section>

      <section className="ex-worker-section" aria-label="原始委派消息">
        <span className="ex-worker-section__eyebrow">委派指令</span>
        <div className="ex-worker-delegation">
          <p className="ex-worker-delegation__text">{view.delegationMessage}</p>
        </div>
      </section>

      <section className="ex-worker-section" aria-label="执行过程与结果">
        <div className="ex-worker-section__head">
          <span className="ex-worker-section__eyebrow">执行记录</span>
          <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>
            {statusInfo.label}
          </span>
        </div>

        <ol className="ex-worker-steps">
          {view.steps.map(step => (
            <li key={step.id} className={`ex-worker-step ex-worker-step--${step.kind}`}>
              <span className="ex-worker-step__icon">
                <StepIcon kind={step.kind} />
              </span>
              <div className="ex-worker-step__body">
                <div className="ex-worker-step__head">
                  <span className="ex-worker-step__title">{step.title}</span>
                  {step.meta && <span className="ex-worker-step__meta ex-mono ex-tabular">{step.meta}</span>}
                </div>
                <p className="ex-worker-step__detail">{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>

        {view.resultSummary && (
          <div className="ex-worker-result" role="status">
            <span className="ex-worker-result__label">产出结论</span>
            <p className="ex-worker-result__text">{view.resultSummary}</p>
          </div>
        )}
      </section>
    </div>
  )
}

export function CenterSubViewWorkspace({
  view,
  topbar,
  sessionCard,
  cardDocked = false,
  originLabel,
  fallbackBot,
  botMap,
  catalog,
  cwd,
  hostPort,
  memoryPort,
  onRefreshHost,
  onReturnToOrigin,
  onSupplementWorker,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>
  readonly topbar: ReactNode
  readonly sessionCard?: ReactNode
  readonly cardDocked?: boolean | undefined
  readonly originLabel: string
  readonly fallbackBot?: BotRecord | null | undefined
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly catalog: readonly ModelEntry[]
  readonly cwd?: string | null | undefined
  readonly hostPort: ExodusHostPort
  readonly memoryPort: MemorySurfacePort
  readonly onRefreshHost: () => Promise<void>
  readonly onReturnToOrigin: () => void
  readonly onSupplementWorker: (workItemId: string, title: string) => void
}) {
  const [forkDrafts, setForkDrafts] = useState<Readonly<Record<string, string>>>({})
  const [forkReplies, setForkReplies] = useState<Readonly<Record<string, readonly ChatMessageView[]>>>({})
  const [modelOverride, setModelOverride] = useState<Readonly<Record<string, string>>>({})
  const [effortOverride, setEffortOverride] = useState<Readonly<Record<string, ComposerEffort>>>({})
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)

  const catalogOptions = useMemo(() => buildComposerModelOptions(catalog), [catalog])

  const forkMessages = useMemo(
    () => (view.kind === 'fork' ? [...view.messages, ...(forkReplies[view.branchId] ?? [])] : []),
    [view, forkReplies],
  )

  const forkSpineItems = useMemo<readonly SpineTurnItem[]>(() => {
    if (view.kind !== 'fork') return []
    const ownerName = botMap.get(view.ownerBotId)?.name ?? fallbackBot?.name ?? 'Bot'
    return forkMessages.map((msg, idx) => ({
      turnId: `fork:${msg.id}`,
      label: truncateTurnSnippet(`${idx + 1} · ${msg.role === 'user' ? '你' : ownerName}`, msg.text),
      kind: msg.role,
    }))
  }, [view, forkMessages, botMap, fallbackBot?.name])

  if (view.kind === 'worker') {
    const callerBot = botMap.get(view.callerBotId) ?? fallbackBot ?? undefined
    return (
      <main className="ex-center" aria-label={`临时 Worker ${view.title}`}>
        {topbar}
        <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
          <BranchContextBanner
            view={view}
            callerBot={callerBot}
            originLabel={originLabel}
            onReturnToOrigin={onReturnToOrigin}
          />
          <div className="ex-center__scroll ex-center__scroll--static">
            <WorkerReadonlyLane view={view} callerBot={callerBot} />
          </div>
          <footer className="ex-worker-foot" data-worker-readonly-footer="true">
            <div className="ex-worker-foot__inner">
              <span className="ex-worker-foot__notice">
                <Eye size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>临时 Worker 会话为只读视图，补充要求请回原发起对话处理</span>
              </span>
              <button
                type="button"
                className="ex-btn ex-btn--secondary ex-worker-foot__action"
                data-action="supplement-worker"
                title={`回到 ${originLabel} 补充要求`}
                onClick={() => onSupplementWorker(view.workItemId, view.title)}
              >
                <MessageSquarePlus size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>回原对话补充要求</span>
              </button>
            </div>
          </footer>
          {sessionCard}
        </div>
      </main>
    )
  }

  const ownerBot = botMap.get(view.ownerBotId) ?? fallbackBot ?? undefined
  const ownerReady = ownerBot?.readinessState === 'ready'
  const activeModel = ownerBot
    ? (modelOverride[view.branchId] ?? formatModelSpec(ownerBot.defaultProviderId, ownerBot.defaultModelId))
    : null
  const matchedCatalog = catalogOptions.find(opt => opt.value === activeModel)
  const activeEffort = ownerBot
    ? (effortOverride[view.branchId] ?? normalizeComposerEffort(ownerBot.defaultEffort))
    : null
  const draftText = forkDrafts[view.branchId] ?? ''
  const isMock = hostPort.dataSource === 'mock_unwired'

  const handleSubmitFork = async (payload: ComposerSubmitPayload) => {
    const text = draftText.trim()
    if (!text || sending || !ownerBot || !ownerReady) return
    if (isMock) {
      const now = Date.now()
      const userMsg: ChatMessageView = { id: `fu-${now}`, role: 'user', text, createdAt: now }
      const botMsg: ChatMessageView = {
        id: `fb-${now + 1}`,
        role: 'bot',
        text: `已在分支「${view.title}」中记录补充，不影响原主线与 Bot 默认配置。`,
        createdAt: now + 1,
      }
      setForkReplies(prev => ({ ...prev, [view.branchId]: [...(prev[view.branchId] ?? []), userMsg, botMsg] }))
      setForkDrafts(prev => ({ ...prev, [view.branchId]: '' }))
      return
    }
    setSending(true); setSendError(null)
    try {
      await hostPort.request('send', {
        requestId: `fork-send-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        botId: ownerBot.botId,
        bindingId: view.branchId,
        text,
        ...(payload.fileRefs.length > 0 ? { fileRefs: payload.fileRefs } : {}),
      })
      setForkDrafts(prev => ({ ...prev, [view.branchId]: '' }))
      await onRefreshHost()
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSending(false)
    }
  }

  return (
    <main className="ex-center" aria-label={`Fork 分支 ${view.title}`}>
      {topbar}
      <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
        <BranchContextBanner
          view={view}
          callerBot={ownerBot}
          originLabel={originLabel}
          onReturnToOrigin={onReturnToOrigin}
        />
        <div ref={scrollRef} className="ex-center__scroll">
          <div ref={laneRef} className="ex-reading-lane" data-fork-stream={view.branchId}>
            <div className="ex-fork-cut-note" role="note">
              <GitBranch size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>
                自「{view.cutPointTitle}」切出的同身份 Fork 分支 · 延续 {ownerBot?.name ?? 'Bot'} 身份，不改写主线记录与默认配置
              </span>
            </div>

            {forkMessages.length === 0 ? (
              <div className="ex-empty-stage">
                <p className="ex-meta-text ex-empty-stage__sub">此分支尚无消息，可在下方输入框继续围绕分支主题展开。</p>
              </div>
            ) : (
              <BotChatStream messages={forkMessages} turnIdPrefix="fork" />
            )}
          </div>
        </div>

        <BranchSpineRail
          scrollRef={scrollRef}
          contentRef={laneRef}
          items={forkSpineItems}
          forks={[]}
          mode="fork"
          originLabel={originLabel}
          scopeKey={`fork:${view.branchId}`}
          onReturnToOrigin={onReturnToOrigin}
        />

        {ownerBot && (
          <Composer
            mode="bot"
            value={draftText}
            disabled={!ownerReady}
            sending={sending}
            placeholder={ownerReady ? `在 Fork「${view.title}」中继续对话（不改写默认配置）…` : '模型暂不可调用'}
            ariaLabel="Fork 分支消息输入框"
            error={sendError}
            modelValue={activeModel}
            modelDisplayName={matchedCatalog?.label ?? (activeModel ? formatModelDisplayName(activeModel) : null)}
            modelOptions={catalogOptions}
            effort={activeEffort}
            effortChoices={matchedCatalog?.efforts ?? []}
            cwd={cwd}
            gitBranch={isMock ? 'e05-staging' : null}
            dataSource={hostPort.dataSource}
            memoryPort={memoryPort}
            contextViewRef={{ kind: 'fork', botId: toBotId(ownerBot.botId) }}
            contextUsage={isMock ? MOCK_CONTEXT_USAGE_BY_TARGET[ownerBot.botId] ?? null : null}
            workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []}
            onChange={text => setForkDrafts(prev => ({ ...prev, [view.branchId]: text }))}
            onSubmit={payload => { void handleSubmitFork(payload) }}
            onModelChange={ownerReady && catalogOptions.length > 0
              ? next => setModelOverride(prev => ({ ...prev, [view.branchId]: next }))
              : undefined}
            onEffortChange={ownerReady
              ? next => setEffortOverride(prev => ({ ...prev, [view.branchId]: next }))
              : undefined}
          />
        )}
        {sessionCard}
      </div>
    </main>
  )
}
