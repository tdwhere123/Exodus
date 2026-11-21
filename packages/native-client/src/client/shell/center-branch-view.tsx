import { useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Eye, GitBranch, MessageSquarePlus } from 'lucide-react'
import {
  botId as toBotId, type ActionRequiredItem, type BotRecord, type ExodusHostPort,
  type MemorySurfacePort, type ModelEntry, type SessionBinding, type WorkAttempt,
} from '@exodus/protocol'
import type { RespondActionInput } from './action-required-list.tsx'
import { formatForkSessionLabel } from './branch-origin.ts'
import { MOCK_WORKSPACE_FILES } from './branch-preview-fixtures.ts'
import { BranchSpineRail } from './branch-spine-rail.tsx'
import { BranchContextBanner, WorkerReadonlyLane } from './branch-subview-parts.tsx'
import type { ActiveBranchView } from './branch-view-models.ts'
import {
  buildComposerModelOptions, deriveRunStripState, formatModelSpec, parseModelSpecParts,
  truncateTurnSnippet, type ChatMessageView, type SpineTurnItem,
} from './center-stream-model.ts'
import { BotChatStream } from './center-stream.tsx'
import {
  Composer, normalizeComposerEffort, resolveEffectiveEffortChoices,
  type ComposerEffort, type ComposerSubmitPayload,
} from './composer.tsx'
import { useWorkspaceGitBranch } from './directory-picker-popover.tsx'
import { projectTranscriptToWorkerSteps, useLiveSessionTranscript } from './live-transcript-source.tsx'
import { formatEffortLabel, formatModelDisplayName } from './model-label.ts'
import { ScrollIndexRuler } from './scroll-index-ruler.tsx'
import { SessionQueueStrip } from './session-queue-strip.tsx'
import type { SendExecutionOverride } from './session-send-controller.ts'
import { useSessionSend } from './use-session-send.ts'

