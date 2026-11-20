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
import { parseSessionTranscriptView, type SessionTranscriptView } from '@exodus/protocol'
import type { ChatMessageView } from './center-stream-model.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'exodus.live-transcript': { kind: 'single'; scope: 'session' }
  }
}

export type LiveTranscriptStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

export interface LiveTranscriptResult {
  readonly status: LiveTranscriptStatus
  readonly messages: readonly ChatMessageView[]
  readonly unavailableReason: string | null
}

interface LiveTranscriptState extends LiveTranscriptResult {
  readonly activeSessionId: string | null
}

interface LiveTranscriptContextValue extends LiveTranscriptState {
  readonly requestSession: (sessionId: string | null) => void
}

const ReportProjectionContext = createContext<((view: SessionTranscriptView | undefined) => void) | null>(null)
const LiveTranscriptContext = createContext<LiveTranscriptContextValue | null>(null)

const UNAVAILABLE_MESSAGE = '原生会话投影未接通'
const EMPTY_MESSAGES: readonly ChatMessageView[] = []
const IDLE_TRANSCRIPT: LiveTranscriptResult = { status: 'idle', messages: EMPTY_MESSAGES, unavailableReason: null }
const LOADING_TRANSCRIPT: LiveTranscriptResult = { ...IDLE_TRANSCRIPT, status: 'loading' }
const UNAVAILABLE_TRANSCRIPT: LiveTranscriptResult = {
  ...IDLE_TRANSCRIPT, status: 'unavailable', unavailableReason: UNAVAILABLE_MESSAGE,
}

export function projectTranscriptToChatMessages(view: SessionTranscriptView): readonly ChatMessageView[] {
  const baseTs = Date.now() - view.messages.length * 1000
  return view.messages.map((msg, idx) => ({
    id: msg.sourceRef.messageId,
    role: msg.role === 'user' ? 'user' : 'bot',
    text: msg.text,
    createdAt: baseTs + idx * 1000,
  }))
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
}: Omit<LiveTranscriptSourceProviderProps, 'children'> & {
  readonly sessionId: string
  readonly onProjection: (sessionId: string, view: SessionTranscriptView | undefined) => void
}) {
  const [reference, setReference] = useState<SessionReference | null>(null)
  const report = useCallback((view: SessionTranscriptView | undefined) => {
    onProjection(sessionId, view)
  }, [sessionId, onProjection])

  useEffect(() => {
    let cancelled = false
    let retained: SessionReference | null = null

    async function openTranscript() {
      try {
        // DSH can retain a Session ID only after it is known to the client catalog.
        await refresh()
        if (cancelled) return
        retained = retain(sessionId as SessionId)
        await retained.ready
        if (!cancelled) setReference(retained)
      } catch {
        if (!cancelled) report(undefined)
      }
    }
    void openTranscript()

    return () => {
      cancelled = true
      try {
        retained?.release()
      } catch {
        // Ignore release errors when generation was already disposed.
      }
    }
  }, [sessionId, refresh, retain, report])

  if (!reference) return null
  return (
    <ReportProjectionContext.Provider value={report}>
      <SessionProvider session={reference}>{renderLiveTranscriptSlot()}</SessionProvider>
    </ReportProjectionContext.Provider>
  )
}

export function LiveTranscriptSourceProvider({ children, ...retention }: LiveTranscriptSourceProviderProps) {
  const [state, setState] = useState<LiveTranscriptState>({ ...IDLE_TRANSCRIPT, activeSessionId: null })
  const requestSession = useCallback((sessionId: string | null) => {
    setState(previous => previous.activeSessionId === sessionId ? previous : {
      ...(sessionId ? LOADING_TRANSCRIPT : IDLE_TRANSCRIPT),
      activeSessionId: sessionId,
    })
  }, [])

  const onProjection = useCallback((sessionId: string, rawView: SessionTranscriptView | undefined) => {
    let transcript = UNAVAILABLE_TRANSCRIPT
    if (rawView !== undefined) {
      try {
        const parsed = parseSessionTranscriptView(rawView)
        if (parsed.dataSource === 'live' && parsed.sessionId === sessionId) {
          transcript = { status: 'ready', messages: projectTranscriptToChatMessages(parsed), unavailableReason: null }
        }
      } catch {
        // Reject malformed projections without displaying stale messages.
      }
    }
    setState(previous => previous.activeSessionId === sessionId
      ? { ...transcript, activeSessionId: sessionId }
      : previous)
  }, [])

  const ctxValue = useMemo<LiveTranscriptContextValue>(() => ({ ...state, requestSession }), [state, requestSession])

  return (
    <LiveTranscriptContext.Provider value={ctxValue}>
      {state.activeSessionId && (
        <RetainedTranscript
          key={state.activeSessionId} sessionId={state.activeSessionId}
          onProjection={onProjection} {...retention}
        />
      )}
      {children}
    </LiveTranscriptContext.Provider>
  )
}

export function useLiveSessionTranscript(
  dshSessionId: string | null,
  enabled: boolean,
): LiveTranscriptResult {
  const ctx = useContext(LiveTranscriptContext)
  const requestSession = ctx?.requestSession
  const targetId = enabled ? dshSessionId : null

  useEffect(() => {
    if (!requestSession || !targetId) return
    requestSession(targetId)
    return () => requestSession(null)
  }, [requestSession, targetId])

  if (!targetId) return IDLE_TRANSCRIPT
  if (!ctx) return UNAVAILABLE_TRANSCRIPT
  if (ctx.activeSessionId !== targetId) return LOADING_TRANSCRIPT
  return ctx
}
