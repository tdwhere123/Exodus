import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import {
  parseSessionTranscriptView,
  type SessionTranscriptView,
  type TranscriptConnectorActivity,
  type TranscriptStreamingTurn,
  type TranscriptTurnProcess,
} from '@exodus/protocol'
import type { ChatMessageView } from './center-stream-model.ts'
import {
  EMPTY_OVERLAY,
  mergeTurnProcesses,
  projectTranscriptToChatMessages,
  projectTranscriptToWorkerSteps,
  readLiveStreamOverlay,
  reconcileTranscriptWithOverlay,
  resolveStreamingTurn,
  type LiveStreamOverlay,
} from './live-transcript-projection.ts'

export { projectTranscriptToChatMessages, projectTranscriptToWorkerSteps, type LiveStreamOverlay }

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'exodus.live-transcript': { kind: 'single'; scope: 'session' }
  }
}

export type LiveTranscriptStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

export interface LiveTranscriptResult {
  readonly status: LiveTranscriptStatus
  readonly messages: readonly ChatMessageView[]
  readonly streamingTurn: TranscriptStreamingTurn | null
  readonly turnProcesses: readonly TranscriptTurnProcess[]
  readonly connectorActivity: readonly TranscriptConnectorActivity[]
  readonly unavailableReason: string | null
}

interface SessionLiveRecord {
  readonly view: SessionTranscriptView | null | undefined
  readonly overlay: LiveStreamOverlay
  readonly unavailable: boolean
}

interface LiveTranscriptContextValue {
  readonly records: Readonly<Record<string, SessionLiveRecord>>
  readonly retainedOrder: readonly string[]
  readonly acquireSession: (sessionId: string) => () => void
}

const ReportProjectionContext = createContext<((view: SessionTranscriptView | undefined) => void) | null>(null)
const LiveTranscriptContext = createContext<LiveTranscriptContextValue | null>(null)

const UNAVAILABLE_MESSAGE = '原生会话投影未接通'
const EMPTY_MESSAGES: readonly ChatMessageView[] = []
const EMPTY_PROCESSES: readonly TranscriptTurnProcess[] = []
const EMPTY_CONNECTORS: readonly TranscriptConnectorActivity[] = []

const IDLE_TRANSCRIPT: LiveTranscriptResult = {
  status: 'idle',
  messages: EMPTY_MESSAGES,
  streamingTurn: null,
  turnProcesses: EMPTY_PROCESSES,
  connectorActivity: EMPTY_CONNECTORS,
  unavailableReason: null,
}
const LOADING_TRANSCRIPT: LiveTranscriptResult = { ...IDLE_TRANSCRIPT, status: 'loading' }
const UNAVAILABLE_TRANSCRIPT: LiveTranscriptResult = {
  ...IDLE_TRANSCRIPT,
  status: 'unavailable',
  unavailableReason: UNAVAILABLE_MESSAGE,
}

export function LiveTranscriptSlot({ useProjection }: Pick<SessionStandardProps, 'useProjection'>) {
  const view = useProjection('exodusTranscript')
  const report = useContext(ReportProjectionContext)

  useEffect(() => {
    report?.(view)
  }, [view, report])

  return null
}

export interface LiveTranscriptSourceProviderProps {
  readonly retain: (id: SessionId) => SessionReference
  readonly refresh: () => Promise<void>
  readonly SessionProvider: ComponentType<{ readonly session: SessionReference; readonly children: ReactNode }>
  readonly renderLiveTranscriptSlot: () => ReactNode
  readonly children: ReactNode
}

function RetainedTranscript({
  sessionId,
  retain,
  refresh,
  SessionProvider,
  renderLiveTranscriptSlot,
  onProjection,
  onOverlay,
}: Omit<LiveTranscriptSourceProviderProps, 'children'> & {
  readonly sessionId: string
  readonly onProjection: (sessionId: string, view: SessionTranscriptView | undefined) => void
  readonly onOverlay: (sessionId: string, overlay: LiveStreamOverlay) => void
}) {
  const [reference, setReference] = useState<SessionReference | null>(null)
  const report = useCallback((view: SessionTranscriptView | undefined) => {
    onProjection(sessionId, view)
  }, [sessionId, onProjection])

  useEffect(() => {
    let cancelled = false
    let retained: SessionReference | null = null
    let unsubscribeEvents: (() => void) | null = null

    async function openTranscript() {
      try {
        // DSH can retain a Session ID only after it is known to the client catalog.
        await refresh()
        if (cancelled) return
        retained = retain(sessionId as SessionId)
        await retained.ready
        if (cancelled) return
        const syncOverlay = () => {
          if (!cancelled && retained) onOverlay(sessionId, readLiveStreamOverlay(retained))
        }
        syncOverlay()
        unsubscribeEvents = retained.binding.eventSource.subscribe(syncOverlay)
        setReference(retained)
      } catch {
        if (!cancelled) report(undefined)
      }
    }
    void openTranscript()

    return () => {
      cancelled = true
      unsubscribeEvents?.()
      try {
        retained?.release()
      } catch {
        // Ignore release errors when generation was already disposed.
      }
    }
  }, [sessionId, refresh, retain, report, onOverlay])

  if (!reference) return null
  return (
    <ReportProjectionContext.Provider value={report}>
      <SessionProvider session={reference}>{renderLiveTranscriptSlot()}</SessionProvider>
    </ReportProjectionContext.Provider>
  )
}

