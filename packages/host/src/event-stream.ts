import type { HostEvent } from '@exodus/protocol'
import type { HostStore } from './store.ts'

export async function* streamHostEvents(
  store: HostStore,
  afterSeq: number | null,
  signal?: AbortSignal,
): AsyncGenerator<HostEvent, void, undefined> {
  const queue: HostEvent[] = []
  const seen = new Set<number>()
  let wake: (() => void) | undefined
  const unlisten = store.onEvent(event => {
    if (!retainEvent(event, afterSeq, seen)) return
    queue.push(event)
    wake?.()
  })
  try {
    for (const event of catchUpEvents(store, afterSeq)) {
      if (retainEvent(event, afterSeq, seen)) queue.push(event)
    }
    while (signal === undefined || !signal.aborted) {
      const event = queue.shift()
      if (event !== undefined) {
        yield event
        continue
      }
      const alive = await waitUntilQueued(signal, next => { wake = next })
      wake = undefined
      if (!alive) return
    }
  } finally {
    unlisten()
  }
}

function retainEvent(event: HostEvent, afterSeq: number | null, seen: Set<number>): boolean {
  if (seen.has(event.seq) || (afterSeq !== null && event.seq <= afterSeq)) return false
  seen.add(event.seq)
  return true
}

function catchUpEvents(store: HostStore, afterSeq: number | null): HostEvent[] {
  if (afterSeq === null) return []
  const rows = store.db.prepare(
    'SELECT seq, type, payload_json, created_at FROM event_log WHERE seq > ? ORDER BY seq',
  ).all(afterSeq) as { seq: number, type: string, payload_json: string, created_at: number }[]
  return rows.map(row => ({
    seq: row.seq,
    type: row.type,
    createdAt: row.created_at,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
  }))
}

function waitUntilQueued(signal: AbortSignal | undefined, arm: (wake: () => void) => void): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
    }
    const onAbort = () => finish(false)
    signal?.addEventListener('abort', onAbort, { once: true })
    arm(() => finish(true))
  })
}
