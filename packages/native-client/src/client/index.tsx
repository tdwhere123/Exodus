import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps, PropsRenderSlots, SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import { mockUnwiredPort, type ExodusDataPort } from '@exodus/protocol'
import { createLiveHostPort, type NativeRpcCaller } from './data/host-rpc.ts'
import { createLiveModelConnectionsSurface } from './data/live-model-connections-surface.ts'
import { SurfacesProvider } from './data/surfaces.tsx'
import { unwiredImportSurface, unwiredMemorySurface } from './data/unwired-surfaces.ts'
import { StateGallery } from './preview/state-gallery.tsx'
import { AppShell } from './shell/app-shell.tsx'
import { LiveTranscriptSlot, LiveTranscriptSourceProvider } from './shell/live-transcript-source.tsx'
import { installTheme } from './theme/install-theme.ts'
import { TranscriptPanel } from './transcript-panel.tsx'

export const inject = ['slots', 'sessions', 'uiSession', 'connection']

type RootProps = PropsRenderSlots<'native.proof' | 'exodus.live-transcript'> & Pick<GlobalStandardProps, 'useSessions'> & {
  retain(id: SessionId): SessionReference
  refresh(): Promise<void>
  rpc: NativeRpcCaller
}

function readRequestedMode(): 'live' | 'mock' | null {
  if (typeof window === 'undefined') return null
  const searchMode = new URLSearchParams(window.location.search).get('mode')
  if (searchMode === 'live' || searchMode === 'mock') return searchMode
  const hash = window.location.hash.replace(/^#/, '')
  const hashMode = new URLSearchParams(hash).get('mode')
  if (hashMode === 'live' || hashMode === 'mock') return hashMode
  return null
}

function LiveWorkspaceRoot({
  rpc,
  retain,
  refresh,
  SessionProvider,
  renderLiveTranscriptSlot,
}: {
  readonly rpc: NativeRpcCaller
  readonly retain: (id: SessionId) => SessionReference
  readonly refresh: () => Promise<void>
  readonly SessionProvider: ComponentType<{ readonly session: SessionReference; readonly children: ReactNode }>
  readonly renderLiveTranscriptSlot: () => ReactNode
}) {
  const surfaces = useMemo(() => ({
    mode: 'live' as const,
    hostPort: createLiveHostPort(rpc),
    importPort: unwiredImportSurface,
    memoryPort: unwiredMemorySurface,
    modelConnectionsPort: createLiveModelConnectionsSurface(rpc),
  }), [rpc])

  return (
    <SurfacesProvider surfaces={surfaces}>
      <LiveTranscriptSourceProvider
        retain={retain}
        refresh={refresh}
        SessionProvider={SessionProvider}
        renderLiveTranscriptSlot={renderLiveTranscriptSlot}
      >
        <AppShell />
      </LiveTranscriptSourceProvider>
    </SurfacesProvider>
  )
}

function NativeRoot({ useSessions, retain, refresh, rpc, SessionProvider, renderSlot }: RootProps) {
  const id = useSessions(state => state.ids[0])
  const [refreshed, setRefreshed] = useState(false)
  const [reference, setReference] = useState<SessionReference>()
  const [error, setError] = useState<string>()
  const [requestedMode, setRequestedMode] = useState<'live' | 'mock' | null>(() => readRequestedMode())

  useEffect(() => {
    installTheme()
    const onHash = () => setRequestedMode(readRequestedMode())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (requestedMode === 'mock' || requestedMode === 'live') return
    void refresh().then(
      () => { setRefreshed(true) },
      reason => { setError(String(reason)); setRefreshed(true) },
    )
  }, [refresh, requestedMode])

  useEffect(() => {
    if (requestedMode === 'mock' || requestedMode === 'live') return
    if (id === undefined) return
    let active = true
    const next = retain(id)
    void next.ready.then(
      () => { if (active) setReference(next) },
      reason => { if (active) setError(String(reason)) },
    )
    return () => { active = false; next.release(); setReference(undefined) }
  }, [id, retain, requestedMode])

  if (__EXODUS_PREVIEW__ && requestedMode === 'mock') {
    return <StateGallery />
  }

  if (requestedMode === 'live') {
    return (
      <LiveWorkspaceRoot
        rpc={rpc}
        retain={retain}
        refresh={refresh}
        SessionProvider={SessionProvider}
        renderLiveTranscriptSlot={() => renderSlot('exodus.live-transcript', {})}
      />
    )
  }

  if (error) return <p role="alert">{error}</p>

  if (!refreshed || id === undefined || reference === undefined) {
    return (
      <main aria-label="Native chain proof" style={{ padding: 24, maxWidth: 760, margin: '0 auto' }}>
        <h1 className="ex-page-title">Exodus native boundary</h1>
        <p className="ex-meta-text">{refreshed ? 'Waiting for native Session' : '正在初始化…'}</p>
      </main>
    )
  }

  return (
    <main aria-label="Native chain proof" style={{ padding: 24, maxWidth: 760, margin: '0 auto' }}>
      <h1 className="ex-page-title">Exodus native boundary</h1>
      <SessionProvider session={reference}>{renderSlot('native.proof', {})}</SessionProvider>
    </main>
  )
}

const mock = mockUnwiredPort()
const unavailable: ExodusDataPort = {
  dataSource: 'mock_unwired',
  async getSessionTranscript() { throw new Error('sample adapter is not wired') },
}

function NativeProof({ useProjection }: Pick<SessionStandardProps, 'useProjection'>) {
  const view = useProjection('exodusTranscript')
  const live = useMemo<ExodusDataPort>(() => ({
    dataSource: 'live',
    async getSessionTranscript() {
      if (view === undefined) throw new Error('native projection capability unavailable')
      return view
    },
  }), [view])
  return <>
    <TranscriptPanel label="live" port={live} />
    <TranscriptPanel label="mock" port={mock} />
    <TranscriptPanel label="unwired-error" port={unavailable} />
  </>
}

export function apply(ctx: Context): void {
  installTheme()
  const connection = (ctx as unknown as { readonly connection: { readonly rpc: NativeRpcCaller } }).connection
  ctx.slots.register({
    name: 'root',
    children: {
      'native.proof': { kind: 'single', scope: 'session' },
      'exodus.live-transcript': { kind: 'single', scope: 'session' },
    },
    inject: () => ({
      retain: (id: SessionId) => ctx.sessions.retain(id, { source: 'mainView' }),
      refresh: () => ctx.sessions.refresh(),
      rpc: connection.rpc,
    }),
  }, NativeRoot)
  ctx.slots.register({ name: 'native.proof' }, NativeProof)
  ctx.slots.register({ name: 'exodus.live-transcript' }, LiveTranscriptSlot)
}