export function LiveTranscriptSourceProvider({ children, ...retention }: LiveTranscriptSourceProviderProps) {
  const [refCounts, setRefCounts] = useState<Readonly<Record<string, number>>>({})
  const [records, setRecords] = useState<Readonly<Record<string, SessionLiveRecord>>>({})

  const acquireSession = useCallback((sessionId: string) => {
    setRefCounts(prev => ({ ...prev, [sessionId]: (prev[sessionId] ?? 0) + 1 }))
    setRecords(prev => prev[sessionId] ? prev : {
      ...prev,
      [sessionId]: { view: undefined, overlay: EMPTY_OVERLAY, unavailable: false },
    })
    return () => {
      setRefCounts(prev => {
        const current = prev[sessionId] ?? 0
        if (current <= 1) {
          const next = { ...prev }
          delete next[sessionId]
          return next
        }
        return { ...prev, [sessionId]: current - 1 }
      })
    }
  }, [])

  const onProjection = useCallback((sessionId: string, rawView: SessionTranscriptView | undefined) => {
    let parsedView: SessionTranscriptView | null = null
    if (rawView !== undefined) {
      try {
        const parsed = parseSessionTranscriptView(rawView)
        if (parsed.dataSource === 'live' && parsed.sessionId === sessionId) {
          parsedView = parsed
        }
      } catch {
        // Reject malformed projections without displaying stale messages.
      }
    }
    setRecords(prev => {
      const existing = prev[sessionId] ?? { view: undefined, overlay: EMPTY_OVERLAY, unavailable: false }
      return {
        ...prev,
        [sessionId]: {
          ...existing,
          view: parsedView,
          unavailable: parsedView === null,
        },
      }
    })
  }, [])

  const onOverlay = useCallback((sessionId: string, overlay: LiveStreamOverlay) => {
    setRecords(prev => {
      const existing = prev[sessionId] ?? { view: undefined, overlay: EMPTY_OVERLAY, unavailable: false }
      return { ...prev, [sessionId]: { ...existing, overlay } }
    })
  }, [])

  const retainedOrder = useMemo(() => Object.keys(refCounts), [refCounts])
  const ctxValue = useMemo<LiveTranscriptContextValue>(
    () => ({ records, retainedOrder, acquireSession }),
    [records, retainedOrder, acquireSession],
  )

  return (
    <LiveTranscriptContext.Provider value={ctxValue}>
      {retainedOrder.map(sessionId => (
        <RetainedTranscript
          key={sessionId}
          sessionId={sessionId}
          onProjection={onProjection}
          onOverlay={onOverlay}
          {...retention}
        />
      ))}
      {children}
    </LiveTranscriptContext.Provider>
  )
}

export function useLiveSessionTranscript(
  dshSessionId: string | null,
  enabled: boolean,
): LiveTranscriptResult {
  const ctx = useContext(LiveTranscriptContext)
  const acquireSession = ctx?.acquireSession
  const targetId = enabled ? dshSessionId : null

  useEffect(() => {
    if (!acquireSession || !targetId) return
    return acquireSession(targetId)
  }, [acquireSession, targetId])

  const record = targetId && ctx ? ctx.records[targetId] : undefined

  return useMemo<LiveTranscriptResult>(() => {
    if (!targetId) return IDLE_TRANSCRIPT
    if (!ctx) return UNAVAILABLE_TRANSCRIPT
    if (!record || (record.view === undefined && !record.unavailable)) return LOADING_TRANSCRIPT
    if (record.unavailable || !record.view) return UNAVAILABLE_TRANSCRIPT
    const overlay = record.overlay
    const view = reconcileTranscriptWithOverlay(record.view, overlay)
    const turnProcesses = mergeTurnProcesses(view.turnProcesses ?? EMPTY_PROCESSES, overlay)
    const streamingTurn = resolveStreamingTurn(view, overlay)
    return {
      status: 'ready',
      messages: projectTranscriptToChatMessages(view, overlay),
      streamingTurn,
      turnProcesses,
      connectorActivity: view.connectorActivity ?? EMPTY_CONNECTORS,
      unavailableReason: null,
    }
  }, [targetId, ctx, record])
}

/** Live tool/connector telemetry aggregated from the currently retained live session(s). */
export function useLiveConnectorActivity(): readonly TranscriptConnectorActivity[] {
  const ctx = useContext(LiveTranscriptContext)
  return useMemo(() => {
    if (!ctx || ctx.retainedOrder.length === 0) return EMPTY_CONNECTORS
    const merged = new Map<string, TranscriptConnectorActivity>()
    for (const sessionId of ctx.retainedOrder) {
      const rec = ctx.records[sessionId]
      const reconciled = rec?.view ? reconcileTranscriptWithOverlay(rec.view, rec.overlay) : null
      const activity = reconciled?.connectorActivity ?? EMPTY_CONNECTORS
      for (const item of activity) {
        const existing = merged.get(item.toolName)
        if (!existing) {
          merged.set(item.toolName, item)
          continue
        }
        const status = existing.status === 'active' || item.status === 'active'
          ? 'active'
          : existing.status === 'error' || item.status === 'error'
            ? 'error'
            : 'idle'
        merged.set(item.toolName, {
          toolName: item.toolName,
          status,
          callCount: existing.callCount + item.callCount,
          lastUsedAt: Math.max(existing.lastUsedAt, item.lastUsedAt),
          lastDetail: item.lastUsedAt >= existing.lastUsedAt
            ? (item.lastDetail ?? existing.lastDetail)
            : (existing.lastDetail ?? item.lastDetail),
        })
      }
    }
    const rank = (status: TranscriptConnectorActivity['status']) => (status === 'active' ? 0 : status === 'error' ? 1 : 2)
    return [...merged.values()].sort((a, b) => rank(a.status) - rank(b.status) || b.lastUsedAt - a.lastUsedAt)
  }, [ctx])
}
