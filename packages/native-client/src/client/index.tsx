import { useEffect, useMemo, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps, PropsRenderSlots, SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import { mockUnwiredPort, type ExodusDataPort, type SessionTranscriptView } from '@exodus/protocol'
import { TranscriptPanel } from './transcript-panel.tsx'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap { exodusTranscript: SessionTranscriptView }
}
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap { 'native.proof': { kind: 'single', scope: 'session' } }
}

export const inject = ['slots', 'sessions', 'uiSession']

type RootProps = PropsRenderSlots<'native.proof'> & Pick<GlobalStandardProps, 'useSessions'> & {
  retain(id: SessionId): SessionReference
  refresh(): Promise<void>
}

function NativeRoot({ useSessions, retain, refresh, SessionProvider, renderSlot }: RootProps) {
  const id = useSessions(state => state.ids[0])
  const [reference, setReference] = useState<SessionReference>()
  const [error, setError] = useState<string>()
  useEffect(() => { void refresh().catch(reason => { setError(String(reason)) }) }, [refresh])
  useEffect(() => {
    if (id === undefined) return
    let active = true
    const next = retain(id)
    void next.ready.then(() => { if (active) setReference(next) }, reason => {
      if (active) setError(String(reason))
    })
    return () => { active = false; next.release(); setReference(undefined) }
  }, [id, retain])
  if (error) return <p role="alert">{error}</p>
  return <main aria-label="Native chain proof">
    <h1>Exodus native boundary</h1>
    {reference === undefined ? <p>Waiting for native Session</p> :
      <SessionProvider session={reference}>{renderSlot('native.proof', {})}</SessionProvider>}
  </main>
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
  // This minimal roster deliberately omits ui-layout: it owns this root, rather
  // than shadowing the shipped AppFrame. Product layout remains out of scope.
  ctx.slots.register({
    name: 'root',
    children: { 'native.proof': { kind: 'single', scope: 'session' } },
    inject: () => ({
      retain: (id: SessionId) => ctx.sessions.retain(id, { source: 'mainView' }),
      refresh: () => ctx.sessions.refresh(),
    }),
  }, NativeRoot)
  ctx.slots.register({ name: 'native.proof' }, NativeProof)
}
