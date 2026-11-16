import { useEffect, useState } from 'react'
import { parseSessionTranscriptView, type ExodusDataPort, type SessionTranscriptView } from '@exodus/protocol'

/** Same application-port consumer for live, empty Mock and unwired/error cases. */
export function TranscriptPanel({ port, label }: { port: ExodusDataPort, label: string }) {
  const [view, setView] = useState<SessionTranscriptView>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    setError(undefined)
    void port.getSessionTranscript().then(value => {
      const parsed = parseSessionTranscriptView(value)
      if (parsed.dataSource !== port.dataSource) throw new Error('adapter provenance changed')
      if (active) setView(parsed)
    }).catch(reason => { if (active) setError(String(reason)); })
    return () => { active = false }
  }, [port])
  return <section data-port={label} data-source={port.dataSource} data-session={view?.sessionId ?? ''}>
    <h2>{port.dataSource}</h2>
    {error ? <p role="alert">{error}</p> : view === undefined ? <p>Loading</p> :
      view.messages.length === 0 ? <p data-empty="true">No messages</p> :
        <ol>{view.messages.map(message => <li key={message.sourceRef.messageId}
          data-message={message.sourceRef.messageId} data-event={message.sourceRef.eventSeq}
          data-source-kind={message.sourceKind} data-role={message.role}>
          <p>{message.text}</p><small>{JSON.stringify(message.sourceRef)}</small>
        </li>)}</ol>}
  </section>
}
