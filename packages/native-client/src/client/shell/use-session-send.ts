import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExodusHostPort, QueueSnapshot, QuoteRef, SendReceipt } from '@exodus/protocol'
import { quoteAttachmentId, useQuoteSink } from './quote-sink.tsx'
import {
  beginSendSubmission,
  createInitialSendState,
  getSendLedgerEntry,
  isQuoteAudienceDenied,
  isRequestVisiblyQueued,
  reconcileOrResubmit,
  settleQuoteAudienceDenial,
  settleSendReceipt,
  settleSendTransportFailure,
  toSendStateAttr,
  type LedgerStorage,
  type SendControllerState,
  type SendExecutionOverride,
  type SendStateAttr,
} from './session-send-controller.ts'

export interface StopStatusState {
  readonly kind: 'idle' | 'stopping' | 'stopped' | 'failed'
  readonly remaining: number | null
  readonly message: string | null
}

export interface UseSessionSendOptions {
  readonly hostPort: ExodusHostPort
  readonly draftKey: string
  readonly botId: string | null
  readonly bindingId: string | null
  readonly ready: boolean
  readonly cwd?: string | null | undefined
  readonly executionOverride?: SendExecutionOverride | undefined
  readonly onClearDraft: () => void
  readonly onRefreshHost: () => Promise<void>
}

export interface UseSessionSendResult {
  readonly sending: boolean
  readonly sessionRunning: boolean
  readonly sendStateAttr: SendStateAttr | null
  readonly pendingRequestId: string | null
  readonly isVisiblyQueued: boolean
  readonly queue: QueueSnapshot | null
  readonly stopStatus: StopStatusState
  readonly queueNotice: string | null
  readonly error: string | null
  readonly submitSend: (text: string, fileRefs: readonly { readonly path: string }[], quoteRefs?: readonly QuoteRef[]) => Promise<boolean>
  readonly submitSteer: (text: string) => Promise<void>
  readonly reconcilePending: () => Promise<void>
  readonly stopCurrentTurn: () => Promise<void>
  readonly editQueueItem: (itemId: string, expectedVersion: number, text: string) => Promise<boolean>
  readonly removeQueueItem: (itemId: string, expectedVersion: number) => Promise<boolean>
  readonly clearError: () => void
  readonly dismissQueueNotice: () => void
  readonly dismissStopNotice: () => void
}

const POLL_ACTIVE_MS = 1200
const POLL_IDLE_MS = 4500

const IDLE_STOP_STATUS: StopStatusState = { kind: 'idle', remaining: null, message: null }

