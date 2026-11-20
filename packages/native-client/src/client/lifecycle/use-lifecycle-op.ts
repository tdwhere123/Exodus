import { useCallback, useEffect, useState } from 'react'
import type { ExodusHostPort, HostEventCursor, LifecycleOp, LifecycleOpKind } from '@exodus/protocol'
import { lifecycleOpStatus } from './lifecycle-impact-model.ts'

export function useLifecycleOp(
  hostPort: ExodusHostPort, botId: string, kind: LifecycleOpKind | null,
  busy: boolean, botVersion: number, finalizedSeq: number,
) {
  const [settled, setSettled] = useState<{ kind: LifecycleOpKind, op: LifecycleOp | null }>()
  const [error, setError] = useState<string | null>(null)
  const op = settled?.kind === kind ? settled.op : null
  const publish = useCallback((receipt: LifecycleOp) => {
    setSettled({ kind: receipt.kind, op: receipt })
    setError(null)
  }, [])

  useEffect(() => {
    if (kind === null) return
    let active = true
    let timer: number | undefined
    let retry = busy
    async function poll(opKind: LifecycleOpKind) {
      try {
        const result = await hostPort.request('lifecycleOp', { botId, kind: opKind })
        if (!active) return
        setSettled({ kind: opKind, op: result })
        setError(null)
        retry = busy || (result !== null && lifecycleOpStatus(result) === 'pending')
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      }
      if (active && retry) timer = window.setTimeout(() => { void poll(opKind) }, 1000)
    }
    void poll(kind)
    return () => { active = false; window.clearTimeout(timer) }
  }, [hostPort, botId, kind, busy, botVersion, finalizedSeq])

  return { op, error, publish }
}

export function useLifecycleFinalizations(hostPort: ExodusHostPort, enabled: boolean) {
  const [byBot, setByBot] = useState<ReadonlyMap<string, number>>(() => new Map())
  useEffect(() => {
    if (!enabled) return
    let cursor: HostEventCursor = { kind: 'resync' }
    let active = true
    let timer: number | undefined
    async function poll() {
      try {
        const page = await hostPort.request('events', { cursor })
        if (!active) return
        const next = page.kind === 'resync' ? page.snapshot : page
        cursor = { kind: 'seq', instanceId: next.instanceId, seq: next.nextSeq }
        if (page.kind === 'seq') {
          const finalized = page.events.filter(event => event.type === 'bot/lifecycle_finalized')
          if (finalized.length > 0) {
            setByBot(current => {
              const updated = new Map(current)
              for (const event of finalized) {
                if (typeof event.payload.botId === 'string') updated.set(event.payload.botId, event.seq)
              }
              return updated
            })
          }
        }
      } catch {
        // Receipt polling still runs while cleanup is pending.
      } finally {
        if (active) timer = window.setTimeout(() => { void poll() }, 3000)
      }
    }
    void poll()
    return () => { active = false; window.clearTimeout(timer) }
  }, [hostPort, enabled])
  return byBot
}
