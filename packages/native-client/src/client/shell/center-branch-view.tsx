import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle, ArrowLeft, Check, Clock, Eye, FileText, GitBranch,
  LoaderCircle, MessageSquarePlus, Wrench,
} from 'lucide-react'
import {
  botId as toBotId, type ActionRequiredItem, type BotRecord, type ExodusHostPort,
  type MemorySurfacePort, type ModelEntry, type SessionBinding, type WorkAttempt,
} from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import { ActionRequiredList, type RespondActionInput } from './action-required-list.tsx'
import { formatForkSessionLabel } from './branch-origin.ts'
import { MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import { describeWorkStatus, type ActiveBranchView, type WorkerStepView } from './branch-view-models.ts'
import {
  buildComposerModelOptions, deriveRunStripState, formatModelSpec, parseModelSpecParts,
  truncateTurnSnippet, type ChatMessageView, type SpineTurnItem,
} from './center-stream-model.ts'
import { BotChatStream } from './center-stream.tsx'
import { Composer, normalizeComposerEffort, type ComposerEffort, type ComposerSubmitPayload } from './composer.tsx'
import { projectTranscriptToWorkerSteps, useLiveSessionTranscript } from './live-transcript-source.tsx'
import { formatEffortLabel, formatModelDisplayName } from './model-label.ts'
import { requestRightPreview } from './right-preview-channel.ts'
import { ScrollIndexRuler } from './scroll-index-ruler.tsx'
import { SessionQueueStrip } from './session-queue-strip.tsx'
import type { SendExecutionOverride } from './session-send-controller.ts'
import { useSessionSend } from './use-session-send.ts'

export function BranchContextBanner({
  view, sessionLabel, callerBot, originLabel, onReturnToOrigin,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>
  readonly sessionLabel?: string | undefined
  readonly callerBot?: BotRecord | undefined
  readonly originLabel: string
  readonly onReturnToOrigin: () => void
}) {
  if (view.kind === 'fork') {
    const resolvedLabel = sessionLabel ?? formatForkSessionLabel({
      sessionLabel: view.sessionLabel, cutPointTitle: view.cutPointTitle, branchId: view.branchId,
    })
    return (
      <div className="ex-branch-banner" data-center-view="fork" data-branch-id={view.branchId}>
        <div className="ex-branch-banner__lead">
          <span className="ex-branch-banner__icon" aria-hidden="true"><GitBranch size={15} strokeWidth={1.5} /></span>
          <span className="ex-branch-banner__kind" data-fork-session-label="true">{resolvedLabel}</span>
          <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
          <span className="ex-branch-banner__title" title="关联工作任务标题">{view.title}</span>
          <span className="ex-branch-banner__cut">切点：{view.cutPointTitle}</span>
        </div>
        <button type="button" className="ex-branch-banner__back" data-action="return-to-origin" onClick={onReturnToOrigin}>
          <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>返回原对话</span>
        </button>
      </div>
    )
  }

  const statusInfo = describeWorkStatus(view.status)
  return (
    <div className="ex-branch-banner ex-branch-banner--worker" data-center-view="worker" data-work-item-id={view.workItemId}>
      <div className="ex-branch-banner__lead">
        <WorkerOrb {...(callerBot ? { callerAvatarSpec: callerBot.avatarSpec } : {})} running={view.status === 'running'} size={20} decorative />
        <span className="ex-branch-banner__kind">临时 Worker</span>
        <span className="ex-branch-banner__sep" aria-hidden="true">·</span>
        <span className="ex-branch-banner__title">{view.title}</span>
        <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>{statusInfo.label}</span>
      </div>
      <button type="button" className="ex-branch-banner__back" data-action="return-to-origin" title={`返回 ${originLabel}`} onClick={onReturnToOrigin}>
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

function openWorkerOutputInRightPreview(
  view: Extract<ActiveBranchView, { kind: 'worker' }>,
  steps: readonly WorkerStepView[],
  resultSummary: string | undefined,
): void {
  const sections = ['## 结论', resultSummary?.trim() || '结果摘要尚未回传。', '', '## 目标', view.goal.trim() || '未记录目标。']
  if (view.acceptanceCriteria.trim()) sections.push('', '## 验收标准', view.acceptanceCriteria.trim())
  if (steps.length > 0) {
    sections.push('', '## 过程')
    for (const step of steps) sections.push(`- **${step.title}**${step.detail ? ` — ${step.detail}` : ''}`)
  }
  requestRightPreview({
    key: `worker-result:${view.workItemId}`,
    title: view.title,
    subtitle: view.retryMeta ? `子任务结论 · ${view.retryMeta}` : '子任务结论 · 只读',
    kind: 'markdown',
    content: sections.join('\n'),
  })
}

function WorkerReadonlyLane({
  view, steps, resultSummary, callerBot, actionRequired, pendingActionIds, onRespondAction,
}: {
  readonly view: Extract<ActiveBranchView, { kind: 'worker' }>
  readonly steps: readonly WorkerStepView[]
  readonly resultSummary: string | undefined
  readonly callerBot?: BotRecord | undefined
  readonly actionRequired: readonly ActionRequiredItem[]
  readonly pendingActionIds: ReadonlySet<string>
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
}) {
  const statusInfo = describeWorkStatus(view.status)
  return (
    <div className="ex-reading-lane ex-worker-view" data-worker-readonly-view={view.workItemId}>
      <section className="ex-worker-brief" aria-label="任务简报">
        <div className="ex-worker-brief__head">
          <div className="ex-worker-brief__caller">
            {callerBot && (
              <BotOrb
                botId={callerBot.botId} name={callerBot.name} avatarSpec={callerBot.avatarSpec}
                lifecycle={callerBot.lifecycleState} readiness={callerBot.readinessState} size={20} decorative
              />
            )}
            <span className="ex-ui-label">由 {callerBot?.name ?? view.callerBotId} 委派</span>
            <span className="ex-worker-brief__scope">临时独立会话 · 不挂载长期记忆</span>
          </div>
          <span className="ex-mono ex-meta-text ex-tabular">{view.retryMeta}</span>
        </div>
        <h2 className="ex-worker-brief__title">{view.title}</h2>
        <dl className="ex-worker-brief__meta">
          <div className="ex-worker-brief__field"><dt className="ex-meta-text">任务目标</dt><dd className="ex-ui-text">{view.goal}</dd></div>
          <div className="ex-worker-brief__field"><dt className="ex-meta-text">验收标准</dt><dd className="ex-ui-text">{view.acceptanceCriteria}</dd></div>
        </dl>
      </section>

      {onRespondAction && (
        <ActionRequiredList
          scope={{ workItemId: view.workItemId }}
          items={actionRequired}
          pendingIds={pendingActionIds}
          onRespond={onRespondAction}
        />
      )}

      <section className="ex-worker-section" aria-label="原始委派消息">
        <span className="ex-worker-section__eyebrow">委派指令</span>
        <div className="ex-worker-delegation"><p className="ex-worker-delegation__text">{view.delegationMessage}</p></div>
      </section>

      <section className="ex-worker-section" aria-label="执行过程与结果">
        <div className="ex-worker-section__head">
          <span className="ex-worker-section__eyebrow">执行记录</span>
          <span className={`ex-branch-banner__status ex-branch-banner__status--${statusInfo.tone}`}>{statusInfo.label}</span>
        </div>
        <ol className="ex-worker-steps">
          {steps.map(step => (
            <li key={step.id} className={`ex-worker-step ex-worker-step--${step.kind}`}>
              <span className="ex-worker-step__icon"><StepIcon kind={step.kind} /></span>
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
        {resultSummary && (
          <div className="ex-worker-result" role="status">
            <div className="ex-worker-section__head">
              <span className="ex-worker-result__label">产出结论</span>
              <button
                type="button"
                className="ex-btn ex-btn--secondary"
                data-action="open-worker-preview"
                onClick={() => openWorkerOutputInRightPreview(view, steps, resultSummary)}
              >
                <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>在右侧预览</span>
              </button>
            </div>
            <p className="ex-worker-result__text">{resultSummary}</p>
          </div>
        )}
      </section>
    </div>
  )
}

const EMPTY_ACTIONS: readonly ActionRequiredItem[] = []
const EMPTY_PENDING_IDS: ReadonlySet<string> = new Set()

export interface CenterSubViewWorkspaceProps {
  readonly view: Extract<ActiveBranchView, { kind: 'fork' | 'worker' }>
  readonly topbar: ReactNode
  readonly sessionCard?: ReactNode
  readonly cardDocked?: boolean | undefined
  readonly originLabel: string
  readonly fallbackBot?: BotRecord | null | undefined
  readonly botMap: ReadonlyMap<string, BotRecord>
  readonly bindings?: readonly SessionBinding[] | undefined
  readonly attemptsByWorkItem?: Readonly<Record<string, readonly WorkAttempt[]>> | undefined
  readonly actionRequired?: readonly ActionRequiredItem[] | undefined
  readonly pendingActionIds?: ReadonlySet<string> | undefined
  readonly catalog: readonly ModelEntry[]
  readonly drafts?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | null | undefined
  readonly originUnavailableNotice?: string | null | undefined
  readonly hostPort: ExodusHostPort
  readonly memoryPort: MemorySurfacePort
  readonly onChangeDraft: (key: string, text: string) => void
  readonly onRefreshHost: () => Promise<void>
  readonly onReturnToOrigin: () => void
  readonly onSupplementWorker: (workItemId: string, title: string) => void
  readonly onRespondAction?: ((input: RespondActionInput) => Promise<void>) | undefined
}

export function CenterSubViewWorkspace({
  view, topbar, sessionCard, cardDocked = false, originLabel, fallbackBot, botMap,
  bindings = [], attemptsByWorkItem, actionRequired = EMPTY_ACTIONS, pendingActionIds = EMPTY_PENDING_IDS,
  catalog, drafts = {}, cwd, originUnavailableNotice = null, hostPort, memoryPort,
  onChangeDraft, onRefreshHost, onReturnToOrigin, onSupplementWorker, onRespondAction,
}: CenterSubViewWorkspaceProps) {
  const [mockForkReplies, setMockForkReplies] = useState<Readonly<Record<string, readonly ChatMessageView[]>>>({})
  const [overrideByBranch, setOverrideByBranch] = useState<Readonly<Record<string, SendExecutionOverride>>>({})
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)
  const isMock = hostPort.dataSource === 'mock_unwired'

  const forkBinding = view.kind === 'fork' ? bindings.find(b => b.bindingId === view.branchId) ?? null : null
  const forkOwnerBot = view.kind === 'fork' ? (botMap.get(view.ownerBotId) ?? fallbackBot ?? undefined) : undefined
  const forkOwnerReady = forkOwnerBot?.readinessState === 'ready'
  const forkDraftKey = view.kind === 'fork' ? `fork:${view.branchId}` : ''
  const forkDraftText = forkDraftKey ? (drafts[forkDraftKey] ?? '') : ''

  const liveForkTranscript = useLiveSessionTranscript(
    view.kind === 'fork' ? (forkBinding?.dshSessionId ?? null) : null,
    view.kind === 'fork' && !isMock && Boolean(forkOwnerReady),
  )
  const workerDshSessionId = useMemo(() => {
    if (view.kind !== 'worker') return null
    const bound = bindings.find(b => b.workItemId === view.workItemId && b.kind === 'ephemeral_worker')
    if (bound?.dshSessionId) return bound.dshSessionId
    const attempts = attemptsByWorkItem?.[view.workItemId] ?? []
    return [...attempts].reverse().find(a => a.dshSessionId)?.dshSessionId ?? null
  }, [view, bindings, attemptsByWorkItem])
  const liveWorkerTranscript = useLiveSessionTranscript(
    workerDshSessionId,
    view.kind === 'worker' && !isMock && Boolean(workerDshSessionId),
  )
  const catalogOptions = useMemo(() => buildComposerModelOptions(catalog), [catalog])
  const latestForkConfig = useMemo(() => {
    if (view.kind !== 'fork') return null
    if (view.frozenConfig) return view.frozenConfig
    const wid = forkBinding?.workItemId
    if (!wid || !attemptsByWorkItem) return null
    const list = attemptsByWorkItem[wid] ?? []
    return list[list.length - 1]?.frozenConfig ?? null
  }, [view, forkBinding?.workItemId, attemptsByWorkItem])

  const forkCwd = view.kind === 'fork' ? (forkBinding?.cwd ?? latestForkConfig?.cwd ?? cwd ?? null) : null
  const activeOverride = view.kind === 'fork' ? overrideByBranch[view.branchId] : undefined
  const baseProviderId = latestForkConfig?.providerId ?? forkOwnerBot?.defaultProviderId ?? null
  const baseModelId = latestForkConfig?.modelId ?? forkOwnerBot?.defaultModelId ?? null
  const baseEffort = latestForkConfig?.effort ?? forkOwnerBot?.defaultEffort ?? null
  const activeModelSpec = formatModelSpec(activeOverride?.providerId ?? baseProviderId, activeOverride?.modelId ?? baseModelId)
  const matchedCatalog = catalogOptions.find(opt => opt.value === activeModelSpec)
  const activeEffort = normalizeComposerEffort(activeOverride ? activeOverride.effort : baseEffort)

  const forkSessionSend = useSessionSend({
    hostPort, draftKey: forkDraftKey,
    botId: view.kind === 'fork' ? (forkOwnerBot?.botId ?? null) : null,
    bindingId: view.kind === 'fork' ? view.branchId : null,
    ready: view.kind === 'fork' && Boolean(forkOwnerReady),
    cwd: forkCwd, executionOverride: activeOverride,
    onClearDraft: () => { if (forkDraftKey) onChangeDraft(forkDraftKey, '') },
    onRefreshHost,
  })

  const forkMessages = useMemo(() => {
    if (view.kind !== 'fork') return []
    return isMock ? [...view.messages, ...(mockForkReplies[view.branchId] ?? [])] : liveForkTranscript.messages
  }, [view, isMock, liveForkTranscript.messages, mockForkReplies])

  const forkSpineItems = useMemo<readonly SpineTurnItem[]>(() => {
    if (view.kind !== 'fork') return []
    const ownerName = forkOwnerBot?.name ?? 'Bot'
    return forkMessages.map((msg, idx) => ({
      turnId: `fork:${msg.id}`,
      label: truncateTurnSnippet(`${idx + 1} · ${msg.role === 'user' ? '你' : ownerName}`, msg.text),
      kind: msg.role,
    }))
  }, [view.kind, forkMessages, forkOwnerBot?.name])

  if (view.kind === 'worker') {
    const callerBot = botMap.get(view.callerBotId) ?? fallbackBot ?? undefined
    const sessionSteps = !isMock && liveWorkerTranscript.status === 'ready'
      ? projectTranscriptToWorkerSteps(liveWorkerTranscript.turnProcesses, liveWorkerTranscript.streamingTurn)
      : []
    const mergedSteps = sessionSteps.length > 0 ? [...view.steps, ...sessionSteps] : view.steps
    const lastBotText = !isMock && liveWorkerTranscript.status === 'ready'
      ? liveWorkerTranscript.messages.findLast(msg => msg.role === 'bot' && !msg.streaming)?.text
      : undefined
    const resolvedSummary = view.resultSummary ?? (lastBotText?.trim() ? lastBotText : undefined)
    return (
      <main className="ex-center" aria-label={`临时 Worker ${view.title}`}>
        {topbar}
        <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
          <div className="ex-center__canvas" data-floating-header="false">
            <BranchContextBanner view={view} callerBot={callerBot} originLabel={originLabel} onReturnToOrigin={onReturnToOrigin} />
            {originUnavailableNotice && (
              <div className="ex-status-banner ex-status-banner--unknown ex-origin-notice" data-origin-unavailable="true" role="status">
                <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>{originUnavailableNotice}</span>
              </div>
            )}
            <div key={`worker:${view.workItemId}`} className="ex-center__scroll ex-center__scroll--static ex-route-enter">
              <WorkerReadonlyLane
                view={view} steps={mergedSteps} resultSummary={resolvedSummary} callerBot={callerBot}
                actionRequired={actionRequired} pendingActionIds={pendingActionIds} onRespondAction={onRespondAction}
              />
            </div>
            <footer className="ex-worker-foot" data-worker-readonly-footer="true">
              <div className="ex-worker-foot__inner">
                <span className="ex-worker-foot__notice">
                  <Eye size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>临时 Worker 会话为只读视图，补充要求请回原发起对话处理</span>
                </span>
                <button
                  type="button" className="ex-btn ex-btn--secondary ex-worker-foot__action"
                  data-action="supplement-worker" title={`回到 ${originLabel} 补充要求`}
                  onClick={() => onSupplementWorker(view.workItemId, view.title)}
                >
                  <MessageSquarePlus size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>回原对话补充要求</span>
                </button>
              </div>
            </footer>
          </div>
          {sessionCard}
        </div>
      </main>
    )
  }

  const sessionLabel = formatForkSessionLabel({
    sessionLabel: view.sessionLabel, cutPointRef: forkBinding?.cutPointRef,
    cutPointTitle: view.cutPointTitle, branchId: view.branchId,
  })
  const canOverrideFork = Boolean(forkOwnerReady) && catalogOptions.length > 0
  const forkExecutionMode: 'override' | 'frozen-readonly' = canOverrideFork ? 'override' : 'frozen-readonly'
  const shownModelName = matchedCatalog?.label ?? (activeModelSpec ? formatModelDisplayName(activeModelSpec) : '未配置模型')
  const frozenExecutionSummary = formatEffortLabel(activeEffort)
    ? `${shownModelName} · ${formatEffortLabel(activeEffort)}`
    : shownModelName

  const handleForkModelChange = (nextSpec: string) => {
    const parsed = parseModelSpecParts(nextSpec, catalog)
    if (!parsed) return
    const nextEfforts = parsed.entry?.efforts ?? []
    const nextEffort = activeEffort && nextEfforts.includes(activeEffort)
      ? activeEffort
      : (parsed.entry?.defaultEffort ?? nextEfforts[0] ?? null)
    // Per-request executionOverride on bot_fork only; never writes Bot defaults.
    setOverrideByBranch(prev => ({
      ...prev,
      [view.branchId]: { providerId: parsed.providerId, modelId: parsed.modelId, effort: nextEffort },
    }))
  }
  const handleForkEffortChange = (nextEffort: ComposerEffort) => {
    const providerId = activeOverride?.providerId ?? baseProviderId
    const modelId = activeOverride?.modelId ?? baseModelId
    if (!providerId || !modelId) return
    setOverrideByBranch(prev => ({ ...prev, [view.branchId]: { providerId, modelId, effort: nextEffort } }))
  }
  const handleSubmitFork = async (payload: ComposerSubmitPayload) => {
    const text = payload.text.trim()
    if (!text || !forkOwnerBot || !forkOwnerReady) return false
    if (!await forkSessionSend.submitSend(text, payload.fileRefs, payload.quoteRefs)) return false
    if (isMock) {
      const now = Date.now()
      const userMsg: ChatMessageView = { id: `fu-${now}`, role: 'user', text, createdAt: now }
      const botMsg: ChatMessageView = {
        id: `fb-${now + 1}`, role: 'bot',
        text: `已在分支「${view.title}」中记录补充，不影响原主线与 Bot 默认配置。`, createdAt: now + 1,
      }
      setMockForkReplies(prev => ({ ...prev, [view.branchId]: [...(prev[view.branchId] ?? []), userMsg, botMsg] }))
    }
    return true
  }
  const forkRunStrip = deriveRunStripState({
    sending: forkSessionSend.sending, sessionRunning: forkSessionSend.sessionRunning,
    activeBotName: forkOwnerBot?.name, queueCount: forkSessionSend.queue?.remaining.length ?? 0,
    stageWorkers: [], currentBindingId: view.branchId,
  })

  return (
    <main className="ex-center" aria-label={`Fork 分支 ${view.title}`}>
      {topbar}
      <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
        <div className="ex-center__canvas" data-floating-header="false">
          <BranchContextBanner view={view} sessionLabel={sessionLabel} callerBot={forkOwnerBot} originLabel={originLabel} onReturnToOrigin={onReturnToOrigin} />
          {originUnavailableNotice && (
            <div className="ex-status-banner ex-status-banner--unknown ex-origin-notice" data-origin-unavailable="true" role="status">
              <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>{originUnavailableNotice}</span>
            </div>
          )}
          <div ref={scrollRef} className="ex-center__scroll">
            <div key={`fork:${view.branchId}`} ref={laneRef} className="ex-reading-lane ex-route-enter" data-fork-stream={view.branchId}>
              <div className="ex-fork-cut-note" role="note">
                <GitBranch size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>自「{view.cutPointTitle}」切出的同身份 Fork 分支 · 延续 {forkOwnerBot?.name ?? 'Bot'} 身份，不改写主线记录与默认配置</span>
              </div>
              {!isMock && liveForkTranscript.status === 'unavailable' && (
                <div className="ex-status-banner ex-status-banner--unknown" data-transcript-status="unavailable" role="status">
                  <span>{liveForkTranscript.unavailableReason ?? '原生会话投影未接通'}</span>
                </div>
              )}
              {forkMessages.length === 0 ? (
                <div className="ex-empty-stage">
                  <p className="ex-meta-text ex-empty-stage__sub">此分支尚无消息，可在下方输入框继续围绕分支主题展开。</p>
                </div>
              ) : (
                <BotChatStream messages={forkMessages} turnIdPrefix="fork"
                  richUiScope={{ kind: 'binding', bindingId: view.branchId }} authorBotId={toBotId(view.ownerBotId)}
                />
              )}
            </div>
          </div>
          <BranchSpineRail
            scrollRef={scrollRef} contentRef={laneRef} items={forkSpineItems} forks={[]} workers={[]}
            mode="fork" originLabel={originLabel} currentLabel={view.title}
            scopeKey={`fork:${view.branchId}`} onReturnToOrigin={onReturnToOrigin}
          />
          <ScrollIndexRuler scrollRef={scrollRef} contentRef={laneRef} items={forkSpineItems} scopeKey={`fork:${view.branchId}`} />
          {forkOwnerBot && (
            <Composer
              mode="bot" value={forkDraftText} disabled={!forkOwnerReady} sending={forkSessionSend.sending}
              sessionRunning={forkSessionSend.sessionRunning}
              placeholder={forkOwnerReady ? `在 Fork「${view.title}」中继续对话（不改写默认配置）…` : '模型暂不可调用'}
              ariaLabel="Fork 分支消息输入框" error={forkSessionSend.error}
              modelValue={activeModelSpec} modelDisplayName={shownModelName} modelOptions={catalogOptions}
              effort={activeEffort} effortChoices={matchedCatalog?.efforts ?? []}
              forkExecutionMode={forkExecutionMode} frozenExecutionSummary={frozenExecutionSummary}
              cwd={forkCwd} gitBranch={isMock ? 'main' : null}
              dataSource={hostPort.dataSource} hostPort={hostPort} memoryPort={memoryPort}
              contextRefreshKey={forkMessages.findLast(message => message.role === 'bot' && !message.streaming)?.id}
              contextTarget={forkBinding
                ? { kind: 'binding', bindingId: forkBinding.bindingId, botId: toBotId(forkOwnerBot.botId), viewKind: 'fork' }
                : { kind: 'none' }}
              runStripState={forkRunStrip}
              queueStripNode={(
                <SessionQueueStrip
                  sendStateAttr={forkSessionSend.sendStateAttr} isVisiblyQueued={forkSessionSend.isVisiblyQueued}
                  queue={forkSessionSend.queue} stopStatus={forkSessionSend.stopStatus} queueNotice={forkSessionSend.queueNotice}
                  onReconcile={() => { void forkSessionSend.reconcilePending() }}
                  onEditQueued={forkSessionSend.editQueueItem} onRemoveQueued={forkSessionSend.removeQueueItem}
                  onDismissQueueNotice={forkSessionSend.dismissQueueNotice} onDismissStopNotice={forkSessionSend.dismissStopNotice}
                />
              )}
              workspaceFiles={isMock ? MOCK_WORKSPACE_FILES : []}
              onChange={text => onChangeDraft(forkDraftKey, text)}
              onSubmit={handleSubmitFork}
              onSteer={text => { void forkSessionSend.submitSteer(text) }}
              onStop={() => { void forkSessionSend.stopCurrentTurn() }}
              onModelChange={canOverrideFork ? handleForkModelChange : undefined}
              onEffortChange={canOverrideFork && (matchedCatalog?.efforts?.length ?? 0) > 0 ? handleForkEffortChange : undefined}
            />
          )}
        </div>
        {sessionCard}
      </div>
    </main>
  )
}