function getBrowserStorage(): LedgerStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function makeNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function useSessionSend({
  hostPort,
  draftKey,
  botId,
  bindingId,
  ready,
  cwd = null,
  executionOverride,
  onClearDraft,
  onRefreshHost,
}: UseSessionSendOptions): UseSessionSendResult {
  const [controller, setController] = useState<SendControllerState>(() =>
    createInitialSendState(draftKey, getBrowserStorage()),
  )
  const [queue, setQueue] = useState<QueueSnapshot | null>(null)
  const [stopStatus, setStopStatus] = useState<StopStatusState>(IDLE_STOP_STATUS)
  const [queueNotice, setQueueNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const quoteSink = useQuoteSink()

  const controllerRef = useRef(controller)
  controllerRef.current = controller
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const next = createInitialSendState(draftKey, getBrowserStorage())
    controllerRef.current = next
    setController(next)
    setQueue(null)
    setStopStatus(IDLE_STOP_STATUS)
    setQueueNotice(null)
    setError(null)
  }, [draftKey])

  const refreshQueue = useCallback(async (): Promise<QueueSnapshot | null> => {
    if (!ready || !bindingId) return null
    try {
      const snap = await hostPort.request('queue', { bindingId })
      if (!mountedRef.current) return null
      const sendState = toSendStateAttr(controllerRef.current.phase)
      const awaitingReceipt = sendState === 'sending' || sendState === 'admitted' || sendState === 'unknown_pending_reconcile'
      // Queue polling can overtake the send RPC. Keep known rows current while admission is unresolved.
      setQueue(previous => awaitingReceipt ? {
        ...snap,
        remaining: snap.remaining.filter(item => previous?.remaining.some(known => known.itemId === item.itemId)),
      } : snap)
      return snap
    } catch {
      // Never log noisy console errors on transient poll failures or uninitialized sessions.
      return null
    }
  }, [hostPort, ready, bindingId])

  const queueActive = queue?.agentStatus === 'running'
    || (queue?.remaining.length ?? 0) > 0
    || controller.phase.kind === 'submitting'

  useEffect(() => {
    if (!ready || !bindingId || typeof document === 'undefined') return
    let timerId: number | null = null
    let cancelled = false
    const intervalMs = queueActive ? POLL_ACTIVE_MS : POLL_IDLE_MS

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
    }

    const schedule = () => {
      clearTimer()
      if (cancelled || document.visibilityState !== 'visible') return
      timerId = window.setTimeout(() => { void tick() }, intervalMs)
    }

    const tick = async () => {
      if (cancelled || document.visibilityState !== 'visible') return
      await refreshQueue()
      schedule()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void tick()
      } else {
        clearTimer()
      }
    }

    void refreshQueue().then(() => schedule())
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      clearTimer()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ready, bindingId, queueActive, refreshQueue])

  const submitSend = useCallback(async (
    text: string, fileRefs: readonly { readonly path: string }[], quoteRefs?: readonly QuoteRef[],
  ) => {
    const trimmed = text.trim()
    if (!trimmed || !botId || !ready) return false
    if (controllerRef.current.phase.kind === 'submitting') return false

    const storage = getBrowserStorage()
    const { state: nextState, entry, command } = beginSendSubmission(controllerRef.current, {
      draftKey,
      nonce: makeNonce(),
      botId,
      bindingId,
      text: trimmed,
      cwd: cwd ?? null,
      fileRefs,
      quoteRefs,
      mode: 'queue',
      executionOverride,
      storage,
    })
    controllerRef.current = nextState
    setController(nextState)
    setError(null)
    setStopStatus(IDLE_STOP_STATUS)

    let receipt: SendReceipt
    try {
      receipt = await hostPort.request('send', command)
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : String(reason)
      const denied = Boolean(entry.quoteRefs?.length && isQuoteAudienceDenied(msg))
      const failedState = denied ? settleQuoteAudienceDenial(entry, storage)
        : settleSendTransportFailure(nextState, { entry, errorMessage: msg, storage })
      if (mountedRef.current && controllerRef.current.draftKey === entry.draftKey) {
        controllerRef.current = failedState
        setController(failedState)
        setError(denied ? 'quote_audience_denied' : `发送回执未确认（待核实）：${msg}`)
      }
      return false
    }
    const settled = settleSendReceipt(nextState, { receipt, entry, storage })
    if (settled.clearDraft) onClearDraft()
    if (mountedRef.current && controllerRef.current.draftKey === entry.draftKey) {
      controllerRef.current = settled.state
      setController(settled.state)
      await refreshQueue()
      await onRefreshHost()
    }
    return settled.clearDraft
  }, [botId, ready, draftKey, bindingId, cwd, executionOverride, hostPort, onClearDraft, refreshQueue, onRefreshHost])

  const submitSteer = useCallback(async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || !botId || !ready || !bindingId) return
    if (controllerRef.current.phase.kind === 'submitting') return

    const latestQueue = queue?.agentStatus === 'running' && queue.activeTurn !== null
      ? queue
      : await refreshQueue()
    if (!latestQueue || latestQueue.agentStatus !== 'running' || latestQueue.activeTurn === null) {
      setError('当前会话没有运行中的回合，无法发送补充指令（Steer）。')
      return
    }

    const storage = getBrowserStorage()
    const { state: nextState, entry, command } = beginSendSubmission(controllerRef.current, {
      draftKey,
      nonce: makeNonce(),
      botId,
      bindingId,
      text: trimmed,
      cwd: null,
      fileRefs: [],
      mode: 'steer',
      targetTurn: latestQueue.activeTurn,
      storage,
    })
    controllerRef.current = nextState
    setController(nextState)
    setError(null)

    try {
      const receipt = await hostPort.request('send', command)
      if (!mountedRef.current) return
      const settled = settleSendReceipt(controllerRef.current, { receipt, entry, storage })
      controllerRef.current = settled.state
      setController(settled.state)
      if (settled.clearDraft) onClearDraft()
      await refreshQueue()
      await onRefreshHost()
    } catch (reason) {
      if (!mountedRef.current) return
      // On Steer refusal, display Host reason verbatim, keep queue untouched, never switch model.
      const msg = reason instanceof Error ? reason.message : String(reason)
      const rejectedState: SendControllerState = {
        draftKey,
        phase: {
          kind: 'admitted',
          rev: entry.rev,
          requestId: entry.requestId,
          deliveryState: 'rejected',
          receipt: null,
          error: msg,
        },
      }
      // Drop ledger entry on explicit Host refusal for steer so it does not linger as unknown.
      const settledRejected = settleSendReceipt(rejectedState, {
        receipt: {
          requestId: entry.requestId,
          bindingId,
          dshSessionId: latestQueue.sessionId,
          nativeRequestId: entry.requestId,
          snapshot: {
            providerId: '',
            modelId: '',
            effort: null,
            cwd: null,
            fileRefs: [],
            bindingId,
            coordinatorRoleVersion: null,
          },
          deliveryState: 'rejected',
          receiptRef: null,
        },
        storage,
      })
      controllerRef.current = settledRejected.state
      setController(settledRejected.state)
      setError(msg)
      await refreshQueue()
    }
  }, [botId, ready, bindingId, queue, refreshQueue, draftKey, hostPort, onClearDraft, onRefreshHost])

  const reconcilePending = useCallback(async () => {
    const storage = getBrowserStorage()
    const entry = storage ? getSendLedgerEntry(storage, draftKey) : null
    if (!entry) {
      setError('本地对账记录不存在，请重新发送。')
      return
    }
    setError(null)
    const submittingState: SendControllerState = {
      draftKey,
      phase: { kind: 'submitting', rev: entry.rev, requestId: entry.requestId, mode: entry.mode },
    }
    controllerRef.current = submittingState
    setController(submittingState)

    const result = await reconcileOrResubmit({ hostPort, entry })
    if (!mountedRef.current) return

    if (result.outcome === 'quote_audience_denied') {
      const rejected = settleQuoteAudienceDenial(entry, storage)
      controllerRef.current = rejected
      setController(rejected)
      setError('quote_audience_denied')
      return
    }

    if (result.outcome === 'still_unknown') {
      const unknownState = settleSendTransportFailure(controllerRef.current, {
        entry,
        errorMessage: result.error,
        storage,
      })
      controllerRef.current = unknownState
      setController(unknownState)
      setError(`核实失败（仍待核实）：${result.error}`)
      return
    }

    const settled = settleSendReceipt(controllerRef.current, {
      receipt: result.receipt,
      entry,
      storage,
    })
    controllerRef.current = settled.state
    setController(settled.state)
    if (settled.clearDraft) {
      onClearDraft()
      if (quoteSink?.scopeKey === entry.draftKey && entry.quoteRefs?.length) {
        const submittedQuotes = new Set(entry.quoteRefs.map(quoteAttachmentId))
        quoteSink.setQuoteRefs(current => current.filter(quote => !submittedQuotes.has(quoteAttachmentId(quote))))
      }
    }
    await refreshQueue()
    await onRefreshHost()
  }, [draftKey, hostPort, onClearDraft, refreshQueue, onRefreshHost, quoteSink])

  const stopCurrentTurn = useCallback(async () => {
    if (!bindingId) return
    const latestQueue = queue?.activeTurn !== null && queue?.activeTurn !== undefined
      ? queue
      : await refreshQueue()
    const targetTurn = latestQueue?.activeTurn ?? null
    if (targetTurn === null) {
      setStopStatus({ kind: 'idle', remaining: latestQueue?.remaining.length ?? 0, message: null })
      return
    }

    setStopStatus({ kind: 'stopping', remaining: latestQueue?.remaining.length ?? null, message: '正在停止当前回复…' })
    setError(null)
    try {
      const receipt = await hostPort.request('stop', { bindingId, turn: targetTurn })
      if (!mountedRef.current) return
      await refreshQueue()
      const kept = receipt.remaining
      setStopStatus({
        kind: 'stopped',
        remaining: kept,
        message: `已停止 · 保留 ${kept} 条待处理消息`,
      })
      await onRefreshHost()
    } catch (reason) {
      if (!mountedRef.current) return
      const msg = reason instanceof Error ? reason.message : String(reason)
      setStopStatus({ kind: 'failed', remaining: null, message: `停止失败：${msg}` })
      setError(msg)
      await refreshQueue()
    }
  }, [bindingId, queue, refreshQueue, hostPort, onRefreshHost])

  const editQueueItem = useCallback(async (itemId: string, expectedVersion: number, text: string): Promise<boolean> => {
    if (!bindingId || !text.trim()) return false
    setQueueNotice(null)
    try {
      await hostPort.request('editQueued', { bindingId, itemId, expectedVersion, text: text.trim() })
      if (!mountedRef.current) return true
      await refreshQueue()
      return true
    } catch {
      if (!mountedRef.current) return false
      await refreshQueue()
      setQueueNotice('已开始处理')
      return false
    }
  }, [bindingId, hostPort, refreshQueue])

  const removeQueueItem = useCallback(async (itemId: string, expectedVersion: number): Promise<boolean> => {
    if (!bindingId) return false
    setQueueNotice(null)
    try {
      await hostPort.request('removeQueued', { bindingId, itemId, expectedVersion })
      if (!mountedRef.current) return true
      await refreshQueue()
      return true
    } catch {
      if (!mountedRef.current) return false
      await refreshQueue()
      setQueueNotice('已开始处理')
      return false
    }
  }, [bindingId, hostPort, refreshQueue])

  const sending = controller.phase.kind === 'submitting'
  const sessionRunning = queue?.agentStatus === 'running'
  const sendStateAttr = toSendStateAttr(controller.phase)
  const pendingRequestId = controller.phase.kind === 'draft' ? null : controller.phase.requestId
  const isVisiblyQueued = isRequestVisiblyQueued({ phase: controller.phase, queue })

  return {
    sending,
    sessionRunning,
    sendStateAttr,
    pendingRequestId,
    isVisiblyQueued,
    queue,
    stopStatus,
    queueNotice,
    error,
    submitSend,
    submitSteer,
    reconcilePending,
    stopCurrentTurn,
    editQueueItem,
    removeQueueItem,
    clearError: () => setError(null),
    dismissQueueNotice: () => setQueueNotice(null),
    dismissStopNotice: () => setStopStatus(IDLE_STOP_STATUS),
  }
}