export { BranchContextBanner }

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
  const [mergingKey, setMergingKey] = useState<string | null>(null)
  const [mergedKeys, setMergedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [mergeError, setMergeError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const laneRef = useRef<HTMLDivElement | null>(null)
  const isMock = hostPort.dataSource === 'mock_unwired'

  const forkBinding = view.kind === 'fork' ? bindings.find(b => b.bindingId === view.branchId) ?? null : null
  const forkOwnerBot = view.kind === 'fork' ? (botMap.get(view.ownerBotId) ?? fallbackBot ?? undefined) : undefined
  const forkOwnerReady = forkOwnerBot?.readinessState === 'ready'
  const forkDraftKey = view.kind === 'fork' ? `fork:${view.branchId}` : ''
  const forkDraftText = forkDraftKey ? (drafts[forkDraftKey] ?? '') : ''
  const activeWorkItemId = view.kind === 'worker' ? view.workItemId : (forkBinding?.workItemId ?? view.workItemId ?? null)
  const activeAttempts = activeWorkItemId ? (attemptsByWorkItem?.[activeWorkItemId] ?? []) : []
  const mergeableAttempt = [...activeAttempts].reverse().find(
    attempt => attempt.status === 'completed' || attempt.status === 'waiting_user',
  ) ?? null
  const mergeKey = activeWorkItemId && mergeableAttempt ? `${activeWorkItemId}:${mergeableAttempt.attemptId}` : null

  const handleMergeWorkResult = async () => {
    if (!activeWorkItemId || !mergeableAttempt || !mergeKey || mergingKey) return
    setMergingKey(mergeKey)
    setMergeError(null)
    try {
      await hostPort.request('mergeWorkResult', {
        workItemId: activeWorkItemId,
        attemptId: mergeableAttempt.attemptId,
        deliveryMode: 'ui_only',
      })
      setMergedKeys(prev => new Set(prev).add(mergeKey))
      await onRefreshHost()
    } catch (reason) {
      setMergeError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setMergingKey(null)
    }
  }

  const liveForkTranscript = useLiveSessionTranscript(
    view.kind === 'fork' ? (forkBinding?.dshSessionId ?? null) : null,
    view.kind === 'fork' && !isMock && Boolean(forkOwnerReady),
  )
  const workerBinding = useMemo(() => {
    if (view.kind !== 'worker') return null
    return bindings.find(b => b.workItemId === view.workItemId && b.kind === 'ephemeral_worker') ?? null
  }, [view, bindings])
  const workerDshSessionId = useMemo(() => {
    if (view.kind !== 'worker') return null
    if (workerBinding?.dshSessionId) return workerBinding.dshSessionId
    return [...activeAttempts].reverse().find(a => a.dshSessionId)?.dshSessionId ?? null
  }, [view, workerBinding, activeAttempts])
  const liveWorkerTranscript = useLiveSessionTranscript(
    workerDshSessionId,
    view.kind === 'worker' && !isMock && Boolean(workerDshSessionId),
  )
  const catalogOptions = useMemo(() => buildComposerModelOptions(catalog), [catalog])
  const latestForkConfig = useMemo(() => {
    if (view.kind !== 'fork') return null
    if (view.frozenConfig) return view.frozenConfig
    return activeAttempts.at(-1)?.frozenConfig ?? null
  }, [view, activeAttempts])

  const forkCwd = view.kind === 'fork' ? (forkBinding?.cwd ?? latestForkConfig?.cwd ?? cwd ?? null) : null
  const forkGitBranch = useWorkspaceGitBranch({
    dataSource: hostPort.dataSource,
    bindingId: forkBinding?.bindingId ?? null,
    cwd: forkCwd,
  })
  const activeOverride = view.kind === 'fork' ? overrideByBranch[view.branchId] : undefined
  const baseProviderId = latestForkConfig?.providerId ?? forkOwnerBot?.defaultProviderId ?? null
  const baseModelId = latestForkConfig?.modelId ?? forkOwnerBot?.defaultModelId ?? null
  const baseEffort = latestForkConfig?.effort ?? forkOwnerBot?.defaultEffort ?? null
  const activeModelSpec = formatModelSpec(activeOverride?.providerId ?? baseProviderId, activeOverride?.modelId ?? baseModelId)
  const matchedCatalog = catalogOptions.find(opt => opt.value === activeModelSpec)
  const effectiveEffortChoices = resolveEffectiveEffortChoices(activeModelSpec, matchedCatalog?.efforts ?? [])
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
    const lastBotMsg = !isMock && liveWorkerTranscript.status === 'ready'
      ? liveWorkerTranscript.messages.findLast(msg => msg.role === 'bot' && !msg.streaming)
      : undefined
    const resolvedSummary = view.resultSummary ?? (lastBotMsg?.text.trim() ? lastBotMsg.text : undefined)
    const resolvedWorkerBindingId = workerBinding?.bindingId ?? activeAttempts.at(-1)?.bindingId ?? null
    return (
      <main className="ex-center" aria-label={`临时 Worker ${view.title}`}>
        {topbar}
        <div className="ex-center__stage" data-card-docked={cardDocked ? 'true' : 'false'}>
          <div className="ex-center__canvas" data-floating-header="false">
            <BranchContextBanner
              view={view} callerBot={callerBot} originLabel={originLabel}
              canMerge={Boolean(mergeKey)} merging={mergingKey === mergeKey}
              merged={Boolean(mergeKey && mergedKeys.has(mergeKey))}
              onMergeResult={mergeKey ? () => { void handleMergeWorkResult() } : undefined}
              onReturnToOrigin={onReturnToOrigin}
            />
            {mergeError && <div className="ex-status-banner ex-status-banner--failed ex-origin-notice" role="alert">{mergeError}</div>}
            {originUnavailableNotice && (
              <div className="ex-status-banner ex-status-banner--unknown ex-origin-notice" data-origin-unavailable="true" role="status">
                <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>{originUnavailableNotice}</span>
              </div>
            )}
            <div key={`worker:${view.workItemId}`} className="ex-center__scroll ex-center__scroll--static ex-route-enter">
              <WorkerReadonlyLane
                view={view} steps={mergedSteps} resultSummary={resolvedSummary}
                workerBindingId={resolvedWorkerBindingId}
                workerMessageId={lastBotMsg?.id ?? `worker-result:${view.workItemId}`}
                callerBot={callerBot} actionRequired={actionRequired}
                pendingActionIds={pendingActionIds} onRespondAction={onRespondAction}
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
    const nextEfforts = resolveEffectiveEffortChoices(nextSpec, parsed.entry?.efforts ?? [])
    const nextEffort = activeEffort && nextEfforts.includes(activeEffort)
      ? activeEffort : (parsed.entry?.defaultEffort ?? nextEfforts[0] ?? null)
    setOverrideByBranch(prev => ({
      ...prev,
      [view.branchId]: { providerId: parsed.providerId, modelId: parsed.modelId, effort: nextEffort },
    }))
  }
  const handleForkEffortChange = (nextEffort: ComposerEffort) => {
    const providerId = activeOverride?.providerId ?? baseProviderId
    const modelId = activeOverride?.modelId ?? baseModelId
    if (!providerId || !modelId) return
    setOverrideByBranch(prev => ({
      ...prev,
      [view.branchId]: { providerId, modelId, effort: nextEffort === 'default' ? null : nextEffort },
    }))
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
          <BranchContextBanner
            view={view} sessionLabel={sessionLabel} callerBot={forkOwnerBot} originLabel={originLabel}
            canMerge={Boolean(mergeKey)} merging={mergingKey === mergeKey}
            merged={Boolean(mergeKey && mergedKeys.has(mergeKey))}
            onMergeResult={mergeKey ? () => { void handleMergeWorkResult() } : undefined}
            onReturnToOrigin={onReturnToOrigin}
          />
          {mergeError && <div className="ex-status-banner ex-status-banner--failed ex-origin-notice" role="alert">{mergeError}</div>}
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
              effort={activeEffort} effortChoices={effectiveEffortChoices}
              forkExecutionMode={forkExecutionMode} frozenExecutionSummary={frozenExecutionSummary}
              cwd={forkCwd} gitBranch={forkGitBranch}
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
              onEffortChange={canOverrideFork && effectiveEffortChoices.length > 0 ? handleForkEffortChange : undefined}
            />
          )}
        </div>
        {sessionCard}
      </div>
    </main>
  )
}
